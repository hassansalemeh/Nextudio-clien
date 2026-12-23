import type { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client'
import { clientFundsInvoiceNumber } from '../../config'
import { lockForNumberingTx, prisma, retryOnUniqueViolation } from '../../db'
import { HttpError, roundMoney } from '../../shared'
import { loadClientSnapshotTx } from '../clients/clients.service'
import type { ClientSnapshot } from '../clients/clients.service'
import { computeTotals } from '../estimates/estimates.service'
import type { ItemInput } from '../estimates/estimates.service'
import type { clientFundsHeaderShape, updateInvoiceCollectionBody, updateInvoiceContractBody } from './invoices.schemas'
import * as invoicesRepository from './invoices.repository'
import { nextPatternNumber } from './numberPatterns'

export function invoiceStatus(total: number, paid: number): 'unpaid' | 'partially_paid' | 'paid' {
  if (paid <= 0) return 'unpaid'
  return paid >= total ? 'paid' : 'partially_paid'
}

// Amount paid, amount due and status are always derived from the payment records, plus what was paid before the
// app and what was written off (both 0 for every invoice made here): open = total - paid - written off.
function withBalance<T extends { total: string; paid: string; paid_before?: string; written_off?: string }>(row: T) {
  const total = Number(row.total)
  const paid = roundMoney(Number(row.paid) + Number(row.paid_before ?? 0))
  const writtenOff = Number(row.written_off ?? 0)
  return { ...row, paid, amount_due: roundMoney(total - paid - writtenOff), status: invoiceStatus(roundMoney(total - writtenOff), paid) }
}

export async function listInvoices(organizationId: string) {
  const rows = await invoicesRepository.selectInvoices(organizationId)
  return rows.map(withBalance)
}

export async function loadInvoice(organizationId: string, invoiceId: string | number) {
  const header = await invoicesRepository.selectInvoiceById(organizationId, invoiceId)
  if (!header) return null
  const items = await invoicesRepository.selectInvoiceItems(invoiceId)
  const payments = await invoicesRepository.selectInvoicePayments(invoiceId)
  return { ...withBalance(header), items, payments }
}

// ---- Client Funds invoices: created directly (no estimate behind them), unlike professional invoices ----

type ClientFundsHeader = Omit<z.infer<typeof clientFundsHeaderShape>, 'invoice_number'> & { invoice_number: string }

// The project must exist and belong to the chosen client (and to this company); its own location is used when none was typed in
async function loadClientFundsProject(db: typeof prisma | Prisma.TransactionClient, organizationId: string, clientId: string, projectId: string) {
  const row = await invoicesRepository.selectProjectForClientFunds(db, organizationId, projectId)
  if (!row) throw new HttpError(400, 'Project does not exist')
  if (String(row.client_id) !== String(clientId)) {
    throw new HttpError(400, "That project does not belong to the selected client")
  }
  return row
}

// Per-company numbering: the highest trailing number already used by this company, plus one. Mirrors
// estimates.service's nextEstimateNumber() - there is no shared, cross-company DB sequence to race on.
export async function nextClientFundsInvoiceNumber(organizationId: string, db: typeof prisma | Prisma.TransactionClient = prisma): Promise<string> {
  // the company's own pattern, when it has one: one series for every kind of invoice
  const patterned = await nextPatternNumber(organizationId, 'invoice', db, db !== prisma)
  if (patterned) return patterned
  const rows = await invoicesRepository.selectClientFundsInvoiceNumbers(organizationId, db)
  let highest = 0
  for (const row of rows) {
    const match = /(\d+)\s*$/.exec(row.invoice_number)
    if (match) highest = Math.max(highest, Number(match[1]))
  }
  let candidate = highest + 1
  for (;;) {
    const number = clientFundsInvoiceNumber(candidate)
    const taken = await invoicesRepository.selectClientFundsInvoiceNumberTaken(organizationId, number, db)
    if (!taken) return number
    candidate++
  }
}

async function saveClientFundsItemsAndTotals(tx: Prisma.TransactionClient, invoiceId: string | number, items: ItemInput[], discountType: string, discountValue: number) {
  const totals = computeTotals(items, discountType, discountValue)
  await invoicesRepository.deleteInvoiceItems(tx, invoiceId)
  for (const [index, item] of items.entries()) {
    await invoicesRepository.insertInvoiceItem(tx, invoiceId, index, item)
  }
  await invoicesRepository.updateInvoiceTotals(tx, invoiceId, totals)
}

async function requireClientFundsInvoice(tx: Prisma.TransactionClient, organizationId: string, invoiceId: string) {
  const current = await invoicesRepository.selectInvoiceForUpdate(tx, organizationId, invoiceId)
  if (!current) throw new HttpError(404, 'Invoice not found')
  if (current.invoice_type !== 'client_funds') {
    throw new HttpError(400, 'Only a Client Funds invoice can be edited directly')
  }
  if (Number(current.paid) > 0) {
    throw new HttpError(400, 'This invoice already has a payment recorded and can no longer be edited')
  }
  return current as { client_id: string } & ClientSnapshot
}

// Creates a Client Funds invoice directly. Professional invoices are only ever created by approving an
// estimate (see the estimates module) - this refuses that type on purpose (see createClientFundsInvoiceBody).
export async function createClientFundsInvoice(organizationId: string, body: z.infer<typeof clientFundsHeaderShape>) {
  // true when the caller didn't type their own invoice_number (the create form pre-fills a suggestion
  // from nextClientFundsInvoiceNumber() and the admin usually just accepts it).
  const autoNumber = body.invoice_number === null
  const header: ClientFundsHeader = {
    ...body,
    // Only a placeholder for the insert below - the real number is computed again under a lock, right
    // before the insert: a number computed here, before the transaction even starts, could be taken by a
    // concurrent create before we get there.
    invoice_number: autoNumber ? await nextClientFundsInvoiceNumber(organizationId) : (body.invoice_number as string),
  }
  const items: ItemInput[] = body.items
  computeTotals(items, header.discount_type, header.discount_value)

  return retryOnUniqueViolation(
    () =>
      prisma.$transaction(async (tx) => {
        const project = await loadClientFundsProject(tx, organizationId, header.client_id, header.project_id)
        const projectLocation = header.project_location ?? project.location
        // Created directly (not from an estimate), so it takes a fresh snapshot of the client right now
        const snapshot = await loadClientSnapshotTx(tx, organizationId, header.client_id)
        let finalHeader = header
        if (autoNumber) {
          await lockForNumberingTx(tx, organizationId, 'client_funds_invoice_number')
          // the pattern's counter is shared with the invoices made from estimates
          await lockForNumberingTx(tx, organizationId, 'invoice_number')
          finalHeader = { ...header, invoice_number: await nextClientFundsInvoiceNumber(organizationId, tx) }
        }
        const id = await invoicesRepository.insertClientFundsInvoice(tx, organizationId, finalHeader, projectLocation, snapshot)
        await saveClientFundsItemsAndTotals(tx, id, items, finalHeader.discount_type, finalHeader.discount_value)
        return id
      }),
    autoNumber ? 5 : 1
  )
}

export async function updateClientFundsInvoiceById(organizationId: string, id: string, body: ClientFundsHeader & { items: ItemInput[] }) {
  const { items, ...header } = body
  computeTotals(items, header.discount_type, header.discount_value)

  await prisma.$transaction(async (tx) => {
    const current = await requireClientFundsInvoice(tx, organizationId, id)
    const project = await loadClientFundsProject(tx, organizationId, header.client_id, header.project_id)
    const projectLocation = header.project_location ?? project.location
    // Only a genuine change of client refreshes the snapshot; re-saving the same client keeps it frozen
    const clientChanged = String(current.client_id ?? '') !== String(header.client_id ?? '')
    const snapshot: ClientSnapshot = clientChanged ? await loadClientSnapshotTx(tx, organizationId, header.client_id) : current

    await invoicesRepository.updateClientFundsInvoice(tx, organizationId, id, header, projectLocation, snapshot)
    await saveClientFundsItemsAndTotals(tx, id, items, header.discount_type, header.discount_value)
  })
}

// Narrow, Professional-Services-only operation: only the contract/signatures fields can change here.
// Every financial field, the items, and the dates stay exactly as they were frozen at approval.
// Mark an invoice as a retention, or write off what will never be collected. Nothing else changes: the lines,
// the total and the payments stay as they are, and open = total - paid - written off.
export async function updateInvoiceCollectionById(organizationId: string, id: string, body: z.infer<typeof updateInvoiceCollectionBody>) {
  await prisma.$transaction(async (tx) => {
    const current = await invoicesRepository.selectInvoiceTypeForUpdate(tx, organizationId, id)
    if (!current) throw new HttpError(404, 'Invoice not found')
    if (body.is_retention && current.invoice_type === 'client_funds') {
      throw new HttpError(400, 'A site-works invoice cannot be a retention')
    }
    const invoice = await loadInvoice(organizationId, id)
    if (!invoice) throw new HttpError(404, 'Invoice not found')
    if (roundMoney(body.written_off) > roundMoney(Number(invoice.total) - invoice.paid)) {
      throw new HttpError(400, 'The written-off amount cannot be more than what is still to collect')
    }
    await invoicesRepository.updateInvoiceCollection(tx, organizationId, id, { is_retention: body.is_retention, written_off: roundMoney(body.written_off) })
  })
}

export async function updateInvoiceContractById(organizationId: string, id: string, body: z.infer<typeof updateInvoiceContractBody>) {
  await prisma.$transaction(async (tx) => {
    const current = await invoicesRepository.selectInvoiceTypeForUpdate(tx, organizationId, id)
    if (!current) throw new HttpError(404, 'Invoice not found')
    if (current.invoice_type !== 'professional_services') {
      throw new HttpError(400, 'The Acceptance & Signatures contract only applies to a Professional Services invoice')
    }
    await invoicesRepository.updateInvoiceContract(tx, organizationId, id, body)
  })
}
