import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import type { DocumentLanguage } from '../../shared/i18n/documentLabels'

type Db = typeof prisma | Prisma.TransactionClient

// pg returns bigint/numeric/date columns as strings (never native bigint or Decimal, which res.json()
// can't serialize); Prisma returns native BigInt/Decimal/Date instead, so every read below converts
// back to the same shape the hand-written SQL produced.
function dateOnly(value: Date): string {
  return value.toISOString().slice(0, 10)
}
function dateOnlyInput(value: string): Date {
  return new Date(`${value}T00:00:00Z`)
}
function idOrNull(value: bigint | null): string | null {
  return value === null ? null : value.toString()
}
// Prisma.Decimal#toString() drops trailing zeros (1000.00 -> "1000"), unlike Postgres's numeric-to-text
// cast or node-pg's own numeric parsing - toFixed(2) matches every Decimal column here, all Decimal(_, 2).
function decimalToString(value: Prisma.Decimal): string {
  return value.toFixed(2)
}
function decimalOrNull(value: Prisma.Decimal | null): string | null {
  return value === null ? null : decimalToString(value)
}

const ZERO = new Prisma.Decimal(0)

const INVOICE_SELECT = {
  id: true,
  invoice_number: true,
  previous_number: true,
  invoice_type: true,
  vat: true,
  is_retention: true,
  paid_before: true,
  written_off: true,
  client_id: true,
  client_name: true,
  client_phone: true,
  client_email: true,
  client_address: true,
  contact_name: true,
  customer_ref: true,
  title: true,
  summary: true,
  invoice_date: true,
  due_date: true,
  currency: true,
  notes: true,
  payment_terms: true,
  timeline: true,
  exclusions: true,
  project_location: true,
  introduction: true,
  document_language: true,
  subtotal: true,
  discount_type: true,
  discount_value: true,
  discount: true,
  total: true,
  pricing_method: true,
  lump_sum_fee: true,
  contract_terms: true,
  client_representative_name: true,
  client_representative_title: true,
  nextudio_representative_name: true,
  nextudio_representative_title: true,
  estimate_id: true,
  estimates: { select: { estimate_number: true } },
  project_id: true,
  // the forward link falls back to the estimate-approval reverse link, for old rows - see mapInvoiceRow
  projects_invoices_project_idToprojects: { select: { id: true, name: true } },
  projects_projects_source_invoice_idToinvoices: { select: { id: true, name: true } },
} satisfies Prisma.invoicesSelect

type InvoiceRow = Prisma.invoicesGetPayload<{ select: typeof INVOICE_SELECT }>

function mapInvoiceRow(row: InvoiceRow, paid: Prisma.Decimal) {
  const reverseProject = row.projects_projects_source_invoice_idToinvoices
  const forwardProject = row.projects_invoices_project_idToprojects
  return {
    id: row.id.toString(),
    invoice_number: row.invoice_number,
    // the number it had before it was renumbered (found by it, never printed)
    previous_number: row.previous_number,
    // Enforced by Zod at the write path, not a DB enum - same "any"-level trust the hand-written SQL's
    // untyped pg row gave this field before.
    invoice_type: row.invoice_type as 'client_funds' | 'professional_services',
    client_id: row.client_id.toString(),
    client_name: row.client_name,
    client_phone: row.client_phone,
    client_email: row.client_email,
    client_address: row.client_address,
    contact_name: row.contact_name,
    customer_ref: row.customer_ref,
    title: row.title,
    summary: row.summary,
    invoice_date: dateOnly(row.invoice_date),
    due_date: row.due_date === null ? null : dateOnly(row.due_date),
    currency: row.currency,
    notes: row.notes,
    payment_terms: row.payment_terms,
    timeline: row.timeline,
    exclusions: row.exclusions,
    project_location: row.project_location,
    introduction: row.introduction,
    document_language: row.document_language as DocumentLanguage,
    subtotal: decimalToString(row.subtotal),
    discount_type: row.discount_type,
    discount_value: decimalToString(row.discount_value),
    discount: decimalToString(row.discount),
    vat: decimalToString(row.vat),
    total: decimalToString(row.total),
    // normal, retention, or a site-works contract (client money for site works, kept apart from fees)
    kind: (row.is_retention ? 'retention' : row.invoice_type === 'client_funds' ? 'site_works' : 'normal') as 'normal' | 'retention' | 'site_works',
    // paid before the app (in the previous invoicing tool), and what was written off
    paid_before: decimalToString(row.paid_before),
    written_off: decimalToString(row.written_off),
    pricing_method: row.pricing_method as 'itemized' | 'lump_sum',
    lump_sum_fee: decimalToString(row.lump_sum_fee),
    contract_terms: row.contract_terms,
    client_representative_name: row.client_representative_name,
    client_representative_title: row.client_representative_title,
    nextudio_representative_name: row.nextudio_representative_name,
    nextudio_representative_title: row.nextudio_representative_title,
    estimate_id: idOrNull(row.estimate_id),
    estimate_number: row.estimates?.estimate_number ?? null,
    project_id: idOrNull(row.project_id) ?? idOrNull(reverseProject?.id ?? null),
    project_name: forwardProject?.name ?? reverseProject?.name ?? null,
    paid: decimalToString(paid),
  }
}

export async function selectInvoices(organizationId: string) {
  const rows = await prisma.invoices.findMany({
    where: { organization_id: BigInt(organizationId) },
    select: INVOICE_SELECT,
    orderBy: [{ invoice_date: 'desc' }, { id: 'desc' }],
  })
  const paidByInvoice = await prisma.payments.groupBy({
    by: ['invoice_id'],
    where: { invoice_id: { in: rows.map((row) => row.id) }, cancelled_at: null },
    _sum: { amount: true },
  })
  const paidMap = new Map(paidByInvoice.map((row) => [row.invoice_id!.toString(), row._sum.amount ?? ZERO]))
  return rows.map((row) => mapInvoiceRow(row, paidMap.get(row.id.toString()) ?? ZERO))
}

export async function selectInvoiceById(organizationId: string, invoiceId: string | number, db: Db = prisma) {
  const row = await db.invoices.findFirst({ where: { id: BigInt(invoiceId), organization_id: BigInt(organizationId) }, select: INVOICE_SELECT })
  if (!row) return null
  const paidResult = await db.payments.aggregate({ where: { invoice_id: row.id, cancelled_at: null }, _sum: { amount: true } })
  return mapInvoiceRow(row, paidResult._sum.amount ?? ZERO)
}

export async function selectInvoiceItems(invoiceId: string | number) {
  const rows = await prisma.invoice_items.findMany({
    where: { invoice_id: BigInt(invoiceId) },
    select: { id: true, position: true, name: true, description: true, quantity: true, unit: true, unit_price: true, amount: true, is_free: true, vat: true },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
  })
  return rows.map((row) => ({
    id: row.id.toString(),
    position: row.position,
    name: row.name,
    description: row.description,
    quantity: decimalToString(row.quantity),
    unit: row.unit,
    unit_price: decimalToString(row.unit_price),
    amount: decimalOrNull(row.amount),
    is_free: row.is_free,
    vat: row.vat,
  }))
}

export async function selectInvoicePayments(invoiceId: string | number) {
  const rows = await prisma.payments.findMany({
    where: { invoice_id: BigInt(invoiceId) },
    select: { id: true, payment_date: true, amount: true, reason: true, method: true, reference: true, created_at: true, cancelled_at: true, cancel_reason: true },
    orderBy: [{ payment_date: 'asc' }, { id: 'asc' }],
  })
  return rows.map((row) => ({
    id: row.id.toString(),
    payment_date: dateOnly(row.payment_date),
    amount: decimalToString(row.amount),
    reason: row.reason,
    method: row.method,
    reference: row.reference,
    created_at: row.created_at,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
  }))
}

export async function selectProjectForClientFunds(db: Db, organizationId: string, projectId: string) {
  const row = await db.projects.findFirst({ where: { id: BigInt(projectId), organization_id: BigInt(organizationId) }, select: { id: true, client_id: true, location: true } })
  return row ? { id: row.id.toString(), client_id: row.client_id.toString(), location: row.location } : null
}

// Per-company numbering: the highest trailing number already used by this company's Client Funds
// invoices, plus one. Mirrors estimates.service's nextEstimateNumber() - no shared DB sequence, so two
// companies' numbering never interferes with each other.
export async function selectClientFundsInvoiceNumbers(organizationId: string, db: Db = prisma) {
  return db.invoices.findMany({ where: { organization_id: BigInt(organizationId), invoice_type: 'client_funds' }, select: { invoice_number: true } })
}

export async function selectClientFundsInvoiceNumberTaken(organizationId: string, number: string, db: Db = prisma) {
  const count = await db.invoices.count({ where: { organization_id: BigInt(organizationId), invoice_type: 'client_funds', invoice_number: number } })
  return count > 0
}

export async function deleteInvoiceItems(tx: Prisma.TransactionClient, invoiceId: string | number) {
  await tx.invoice_items.deleteMany({ where: { invoice_id: BigInt(invoiceId) } })
}

export async function insertInvoiceItem(
  tx: Prisma.TransactionClient,
  invoiceId: string | number,
  position: number,
  item: { name: string; description: string | null; quantity: number; unit: string; unit_price: number; is_free?: boolean; vat?: boolean }
) {
  await tx.invoice_items.create({
    data: {
      invoice_id: BigInt(invoiceId),
      position,
      name: item.name,
      description: item.description,
      quantity: item.quantity,
      unit: item.unit,
      unit_price: item.unit_price,
      is_free: item.is_free ?? false,
      vat: item.vat ?? false,
    },
  })
}

// No organization_id filter here (same as the original SQL) - always called right after an insert this
// same transaction just made, or after the caller already locked/verified the invoice's ownership.
export async function updateInvoiceTotals(tx: Prisma.TransactionClient, invoiceId: string | number, totals: { subtotal: number; discount: number; vat?: number; total: number }) {
  await tx.invoices.update({ where: { id: BigInt(invoiceId) }, data: { subtotal: totals.subtotal, discount: totals.discount, vat: totals.vat ?? 0, total: totals.total } })
}

type ClientSnapshot = { client_name: string | null; client_email: string | null; client_phone: string | null; client_address: string | null }
type ClientFundsHeader = {
  client_id: string
  project_id: string
  invoice_number: string
  contact_name: string | null
  customer_ref: string | null
  title: string
  summary: string | null
  invoice_date: string
  due_date: string | null
  currency: string
  notes: string | null
  discount_type: string
  discount_value: number
  payment_terms: string | null
  timeline: string | null
  exclusions: string | null
  document_language: string
  introduction: string | null
}

export async function insertClientFundsInvoice(
  tx: Prisma.TransactionClient,
  organizationId: string,
  header: ClientFundsHeader,
  projectLocation: string | null,
  snapshot: ClientSnapshot
) {
  const row = await tx.invoices.create({
    data: {
      organization_id: BigInt(organizationId),
      invoice_type: 'client_funds',
      invoice_number: header.invoice_number,
      client_id: BigInt(header.client_id),
      project_id: BigInt(header.project_id),
      contact_name: header.contact_name,
      customer_ref: header.customer_ref,
      title: header.title,
      summary: header.summary,
      invoice_date: dateOnlyInput(header.invoice_date),
      due_date: header.due_date === null ? null : dateOnlyInput(header.due_date),
      currency: header.currency,
      notes: header.notes,
      discount_type: header.discount_type,
      discount_value: header.discount_value,
      payment_terms: header.payment_terms,
      timeline: header.timeline,
      exclusions: header.exclusions,
      project_location: projectLocation,
      introduction: header.introduction,
      document_language: header.document_language,
      client_name: snapshot.client_name,
      client_email: snapshot.client_email,
      client_phone: snapshot.client_phone,
      client_address: snapshot.client_address,
      subtotal: 0,
      discount: 0,
      total: 0,
    },
    select: { id: true },
  })
  return row.id.toString()
}

// Needs FOR UPDATE and the correlated "paid" subquery, same as INVOICE_SELECT's aggregate above but for
// one locked row - kept raw.
export async function selectInvoiceForUpdate(tx: Prisma.TransactionClient, organizationId: string, invoiceId: string) {
  const rows = await tx.$queryRaw<
    { invoice_type: string; client_id: bigint; client_name: string | null; client_email: string | null; client_phone: string | null; client_address: string | null; paid: Prisma.Decimal }[]
  >`
    SELECT invoices.invoice_type, invoices.client_id, invoices.client_name, invoices.client_email,
           invoices.client_phone, invoices.client_address,
           coalesce((SELECT sum(amount) FROM payments WHERE payments.invoice_id = invoices.id AND payments.cancelled_at IS NULL), 0) AS paid
    FROM invoices WHERE invoices.id = ${BigInt(invoiceId)} AND invoices.organization_id = ${BigInt(organizationId)} FOR UPDATE`
  const row = rows[0]
  if (!row) return null
  return {
    invoice_type: row.invoice_type,
    client_id: row.client_id.toString(),
    client_name: row.client_name,
    client_email: row.client_email,
    client_phone: row.client_phone,
    client_address: row.client_address,
    paid: decimalToString(row.paid),
  }
}

export async function updateClientFundsInvoice(
  tx: Prisma.TransactionClient,
  organizationId: string,
  id: string,
  header: ClientFundsHeader,
  projectLocation: string | null,
  snapshot: ClientSnapshot
) {
  await tx.invoices.updateMany({
    where: { id: BigInt(id), organization_id: BigInt(organizationId) },
    data: {
      invoice_number: header.invoice_number,
      client_id: BigInt(header.client_id),
      project_id: BigInt(header.project_id),
      contact_name: header.contact_name,
      customer_ref: header.customer_ref,
      title: header.title,
      summary: header.summary,
      invoice_date: dateOnlyInput(header.invoice_date),
      due_date: header.due_date === null ? null : dateOnlyInput(header.due_date),
      currency: header.currency,
      notes: header.notes,
      discount_type: header.discount_type,
      discount_value: header.discount_value,
      payment_terms: header.payment_terms,
      timeline: header.timeline,
      exclusions: header.exclusions,
      project_location: projectLocation,
      introduction: header.introduction,
      document_language: header.document_language,
      client_name: snapshot.client_name,
      client_email: snapshot.client_email,
      client_phone: snapshot.client_phone,
      client_address: snapshot.client_address,
    },
  })
}

// Needs FOR UPDATE - kept raw.
export async function selectInvoiceTypeForUpdate(tx: Prisma.TransactionClient, organizationId: string, id: string) {
  const rows = await tx.$queryRaw<{ invoice_type: string }[]>`
    SELECT invoice_type FROM invoices WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  return rows[0] ?? null
}

export async function updateInvoiceCollection(tx: Prisma.TransactionClient, organizationId: string, id: string, values: { is_retention: boolean; written_off: number }) {
  await tx.invoices.updateMany({
    where: { id: BigInt(id), organization_id: BigInt(organizationId) },
    data: { is_retention: values.is_retention, written_off: values.written_off },
  })
}

export async function updateInvoiceContract(
  tx: Prisma.TransactionClient,
  organizationId: string,
  id: string,
  contract: {
    contract_terms: string | null
    client_representative_name: string | null
    client_representative_title: string | null
    nextudio_representative_name: string | null
    nextudio_representative_title: string | null
  }
) {
  await tx.invoices.updateMany({
    where: { id: BigInt(id), organization_id: BigInt(organizationId) },
    data: {
      contract_terms: contract.contract_terms,
      client_representative_name: contract.client_representative_name,
      client_representative_title: contract.client_representative_title,
      nextudio_representative_name: contract.nextudio_representative_name,
      nextudio_representative_title: contract.nextudio_representative_title,
    },
  })
}
