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

export type ExpenseValues = { project_id: string; division_id: string; supplier_name: string | null; amount: number; expense_date: string; reference: string | null }

const EXPENSE_SELECT = {
  id: true,
  project_id: true,
  division_id: true,
  supplier_name: true,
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
    supplier_name: row.supplier_name,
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
      supplier_name: input.supplier_name,
      amount: input.amount,
      expense_date: dateOnlyInput(input.expense_date),
      reference: input.reference,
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
