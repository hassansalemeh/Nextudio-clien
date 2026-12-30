import type { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client'
import { ESTIMATE_PREFIX, INVOICE_PAYMENT_TERM_DAYS, invoiceNumber } from '../../config'
import { lockForNumberingTx, prisma, retryOnUniqueViolation } from '../../db'
import { HttpError, roundMoney } from '../../shared'
import { loadClientSnapshotTx } from '../clients/clients.service'
import type { ClientSnapshot } from '../clients/clients.service'
import type { createEstimateBody, estimateHeaderBody } from './estimates.schemas'
import { UNITS } from './estimates.schemas'
import { nextPatternNumber } from '../invoices/numberPatterns'
import * as estimatesRepository from './estimates.repository'

export { UNITS, ESTIMATE_STATUSES, PRICING_METHODS } from './estimates.schemas'

export const REUSE_TEXT_FIELDS = ['introduction', 'notes', 'payment_terms', 'timeline', 'exclusions'] as const

export type { ClientSnapshot }

async function assertProjectReference(db: typeof prisma | Prisma.TransactionClient, organizationId: string, projectId: string | null) {
  if (!projectId) return
  const exists = await estimatesRepository.assertProjectExists(db, organizationId, projectId)
  if (!exists) throw new HttpError(400, 'Project does not exist')
}

export type ItemInput = { name: string; description: string | null; quantity: number; unit: string; unit_price: number; is_free?: boolean; vat?: boolean }
type RawEstimateItem = z.infer<typeof createEstimateBody>['items'][number]
// estimate_number is optional at the schema level (see estimates.schemas), but by the time a header reaches
// these functions it is always a concrete string: updateEstimateBody's refine requires it for PUT, and the
// POST route fills in an auto-generated one before calling createEstimate.
export type EstimateHeader = Omit<z.infer<typeof estimateHeaderBody>, 'estimate_number'> & { estimate_number: string }

// VAT is a fixed legal rate: it is ticked per line and never typed, so an issued document cannot change.
export const VAT_RATE_PERCENT = 11

// 2 decimals, half away from zero (the rule for every VAT amount)
function roundCents(amount: number) {
  return (Math.sign(amount) * Math.round(Math.abs(amount) * 100 + 1e-7)) / 100
}

// The single place quotation totals are calculated. The client only displays what this returns.
// VAT (itemized pricing only) = the sum of the ticked lines x (1 - discount / subtotal) x the rate, rounded to
// cents; the total is subtotal - discount + VAT. With no line ticked nothing changes.
// Itemized: subtotal is the sum of the line amounts. Lump Sum: subtotal is only the lump sum fee -
// the line items still carry quantity/unit/unit_price internally, but none of that feeds the subtotal.
export function computeTotals(
  items: { quantity: number; unit_price: number; vat?: boolean }[],
  discountType: string,
  discountValue: number,
  pricingMethod: string = 'itemized',
  lumpSumFee: number = 0
) {
  const subtotal =
    pricingMethod === 'lump_sum'
      ? roundMoney(lumpSumFee)
      : roundMoney(items.reduce((sum, item) => sum + roundMoney(item.quantity * item.unit_price), 0))
  if (discountType === 'percent' && discountValue > 100) {
    throw new HttpError(400, 'A percentage discount cannot be more than 100%')
  }
  const discount = discountType === 'percent' ? roundMoney((subtotal * discountValue) / 100) : discountValue
  if (discount > subtotal) {
    throw new HttpError(400, 'The discount cannot be more than the subtotal')
  }
  const vatLines = pricingMethod === 'lump_sum' ? 0 : items.reduce((sum, item) => sum + (item.vat ? roundMoney(item.quantity * item.unit_price) : 0), 0)
  const vat = subtotal > 0 && vatLines > 0 ? roundCents((vatLines * (1 - discount / subtotal) * VAT_RATE_PERCENT) / 100) : 0
  return { subtotal, discount, vat, total: roundMoney(subtotal - discount + vat) }
}

// name's shape is already guaranteed by estimateItemSchema; quantity/unit/unit_price are only meaningfully
// required for Itemized pricing - Lump Sum tolerates missing/invalid values with harmless internal defaults
// (a row that already had valid values, e.g. from before switching modes, keeps them untouched instead of
// being wiped), which is why those three are left as `unknown` by the schema for this to see as originally sent.
export function finalizeItems(rawItems: RawEstimateItem[], pricingMethod: string = 'itemized'): ItemInput[] {
  return rawItems.map((item, index) => {
    const row = `Item ${index + 1}`
    const { name, description: rawDescription, quantity, unit, unit_price, is_free } = item
    const vat = Boolean(item.vat) && !is_free
    // Descriptions keep their line breaks exactly as typed
    const description = typeof rawDescription === 'string' && rawDescription.trim() ? rawDescription : null

    if (pricingMethod === 'lump_sum') {
      // Quantity/unit/unit price aren't shown or required in Lump Sum mode. A row that already had valid
      // values (e.g. from before switching modes) keeps them untouched, so switching back to Itemized
      // restores them; a brand-new row created while in Lump Sum mode gets a harmless internal default.
      const validQuantity = typeof quantity === 'number' && Number.isFinite(quantity) && quantity > 0
      const validUnitPrice = typeof unit_price === 'number' && Number.isFinite(unit_price) && unit_price >= 0
      return {
        name,
        description,
        quantity: validQuantity ? quantity : 1,
        unit: typeof unit === 'string' && (UNITS as readonly string[]).includes(unit) ? unit : 'ls',
        unit_price: is_free ? 0 : validUnitPrice ? unit_price : 0,
        is_free: Boolean(is_free),
        vat: false,
      }
    }

    if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0) {
      throw new HttpError(400, `${row}: quantity must be greater than 0`)
    }
    if (typeof unit !== 'string' || !(UNITS as readonly string[]).includes(unit)) {
      throw new HttpError(400, `${row}: unit must be one of ${UNITS.join(', ')}`)
    }
    if (is_free) {
      return { name, description, quantity, unit, unit_price: 0, is_free: true, vat: false }
    }
    if (typeof unit_price !== 'number' || !Number.isFinite(unit_price) || unit_price < 0) {
      throw new HttpError(400, `${row}: unit price must be 0 or more`)
    }
    return { name, description, quantity, unit, unit_price, is_free: false, vat }
  })
}

export async function loadEstimate(organizationId: string, estimateId: string | number, db: typeof prisma | Prisma.TransactionClient = prisma) {
  const header = await estimatesRepository.selectEstimateHeaderById(organizationId, estimateId, db)
  if (!header) return null
  const items = await estimatesRepository.selectEstimateItemsByEstimateId(estimateId, db)
  return { ...header, items }
}

export async function listOpenEstimates(organizationId: string) {
  return estimatesRepository.selectOpenEstimates(organizationId)
}

export async function listReuseText(organizationId: string, field: string, search: string) {
  if (!(REUSE_TEXT_FIELDS as readonly string[]).includes(field)) {
    throw new HttpError(400, 'Unknown section: ' + field)
  }
  return estimatesRepository.selectReuseText(organizationId, field, search)
}

// Replaces all line items of an estimate and stores the backend-calculated totals
async function saveItemsAndTotals(
  tx: Prisma.TransactionClient,
  estimateId: string | number,
  items: ItemInput[],
  discountType: string,
  discountValue: number,
  pricingMethod: string,
  lumpSumFee: number
) {
  const totals = computeTotals(items, discountType, discountValue, pricingMethod, lumpSumFee)
  await estimatesRepository.deleteEstimateItems(tx, estimateId)
  for (const [index, item] of items.entries()) {
    await estimatesRepository.insertEstimateItem(tx, estimateId, index, item)
  }
  await estimatesRepository.updateEstimateTotals(tx, estimateId, totals)
}

// The next free estimate number (within this company): the highest trailing number in this company's
// existing estimate numbers, plus one.
export async function nextEstimateNumber(organizationId: string, db: typeof prisma | Prisma.TransactionClient = prisma): Promise<string> {
  // the company's own pattern, when it has one (the counter only moves inside the creating transaction)
  const patterned = await nextPatternNumber(organizationId, 'estimate', db, db !== prisma)
  if (patterned) return patterned
  const rows = await estimatesRepository.selectAllEstimateNumbers(organizationId, db)
  let highest = 0
  for (const row of rows) {
    const match = /(\d+)\s*$/.exec(row.estimate_number)
    if (match) highest = Math.max(highest, Number(match[1]))
  }
  let candidate = highest + 1
  // never suggest a number that is already taken
  for (;;) {
    const number = ESTIMATE_PREFIX + String(candidate).padStart(4, '0')
    const taken = await estimatesRepository.selectEstimateNumberTaken(organizationId, number, db)
    if (!taken) return number
    candidate++
  }
}

// The next free invoice number (within this company), used when an estimate is approved. Mirrors
// nextEstimateNumber() above - no shared, cross-company DB sequence to race on.
async function nextInvoiceNumber(organizationId: string, db: typeof prisma | Prisma.TransactionClient): Promise<string> {
  const patterned = await nextPatternNumber(organizationId, 'invoice', db, db !== prisma)
  if (patterned) return patterned
  const rows = await estimatesRepository.selectInvoiceNumbers(organizationId, db)
  let highest = 0
  for (const row of rows) {
    const match = /(\d+)\s*$/.exec(row.invoice_number)
    if (match) highest = Math.max(highest, Number(match[1]))
  }
  let candidate = highest + 1
  for (;;) {
    const number = invoiceNumber(candidate)
    const taken = await estimatesRepository.selectInvoiceNumberTaken(organizationId, number, db)
    if (!taken) return number
    candidate++
  }
}

// `autoNumber` is true when the caller didn't type their own estimate_number (the common case: the
// create form pre-fills a suggestion from nextEstimateNumber() and the admin just accepts it). In that
// case the number is finalized here, under a per-company lock, right before the insert - never trust a
// number computed earlier outside this transaction, since a second concurrent create could have taken
// it in between. A number the admin actually typed is used exactly as given; a collision on it is a
// real conflict and should fail normally, not be silently retried with a different number.
export async function createEstimate(organizationId: string, header: EstimateHeader, items: ItemInput[], autoNumber: boolean) {
  return retryOnUniqueViolation(
    () =>
      prisma.$transaction(async (tx) => {
        await assertProjectReference(tx, organizationId, header.project_id)
        // A brand-new estimate always takes a fresh snapshot of the chosen client (if any)
        const snapshot = await loadClientSnapshotTx(tx, organizationId, header.client_id)
        let finalHeader = header
        if (autoNumber) {
          await lockForNumberingTx(tx, organizationId, 'estimate_number')
          finalHeader = { ...header, estimate_number: await nextEstimateNumber(organizationId, tx) }
        }
        const id = await estimatesRepository.insertEstimate(tx, organizationId, finalHeader, snapshot)
        await saveItemsAndTotals(tx, id, items, finalHeader.discount_type, finalHeader.discount_value, finalHeader.pricing_method, finalHeader.lump_sum_fee)
        return id
      }),
    autoNumber ? 5 : 1
  )
}

export async function updateEstimateById(organizationId: string, id: string, header: EstimateHeader, items: ItemInput[]) {
  await prisma.$transaction(async (tx) => {
    const current = await estimatesRepository.selectCurrentEstimateForUpdate(tx, organizationId, id)
    if (!current) throw new HttpError(404, 'Estimate not found')
    // An approved estimate has produced an invoice and a project; editing it must not rewrite them
    if (current.status === 'approved') {
      throw new HttpError(400, 'An approved estimate can no longer be edited')
    }
    if (header.status === 'approved') throw new HttpError(400, 'Use the approve action to approve an estimate')

    await assertProjectReference(tx, organizationId, header.project_id)
    // Only a genuine change of client refreshes the snapshot; saving the same client again (e.g. after
    // editing items/discount) must not silently pull in whatever the client record looks like today.
    const clientChanged = String(current.client_id ?? '') !== String(header.client_id ?? '')
    const snapshot: ClientSnapshot = clientChanged
      ? await loadClientSnapshotTx(tx, organizationId, header.client_id)
      : {
          client_name: current.client_name,
          client_email: current.client_email,
          client_phone: current.client_phone,
          client_address: current.client_address,
        }
    await estimatesRepository.updateEstimate(tx, organizationId, id, header, snapshot)
    await saveItemsAndTotals(tx, id, items, header.discount_type, header.discount_value, header.pricing_method, header.lump_sum_fee)
  })
}

// Approval creates the invoice and the project inside one transaction; it is safe to call repeatedly.
// The invoice number is always auto-generated, so a numbering collision here is always safe to retry.
export async function approveEstimate(organizationId: string, estimateId: string) {
  return retryOnUniqueViolation(
    () =>
      prisma.$transaction(async (tx) => {
        // Lock the row so two simultaneous approvals of THIS estimate run one after the other
        const locked = await estimatesRepository.lockEstimateForApproval(tx, organizationId, estimateId)
        if (!locked) throw new HttpError(404, 'Estimate not found')

        const existing = await estimatesRepository.selectInvoiceIdForEstimate(tx, estimateId)
        if (existing) {
          return { created: false }
        }
        if (locked.status === 'rejected') {
          throw new HttpError(400, 'A rejected estimate must be set back to Draft or Pending before it can be approved')
        }

        // Never actually null: the row lock above already confirmed this id exists in this organization.
        const estimate = (await loadEstimate(organizationId, estimateId, tx))!
        if (!estimate.client_id) throw new HttpError(400, 'Choose a customer before approving')
        if (estimate.items.length === 0) throw new HttpError(400, 'Add at least one item before approving')

        // Two DIFFERENT estimates of the same company can be approved at the same moment, so the invoice
        // number - unlike the row lock above - needs its own per-company lock across all estimates.
        await lockForNumberingTx(tx, organizationId, 'invoice_number')
        const number = await nextInvoiceNumber(organizationId, tx)

        const invoice = await estimatesRepository.insertInvoiceFromEstimate(tx, organizationId, estimateId, number, estimate, INVOICE_PAYMENT_TERM_DAYS)

        // The invoice keeps its own copy of every line, so later changes never rewrite it
        await estimatesRepository.copyEstimateItemsToInvoice(tx, invoice.id, estimateId)

        let projectId: string
        if (estimate.project_id) {
          // Existing project (e.g. Pending): confirm it with the approved amount. Its time entries and labor cost are untouched.
          const linked = await estimatesRepository.lockProjectForApproval(tx, organizationId, estimate.project_id)
          if (!linked) throw new HttpError(400, 'The linked project no longer exists')
          if (linked.source_estimate_id) throw new HttpError(400, 'The linked project already belongs to another estimate')
          await estimatesRepository.confirmExistingProjectForEstimate(tx, estimate.project_id, estimate.total, estimateId, invoice.id, estimate.project_location)
          projectId = estimate.project_id
        } else {
          projectId = await estimatesRepository.insertProjectFromEstimate(tx, organizationId, estimate, estimateId, invoice.id)
        }

        await estimatesRepository.markEstimateApproved(tx, estimateId, projectId)
        return { created: true }
      }),
    5
  )
}

// A new, fully independent estimate that starts from another one's content: new id, new estimate
// number, Draft status, today's date. Copies the source's own client/pricing/items snapshot directly
// (never re-reads the Client master record), so it starts identical to what the source shows right now;
// the admin can then freely change the client, which refreshes the snapshot the normal way (see PUT above).
// Never copies: status, invoice/project links, approval time, or email history.
export async function duplicateEstimate(organizationId: string, estimateId: string) {
  return retryOnUniqueViolation(
    () =>
      prisma.$transaction(async (tx) => {
        const source = await loadEstimate(organizationId, estimateId, tx)
        if (!source) throw new HttpError(404, 'Estimate not found')

        // The number is always auto-generated here (never typed by the admin), so it needs the same
        // per-company lock as createEstimate's auto-number path.
        await lockForNumberingTx(tx, organizationId, 'estimate_number')
        const newNumber = await nextEstimateNumber(organizationId, tx)
        const today = await estimatesRepository.selectCurrentDate(tx)

        // Preserve the original validity duration (e.g. 14 days), not the original (possibly expired) dates
        let validUntil: string | null = null
        if (source.valid_until) {
          const durationDays = Math.round(
            (new Date(`${source.valid_until}T00:00:00Z`).getTime() - new Date(`${source.estimate_date}T00:00:00Z`).getTime()) / 86400000
          )
          validUntil = await estimatesRepository.selectDatePlusDays(tx, durationDays)
        }

        const newId = await estimatesRepository.insertDuplicateEstimate(tx, organizationId, newNumber, source, today, validUntil)

        for (const [index, item] of source.items.entries()) {
          await estimatesRepository.insertEstimateItem(tx, newId, index, item)
        }

        const totals = computeTotals(
          source.items.map((item: { quantity: string; unit_price: string; vat?: boolean }) => ({ quantity: Number(item.quantity), unit_price: Number(item.unit_price), vat: item.vat })),
          source.discount_type,
          Number(source.discount_value),
          source.pricing_method,
          Number(source.lump_sum_fee)
        )
        await estimatesRepository.updateEstimateTotals(tx, newId, totals)

        return newId
      }),
    5
  )
}

// Permanently removes an estimate. Blocked (not cascaded) when an invoice or project already exists for
// it - those are important business records and must be removed deliberately (delete the project instead;
// that already removes its invoice and source estimate together, see DELETE /api/projects/:projectId).
export async function deleteEstimate(organizationId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    const locked = await estimatesRepository.lockEstimateForDelete(tx, organizationId, id)
    if (!locked) throw new HttpError(404, 'Estimate not found')

    const invoice = await estimatesRepository.selectInvoiceNumberForEstimate(tx, id)
    if (invoice) {
      throw new HttpError(
        409,
        `This estimate was already converted to Invoice ${invoice.invoice_number} and cannot be deleted directly. Delete that invoice's project instead if you need to remove it entirely.`
      )
    }
    const project = await estimatesRepository.selectProjectNameForEstimate(tx, id)
    if (project) {
      throw new HttpError(
        409,
        `This estimate created the project "${project.name}" and cannot be deleted directly. Delete that project instead if you need to remove it entirely.`
      )
    }

    // estimate_items and estimate_emails are removed automatically (ON DELETE CASCADE)
    await estimatesRepository.deleteEstimateById(tx, id)
  })
}
