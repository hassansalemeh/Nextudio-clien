import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { addDays, booksById, contains, dateOnly, daysBetween, divisionsById, money, projectsById, receiptsWithFile, sameText, supplierNamesById, toDate } from './lookups'

// What the company's own history says about a name. Everything here is scoped to one company:
// what one company does never informs another's suggestions.

export type Db = typeof prisma | Prisma.TransactionClient

// Where this supplier's earlier receipts were filed: each site + division pair, how often, and when last
export async function selectSupplierHistory(organizationId: string, supplierId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.site_expenses.groupBy({
    by: ['project_id', 'division_id'],
    where: { organization_id: org, supplier_id: BigInt(supplierId), cancelled_at: null },
    _count: { _all: true },
    _max: { expense_date: true },
  })
  const [projects, divisions] = await Promise.all([
    projectsById(prisma, org, rows.map((row) => row.project_id)),
    divisionsById(prisma, org, rows.map((row) => row.division_id)),
  ])
  return rows.flatMap((row) => {
    const project = projects.get(row.project_id.toString())
    const division = divisions.get(row.division_id.toString())
    // only what can still be chosen: a project that is still a site, a division still in use
    if (!project?.is_construction_site || !division?.is_active || !row._max.expense_date) return []
    return [{
      site_id: row.project_id.toString(),
      site_name: project.name,
      division_id: row.division_id.toString(),
      division_name: division.name,
      times: row._count._all,
      last_date: dateOnly(row._max.expense_date),
    }]
  })
}

// The company's own money: earlier entries that name this person (in what it was, or who it was for),
// per place and direction. The name is matched as plain text.
export async function selectCompanyHistory(organizationId: string, who: string) {
  const org = BigInt(organizationId)
  const places = await prisma.account_books.findMany({ where: { organization_id: org, kind: 'company', is_active: true }, select: { id: true, name: true } })
  if (places.length === 0) return []
  const rows = await prisma.account_book_entries.groupBy({
    by: ['book_id', 'direction'],
    where: {
      organization_id: org,
      book_id: { in: places.map((place) => place.id) },
      cancelled_at: null,
      site_money_entry_id: null,
      OR: [{ description: contains(who) }, { category: sameText(who) }],
    },
    _count: { _all: true },
  })
  const names = new Map(places.map((place) => [place.id.toString(), place.name]))
  return rows.map((row) => ({ place_id: row.book_id.toString(), place_name: names.get(row.book_id.toString()) ?? '', direction: row.direction as 'in' | 'out', times: row._count._all }))
}

// ---- the safety net: is this already in, or is it the paper for something already in? ----

const RECEIPT_SELECT = { id: true, expense_date: true, amount: true, reference: true, supplier_id: true, project_id: true, division_id: true } satisfies Prisma.site_expensesSelect

// Receipts that could be the same as the one being added: the same supplier (or, like it, none) and
// either the same receipt number, or the same amount within a week of its date. Cancelled ones never count.
export async function selectReceiptMatches(organizationId: string, input: { supplier_id: string | null; amount: number; date: string; reference: string | null }) {
  const org = BigInt(organizationId)
  const supplier = input.supplier_id === null ? null : BigInt(input.supplier_id)
  const reference = input.reference?.trim().toLowerCase() || null
  const mine = { organization_id: org, cancelled_at: null, supplier_id: supplier }
  const [sameAmount, sameNumberMaybe] = await Promise.all([
    prisma.site_expenses.findMany({ where: { ...mine, amount: input.amount, expense_date: { gte: addDays(input.date, -7), lte: addDays(input.date, 7) } }, select: RECEIPT_SELECT }),
    reference !== null && supplier !== null ? prisma.site_expenses.findMany({ where: { ...mine, reference: contains(reference) }, select: RECEIPT_SELECT }) : [],
  ])
  const isSameNumber = (row: { reference: string | null }) => reference !== null && (row.reference ?? '').trim().toLowerCase() === reference
  const found = new Map<string, (typeof sameAmount)[number]>()
  for (const row of [...sameNumberMaybe.filter(isSameNumber), ...sameAmount]) found.set(row.id.toString(), row)
  const day = toDate(input.date)
  // the same number first, then the nearest date, then the newest
  const best = [...found.values()]
    .sort((a, b) =>
      Number(isSameNumber(b)) - Number(isSameNumber(a)) ||
      Math.abs(daysBetween(a.expense_date, day)) - Math.abs(daysBetween(b.expense_date, day)) ||
      (a.id > b.id ? -1 : 1))
    .slice(0, 3)
  const [suppliers, projects, divisions, withFile] = await Promise.all([
    supplierNamesById(prisma, org, best.map((row) => row.supplier_id)),
    projectsById(prisma, org, best.map((row) => row.project_id)),
    divisionsById(prisma, org, best.map((row) => row.division_id)),
    receiptsWithFile(prisma, org, best.map((row) => row.id)),
  ])
  return best.map((row) => ({
    id: row.id.toString(),
    date: dateOnly(row.expense_date),
    amount: money(row.amount),
    reference: row.reference,
    who: row.supplier_id === null ? null : suppliers.get(row.supplier_id.toString()) ?? null,
    where: `${projects.get(row.project_id.toString())?.name ?? ''} · ${divisions.get(row.division_id.toString())?.name ?? ''}`,
    has_file: withFile.has(row.id.toString()),
    same_number: isSameNumber(row),
  }))
}

// The nearest date first, then the newest; three at most
function nearest<T extends { id: bigint; entry_date: Date | null }>(rows: T[], date: string) {
  const day = toDate(date)
  const far = (row: T) => (row.entry_date ? Math.abs(daysBetween(row.entry_date, day)) : 0)
  return [...rows].sort((a, b) => far(a) - far(b) || (a.id > b.id ? -1 : 1)).slice(0, 3)
}

// The company's own money: the same amount, same direction, same place, naming the same person,
// within three days
export async function selectCompanyMatches(organizationId: string, input: { place_id: string; direction: 'in' | 'out'; amount: number; date: string; who: string }) {
  const org = BigInt(organizationId)
  const rows = await prisma.account_book_entries.findMany({
    where: {
      organization_id: org,
      cancelled_at: null,
      book_id: BigInt(input.place_id),
      direction: input.direction,
      amount: input.amount,
      entry_date: { gte: addDays(input.date, -3), lte: addDays(input.date, 3) },
      OR: [{ category: sameText(input.who) }, { description: contains(input.who) }],
    },
    select: { id: true, entry_date: true, amount: true, description: true, book_id: true },
  })
  const best = nearest(rows, input.date)
  const books = await booksById(prisma, org, best.map((row) => row.book_id))
  return best.map((row) => ({ id: row.id.toString(), date: dateOnly(row.entry_date!), amount: money(row.amount), reference: null, who: row.description, where: books.get(row.book_id.toString())?.name ?? '', has_file: false, same_number: false }))
}

// A client payment into a site: the same amount into the same site within three days
export async function selectClientInMatches(organizationId: string, input: { site_id: string; amount: number; date: string }) {
  const org = BigInt(organizationId)
  const rows = await prisma.site_money_entries.findMany({
    where: { organization_id: org, cancelled_at: null, kind: 'client_in', project_id: BigInt(input.site_id), amount: input.amount, entry_date: { gte: addDays(input.date, -3), lte: addDays(input.date, 3) } },
    select: { id: true, entry_date: true, amount: true, note: true, project_id: true },
  })
  const best = nearest(rows, input.date)
  const projects = await projectsById(prisma, org, best.map((row) => row.project_id))
  return best.map((row) => ({ id: row.id.toString(), date: dateOnly(row.entry_date), amount: money(row.amount), reference: null, who: row.note, where: projects.get(row.project_id.toString())?.name ?? '', has_file: false, same_number: false }))
}

// Today's date where the company works: "days waiting" must not jump at midnight UTC
const todayInBeirut = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Beirut' }).format(new Date())

// Receipts entered through the app (not loaded history) that are not cancelled, oldest first
async function selectEnteredReceipts(organizationId: bigint) {
  return prisma.site_expenses.findMany({
    where: { organization_id: organizationId, cancelled_at: null, import_batch: null },
    select: { id: true, expense_date: true, amount: true, supplier_id: true, project_id: true, division_id: true, note: true },
    orderBy: [{ expense_date: 'asc' }, { id: 'asc' }],
  })
}

// Receipts entered through the app that still have no photo or PDF. Loaded history is left out: it
// never had files, and nobody is going to chase paper for it.
export async function selectMissingReceipts(organizationId: string) {
  const org = BigInt(organizationId)
  const entered = await selectEnteredReceipts(org)
  const withFile = await receiptsWithFile(prisma, org, entered.map((row) => row.id))
  const rows = entered.filter((row) => !withFile.has(row.id.toString()))
  const [suppliers, projects, divisions] = await Promise.all([
    supplierNamesById(prisma, org, rows.map((row) => row.supplier_id)),
    projectsById(prisma, org, rows.map((row) => row.project_id)),
    divisionsById(prisma, org, rows.map((row) => row.division_id)),
  ])
  const today = toDate(todayInBeirut())
  return rows.map((row) => ({
    id: row.id.toString(),
    date: dateOnly(row.expense_date),
    amount: money(row.amount),
    who: row.supplier_id === null ? null : suppliers.get(row.supplier_id.toString()) ?? null,
    where: `${projects.get(row.project_id.toString())?.name ?? ''} · ${divisions.get(row.division_id.toString())?.name ?? ''}`,
    note: row.note,
    days: daysBetween(today, row.expense_date),
  }))
}

export async function countMissingReceipts(organizationId: string) {
  const org = BigInt(organizationId)
  const entered = await prisma.site_expenses.findMany({ where: { organization_id: org, cancelled_at: null, import_batch: null }, select: { id: true } })
  const withFile = await receiptsWithFile(prisma, org, entered.map((row) => row.id))
  return entered.length - withFile.size
}
