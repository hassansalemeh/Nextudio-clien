import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

type Db = typeof prisma | Prisma.TransactionClient

// Same conversions as the other money modules: ids go out as strings, money as a fixed "1234.50"
// string, a calendar date as plain 'YYYY-MM-DD'.
const money = (value: Prisma.Decimal) => value.toFixed(2)
const dateOnly = (value: Date) => value.toISOString().slice(0, 10)
const dateOnlyInput = (value: string) => new Date(`${value}T00:00:00Z`)

// ---- sites: the projects marked as construction sites ----

export async function selectSites(organizationId: string) {
  const rows = await prisma.$queryRaw<{ id: bigint; name: string; client_name: string }[]>`
    SELECT p.id, p.name, c.name AS client_name
    FROM projects p JOIN clients c ON c.id = p.client_id
    WHERE p.organization_id = ${BigInt(organizationId)} AND p.is_construction_site
    ORDER BY lower(p.name)`
  return rows.map((row) => ({ id: row.id.toString(), name: row.name, client_name: row.client_name }))
}

// The projects that could still be added as a site
export async function selectProjectsNotSites(organizationId: string) {
  const rows = await prisma.$queryRaw<{ id: bigint; name: string; client_name: string }[]>`
    SELECT p.id, p.name, c.name AS client_name
    FROM projects p JOIN clients c ON c.id = p.client_id
    WHERE p.organization_id = ${BigInt(organizationId)} AND NOT p.is_construction_site
    ORDER BY lower(p.name)`
  return rows.map((row) => ({ id: row.id.toString(), name: row.name, client_name: row.client_name }))
}

export async function selectProject(db: Db, organizationId: string, projectId: string) {
  const row = await db.projects.findFirst({
    where: { id: BigInt(projectId), organization_id: BigInt(organizationId) },
    select: { id: true, is_construction_site: true },
  })
  return row ? { id: row.id.toString(), is_construction_site: row.is_construction_site } : null
}

export async function updateProjectIsSite(organizationId: string, projectId: string, isSite: boolean) {
  const result = await prisma.projects.updateMany({
    where: { id: BigInt(projectId), organization_id: BigInt(organizationId) },
    data: { is_construction_site: isSite },
  })
  return result.count
}

// ---- divisions ----

export async function selectDivisions(organizationId: string) {
  const rows = await prisma.site_divisions.findMany({
    where: { organization_id: BigInt(organizationId), is_active: true },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  })
  return rows.map((row) => ({ id: row.id.toString(), name: row.name }))
}

export async function selectDivision(db: Db, organizationId: string, divisionId: string) {
  const row = await db.site_divisions.findFirst({
    where: { id: BigInt(divisionId), organization_id: BigInt(organizationId) },
    select: { id: true, name: true, is_active: true },
  })
  return row ? { id: row.id.toString(), name: row.name, is_active: row.is_active } : null
}

export async function insertDivision(organizationId: string, name: string) {
  const row = await prisma.site_divisions.create({ data: { organization_id: BigInt(organizationId), name }, select: { id: true, name: true } })
  return { id: row.id.toString(), name: row.name }
}

// ---- what was spent: per site and division, cancelled receipts never counted ----

export async function selectSpendingBySiteAndDivision(organizationId: string) {
  const rows = await prisma.$queryRaw<{ project_id: bigint; division_id: bigint; division_name: string; spent: Prisma.Decimal; receipts: bigint }[]>`
    SELECT e.project_id, d.id AS division_id, d.name AS division_name,
           sum(e.amount)::numeric(14,2) AS spent, count(*) AS receipts
    FROM site_expenses e JOIN site_divisions d ON d.id = e.division_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.cancelled_at IS NULL
    GROUP BY e.project_id, d.id, d.name`
  return rows.map((row) => ({
    project_id: row.project_id.toString(),
    division_id: row.division_id.toString(),
    division_name: row.division_name,
    spent: money(row.spent),
    receipts: Number(row.receipts),
  }))
}

export async function selectActiveExpenseCount(organizationId: string, projectId: string) {
  return prisma.site_expenses.count({ where: { organization_id: BigInt(organizationId), project_id: BigInt(projectId), cancelled_at: null } })
}

// ---- receipts ----

// current_date is the DATABASE server's clock - same reason as payments.repository
export async function selectDateNotInFuture(db: Db, date: string) {
  const rows = await db.$queryRaw<{ ok: boolean }[]>`SELECT ${date}::date <= current_date + 1 AS ok`
  return rows[0].ok
}

export type ExpenseValues = { project_id: string; division_id: string; supplier_id: string | null; amount: number; expense_date: string; reference: string | null; note: string | null }

const EXPENSE_SELECT = {
  id: true,
  project_id: true,
  division_id: true,
  supplier_id: true,
  amount: true,
  expense_date: true,
  reference: true,
  created_at: true,
  cancelled_at: true,
} satisfies Prisma.site_expensesSelect

type ExpenseRow = Prisma.site_expensesGetPayload<{ select: typeof EXPENSE_SELECT }>

function mapExpense(row: ExpenseRow, hasFile: boolean) {
  return {
    id: row.id.toString(),
    project_id: row.project_id.toString(),
    division_id: row.division_id.toString(),
    supplier_id: row.supplier_id === null ? null : row.supplier_id.toString(),
    amount: money(row.amount),
    expense_date: dateOnly(row.expense_date),
    reference: row.reference,
    created_at: row.created_at,
    cancelled_at: row.cancelled_at,
    has_file: hasFile,
  }
}

export async function insertExpense(tx: Prisma.TransactionClient, organizationId: string, input: ExpenseValues, userId: string) {
  const row = await tx.site_expenses.create({
    data: {
      organization_id: BigInt(organizationId),
      project_id: BigInt(input.project_id),
      division_id: BigInt(input.division_id),
      supplier_id: input.supplier_id === null ? null : BigInt(input.supplier_id),
      amount: input.amount,
      expense_date: dateOnlyInput(input.expense_date),
      reference: input.reference,
      note: input.note,
      created_by_user_id: BigInt(userId),
    },
    select: EXPENSE_SELECT,
  })
  return mapExpense(row, false)
}

export async function selectExpense(organizationId: string, expenseId: string) {
  const row = await prisma.site_expenses.findFirst({ where: { id: BigInt(expenseId), organization_id: BigInt(organizationId) }, select: EXPENSE_SELECT })
  if (!row) return null
  const files = await prisma.site_expense_files.count({ where: { site_expense_id: row.id } })
  return mapExpense(row, files > 0)
}

// ---- the receipt's photo or PDF ----

export type ExpenseFileInput = { file_name: string; mime_type: string; data: Buffer }

// One file per receipt: uploading again replaces it
export async function upsertExpenseFile(organizationId: string, expenseId: string, file: ExpenseFileInput) {
  const values = { organization_id: BigInt(organizationId), file_name: file.file_name, mime_type: file.mime_type, size_bytes: file.data.length, data: new Uint8Array(file.data) }
  await prisma.site_expense_files.upsert({
    where: { site_expense_id: BigInt(expenseId) },
    create: { site_expense_id: BigInt(expenseId), ...values },
    update: { ...values, uploaded_at: new Date() },
  })
}

export async function selectExpenseFile(organizationId: string, expenseId: string) {
  const row = await prisma.site_expense_files.findFirst({
    where: { site_expense_id: BigInt(expenseId), organization_id: BigInt(organizationId) },
    select: { file_name: true, mime_type: true, data: true },
  })
  return row ? { file_name: row.file_name, mime_type: row.mime_type, data: Buffer.from(row.data) } : null
}

// ---------------------------------------------------------------------------------------------
// Suppliers and what they are owed (accounts payable)
//   owed to a supplier = their bills (site_expenses) - the payments made to them (supplier_payments)
// Cancelled bills and payments are never counted.
// ---------------------------------------------------------------------------------------------

// For the receipt form's picker
export async function selectSupplierOptions(organizationId: string) {
  const rows = await prisma.suppliers.findMany({
    where: { organization_id: BigInt(organizationId), is_active: true },
    select: { id: true, name: true, trade: true },
    orderBy: { name: 'asc' },
  })
  return rows.map((row) => ({ id: row.id.toString(), name: row.name, trade: row.trade }))
}

export async function selectSupplier(db: Db, organizationId: string, supplierId: string) {
  const row = await db.suppliers.findFirst({
    where: { id: BigInt(supplierId), organization_id: BigInt(organizationId) },
    select: { id: true, name: true, trade: true, phone: true, is_active: true },
  })
  return row ? { id: row.id.toString(), name: row.name, trade: row.trade, phone: row.phone, is_active: row.is_active } : null
}

export async function insertSupplier(organizationId: string, input: { name: string; trade: string | null; phone: string | null }) {
  const row = await prisma.suppliers.create({ data: { organization_id: BigInt(organizationId), ...input }, select: { id: true, name: true, trade: true } })
  return { id: row.id.toString(), name: row.name, trade: row.trade }
}

// Every supplier with what they billed, what they were paid and the difference. Kept raw: two separate
// sums per supplier (joining both tables at once would multiply one by the other).
export async function selectSuppliersWithBalance(organizationId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.$queryRaw<{ id: bigint; name: string; trade: string | null; phone: string | null; billed: Prisma.Decimal; paid: Prisma.Decimal }[]>`
    SELECT s.id, s.name, s.trade, s.phone,
           coalesce(b.billed, 0)::numeric(14,2) AS billed,
           coalesce(p.paid, 0)::numeric(14,2) AS paid
    FROM suppliers s
    LEFT JOIN (
      SELECT supplier_id, sum(amount) AS billed FROM site_expenses
      WHERE organization_id = ${org} AND supplier_id IS NOT NULL AND cancelled_at IS NULL GROUP BY supplier_id
    ) b ON b.supplier_id = s.id
    LEFT JOIN (
      SELECT supplier_id, sum(amount) AS paid FROM supplier_payments
      WHERE organization_id = ${org} AND cancelled_at IS NULL GROUP BY supplier_id
    ) p ON p.supplier_id = s.id
    WHERE s.organization_id = ${org} AND (s.is_active OR b.billed IS NOT NULL OR p.paid IS NOT NULL)
    ORDER BY coalesce(b.billed, 0) - coalesce(p.paid, 0) DESC, lower(s.name)`
  return rows.map((row) => ({ id: row.id.toString(), name: row.name, trade: row.trade, phone: row.phone, billed: money(row.billed), paid: money(row.paid) }))
}

type EntryRow = {
  kind: 'bill' | 'payment'
  id: bigint
  entry_date: Date
  amount: Prisma.Decimal
  reference: string | null
  note: string | null
  project_name: string | null
  division_name: string | null
  cancelled_at: Date | null
  cancel_reason: string | null
  has_file: boolean
  site_expense_id: bigint | null
  imported: boolean
}

// A supplier's bills and payments as one list, oldest first; on the same day the bills always come before
// the payments ('bill' sorts before 'payment'), so a day never reads as "paid in advance" halfway through
export async function selectSupplierEntries(organizationId: string, supplierId: string) {
  const org = BigInt(organizationId)
  const supplier = BigInt(supplierId)
  const rows = await prisma.$queryRaw<EntryRow[]>`
    SELECT * FROM (
      SELECT 'bill' AS kind, e.id, e.expense_date AS entry_date, e.amount, e.reference, e.note,
             p.name AS project_name, d.name AS division_name, e.cancelled_at, e.cancel_reason, e.created_at,
             EXISTS (SELECT 1 FROM site_expense_files f WHERE f.site_expense_id = e.id) AS has_file,
             NULL::bigint AS site_expense_id, e.import_batch IS NOT NULL AS imported
      FROM site_expenses e
      JOIN projects p ON p.id = e.project_id
      JOIN site_divisions d ON d.id = e.division_id
      WHERE e.organization_id = ${org} AND e.supplier_id = ${supplier}
      UNION ALL
      SELECT 'payment' AS kind, sp.id, sp.payment_date AS entry_date, sp.amount, NULL::text AS reference, sp.note,
             pp.name AS project_name, NULL::text AS division_name, sp.cancelled_at, sp.cancel_reason, sp.created_at,
             false AS has_file, sp.site_expense_id, sp.import_batch IS NOT NULL AS imported
      FROM supplier_payments sp
      LEFT JOIN projects pp ON pp.id = sp.project_id
      WHERE sp.organization_id = ${org} AND sp.supplier_id = ${supplier}
    ) entries
    ORDER BY entry_date, kind, created_at, id`
  return rows.map((row) => ({
    kind: row.kind,
    id: row.id.toString(),
    date: dateOnly(row.entry_date),
    amount: money(row.amount),
    reference: row.reference,
    note: row.note,
    project_name: row.project_name,
    division_name: row.division_name,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
    has_file: row.has_file,
    // a payment that was made together with a bill ("Paid now") is cancelled with that bill, not alone
    with_bill: row.site_expense_id !== null,
    // the receipt this payment was made with (null: a payment on its own)
    bill_id: row.site_expense_id === null ? null : row.site_expense_id.toString(),
    // loaded from the old accounting history, not entered here
    imported: row.imported,
  }))
}

// project_id: the site whose money paid it (empty: not from a site's money)
export type PaymentValues = { supplier_id: string; amount: number; payment_date: string; note: string | null; site_expense_id: string | null; project_id: string | null }

// clock_timestamp(): the real moment, so a payment saved with its receipt sorts after that receipt
// (now() would give the start of the transaction, which is before the receipt was written)
export async function insertPayment(tx: Prisma.TransactionClient, organizationId: string, input: PaymentValues, userId: string) {
  const rows = await tx.$queryRaw<{ id: bigint }[]>`
    INSERT INTO supplier_payments (organization_id, supplier_id, amount, payment_date, note, site_expense_id, project_id, created_by_user_id, created_at)
    VALUES (${BigInt(organizationId)}, ${BigInt(input.supplier_id)}, ${input.amount}, ${input.payment_date}::date, ${input.note},
            ${input.site_expense_id === null ? null : BigInt(input.site_expense_id)}::bigint,
            ${input.project_id === null ? null : BigInt(input.project_id)}::bigint, ${BigInt(userId)}, clock_timestamp())
    RETURNING id`
  return rows[0].id.toString()
}

// ---- cancelling (nothing is ever deleted) ----
// FOR UPDATE: two people cancelling the same row at once must not both pass the "already cancelled?" check.

export async function selectExpenseForUpdate(tx: Prisma.TransactionClient, organizationId: string, expenseId: string) {
  const rows = await tx.$queryRaw<{ cancelled_at: Date | null }[]>`
    SELECT cancelled_at FROM site_expenses WHERE id = ${BigInt(expenseId)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  return rows[0] ?? null
}

// The bill and, if it was paid on the spot, that payment with it
export async function updateExpenseCancelled(tx: Prisma.TransactionClient, expenseId: string, userId: string, reason: string) {
  await tx.$executeRaw`
    UPDATE site_expenses SET cancelled_at = now(), cancelled_by = ${BigInt(userId)}, cancel_reason = ${reason}, updated_at = now()
    WHERE id = ${BigInt(expenseId)}`
  await tx.$executeRaw`
    UPDATE supplier_payments SET cancelled_at = now(), cancelled_by = ${BigInt(userId)}, cancel_reason = ${reason}
    WHERE site_expense_id = ${BigInt(expenseId)} AND cancelled_at IS NULL`
}

export async function selectPaymentForUpdate(tx: Prisma.TransactionClient, organizationId: string, paymentId: string) {
  const rows = await tx.$queryRaw<{ cancelled_at: Date | null; site_expense_id: bigint | null; supplier_id: bigint }[]>`
    SELECT cancelled_at, site_expense_id, supplier_id FROM supplier_payments
    WHERE id = ${BigInt(paymentId)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  return rows[0] ?? null
}

export async function updatePaymentCancelled(tx: Prisma.TransactionClient, paymentId: string, userId: string, reason: string) {
  await tx.$executeRaw`
    UPDATE supplier_payments SET cancelled_at = now(), cancelled_by = ${BigInt(userId)}, cancel_reason = ${reason}
    WHERE id = ${BigInt(paymentId)}`
}
