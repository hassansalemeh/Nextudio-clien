import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { type Db, clientNamesById, compareNames, dateOnly, divisionsById, money, projectsById, receiptsWithFile, toDate, zero } from './lookups'

// Same conversions as the other money modules: ids go out as strings, money as a fixed "1234.50"
// string, a calendar date as plain 'YYYY-MM-DD'. Everything goes through Prisma's model calls.
const dateOnlyInput = toDate

// ---- sites: the projects marked as construction sites ----

// The company's projects that are (or are not yet) construction sites, A to Z, each with its client
async function selectProjectsBySiteFlag(organizationId: string, isSite: boolean) {
  const org = BigInt(organizationId)
  const rows = await prisma.projects.findMany({ where: { organization_id: org, is_construction_site: isSite }, select: { id: true, name: true, client_id: true } })
  const clients = await clientNamesById(prisma, org, rows.map((row) => row.client_id))
  return rows
    .sort((a, b) => compareNames(a.name, b.name))
    .map((row) => ({ id: row.id.toString(), name: row.name, client_name: clients.get(row.client_id.toString()) ?? '' }))
}

export const selectSites = (organizationId: string) => selectProjectsBySiteFlag(organizationId, true)

// The projects that could still be added as a site
export const selectProjectsNotSites = (organizationId: string) => selectProjectsBySiteFlag(organizationId, false)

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
  const org = BigInt(organizationId)
  const rows = await prisma.site_expenses.groupBy({
    by: ['project_id', 'division_id'],
    where: { organization_id: org, cancelled_at: null },
    _sum: { amount: true },
    _count: { _all: true },
  })
  const divisions = await divisionsById(prisma, org, rows.map((row) => row.division_id))
  return rows.map((row) => ({
    project_id: row.project_id.toString(),
    division_id: row.division_id.toString(),
    division_name: divisions.get(row.division_id.toString())?.name ?? '',
    spent: money(row._sum.amount),
    receipts: row._count._all,
  }))
}

// Same as selectSpendingBySiteAndDivision above, but for one site, optionally narrowed to one month -
// used by the AI assistant's get_site_spending tool.
export async function selectSpendingForSiteByDivision(organizationId: string, projectId: string, month: string | null) {
  const org = BigInt(organizationId)
  const project = BigInt(projectId)
  let expenseDate: { gte: Date; lt: Date } | undefined
  if (month) {
    const [year, monthNumber] = month.split('-').map(Number)
    const first = new Date(Date.UTC(year, monthNumber - 1, 1))
    const next = new Date(Date.UTC(monthNumber === 12 ? year + 1 : year, monthNumber === 12 ? 0 : monthNumber, 1))
    expenseDate = { gte: first, lt: next }
  }
  const rows = await prisma.site_expenses.groupBy({
    by: ['division_id'],
    where: { organization_id: org, project_id: project, cancelled_at: null, ...(expenseDate ? { expense_date: expenseDate } : {}) },
    _sum: { amount: true },
    _count: { _all: true },
  })
  const divisions = await divisionsById(prisma, org, rows.map((row) => row.division_id))
  return rows.map((row) => ({
    division_id: row.division_id.toString(),
    division_name: divisions.get(row.division_id.toString())?.name ?? '',
    spent: money(row._sum.amount),
    receipts: row._count._all,
  }))
}

export async function selectActiveExpenseCount(organizationId: string, projectId: string) {
  return prisma.site_expenses.count({ where: { organization_id: BigInt(organizationId), project_id: BigInt(projectId), cancelled_at: null } })
}

// ---- receipts ----

// A date may be today or earlier; one day of slack covers a phone whose day has already turned
// (Beirut is ahead of the server's clock, which runs on UTC)
export async function selectDateNotInFuture(_db: Db, date: string) {
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  return date <= tomorrow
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

// Every supplier with what they billed, what they were paid and the difference: two separate sums per
// supplier (their bills, their payments), the most owed first
export async function selectSuppliersWithBalance(organizationId: string) {
  const org = BigInt(organizationId)
  const [suppliers, bills, payments] = await Promise.all([
    prisma.suppliers.findMany({ where: { organization_id: org }, select: { id: true, name: true, trade: true, phone: true, is_active: true } }),
    prisma.site_expenses.groupBy({ by: ['supplier_id'], where: { organization_id: org, supplier_id: { not: null }, cancelled_at: null }, _sum: { amount: true } }),
    prisma.supplier_payments.groupBy({ by: ['supplier_id'], where: { organization_id: org, cancelled_at: null }, _sum: { amount: true } }),
  ])
  const billedOf = new Map(bills.map((row) => [row.supplier_id!.toString(), row._sum.amount ?? zero()]))
  const paidOf = new Map(payments.map((row) => [row.supplier_id.toString(), row._sum.amount ?? zero()]))
  return suppliers
    // one that is no longer used still shows while it has bills or payments
    .filter((supplier) => supplier.is_active || billedOf.has(supplier.id.toString()) || paidOf.has(supplier.id.toString()))
    .map((supplier) => ({ supplier, billed: billedOf.get(supplier.id.toString()) ?? zero(), paid: paidOf.get(supplier.id.toString()) ?? zero() }))
    .sort((a, b) => b.billed.minus(b.paid).comparedTo(a.billed.minus(a.paid)) || compareNames(a.supplier.name, b.supplier.name))
    .map(({ supplier, billed, paid }) => ({ id: supplier.id.toString(), name: supplier.name, trade: supplier.trade, phone: supplier.phone, billed: money(billed), paid: money(paid) }))
}

// A supplier's bills and payments as one list, oldest first; on the same day the bills always come before
// the payments, so a day never reads as "paid in advance" halfway through
export async function selectSupplierEntries(organizationId: string, supplierId: string) {
  const org = BigInt(organizationId)
  const supplier = BigInt(supplierId)
  const [bills, payments] = await Promise.all([
    prisma.site_expenses.findMany({
      where: { organization_id: org, supplier_id: supplier },
      select: { id: true, expense_date: true, amount: true, reference: true, note: true, project_id: true, division_id: true, cancelled_at: true, cancel_reason: true, created_at: true, import_batch: true },
    }),
    prisma.supplier_payments.findMany({
      where: { organization_id: org, supplier_id: supplier },
      select: { id: true, payment_date: true, amount: true, note: true, project_id: true, site_expense_id: true, cancelled_at: true, cancel_reason: true, created_at: true, import_batch: true },
    }),
  ])
  const [projects, divisions, withFile] = await Promise.all([
    projectsById(prisma, org, [...bills.map((bill) => bill.project_id), ...payments.map((payment) => payment.project_id)]),
    divisionsById(prisma, org, bills.map((bill) => bill.division_id)),
    receiptsWithFile(prisma, org, bills.map((bill) => bill.id)),
  ])
  const projectName = (id: bigint | null) => (id === null ? null : projects.get(id.toString())?.name ?? null)
  const lines = [
    ...bills.map((bill) => ({
      kind: 'bill' as const,
      key: bill.id,
      entry_date: bill.expense_date,
      created_at: bill.created_at,
      amount: bill.amount,
      reference: bill.reference,
      note: bill.note,
      project_name: projectName(bill.project_id),
      division_name: divisions.get(bill.division_id.toString())?.name ?? null,
      cancelled_at: bill.cancelled_at,
      cancel_reason: bill.cancel_reason,
      has_file: withFile.has(bill.id.toString()),
      site_expense_id: null as bigint | null,
      imported: bill.import_batch !== null,
    })),
    ...payments.map((payment) => ({
      kind: 'payment' as const,
      key: payment.id,
      entry_date: payment.payment_date,
      created_at: payment.created_at,
      amount: payment.amount,
      reference: null as string | null,
      note: payment.note,
      project_name: projectName(payment.project_id),
      division_name: null as string | null,
      cancelled_at: payment.cancelled_at,
      cancel_reason: payment.cancel_reason,
      has_file: false,
      site_expense_id: payment.site_expense_id,
      imported: payment.import_batch !== null,
    })),
  ]
  // by date; then bills before payments; then the order they were entered
  lines.sort((a, b) =>
    a.entry_date.getTime() - b.entry_date.getTime() ||
    (a.kind === b.kind ? 0 : a.kind === 'bill' ? -1 : 1) ||
    a.created_at.getTime() - b.created_at.getTime() ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return lines.map((row) => ({
    kind: row.kind,
    id: row.key.toString(),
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

// created_at is set here, to the real moment: a payment saved with its receipt is then written as
// entered after that receipt
export async function insertPayment(tx: Prisma.TransactionClient, organizationId: string, input: PaymentValues, userId: string) {
  const row = await tx.supplier_payments.create({
    data: {
      organization_id: BigInt(organizationId),
      supplier_id: BigInt(input.supplier_id),
      amount: input.amount,
      payment_date: toDate(input.payment_date),
      note: input.note,
      site_expense_id: input.site_expense_id === null ? null : BigInt(input.site_expense_id),
      project_id: input.project_id === null ? null : BigInt(input.project_id),
      created_by_user_id: BigInt(userId),
      created_at: new Date(),
    },
    select: { id: true },
  })
  return row.id.toString()
}

// ---- cancelling (nothing is ever deleted) ----
// Each "cancel" below changes the row only if it is not cancelled yet, and says whether it did: when two
// people cancel the same thing at the same moment, the database lets exactly one of them through.

export async function selectExpenseState(tx: Prisma.TransactionClient, organizationId: string, expenseId: string) {
  return tx.site_expenses.findFirst({ where: { id: BigInt(expenseId), organization_id: BigInt(organizationId) }, select: { cancelled_at: true } })
}

// The bill and, if it was paid on the spot, that payment with it
export async function updateExpenseCancelled(tx: Prisma.TransactionClient, organizationId: string, expenseId: string, userId: string, reason: string) {
  const now = new Date()
  const cancel = { cancelled_at: now, cancelled_by: BigInt(userId), cancel_reason: reason }
  const result = await tx.site_expenses.updateMany({ where: { id: BigInt(expenseId), organization_id: BigInt(organizationId), cancelled_at: null }, data: { ...cancel, updated_at: now } })
  if (result.count !== 1) return false
  await tx.supplier_payments.updateMany({ where: { organization_id: BigInt(organizationId), site_expense_id: BigInt(expenseId), cancelled_at: null }, data: cancel })
  return true
}

export async function selectPaymentState(tx: Prisma.TransactionClient, organizationId: string, paymentId: string) {
  return tx.supplier_payments.findFirst({ where: { id: BigInt(paymentId), organization_id: BigInt(organizationId) }, select: { cancelled_at: true, site_expense_id: true, supplier_id: true } })
}

export async function updatePaymentCancelled(tx: Prisma.TransactionClient, organizationId: string, paymentId: string, userId: string, reason: string) {
  const result = await tx.supplier_payments.updateMany({
    where: { id: BigInt(paymentId), organization_id: BigInt(organizationId), cancelled_at: null },
    data: { cancelled_at: new Date(), cancelled_by: BigInt(userId), cancel_reason: reason },
  })
  return result.count === 1
}
