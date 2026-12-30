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

const ESTIMATE_SELECT = {
  id: true,
  estimate_number: true,
  title: true,
  summary: true,
  client_id: true,
  client_name: true,
  client_email: true,
  client_phone: true,
  client_address: true,
  contact_name: true,
  customer_ref: true,
  estimate_date: true,
  valid_until: true,
  currency: true,
  status: true,
  notes: true,
  payment_terms: true,
  timeline: true,
  exclusions: true,
  project_location: true,
  introduction: true,
  document_language: true,
  subtotal: true,
  vat: true,
  discount: true,
  discount_type: true,
  discount_value: true,
  total: true,
  pricing_method: true,
  lump_sum_fee: true,
  project_id: true,
  approved_at: true,
  invoices: { select: { id: true, invoice_number: true } },
  projects_projects_source_estimate_idToestimates: { select: { id: true } },
} satisfies Prisma.estimatesSelect

type EstimateRow = Prisma.estimatesGetPayload<{ select: typeof ESTIMATE_SELECT }>

function mapEstimateRow(row: EstimateRow) {
  return {
    id: row.id.toString(),
    estimate_number: row.estimate_number,
    title: row.title,
    summary: row.summary,
    client_id: idOrNull(row.client_id),
    client_name: row.client_name,
    client_email: row.client_email,
    client_phone: row.client_phone,
    client_address: row.client_address,
    contact_name: row.contact_name,
    customer_ref: row.customer_ref,
    estimate_date: dateOnly(row.estimate_date),
    valid_until: row.valid_until === null ? null : dateOnly(row.valid_until),
    currency: row.currency,
    status: row.status,
    notes: row.notes,
    payment_terms: row.payment_terms,
    timeline: row.timeline,
    exclusions: row.exclusions,
    project_location: row.project_location,
    introduction: row.introduction,
    document_language: row.document_language as DocumentLanguage,
    subtotal: decimalToString(row.subtotal),
    vat: decimalToString(row.vat),
    discount: decimalToString(row.discount),
    discount_type: row.discount_type,
    discount_value: decimalToString(row.discount_value),
    total: decimalToString(row.total),
    pricing_method: row.pricing_method as 'itemized' | 'lump_sum',
    lump_sum_fee: decimalToString(row.lump_sum_fee),
    project_id: idOrNull(row.project_id),
    approved_at: row.approved_at,
    invoice_id: idOrNull(row.invoices?.id ?? null),
    invoice_number: row.invoices?.invoice_number ?? null,
    created_project_id: idOrNull(row.projects_projects_source_estimate_idToestimates?.id ?? null),
  }
}

export async function selectEstimateHeaderById(organizationId: string, estimateId: string | number, db: Db = prisma) {
  const row = await db.estimates.findFirst({ where: { id: BigInt(estimateId), organization_id: BigInt(organizationId) }, select: ESTIMATE_SELECT })
  return row ? mapEstimateRow(row) : null
}

export async function selectEstimateItemsByEstimateId(estimateId: string | number, db: Db = prisma) {
  const rows = await db.estimate_items.findMany({
    where: { estimate_id: BigInt(estimateId) },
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

export async function selectOpenEstimates(organizationId: string) {
  const rows = await prisma.estimates.findMany({
    where: { organization_id: BigInt(organizationId), status: { not: 'approved' } },
    select: ESTIMATE_SELECT,
    orderBy: [{ estimate_date: 'desc' }, { id: 'desc' }],
  })
  return rows.map(mapEstimateRow)
}

// `field` is restricted to REUSE_TEXT_FIELDS by estimates.service before this is ever called, so it is
// safe to use as a raw (unescaped) identifier here - the same trust the original code placed in it when
// it interpolated it directly into the SQL text. Prisma's query builder has no dynamic-column equivalent
// of GROUP BY/ORDER BY on a column chosen at runtime, so this stays raw; every VALUE (organizationId,
// search) is still a bound parameter, never string-interpolated.
export async function selectReuseText(organizationId: string, field: string, search: string) {
  const column = Prisma.raw(field)
  const rows = await prisma.$queryRaw<{ text: string | null; use_count: number; last_used: Date }[]>(
    Prisma.sql`
      SELECT ${column} AS text, count(*)::int AS use_count, max(estimate_date) AS last_used
      FROM estimates
      WHERE organization_id = ${BigInt(organizationId)} AND ${column} IS NOT NULL AND trim(${column}) <> ''
      ${search ? Prisma.sql`AND ${column} ILIKE '%' || ${search} || '%'` : Prisma.empty}
      GROUP BY ${column}
      ORDER BY max(estimate_date) DESC
      LIMIT 30`
  )
  return rows
}

export async function selectAllEstimateNumbers(organizationId: string, db: Db = prisma) {
  return db.estimates.findMany({ where: { organization_id: BigInt(organizationId) }, select: { estimate_number: true } })
}

// Case-insensitive comparison via lower() (not Prisma's `mode: 'insensitive'`, which on Postgres uses
// ILIKE and would treat an estimate number containing '%' or '_' as a wildcard) - kept raw to match the
// original exact-equality semantics.
export async function selectEstimateNumberTaken(organizationId: string, number: string, db: Db = prisma) {
  const rows = await db.$queryRaw<{ exists: boolean }[]>`
    SELECT EXISTS(SELECT 1 FROM estimates WHERE organization_id = ${BigInt(organizationId)} AND lower(estimate_number) = lower(${number})) AS exists`
  return rows[0].exists
}

export async function assertProjectExists(db: Db, organizationId: string, projectId: unknown) {
  const count = await db.projects.count({ where: { id: BigInt(projectId as string), organization_id: BigInt(organizationId) } })
  return count > 0
}

export async function deleteEstimateItems(tx: Prisma.TransactionClient, estimateId: string | number) {
  await tx.estimate_items.deleteMany({ where: { estimate_id: BigInt(estimateId) } })
}

export async function insertEstimateItem(
  tx: Prisma.TransactionClient,
  estimateId: string | number,
  position: number,
  // quantity/unit_price are `number` for a freshly-validated item, or the exact decimal string
  // duplicateEstimate re-inserts unchanged from the source estimate - Prisma's Decimal input accepts
  // either without a float round-trip.
  item: { name: string; description: string | null; quantity: number | string; unit: string; unit_price: number | string; is_free?: boolean; vat?: boolean }
) {
  await tx.estimate_items.create({
    data: {
      estimate_id: BigInt(estimateId),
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
// same transaction just made, or after the caller already locked/verified the estimate's ownership.
export async function updateEstimateTotals(tx: Prisma.TransactionClient, estimateId: string | number, totals: { subtotal: number; discount: number; vat?: number; total: number }) {
  await tx.estimates.update({ where: { id: BigInt(estimateId) }, data: { subtotal: totals.subtotal, discount: totals.discount, vat: totals.vat ?? 0, total: totals.total } })
}

type EstimateHeader = {
  estimate_number: string
  title: string
  summary: string | null
  client_id: unknown
  contact_name: string | null
  customer_ref: string | null
  estimate_date: string
  valid_until: string | null
  currency: string
  status: string
  notes: string | null
  discount_type: string
  discount_value: number
  project_id: unknown
  payment_terms: string | null
  timeline: string | null
  exclusions: string | null
  project_location: string | null
  introduction: string | null
  pricing_method: string
  lump_sum_fee: number
  document_language: string
}

type ClientSnapshot = { client_name: string | null; client_email: string | null; client_phone: string | null; client_address: string | null }

function optionalBigInt(value: unknown): bigint | null {
  return value ? BigInt(value as string) : null
}

export async function insertEstimate(tx: Prisma.TransactionClient, organizationId: string, header: EstimateHeader, snapshot: ClientSnapshot) {
  const row = await tx.estimates.create({
    data: {
      organization_id: BigInt(organizationId),
      estimate_number: header.estimate_number,
      title: header.title,
      summary: header.summary,
      client_id: optionalBigInt(header.client_id),
      contact_name: header.contact_name,
      customer_ref: header.customer_ref,
      estimate_date: dateOnlyInput(header.estimate_date),
      valid_until: header.valid_until === null ? null : dateOnlyInput(header.valid_until),
      currency: header.currency,
      status: header.status,
      notes: header.notes,
      discount_type: header.discount_type,
      discount_value: header.discount_value,
      project_id: optionalBigInt(header.project_id),
      payment_terms: header.payment_terms,
      timeline: header.timeline,
      exclusions: header.exclusions,
      project_location: header.project_location,
      introduction: header.introduction,
      pricing_method: header.pricing_method,
      lump_sum_fee: header.lump_sum_fee,
      document_language: header.document_language,
      client_name: snapshot.client_name,
      client_email: snapshot.client_email,
      client_phone: snapshot.client_phone,
      client_address: snapshot.client_address,
    },
    select: { id: true },
  })
  return row.id.toString()
}

// updated_at = now() is the DATABASE server's clock - kept raw.
export async function updateEstimate(tx: Prisma.TransactionClient, organizationId: string, id: string, header: EstimateHeader, snapshot: ClientSnapshot) {
  await tx.$executeRaw`
    UPDATE estimates SET estimate_number = ${header.estimate_number}, title = ${header.title}, summary = ${header.summary},
                         client_id = ${optionalBigInt(header.client_id)}, contact_name = ${header.contact_name},
                         customer_ref = ${header.customer_ref}, estimate_date = ${dateOnlyInput(header.estimate_date)},
                         valid_until = ${header.valid_until === null ? null : dateOnlyInput(header.valid_until)},
                         currency = ${header.currency}, status = ${header.status}, notes = ${header.notes},
                         discount_type = ${header.discount_type}, discount_value = ${header.discount_value},
                         project_id = ${optionalBigInt(header.project_id)}, payment_terms = ${header.payment_terms},
                         timeline = ${header.timeline}, exclusions = ${header.exclusions}, project_location = ${header.project_location},
                         introduction = ${header.introduction}, pricing_method = ${header.pricing_method}, lump_sum_fee = ${header.lump_sum_fee},
                         document_language = ${header.document_language}, client_name = ${snapshot.client_name},
                         client_email = ${snapshot.client_email}, client_phone = ${snapshot.client_phone}, client_address = ${snapshot.client_address},
                         updated_at = now()
     WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)}`
}

// Needs FOR UPDATE - kept raw.
export async function selectCurrentEstimateForUpdate(tx: Prisma.TransactionClient, organizationId: string, id: string) {
  const rows = await tx.$queryRaw<{ status: string; client_id: bigint | null; client_name: string | null; client_email: string | null; client_phone: string | null; client_address: string | null }[]>`
    SELECT status, client_id, client_name, client_email, client_phone, client_address
    FROM estimates WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  const row = rows[0]
  return row ? { ...row, client_id: idOrNull(row.client_id) } : null
}

// ---- approve ----

// Needs FOR UPDATE - kept raw.
export async function lockEstimateForApproval(tx: Prisma.TransactionClient, organizationId: string, estimateId: string) {
  const rows = await tx.$queryRaw<{ id: bigint; status: string }[]>`
    SELECT id, status FROM estimates WHERE id = ${BigInt(estimateId)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  const row = rows[0]
  return row ? { id: row.id.toString(), status: row.status } : null
}

export async function selectInvoiceIdForEstimate(tx: Prisma.TransactionClient, estimateId: string) {
  const row = await tx.invoices.findFirst({ where: { estimate_id: BigInt(estimateId) }, select: { id: true } })
  return row ? { id: row.id.toString() } : null
}

// current_date is the DATABASE server's clock - kept raw.
export async function selectCurrentDate(tx: Prisma.TransactionClient) {
  const rows = await tx.$queryRaw<{ d: string }[]>`SELECT to_char(current_date, 'YYYY-MM-DD') AS d`
  return rows[0].d
}

// current_date is the DATABASE server's clock - kept raw.
export async function selectDatePlusDays(tx: Prisma.TransactionClient, days: number) {
  const rows = await tx.$queryRaw<{ d: string }[]>`SELECT to_char(current_date + ${days}::int, 'YYYY-MM-DD') AS d`
  return rows[0].d
}

// Per-company numbering: the highest trailing number already used by this company's PROFESSIONAL
// invoices, plus one. Filtered to invoice_type so this never mixes in Client Funds invoice numbers,
// which are a separate series (NEX-CF- vs NEX-INV-) with their own counter - see invoices.repository's
// selectClientFundsInvoiceNumbers for that series. Mirrors nextEstimateNumber() below - no shared,
// cross-company DB sequence to race on.
export async function selectInvoiceNumbers(organizationId: string, db: Db) {
  return db.invoices.findMany({ where: { organization_id: BigInt(organizationId), invoice_type: 'professional_services' }, select: { invoice_number: true } })
}

export async function selectInvoiceNumberTaken(organizationId: string, number: string, db: Db) {
  const count = await db.invoices.count({ where: { organization_id: BigInt(organizationId), invoice_type: 'professional_services', invoice_number: number } })
  return count > 0
}

export async function insertInvoiceFromEstimate(
  tx: Prisma.TransactionClient,
  organizationId: string,
  estimateId: string,
  number: string,
  estimate: Record<string, unknown>,
  paymentTermDays: number
) {
  // invoice_date/due_date are current_date/current_date + N on the DATABASE server's clock - computed via
  // the same raw helpers duplicateEstimate uses, then passed into the query builder as literal dates.
  const invoiceDate = await selectCurrentDate(tx)
  const dueDate = await selectDatePlusDays(tx, paymentTermDays)
  const row = await tx.invoices.create({
    data: {
      organization_id: BigInt(organizationId),
      estimate_id: BigInt(estimateId),
      invoice_number: number,
      client_id: BigInt(estimate.client_id as string),
      contact_name: estimate.contact_name as string | null,
      title: estimate.title as string,
      summary: estimate.summary as string | null,
      invoice_date: dateOnlyInput(invoiceDate),
      due_date: dateOnlyInput(dueDate),
      currency: estimate.currency as string,
      notes: estimate.notes as string | null,
      subtotal: estimate.subtotal as string,
      discount_type: estimate.discount_type as string,
      discount_value: estimate.discount_value as string,
      discount: estimate.discount as string,
      vat: (estimate.vat as string | undefined) ?? '0',
      total: estimate.total as string,
      payment_terms: estimate.payment_terms as string | null,
      timeline: estimate.timeline as string | null,
      exclusions: estimate.exclusions as string | null,
      project_location: estimate.project_location as string | null,
      introduction: estimate.introduction as string | null,
      // The invoice inherits the estimate's own client snapshot; it never re-reads the Client master record
      pricing_method: estimate.pricing_method as string,
      lump_sum_fee: estimate.lump_sum_fee as string,
      document_language: estimate.document_language as string,
      client_name: estimate.client_name as string | null,
      client_email: estimate.client_email as string | null,
      client_phone: estimate.client_phone as string | null,
      client_address: estimate.client_address as string | null,
    },
    select: { id: true },
  })
  return { id: row.id.toString() }
}

// The invoice keeps its own copy of every line, so later changes never rewrite it. No INSERT...SELECT in
// the query builder, so this reads the estimate's items (keeping their exact Decimal values, never round-
// tripped through a string) and bulk-inserts them - same two statements a raw INSERT...SELECT would need
// to plan, just issued from the client instead of inside one server-side statement.
export async function copyEstimateItemsToInvoice(tx: Prisma.TransactionClient, invoiceId: string, estimateId: string) {
  const items = await tx.estimate_items.findMany({
    where: { estimate_id: BigInt(estimateId) },
    select: { position: true, name: true, description: true, quantity: true, unit: true, unit_price: true, is_free: true, vat: true },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
  })
  if (items.length === 0) return
  await tx.invoice_items.createMany({
    data: items.map((item) => ({
      invoice_id: BigInt(invoiceId),
      position: item.position,
      name: item.name,
      description: item.description,
      quantity: item.quantity,
      unit: item.unit,
      unit_price: item.unit_price,
      is_free: item.is_free,
      vat: item.vat,
    })),
  })
}

// Needs FOR UPDATE - kept raw.
export async function lockProjectForApproval(tx: Prisma.TransactionClient, organizationId: string, projectId: string) {
  const rows = await tx.$queryRaw<{ id: bigint; source_estimate_id: bigint | null }[]>`
    SELECT id, source_estimate_id FROM projects WHERE id = ${BigInt(projectId)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  const row = rows[0]
  return row ? { id: row.id.toString(), source_estimate_id: idOrNull(row.source_estimate_id) } : null
}

export async function confirmExistingProjectForEstimate(tx: Prisma.TransactionClient, projectId: string, total: unknown, estimateId: string, invoiceId: string, location: unknown) {
  await tx.projects.update({
    where: { id: BigInt(projectId) },
    data: { fee_status: 'confirmed', total_fee: total as string, source_estimate_id: BigInt(estimateId), source_invoice_id: BigInt(invoiceId), location: location as string | null },
  })
}

export async function insertProjectFromEstimate(tx: Prisma.TransactionClient, organizationId: string, estimate: Record<string, unknown>, estimateId: string, invoiceId: string) {
  // start_date = current_date on the DATABASE server's clock - same raw helper duplicateEstimate uses.
  const today = await selectCurrentDate(tx)
  const row = await tx.projects.create({
    data: {
      organization_id: BigInt(organizationId),
      client_id: BigInt(estimate.client_id as string),
      name: ((estimate.summary as string | null) || (estimate.title as string)) as string,
      description: estimate.summary as string | null,
      total_fee: estimate.total as string,
      fee_status: 'confirmed',
      start_date: dateOnlyInput(today),
      status: 'planning',
      source_estimate_id: BigInt(estimateId),
      source_invoice_id: BigInt(invoiceId),
      location: estimate.project_location as string | null,
    },
    select: { id: true },
  })
  return row.id.toString()
}

// approved_at/updated_at = now() are the DATABASE server's clock - kept raw.
export async function markEstimateApproved(tx: Prisma.TransactionClient, estimateId: string, projectId: string) {
  await tx.$executeRaw`UPDATE estimates SET status = 'approved', approved_at = now(), project_id = ${BigInt(projectId)}, updated_at = now() WHERE id = ${BigInt(estimateId)}`
}

// ---- duplicate ----

export async function insertDuplicateEstimate(
  tx: Prisma.TransactionClient,
  organizationId: string,
  newNumber: string,
  source: Record<string, unknown>,
  today: string,
  validUntil: string | null
) {
  const row = await tx.estimates.create({
    data: {
      organization_id: BigInt(organizationId),
      estimate_number: newNumber,
      title: source.title as string,
      summary: source.summary as string | null,
      client_id: optionalBigInt(source.client_id),
      contact_name: source.contact_name as string | null,
      customer_ref: source.customer_ref as string | null,
      estimate_date: dateOnlyInput(today),
      valid_until: validUntil === null ? null : dateOnlyInput(validUntil),
      currency: source.currency as string,
      status: 'draft',
      notes: source.notes as string | null,
      discount_type: source.discount_type as string,
      discount_value: source.discount_value as string,
      payment_terms: source.payment_terms as string | null,
      timeline: source.timeline as string | null,
      exclusions: source.exclusions as string | null,
      project_location: source.project_location as string | null,
      introduction: source.introduction as string | null,
      pricing_method: source.pricing_method as string,
      lump_sum_fee: source.lump_sum_fee as string,
      document_language: source.document_language as string,
      client_name: source.client_name as string | null,
      client_email: source.client_email as string | null,
      client_phone: source.client_phone as string | null,
      client_address: source.client_address as string | null,
    },
    select: { id: true },
  })
  return row.id.toString()
}

// ---- delete ----

// Needs FOR UPDATE - kept raw.
export async function lockEstimateForDelete(tx: Prisma.TransactionClient, organizationId: string, id: string) {
  const rows = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM estimates WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  return rows[0] ? { id: rows[0].id.toString() } : null
}

export async function selectInvoiceNumberForEstimate(tx: Prisma.TransactionClient, id: string) {
  const row = await tx.invoices.findFirst({ where: { estimate_id: BigInt(id) }, select: { invoice_number: true } })
  return row ?? null
}

export async function selectProjectNameForEstimate(tx: Prisma.TransactionClient, id: string) {
  const row = await tx.projects.findFirst({ where: { source_estimate_id: BigInt(id) }, select: { name: true } })
  return row ?? null
}

// No organization_id filter here (same as the original SQL) - lockEstimateForDelete above already
// verified ownership earlier in the same transaction.
export async function deleteEstimateById(tx: Prisma.TransactionClient, id: string) {
  await tx.estimates.delete({ where: { id: BigInt(id) } })
}
