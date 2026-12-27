import { prisma } from '../../db'
import { balanceCents, bigIdOrNull, cents, type Db, fromCents, idText } from './books.shared'

export type AccountInput = {
  code: string
  name: string
  kind: string
  money_type: string | null
  report_group: string | null
  project_id: string | null
  external_number: string | null
  is_active: boolean
  // a few words kept with the account; left as it is when not given
  note?: string | null
}

export type CategoryInput = {
  name: string
  direction: string
  account_id: string | null
  to_project_account: boolean
  needs_project: boolean
  records_payment: boolean
  is_active: boolean
  position: number
}

type AccountRow = Awaited<ReturnType<typeof prisma.books_accounts.findFirstOrThrow>>

function mapAccount(row: AccountRow, projectNames: Map<string, string>, sums?: { debit: number; credit: number }) {
  const debit = sums?.debit ?? 0
  const credit = sums?.credit ?? 0
  return {
    id: row.id.toString(),
    code: row.code,
    name: row.name,
    kind: row.kind,
    money_type: row.money_type,
    report_group: row.report_group,
    project_id: idText(row.project_id),
    project_name: row.project_id === null ? null : projectNames.get(row.project_id.toString()) ?? null,
    external_number: row.external_number,
    note: row.note,
    // a project's own account whose site costs are sorted by construction division
    by_division: row.by_division === true,
    is_active: row.is_active,
    total_debit: fromCents(debit),
    total_credit: fromCents(credit),
    balance: fromCents(balanceCents(row.kind, debit, credit)),
  }
}

async function projectNamesFor(organizationId: string, ids: (bigint | null)[], db: Db = prisma) {
  const wanted = [...new Set(ids.filter((id): id is bigint => id !== null))]
  if (wanted.length === 0) return new Map<string, string>()
  const rows = await db.projects.findMany({ where: { organization_id: BigInt(organizationId), id: { in: wanted } }, select: { id: true, name: true } })
  return new Map(rows.map((row) => [row.id.toString(), row.name]))
}

export async function selectAccounts(organizationId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.books_accounts.findMany({ where: { organization_id: org }, orderBy: [{ code: 'asc' }, { id: 'asc' }] })
  const sums = await prisma.books_entry_lines.groupBy({ by: ['account_id'], where: { organization_id: org }, _sum: { debit: true, credit: true } })
  const byAccount = new Map(sums.map((s) => [s.account_id.toString(), { debit: cents(s._sum.debit ?? 0), credit: cents(s._sum.credit ?? 0) }]))
  const names = await projectNamesFor(organizationId, rows.map((row) => row.project_id))
  return rows.map((row) => mapAccount(row, names, byAccount.get(row.id.toString())))
}

export async function selectAccount(organizationId: string, id: string, db: Db = prisma) {
  const row = await db.books_accounts.findFirst({ where: { id: BigInt(id), organization_id: BigInt(organizationId) } })
  if (!row) return null
  const names = await projectNamesFor(organizationId, [row.project_id], db)
  return mapAccount(row, names)
}

export async function selectAccountRow(organizationId: string, id: string, db: Db = prisma) {
  return db.books_accounts.findFirst({ where: { id: BigInt(id), organization_id: BigInt(organizationId) } })
}

export async function countLinesForAccount(organizationId: string, id: string, db: Db = prisma) {
  return db.books_entry_lines.count({ where: { organization_id: BigInt(organizationId), account_id: BigInt(id) } })
}

export async function insertAccount(organizationId: string, input: AccountInput, db: Db = prisma) {
  const row = await db.books_accounts.create({
    data: {
      organization_id: BigInt(organizationId),
      code: input.code,
      name: input.name,
      kind: input.kind,
      money_type: input.money_type,
      report_group: input.report_group,
      project_id: bigIdOrNull(input.project_id),
      external_number: input.external_number,
      is_active: input.is_active,
      note: input.note ?? null,
    },
    select: { id: true },
  })
  return row.id.toString()
}

export async function updateAccount(organizationId: string, id: string, input: AccountInput, db: Db = prisma) {
  await db.books_accounts.updateMany({
    where: { id: BigInt(id), organization_id: BigInt(organizationId) },
    data: {
      code: input.code,
      name: input.name,
      kind: input.kind,
      money_type: input.money_type,
      report_group: input.report_group,
      project_id: bigIdOrNull(input.project_id),
      external_number: input.external_number,
      is_active: input.is_active,
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
  })
}

// The company's one "client money held" control account
export async function selectClientMoneyAccount(organizationId: string, db: Db = prisma) {
  return db.books_accounts.findFirst({ where: { organization_id: BigInt(organizationId), kind: 'project' } })
}

export async function selectCodeTaken(organizationId: string, code: string, db: Db = prisma) {
  const rows = await db.$queryRaw<{ taken: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM books_accounts WHERE organization_id = ${BigInt(organizationId)} AND lower(trim(code)) = lower(trim(${code}))) AS taken`
  return rows[0].taken
}

export async function selectProject(organizationId: string, projectId: string, db: Db = prisma) {
  return db.projects.findFirst({
    where: { id: BigInt(projectId), organization_id: BigInt(organizationId) },
    select: { id: true, name: true, client_id: true, nextudio_share_percent: true },
  })
}

// ---- categories ----

export async function selectCategories(organizationId: string) {
  const rows = await prisma.books_categories.findMany({
    where: { organization_id: BigInt(organizationId) },
    include: { account: { select: { code: true, name: true, kind: true } } },
    orderBy: [{ direction: 'asc' }, { position: 'asc' }, { name: 'asc' }],
  })
  return rows.map((row) => ({
    id: row.id.toString(),
    name: row.name,
    direction: row.direction,
    account_id: idText(row.account_id),
    account_code: row.account?.code ?? null,
    account_name: row.account?.name ?? null,
    account_kind: row.account?.kind ?? null,
    to_project_account: row.to_project_account,
    needs_project: row.needs_project,
    records_payment: row.records_payment,
    is_active: row.is_active,
    position: row.position,
  }))
}

export async function selectCategoryRow(organizationId: string, id: string, db: Db = prisma) {
  return db.books_categories.findFirst({
    where: { id: BigInt(id), organization_id: BigInt(organizationId) },
    include: { account: { select: { id: true, code: true, kind: true, is_active: true } } },
  })
}

export async function insertCategory(organizationId: string, input: CategoryInput, db: Db = prisma) {
  const row = await db.books_categories.create({
    data: { organization_id: BigInt(organizationId), ...input, account_id: bigIdOrNull(input.account_id) },
    select: { id: true },
  })
  return row.id.toString()
}

export async function updateCategory(organizationId: string, id: string, input: CategoryInput, db: Db = prisma) {
  await db.books_categories.updateMany({
    where: { id: BigInt(id), organization_id: BigInt(organizationId) },
    data: { ...input, account_id: bigIdOrNull(input.account_id) },
  })
}

export async function countEntriesForCategory(organizationId: string, id: string, db: Db = prisma) {
  return db.books_entries.count({ where: { organization_id: BigInt(organizationId), category_id: BigInt(id) } })
}
