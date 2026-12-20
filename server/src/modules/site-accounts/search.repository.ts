import { prisma } from '../../db'
import { booksById, clientNamesById, compareNames, contains, dateOnly, divisionsById, money, projectsById, supplierNamesById } from './lookups'

// Search across everything in Site Accounts, for one company only. The text is matched as plain
// text anywhere in a name or note (so % and _ are not wildcards); a number also matches amounts.

const LIMIT = 8

export async function searchSuppliers(organizationId: string, text: string) {
  const rows = await prisma.suppliers.findMany({
    where: { organization_id: BigInt(organizationId), OR: [{ name: contains(text) }, { trade: contains(text) }] },
    select: { id: true, name: true, trade: true },
  })
  return rows.sort((a, b) => compareNames(a.name, b.name)).slice(0, LIMIT).map((row) => ({ id: row.id.toString(), name: row.name, trade: row.trade }))
}

// Sites by their own name or their client's
export async function searchSites(organizationId: string, text: string) {
  const org = BigInt(organizationId)
  const clientsFound = await prisma.clients.findMany({ where: { organization_id: org, name: contains(text) }, select: { id: true } })
  const rows = await prisma.projects.findMany({
    where: { organization_id: org, is_construction_site: true, OR: [{ name: contains(text) }, { client_id: { in: clientsFound.map((client) => client.id) } }] },
    select: { id: true, name: true, client_id: true },
  })
  const clients = await clientNamesById(prisma, org, rows.map((row) => row.client_id))
  return rows
    .sort((a, b) => compareNames(a.name, b.name))
    .slice(0, LIMIT)
    .map((row) => ({ id: row.id.toString(), name: row.name, client_name: clients.get(row.client_id.toString()) ?? '' }))
}

// Receipts by what they were for, their number, their division, or their exact amount
export async function searchReceipts(organizationId: string, text: string, amount: number | null) {
  const org = BigInt(organizationId)
  const divisionsFound = await prisma.site_divisions.findMany({ where: { organization_id: org, name: contains(text) }, select: { id: true } })
  const rows = await prisma.site_expenses.findMany({
    where: {
      organization_id: org,
      OR: [
        { note: contains(text) },
        { reference: contains(text) },
        { division_id: { in: divisionsFound.map((division) => division.id) } },
        ...(amount === null ? [] : [{ amount }]),
      ],
    },
    select: { id: true, expense_date: true, amount: true, note: true, reference: true, supplier_id: true, project_id: true, division_id: true, cancelled_at: true },
    orderBy: [{ expense_date: 'desc' }, { id: 'desc' }],
    take: LIMIT,
  })
  const [suppliers, projects, divisions] = await Promise.all([
    supplierNamesById(prisma, org, rows.map((row) => row.supplier_id)),
    projectsById(prisma, org, rows.map((row) => row.project_id)),
    divisionsById(prisma, org, rows.map((row) => row.division_id)),
  ])
  return rows.map((row) => ({
    id: row.id.toString(),
    date: dateOnly(row.expense_date),
    amount: money(row.amount),
    note: row.note,
    reference: row.reference,
    who: row.supplier_id === null ? null : suppliers.get(row.supplier_id.toString()) ?? null,
    site_id: row.project_id.toString(),
    division_id: row.division_id.toString(),
    where: `${projects.get(row.project_id.toString())?.name ?? ''} · ${divisions.get(row.division_id.toString())?.name ?? ''}`,
    cancelled: row.cancelled_at !== null,
  }))
}

// The company's own money and money held for clients: by what it was, who it was for, or the amount
export async function searchMoneyEntries(organizationId: string, text: string, amount: number | null) {
  const org = BigInt(organizationId)
  const active = await prisma.account_books.findMany({ where: { organization_id: org, is_active: true }, select: { id: true } })
  if (active.length === 0) return []
  const rows = await prisma.account_book_entries.findMany({
    where: {
      organization_id: org,
      book_id: { in: active.map((book) => book.id) },
      OR: [{ description: contains(text) }, { category: contains(text) }, ...(amount === null ? [] : [{ amount }])],
    },
    select: { id: true, entry_date: true, amount: true, direction: true, description: true, category: true, book_id: true, cancelled_at: true },
    orderBy: [{ entry_date: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    take: LIMIT,
  })
  const books = await booksById(prisma, org, rows.map((row) => row.book_id))
  return rows.map((row) => ({
    id: row.id.toString(),
    date: row.entry_date ? dateOnly(row.entry_date) : null,
    amount: money(row.amount),
    direction: row.direction as 'in' | 'out',
    description: row.description,
    category: row.category,
    place_id: row.book_id.toString(),
    place_name: books.get(row.book_id.toString())?.name ?? '',
    kind: (books.get(row.book_id.toString())?.kind ?? 'company') as 'company' | 'client',
    cancelled: row.cancelled_at !== null,
  }))
}

// Client payments and the company's share on a site: by their note or amount
export async function searchSiteMoney(organizationId: string, text: string, amount: number | null) {
  const org = BigInt(organizationId)
  const rows = await prisma.site_money_entries.findMany({
    where: { organization_id: org, OR: [{ note: contains(text) }, ...(amount === null ? [] : [{ amount }])] },
    select: { id: true, entry_date: true, amount: true, kind: true, note: true, project_id: true, cancelled_at: true },
    orderBy: [{ entry_date: 'desc' }, { id: 'desc' }],
    take: LIMIT,
  })
  const projects = await projectsById(prisma, org, rows.map((row) => row.project_id))
  return rows.map((row) => ({
    id: row.id.toString(),
    date: dateOnly(row.entry_date),
    amount: money(row.amount),
    kind: row.kind,
    note: row.note,
    site_id: row.project_id.toString(),
    site_name: projects.get(row.project_id.toString())?.name ?? '',
    cancelled: row.cancelled_at !== null,
  }))
}

// For the Suppliers page filters: the sites each supplier has bills on, and the date of their latest bill
export async function selectSuppliersSites(organizationId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.site_expenses.groupBy({
    by: ['supplier_id', 'project_id'],
    where: { organization_id: org, supplier_id: { not: null }, cancelled_at: null },
    _max: { expense_date: true },
  })
  const projects = await projectsById(prisma, org, rows.map((row) => row.project_id))
  return rows.flatMap((row) => (row.supplier_id === null || !row._max.expense_date ? [] : [{
    supplier_id: row.supplier_id.toString(),
    site: projects.get(row.project_id.toString())?.name ?? '',
    last_date: dateOnly(row._max.expense_date),
  }]))
}
