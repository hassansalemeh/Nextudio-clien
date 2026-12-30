import { Prisma } from '../../generated/prisma/client'
import { lockForNumberingTx, prisma } from '../../db'
import { HttpError } from '../../shared'
import { nextEstimateNumber, VAT_RATE_PERCENT } from '../estimates/estimates.service'
import { nextClientFundsInvoiceNumber } from '../invoices/invoices.service'
import { formatNumberPattern, nextPatternNumber } from '../invoices/numberPatterns'
import { dateInput, dateOnly, LIVE_ENTRY } from './books.shared'
import { cancelFeeInvoice, loadCompanyDetails, makeFeeInvoice } from './fees.service'
import { selectFeeInvoicePaid } from './papers.repository'
import type { FeeOfficialInput, PaperInput, QuickCustomerInput } from './papers.schemas'
import { toCollect } from './reports.service'
import { selectSavedSignature } from './vouchers.repository'

// Invoices and estimates as the Books screens write them: one editor for both, the paper built from what was
// typed. They are stored in the app's own invoices and estimates tables (so payments, the dashboard and Control
// see the same documents); what those tables have no column for is kept in books_paper_details.
//
// An invoice is not a line of the books: nothing is posted for it, so the lock of a period does not apply to the
// paper itself. The money is posted when a payment is recorded (Money in), and that follows the lock.

type Tx = Prisma.TransactionClient
type Db = typeof prisma | Tx
type Kind = 'invoice' | 'estimate'

const r2 = (value: number) => Math.round(value * 100) / 100
const money = (value: Prisma.Decimal | number | null | undefined) => r2(Number(value ?? 0))
const text = (value: string | null | undefined) => value ?? ''
const orNull = (value: string) => (value.trim() === '' ? null : value)
const key = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')

type Line = { service: string; description: string; quantity: number; unit_price: number; vat: boolean }
type Discount = { name: string; amount: number; type: '$' | '%' } | null

// The totals of a paper: the discount comes off before VAT, and VAT is only on the lines that carry it
export function paperTotals(items: Line[], discount: Discount) {
  const amount = (item: Line) => r2(item.quantity * item.unit_price)
  const subtotal = r2(items.reduce((sum, item) => sum + amount(item), 0))
  const off = discount && discount.amount ? (discount.type === '%' ? r2((subtotal * discount.amount) / 100) : r2(discount.amount)) : 0
  const taxable = items.filter((item) => item.vat).reduce((sum, item) => sum + amount(item), 0)
  const vat = r2((taxable * (subtotal ? 1 - off / subtotal : 1) * VAT_RATE_PERCENT) / 100)
  return { subtotal, discount: off, vat, total: r2(subtotal - off + vat) }
}

// only the lines with something on them count; an empty quantity is one
const linesOf = (input: PaperInput): Line[] =>
  input.items.filter((item) => item.service.trim() !== '' || item.description.trim() !== '' || item.unit_price !== 0).map((item) => ({ service: item.service, description: item.description, quantity: item.quantity, unit_price: item.unit_price, vat: item.vat }))
const discountOf = (input: PaperInput): Discount => (input.discount && input.discount.amount ? { name: input.discount.name.trim() || 'Discount', amount: input.discount.amount, type: input.discount.type } : null)

// ---- the company's e-signature: saved once (Receipts screen or the editor), used on every invoice, estimate and receipt ----

export async function loadSignature(organizationId: string, db: Db = prisma): Promise<string | null> {
  const image = await selectSavedSignature(organizationId, db)
  return image ? `data:image/png;base64,${image.toString('base64')}` : null
}

// ---- reading a paper ----

const ITEMS = { orderBy: [{ position: 'asc' as const }, { id: 'asc' as const }] }

async function detailsOf(db: Db, kind: Kind, id: bigint) {
  return kind === 'invoice' ? db.books_paper_details.findUnique({ where: { invoice_id: id } }) : db.books_paper_details.findUnique({ where: { estimate_id: id } })
}

const lineOf = (item: { name: string; description: string | null; quantity: Prisma.Decimal; unit_price: Prisma.Decimal; vat: boolean }): Line => ({ service: item.name, description: text(item.description), quantity: Number(item.quantity), unit_price: Number(item.unit_price), vat: item.vat })

export async function loadInvoicePaper(organizationId: string, id: string, db: Db = prisma) {
  const org = BigInt(organizationId)
  const row = await db.invoices.findFirst({
    where: { organization_id: org, id: BigInt(id) },
    include: { invoice_items: ITEMS, payments: { where: { cancelled_at: null }, select: { amount: true } }, clients_invoices_client_idToclients: { select: { name: true, phone: true } }, projects_invoices_project_idToprojects: { select: { name: true } } },
  })
  if (!row) throw new HttpError(404, 'Invoice not found')
  const details = await detailsOf(db, 'invoice', row.id)
  const company = await loadCompanyDetails(organizationId)
  const items = row.invoice_items.map(lineOf)
  const total = money(row.total)
  const written = money(row.written_off)
  // the invoice of a fee invoice is paid by the "Move earned fees" transfers that name it
  const feePaid = details?.fee_invoice_id ? ((await selectFeeInvoicePaid(organizationId, db)).get(row.id.toString()) ?? 0) / 100 : 0
  const paid = Math.min(r2(money(row.paid_before) + feePaid + row.payments.reduce((sum, payment) => sum + Number(payment.amount), 0)), total)
  const discount: Discount = Number(row.discount_value) > 0 ? { name: details?.discount_name || 'Discount', amount: Number(row.discount_value), type: row.discount_type === 'percent' ? '%' : '$' } : null
  // an imported invoice keeps its notes as the terms at the bottom of the paper, as the imported books print them
  const imported = details?.imported === true
  return {
    id: row.id.toString(),
    kind: 'invoice' as const,
    number: row.invoice_number,
    summary: text(row.summary) || (details ? '' : text(row.title === 'Invoice' ? '' : row.title)),
    client: text(row.client_name) || row.clients_invoices_client_idToclients.name,
    email: text(row.client_email),
    phone: text(row.clients_invoices_client_idToclients.phone),
    po: text(details?.po_number),
    // an imported invoice without a date keeps what its source wrote (a year, or nothing)
    date: details?.date_guessed ? text(details.date_label) : dateOnly(row.invoice_date),
    due: row.due_date ? dateOnly(row.due_date) : '',
    project_id: row.project_id === null ? null : row.project_id.toString(),
    project_name: row.projects_invoices_project_idToprojects?.name ?? null,
    items,
    discount,
    subtotal: money(row.subtotal),
    discount_amount: money(row.discount),
    vat: money(row.vat),
    total,
    paid,
    written_off: written,
    open: Math.max(0, r2(total - paid - written)),
    memo: details ? text(details.memo) : text(row.contract_terms),
    footer: details?.footer ?? text(company.footer),
    intro: text(row.introduction),
    pterms: text(row.payment_terms),
    tline: text(row.timeline),
    notes: imported ? '' : text(row.notes),
    excl: text(row.exclusions),
    accept: details?.accept ?? false,
    crep: text(details?.client_representative_name ?? row.client_representative_name),
    ctitle: text(details?.client_representative_title ?? row.client_representative_title),
    nrep: text(details?.nextudio_representative_name ?? row.nextudio_representative_name),
    ntitle: text(details?.nextudio_representative_title ?? row.nextudio_representative_title),
    signature: details?.signature_image ?? null,
    status: null as string | null,
    invoice_number: null as string | null,
  }
}

export async function loadEstimatePaper(organizationId: string, id: string, db: Db = prisma) {
  const org = BigInt(organizationId)
  const row = await db.estimates.findFirst({
    where: { organization_id: org, id: BigInt(id) },
    include: { estimate_items: ITEMS, clients_estimates_client_idToclients: { select: { name: true, phone: true } }, projects_estimates_project_idToprojects: { select: { name: true } }, invoices: { select: { invoice_number: true } } },
  })
  if (!row) throw new HttpError(404, 'Estimate not found')
  const details = await detailsOf(db, 'estimate', row.id)
  const company = await loadCompanyDetails(organizationId)
  const items = row.estimate_items.map(lineOf)
  const total = money(row.total)
  const discount: Discount = Number(row.discount_value) > 0 ? { name: details?.discount_name || 'Discount', amount: Number(row.discount_value), type: row.discount_type === 'percent' ? '%' : '$' } : null
  return {
    id: row.id.toString(),
    kind: 'estimate' as const,
    number: row.estimate_number,
    summary: text(row.summary),
    client: text(row.client_name) || text(row.clients_estimates_client_idToclients?.name),
    email: text(row.client_email),
    phone: text(row.client_phone) || text(row.clients_estimates_client_idToclients?.phone),
    po: text(details?.po_number),
    date: dateOnly(row.estimate_date),
    due: row.valid_until ? dateOnly(row.valid_until) : '',
    project_id: row.project_id === null ? null : row.project_id.toString(),
    project_name: row.projects_estimates_project_idToprojects?.name ?? null,
    items,
    discount,
    subtotal: money(row.subtotal),
    discount_amount: money(row.discount),
    vat: money(row.vat),
    total,
    paid: 0,
    written_off: 0,
    open: total,
    memo: details ? text(details.memo) : '',
    footer: details?.footer ?? text(company.footer),
    intro: text(row.introduction),
    pterms: text(row.payment_terms),
    tline: text(row.timeline),
    notes: text(row.notes),
    excl: text(row.exclusions),
    accept: details?.accept ?? false,
    crep: text(details?.client_representative_name),
    ctitle: text(details?.client_representative_title),
    nrep: text(details?.nextudio_representative_name),
    ntitle: text(details?.nextudio_representative_title),
    signature: details?.signature_image ?? null,
    status: row.status as string | null,
    invoice_number: row.invoices?.invoice_number ?? details?.became_invoice ?? null,
  }
}

// ---- the lists ----

// Every invoice in the order it came into the books, with what the screen shows beside the amounts
export async function listInvoices(organizationId: string) {
  const org = BigInt(organizationId)
  const [collect, details, clients, next] = await Promise.all([
    toCollect(organizationId),
    prisma.books_paper_details.findMany({ where: { organization_id: org, invoice_id: { not: null } } }),
    prisma.invoices.findMany({ where: { organization_id: org }, select: { id: true, client_name: true, clients_invoices_client_idToclients: { select: { phone: true } } } }),
    nextClientFundsInvoiceNumber(organizationId),
  ])
  const detailOf = new Map(details.map((row) => [row.invoice_id!.toString(), row]))
  const clientOf = new Map(clients.map((row) => [row.id.toString(), row]))
  const invoices = [...collect.invoices]
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((invoice) => {
      const detail = detailOf.get(invoice.id)
      return {
        ...invoice,
        // the old number of an imported invoice, when it is not the invoice's own number
        wave_ref: detail?.wave_ref ?? null,
        client_label: detail?.client_label ?? invoice.client_name,
        note: detail?.list_note ?? (invoice.kind === 'retention' ? 'Retention' : null),
        date_label: detail?.date_label ?? invoice.invoice_date,
        phone: clientOf.get(invoice.id)?.clients_invoices_client_idToclients.phone ?? null,
        is_fee: detail?.fee_invoice_id != null,
        // an invoice of the imported books, or one that was paid on, is never deleted
        can_delete: detail?.imported !== true && Number(invoice.paid) === 0,
      }
    })
  return { ...collect, invoices, next_number: next }
}

export async function listEstimates(organizationId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.estimates.findMany({
    where: { organization_id: org },
    orderBy: [{ estimate_date: 'desc' }, { id: 'desc' }],
    select: { id: true, estimate_number: true, estimate_date: true, total: true, status: true, client_name: true, client_phone: true, clients_estimates_client_idToclients: { select: { name: true, phone: true } }, projects_estimates_project_idToprojects: { select: { name: true } }, invoices: { select: { invoice_number: true } } },
  })
  // an estimate still names the invoice it became after that invoice was deleted
  const became = new Map((await prisma.books_paper_details.findMany({ where: { organization_id: org, estimate_id: { not: null }, became_invoice: { not: null } }, select: { estimate_id: true, became_invoice: true } })).map((row) => [row.estimate_id!.toString(), row.became_invoice]))
  return {
    next_number: await nextEstimateNumber(organizationId),
    estimates: rows.map((row) => ({
      id: row.id.toString(),
      number: row.estimate_number,
      date: dateOnly(row.estimate_date),
      total: money(row.total).toFixed(2),
      status: row.status,
      project_name: row.projects_estimates_project_idToprojects?.name ?? null,
      client: text(row.client_name) || text(row.clients_estimates_client_idToclients?.name),
      phone: text(row.client_phone) || text(row.clients_estimates_client_idToclients?.phone),
      invoice_number: row.invoices?.invoice_number ?? became.get(row.id.toString()) ?? null,
    })),
  }
}

// What a new paper starts with: its number, the company's bank details as terms, its footer, the last
// representative typed, and the saved e-signature
export async function paperDefaults(organizationId: string, kind: Kind) {
  const org = BigInt(organizationId)
  const [company, signature, last, partner] = await Promise.all([
    loadCompanyDetails(organizationId),
    loadSignature(organizationId),
    prisma.books_paper_details.findFirst({ where: { organization_id: org, OR: [{ nextudio_representative_name: { not: null } }, { nextudio_representative_title: { not: null } }] }, orderBy: { id: 'desc' }, select: { nextudio_representative_name: true, nextudio_representative_title: true } }),
    // the example in the "Nextudio representative" box is a partner of the books, never a name written in the code
    prisma.books_partners.findFirst({ where: { organization_id: org, is_active: true }, orderBy: [{ position: 'desc' }, { id: 'desc' }], select: { name: true } }),
  ])
  return {
    number: kind === 'invoice' ? await nextClientFundsInvoiceNumber(organizationId) : await nextEstimateNumber(organizationId),
    memo: text(company.bank_details),
    footer: text(company.footer),
    nrep: text(last?.nextudio_representative_name),
    ntitle: text(last?.nextudio_representative_title),
    signer: text(partner?.name),
    signature,
    vat_rate: VAT_RATE_PERCENT,
    vat_number: text(company.vat_number),
  }
}

// ---- writing a paper ----

// One number is one paper: an invoice, an estimate or a fee invoice
async function assertNumberFree(tx: Tx, organizationId: string, number: string, own: { kind: Kind; id: bigint } | null) {
  const org = BigInt(organizationId)
  const [invoice, estimate, fee] = await Promise.all([
    tx.invoices.findFirst({ where: { organization_id: org, invoice_number: { equals: number, mode: 'insensitive' }, ...(own?.kind === 'invoice' ? { id: { not: own.id } } : {}) }, select: { id: true } }),
    tx.estimates.findFirst({ where: { organization_id: org, estimate_number: { equals: number, mode: 'insensitive' }, ...(own?.kind === 'estimate' ? { id: { not: own.id } } : {}) }, select: { id: true } }),
    tx.books_fee_invoices.findFirst({ where: { organization_id: org, invoice_number: { equals: number, mode: 'insensitive' }, cancelled_at: null }, select: { id: true } }),
  ])
  // a fee invoice made official has its own invoice under the same number
  const feeIsOwn = fee && own?.kind === 'invoice' ? (await tx.books_paper_details.findUnique({ where: { invoice_id: own.id }, select: { fee_invoice_id: true } }))?.fee_invoice_id === fee.id : false
  if (invoice || estimate || (fee && !feeIsOwn)) throw new HttpError(400, `${number} is already used.`)
}

// The customer a paper is billed to: the one of that name, or a new one
async function clientFor(tx: Tx, organizationId: string, name: string, email: string) {
  const org = BigInt(organizationId)
  const wanted = key(name)
  if (wanted === '') return null
  const found = (await tx.clients.findMany({ where: { organization_id: org }, select: { id: true, name: true } })).find((row) => key(row.name) === wanted)
  if (found) return found.id
  return (await tx.clients.create({ data: { organization_id: org, name: name.trim(), email: orNull(email) }, select: { id: true } })).id
}

async function projectFor(tx: Tx, organizationId: string, projectId: string | null) {
  if (!projectId) return null
  const project = await tx.projects.findFirst({ where: { organization_id: BigInt(organizationId), id: BigInt(projectId) }, select: { id: true } })
  if (!project) throw new HttpError(400, 'That project does not exist')
  return project.id
}

function checked(input: PaperInput) {
  const items = linesOf(input)
  const discount = discountOf(input)
  const totals = paperTotals(items, discount)
  if (items.length === 0 || !(totals.total > 0)) throw new HttpError(400, 'Add at least one item with a price.')
  if (totals.discount > totals.subtotal) throw new HttpError(400, 'The discount is more than the items.')
  return { items, discount, totals }
}

const itemRows = (items: Line[]) => items.map((item, position) => ({ position, name: item.service, description: orNull(item.description), quantity: r2(item.quantity), unit: 'ls', unit_price: r2(item.unit_price), vat: item.vat }))

const detailData = (input: PaperInput, discount: Discount, signature: string | null) => ({
  po_number: orNull(input.po),
  discount_name: discount ? discount.name : null,
  memo: input.memo,
  footer: input.footer,
  accept: input.accept,
  client_representative_name: orNull(input.crep),
  client_representative_title: orNull(input.ctitle),
  nextudio_representative_name: orNull(input.nrep),
  nextudio_representative_title: orNull(input.ntitle),
  signature_image: signature,
})

const discountColumns = (discount: Discount, totals: ReturnType<typeof paperTotals>) => ({
  discount_type: discount?.type === '%' ? 'percent' : 'fixed',
  discount_value: discount ? discount.amount : 0,
  discount: totals.discount,
  subtotal: totals.subtotal,
  vat: totals.vat,
  total: totals.total,
})

// When the paper deleted carried the last number the pattern gave, that number is free again: the next paper
// takes it (the next number is always one more than the highest in use)
async function giveNumberBack(tx: Tx, organizationId: string, document: Kind, number: string) {
  const key = { organization_id_document: { organization_id: BigInt(organizationId), document } }
  const row = await tx.document_number_patterns.findUnique({ where: key })
  if (row && row.next_number > 1 && formatNumberPattern(row.pattern, row.next_number - 1, new Date().getFullYear()) === number) {
    await tx.document_number_patterns.update({ where: key, data: { next_number: row.next_number - 1, updated_at: new Date() } })
  }
}

// the number as typed; when it is the one the company's pattern gave, the pattern's counter moves on
async function takeNumber(tx: Tx, organizationId: string, document: Kind, number: string) {
  if ((await nextPatternNumber(organizationId, document, tx, false)) === number) await nextPatternNumber(organizationId, document, tx, true)
}

export async function createInvoice(organizationId: string, input: PaperInput, today: string) {
  const { items, discount, totals } = checked(input)
  const org = BigInt(organizationId)
  const id = await prisma.$transaction(async (tx) => {
    await lockForNumberingTx(tx, organizationId, 'invoice_number')
    await assertNumberFree(tx, organizationId, input.number, null)
    const clientId = await clientFor(tx, organizationId, input.client, input.email)
    if (clientId === null) throw new HttpError(400, 'Pick or type the customer the invoice is for (Bill to).')
    const projectId = await projectFor(tx, organizationId, input.project_id)
    await takeNumber(tx, organizationId, 'invoice', input.number)
    const signature = input.sign ? await loadSignature(organizationId, tx) : null
    const invoice = await tx.invoices.create({
      data: {
        organization_id: org,
        invoice_number: input.number,
        client_id: clientId,
        project_id: projectId,
        invoice_type: 'professional_services',
        title: 'Invoice',
        summary: orNull(input.summary),
        invoice_date: dateInput(input.date || today),
        due_date: input.due ? dateInput(input.due) : null,
        currency: 'USD',
        client_name: input.client.trim(),
        client_email: orNull(input.email),
        introduction: orNull(input.intro),
        payment_terms: orNull(input.pterms),
        timeline: orNull(input.tline),
        notes: orNull(input.notes),
        exclusions: orNull(input.excl),
        ...discountColumns(discount, totals),
        invoice_items: { create: itemRows(items) },
      },
      select: { id: true },
    })
    await tx.books_paper_details.create({ data: { organization_id: org, invoice_id: invoice.id, client_label: input.client.trim(), ...detailData(input, discount, signature) } })
    return invoice.id.toString()
  })
  return loadInvoicePaper(organizationId, id)
}

export async function updateInvoice(organizationId: string, id: string, input: PaperInput) {
  const { items, discount, totals } = checked(input)
  const org = BigInt(organizationId)
  await prisma.$transaction(async (tx) => {
    const current = await tx.invoices.findFirst({ where: { organization_id: org, id: BigInt(id) }, select: { id: true, total: true, discount_type: true, discount_value: true, invoice_items: ITEMS } })
    if (!current) throw new HttpError(404, 'Invoice not found')
    await lockForNumberingTx(tx, organizationId, 'invoice_number')
    await assertNumberFree(tx, organizationId, input.number, { kind: 'invoice', id: current.id })
    // The total the books count moves by what the paper's own total changed. (The paper of an imported invoice
    // can add up to another figure than the books count; editing its words must not change what is to collect.)
    const before = paperTotals(current.invoice_items.map(lineOf), Number(current.discount_value) > 0 ? { name: '', amount: Number(current.discount_value), type: current.discount_type === 'percent' ? '%' : '$' } : null).total
    const total = Math.max(0, r2(money(current.total) + (totals.total - before)))
    const details = await detailsOf(tx, 'invoice', current.id)
    const projectId = await projectFor(tx, organizationId, input.project_id)
    // the customer the invoice is counted on stays; a new name on the paper changes who it is billed to
    const signature = input.sign ? (details?.signature_image ?? (await loadSignature(organizationId, tx))) : null
    await tx.invoice_items.deleteMany({ where: { invoice_id: current.id } })
    await tx.invoices.update({
      where: { id: current.id },
      data: {
        invoice_number: input.number,
        project_id: projectId,
        summary: orNull(input.summary),
        ...(input.date ? { invoice_date: dateInput(input.date) } : {}),
        due_date: input.due ? dateInput(input.due) : null,
        client_name: input.client.trim() || undefined,
        client_email: orNull(input.email),
        introduction: orNull(input.intro),
        payment_terms: orNull(input.pterms),
        timeline: orNull(input.tline),
        // the notes of an imported invoice are its terms at the bottom (kept in the details below)
        ...(details?.imported ? { notes: orNull(input.memo) } : { notes: orNull(input.notes) }),
        exclusions: orNull(input.excl),
        ...discountColumns(discount, totals),
        total,
        invoice_items: { create: itemRows(items) },
      },
    })
    // a full date typed on an invoice that only had a year replaces what the list showed
    const data = { ...detailData(input, discount, signature), ...(input.date ? { date_label: null, date_guessed: false } : {}) }
    if (details) await tx.books_paper_details.update({ where: { id: details.id }, data })
    else await tx.books_paper_details.create({ data: { organization_id: org, invoice_id: current.id, ...data } })
  })
  return loadInvoicePaper(organizationId, id)
}

// An invoice made here that nothing was paid on can be deleted; an invoice of the imported books never
export async function deleteInvoice(organizationId: string, id: string, userId: string) {
  const org = BigInt(organizationId)
  const invoice = await prisma.invoices.findFirst({ where: { organization_id: org, id: BigInt(id) }, select: { id: true, invoice_number: true, estimate_id: true, paid_before: true, payments: { where: { cancelled_at: null }, select: { id: true } } } })
  if (!invoice) throw new HttpError(404, 'Invoice not found')
  const details = await detailsOf(prisma, 'invoice', invoice.id)
  if (details?.imported) throw new HttpError(400, `${invoice.invoice_number} came with the imported books: it cannot be deleted.`)
  if (Number(invoice.paid_before) > 0 || invoice.payments.length > 0) throw new HttpError(400, `${invoice.invoice_number} has money paid on it: it cannot be deleted.`)
  // the invoice of a fee invoice: the fee invoice is cancelled with it (its fees go back to the preview)
  if (details?.fee_invoice_id) {
    if (((await selectFeeInvoicePaid(organizationId)).get(invoice.id.toString()) ?? 0) > 0) throw new HttpError(400, `${invoice.invoice_number} has money paid on it: it cannot be deleted.`)
    const feeId = details.fee_invoice_id
    await cancelFeeInvoice(organizationId, feeId.toString(), userId, 'Deleted on the Invoices screen')
    // the cancelled fee invoice gives its number back, so that the next invoice can take it
    await prisma.books_fee_invoices.update({ where: { id: feeId }, data: { invoice_number: `${invoice.invoice_number} (cancelled ${feeId})` } })
  }
  try {
    await prisma.$transaction(async (tx) => {
      await tx.books_paper_details.deleteMany({ where: { invoice_id: invoice.id } })
      // the estimate it was made from keeps naming it
      if (invoice.estimate_id !== null) {
        await tx.books_paper_details.upsert({ where: { estimate_id: invoice.estimate_id }, create: { organization_id: org, estimate_id: invoice.estimate_id, became_invoice: invoice.invoice_number }, update: { became_invoice: invoice.invoice_number } })
      }
      await tx.invoices.delete({ where: { id: invoice.id } })
      await giveNumberBack(tx, organizationId, 'invoice', invoice.invoice_number)
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && (err.code === 'P2003' || err.code === 'P2014')) throw new HttpError(400, `${invoice.invoice_number} is used elsewhere (a project, a payment or an email): it cannot be deleted.`)
    throw err
  }
}

export async function createEstimate(organizationId: string, input: PaperInput, today: string) {
  const { items, discount, totals } = checked(input)
  const org = BigInt(organizationId)
  const id = await prisma.$transaction(async (tx) => {
    await lockForNumberingTx(tx, organizationId, 'estimate_number')
    await assertNumberFree(tx, organizationId, input.number, null)
    const clientId = await clientFor(tx, organizationId, input.client, input.email)
    const projectId = await projectFor(tx, organizationId, input.project_id)
    await takeNumber(tx, organizationId, 'estimate', input.number)
    const signature = input.sign ? await loadSignature(organizationId, tx) : null
    const estimate = await tx.estimates.create({
      data: {
        organization_id: org,
        estimate_number: input.number,
        title: 'Estimate',
        summary: orNull(input.summary),
        client_id: clientId,
        client_name: orNull(input.client.trim()),
        client_email: orNull(input.email),
        project_id: projectId,
        estimate_date: dateInput(input.date || today),
        valid_until: input.due ? dateInput(input.due) : null,
        status: 'draft',
        introduction: orNull(input.intro),
        payment_terms: orNull(input.pterms),
        timeline: orNull(input.tline),
        notes: orNull(input.notes),
        exclusions: orNull(input.excl),
        ...discountColumns(discount, totals),
        estimate_items: { create: itemRows(items) },
      },
      select: { id: true },
    })
    await tx.books_paper_details.create({ data: { organization_id: org, estimate_id: estimate.id, ...detailData(input, discount, signature) } })
    return estimate.id.toString()
  })
  return loadEstimatePaper(organizationId, id)
}

export async function updateEstimate(organizationId: string, id: string, input: PaperInput) {
  const { items, discount, totals } = checked(input)
  const org = BigInt(organizationId)
  await prisma.$transaction(async (tx) => {
    const current = await tx.estimates.findFirst({ where: { organization_id: org, id: BigInt(id) }, select: { id: true } })
    if (!current) throw new HttpError(404, 'Estimate not found')
    await lockForNumberingTx(tx, organizationId, 'estimate_number')
    await assertNumberFree(tx, organizationId, input.number, { kind: 'estimate', id: current.id })
    const details = await detailsOf(tx, 'estimate', current.id)
    const clientId = await clientFor(tx, organizationId, input.client, input.email)
    const projectId = await projectFor(tx, organizationId, input.project_id)
    const signature = input.sign ? (details?.signature_image ?? (await loadSignature(organizationId, tx))) : null
    await tx.estimate_items.deleteMany({ where: { estimate_id: current.id } })
    await tx.estimates.update({
      where: { id: current.id },
      data: {
        estimate_number: input.number,
        summary: orNull(input.summary),
        client_id: clientId,
        client_name: orNull(input.client.trim()),
        client_email: orNull(input.email),
        project_id: projectId,
        ...(input.date ? { estimate_date: dateInput(input.date) } : {}),
        valid_until: input.due ? dateInput(input.due) : null,
        introduction: orNull(input.intro),
        payment_terms: orNull(input.pterms),
        timeline: orNull(input.tline),
        notes: orNull(input.notes),
        exclusions: orNull(input.excl),
        ...discountColumns(discount, totals),
        updated_at: new Date(),
        estimate_items: { create: itemRows(items) },
      },
    })
    const data = detailData(input, discount, signature)
    if (details) await tx.books_paper_details.update({ where: { id: details.id }, data })
    else await tx.books_paper_details.create({ data: { organization_id: org, estimate_id: current.id, ...data } })
  })
  return loadEstimatePaper(organizationId, id)
}

export async function setEstimateStatus(organizationId: string, id: string, status: string) {
  const updated = await prisma.estimates.updateMany({ where: { organization_id: BigInt(organizationId), id: BigInt(id) }, data: { status, updated_at: new Date() } })
  if (updated.count === 0) throw new HttpError(404, 'Estimate not found')
}

// The estimate goes; an invoice made from it stays, on its own
export async function deleteEstimate(organizationId: string, id: string) {
  const org = BigInt(organizationId)
  const estimate = await prisma.estimates.findFirst({ where: { organization_id: org, id: BigInt(id) }, select: { id: true, estimate_number: true } })
  if (!estimate) throw new HttpError(404, 'Estimate not found')
  try {
    await prisma.$transaction(async (tx) => {
      await tx.invoices.updateMany({ where: { organization_id: org, estimate_id: estimate.id }, data: { estimate_id: null } })
      await tx.projects.updateMany({ where: { organization_id: org, source_estimate_id: estimate.id }, data: { source_estimate_id: null } })
      await tx.books_paper_details.deleteMany({ where: { estimate_id: estimate.id } })
      await tx.estimates.delete({ where: { id: estimate.id } })
      await giveNumberBack(tx, organizationId, 'estimate', estimate.estimate_number)
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && (err.code === 'P2003' || err.code === 'P2014')) throw new HttpError(400, `${estimate.estimate_number} is used elsewhere: it cannot be deleted.`)
    throw err
  }
}

// "Turn into invoice": a new invoice with the estimate's lines and words, dated today, under the next invoice
// number; the estimate becomes Invoiced and names its invoice.
export async function estimateToInvoice(organizationId: string, id: string, today: string) {
  const org = BigInt(organizationId)
  const result = await prisma.$transaction(async (tx) => {
    const estimate = await tx.estimates.findFirst({ where: { organization_id: org, id: BigInt(id) }, include: { estimate_items: ITEMS, invoices: { select: { invoice_number: true } } } })
    if (!estimate) throw new HttpError(404, 'Estimate not found')
    if (estimate.invoices) throw new HttpError(400, `${estimate.estimate_number} already became invoice ${estimate.invoices.invoice_number}.`)
    const before = await detailsOf(tx, 'estimate', estimate.id)
    if (before?.became_invoice) throw new HttpError(400, `${estimate.estimate_number} already became invoice ${before.became_invoice}.`)
    const clientId = estimate.client_id ?? (await clientFor(tx, organizationId, text(estimate.client_name), text(estimate.client_email)))
    if (clientId === null) throw new HttpError(400, 'Give the estimate a customer first (Edit, Bill to).')
    await lockForNumberingTx(tx, organizationId, 'invoice_number')
    const number = (await nextPatternNumber(organizationId, 'invoice', tx, true)) ?? (await nextClientFundsInvoiceNumber(organizationId, tx))
    await assertNumberFree(tx, organizationId, number, null)
    const details = await detailsOf(tx, 'estimate', estimate.id)
    const invoice = await tx.invoices.create({
      data: {
        organization_id: org,
        estimate_id: estimate.id,
        invoice_number: number,
        client_id: clientId,
        project_id: estimate.project_id,
        invoice_type: 'professional_services',
        title: 'Invoice',
        summary: estimate.summary,
        invoice_date: dateInput(today),
        due_date: null,
        currency: 'USD',
        client_name: estimate.client_name,
        client_email: estimate.client_email,
        introduction: estimate.introduction,
        payment_terms: estimate.payment_terms,
        timeline: estimate.timeline,
        notes: estimate.notes,
        exclusions: estimate.exclusions,
        discount_type: estimate.discount_type,
        discount_value: estimate.discount_value,
        discount: estimate.discount,
        subtotal: estimate.subtotal,
        vat: estimate.vat,
        total: estimate.total,
        invoice_items: { create: estimate.estimate_items.map((item, position) => ({ position, name: item.name, description: item.description, quantity: item.quantity, unit: item.unit, unit_price: item.unit_price, vat: item.vat })) },
      },
      select: { id: true },
    })
    await tx.books_paper_details.create({
      data: {
        organization_id: org,
        invoice_id: invoice.id,
        client_label: text(estimate.client_name) || null,
        po_number: details?.po_number ?? null,
        discount_name: details?.discount_name ?? null,
        memo: details?.memo ?? null,
        footer: details?.footer ?? null,
        accept: details?.accept ?? false,
        client_representative_name: details?.client_representative_name ?? null,
        client_representative_title: details?.client_representative_title ?? null,
        nextudio_representative_name: details?.nextudio_representative_name ?? null,
        nextudio_representative_title: details?.nextudio_representative_title ?? null,
        signature_image: details?.signature_image ?? null,
      },
    })
    await tx.estimates.update({ where: { id: estimate.id }, data: { status: 'approved', approved_at: new Date(), updated_at: new Date() } })
    return { invoice_id: invoice.id.toString(), invoice_number: number, estimate_number: estimate.estimate_number }
  })
  return result
}

// ---- the fee invoice of a project account, on the Invoices screen ----

// how the imported books name a fee the company took straight from a project's site money
const FEE_TAKEN_LABEL = 'fee taken from site money'

// Everything the fee invoice card adds up, for one project: every fee charged on a site cost, every discount given
// on an official fee invoice, every fee taken straight from site money (charged and paid in one step), what
// "Move earned fees" moved to the company, and the fee invoices made official so far. Only what is dated after the
// imported, closed books counts as taken or moved: before that day the fees were settled in those books.
export async function feeCard(organizationId: string, projectId: string) {
  const org = BigInt(organizationId)
  const pid = BigInt(projectId)
  const project = await prisma.projects.findFirst({ where: { organization_id: org, id: pid }, select: { id: true, name: true, nextudio_share_percent: true, clients_projects_client_idToclients: { select: { name: true } } } })
  if (!project) throw new HttpError(404, 'Project not found')
  const company = await prisma.organizations.findUniqueOrThrow({ where: { id: org }, select: { books_locked_through: true } })
  const after = company.books_locked_through ? { entry_date: { gt: company.books_locked_through } } : {}
  const live = { organization_id: org, project_id: pid, ...LIVE_ENTRY }
  const order = { orderBy: [{ entry_date: 'asc' as const }, { id: 'asc' as const }] }
  const [charges, taken, moves, feeInvoices, links, next] = await Promise.all([
    prisma.books_entries.findMany({ where: { ...live, kind: { in: ['money_out', 'fee_adjust'] }, fee_amount: { not: null } }, select: { entry_date: true, kind: true, description: true, amount: true, fee_percent: true, fee_amount: true, counterparty_name: true, supplier_id: true }, ...order }),
    prisma.books_entries.findMany({ where: { ...live, ...after, OR: [{ kind: 'fee_from_site' }, { kind: 'money_in', is_mirror: false, source_label: { contains: FEE_TAKEN_LABEL, mode: 'insensitive' } }] }, select: { entry_date: true, description: true, amount: true }, ...order }),
    prisma.books_entries.findMany({ where: { ...live, ...after, kind: 'fee_move' }, select: { entry_date: true, amount: true }, ...order }),
    prisma.books_fee_invoices.findMany({ where: { organization_id: org, project_id: pid, cancelled_at: null }, select: { id: true, invoice_number: true, issued_on: true, discount_amount: true, total: true }, orderBy: { id: 'asc' } }),
    prisma.books_paper_details.findMany({ where: { organization_id: org, fee_invoice_id: { not: null }, invoice_id: { not: null } }, select: { invoice_id: true, fee_invoice_id: true, fee_from: true, fee_to: true } }),
    nextClientFundsInvoiceNumber(organizationId),
  ])
  const suppliers = await prisma.suppliers.findMany({ where: { organization_id: org, id: { in: [...new Set(charges.map((row) => row.supplier_id).filter((id): id is bigint => id !== null))] } }, select: { id: true, name: true } })
  const supplierName = (id: bigint | null) => (id === null ? null : (suppliers.find((row) => row.id === id)?.name ?? null))
  const lines = [
    ...charges
      .filter((row) => Number(row.fee_amount) !== 0)
      .map((row) => ({
        date: dateOnly(row.entry_date),
        // a fee charged on a site cost says what it was charged on; any other fee line keeps its own words
        on_site_cost: row.kind === 'money_out',
        description: row.description,
        base_amount: money(row.amount),
        percent: Number(row.fee_percent ?? 0),
        paid_to: text(row.counterparty_name) || text(supplierName(row.supplier_id)),
        amount: money(row.fee_amount),
        taken: false,
      })),
    ...feeInvoices
      .filter((row) => Number(row.discount_amount) > 0)
      .map((row) => ({ date: dateOnly(row.issued_on), on_site_cost: false, description: `Discount on fee invoice ${row.invoice_number}`, base_amount: 0, percent: 0, paid_to: '', amount: -money(row.discount_amount), taken: false })),
    ...taken.map((row) => ({ date: dateOnly(row.entry_date), on_site_cost: false, description: row.description, base_amount: 0, percent: 0, paid_to: '', amount: money(row.amount), taken: true })),
  ].sort((a, b) => a.date.localeCompare(b.date))
  const feeOf = new Map(feeInvoices.map((row) => [row.id.toString(), row]))
  // the client as the project's own invoices name them (the imported books can write the name another way)
  const named = await prisma.invoices.findMany({ where: { organization_id: org, project_id: pid }, select: { id: true }, orderBy: { id: 'desc' } })
  const labels = await prisma.books_paper_details.findMany({ where: { organization_id: org, invoice_id: { in: named.map((row) => row.id) }, client_label: { not: null } }, select: { invoice_id: true, client_label: true } })
  const clientLabel = named.map((row) => labels.find((label) => label.invoice_id === row.id)?.client_label).find((label) => label) ?? project.clients_projects_client_idToclients.name
  // the invoice each official fee invoice has in the list of invoices: its total is what was due that day
  const own = links.filter((link) => feeOf.has(link.fee_invoice_id!.toString()))
  const totals = new Map((await prisma.invoices.findMany({ where: { organization_id: org, id: { in: own.map((link) => link.invoice_id!) } }, select: { id: true, total: true } })).map((row) => [row.id.toString(), money(row.total)]))
  return {
    project_id: projectId,
    project_name: project.name,
    client_name: clientLabel,
    percent: Number(project.nextudio_share_percent),
    // the first day after the imported, closed books: the invoice starts there (null: no such books)
    start: company.books_locked_through ? new Date(company.books_locked_through.getTime() + 86400000).toISOString().slice(0, 10) : null,
    lines,
    moves: moves.map((row) => ({ date: dateOnly(row.entry_date), amount: money(row.amount) })),
    // the official fee invoices, each with the dates it was made for
    officials: own.map((link) => {
      const fee = feeOf.get(link.fee_invoice_id!.toString())!
      return { invoice_id: link.invoice_id!.toString(), number: fee.invoice_number, from: link.fee_from ? dateOnly(link.fee_from) : null, to: link.fee_to ? dateOnly(link.fee_to) : null, amount: totals.get(link.invoice_id!.toString()) ?? money(fee.total) }
    }),
    next_number: next,
  }
}

const dayShort = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

// "Make it official": the fees due up to the day picked are frozen as a fee invoice under the next invoice number,
// less the discount, and that invoice joins the list of invoices. Nothing moves: "Pay it" moves the money.
export async function makeFeeInvoiceOfficial(organizationId: string, projectId: string, input: FeeOfficialInput, userId: string) {
  const org = BigInt(organizationId)
  const card = await feeCard(organizationId, projectId)
  if (card.officials.some((official) => official.from === input.from && official.to === input.to)) throw new HttpError(400, 'Already saved.')
  // due = the fees up to that day, less what was taken or moved to the company by then, less the discount
  const upTo = <T extends { date: string }>(rows: T[]) => rows.filter((row) => row.date <= input.to)
  const gross = r2(upTo(card.lines).reduce((sum, row) => sum + (row.taken ? 0 : row.amount), 0) - upTo(card.moves).reduce((sum, row) => sum + row.amount, 0))
  const discount = Math.min(r2(Math.max(0, input.discount)), Math.max(0, gross))
  const due = r2(gross - discount)
  if (!(due > 0.004)) throw new HttpError(400, 'Nothing is due on this fee invoice.')
  let invoiceId = ''
  const fee = await makeFeeInvoice(organizationId, projectId, { issued_on: input.to, through: input.to, discount_kind: discount > 0 ? 'amount' : 'none', discount_amount: discount > 0 ? discount : null }, userId, {
    number: async (tx) => {
      await lockForNumberingTx(tx, organizationId, 'invoice_number')
      const number = (await nextPatternNumber(organizationId, 'invoice', tx, true)) ?? (await nextClientFundsInvoiceNumber(organizationId, tx))
      await assertNumberFree(tx, organizationId, number, null)
      return number
    },
    saved: async (tx, feeInvoice) => {
      const project = await tx.projects.findFirstOrThrow({ where: { organization_id: org, id: BigInt(projectId) }, select: { id: true, name: true, client_id: true, clients_projects_client_idToclients: { select: { name: true } } } })
      const line = `Contracting fees, ${dayShort(input.from)} to ${dayShort(input.to)} (${card.percent}% on site costs)${feeInvoice.discount ? `, less discount $${feeInvoice.discount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}`
      const invoice = await tx.invoices.create({
        data: {
          organization_id: org,
          invoice_number: feeInvoice.number,
          client_id: project.client_id,
          project_id: project.id,
          invoice_type: 'professional_services',
          title: 'Invoice',
          summary: project.name,
          invoice_date: dateInput(input.to),
          currency: 'USD',
          client_name: project.clients_projects_client_idToclients.name,
          discount_type: 'fixed',
          discount_value: 0,
          discount: 0,
          subtotal: due,
          vat: 0,
          total: due,
          invoice_items: { create: [{ position: 0, name: '', description: line, quantity: 1, unit: 'ls', unit_price: due, vat: false }] },
        },
        select: { id: true },
      })
      const company = await loadCompanyDetails(organizationId)
      await tx.books_paper_details.create({ data: { organization_id: org, invoice_id: invoice.id, client_label: project.clients_projects_client_idToclients.name, memo: text(company.bank_details), footer: text(company.footer), fee_invoice_id: feeInvoice.id, fee_from: dateInput(input.from), fee_to: dateInput(input.to) } })
      invoiceId = invoice.id.toString()
    },
  })
  return { number: fee.invoice_number, invoice_id: invoiceId }
}

// ---- "+ New customer" in the editor ----

// The customer of that name, or a new one with the next customer code after the highest in use
export async function quickCustomer(organizationId: string, input: QuickCustomerInput) {
  const org = BigInt(organizationId)
  return prisma.$transaction(async (tx) => {
    const wanted = key(input.name)
    const found = (await tx.clients.findMany({ where: { organization_id: org }, select: { id: true, name: true, email: true } })).find((row) => key(row.name) === wanted)
    if (found) return { name: found.name, email: text(found.email), existed: true }
    const client = await tx.clients.create({ data: { organization_id: org, name: input.name.trim(), email: orNull(input.email.trim()), phone: orNull(input.phone.trim()) }, select: { id: true, name: true, email: true } })
    const codes = (await tx.books_customer_details.findMany({ where: { organization_id: org, code: { not: null } }, select: { code: true } })).map((row) => row.code!).filter((code) => /^\d+$/.test(code))
    if (codes.length > 0) {
      const highest = codes.reduce((max, code) => (Number(code) > Number(max) ? code : max))
      await tx.books_customer_details.create({ data: { client_id: client.id, organization_id: org, code: String(Number(highest) + 1).padStart(highest.length, '0') } })
    }
    return { name: client.name, email: text(client.email), existed: false }
  })
}
