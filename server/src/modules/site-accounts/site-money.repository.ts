import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { type Db, booksById, clientNamesById, compareNames, dateOnly, money, projectsById, receiptsWithFile, supplierNamesById, toDate, zero } from './lookups'

export type SiteMoneyKind = 'client_in' | 'to_company' | 'from_company' | 'other_in' | 'other_out'

// The money of every site (or of one), cancelled entries never counted. See the migration for what
// counts as paid in, paid out and the company's share.
export async function selectSiteMoneyTotals(organizationId: string, projectId: string | null = null) {
  const org = BigInt(organizationId)
  const only = projectId === null ? {} : { project_id: BigInt(projectId) }
  const [sites, byKind, suppliersPaid, costsPaid] = await Promise.all([
    prisma.projects.findMany({ where: { organization_id: org, is_construction_site: true, ...(projectId === null ? {} : { id: BigInt(projectId) }) }, select: { id: true } }),
    prisma.site_money_entries.groupBy({ by: ['project_id', 'kind'], where: { organization_id: org, cancelled_at: null, ...only }, _sum: { amount: true } }),
    // paid to suppliers out of the site's money
    prisma.supplier_payments.groupBy({ by: ['project_id'], where: { organization_id: org, cancelled_at: null, project_id: projectId === null ? { not: null } : BigInt(projectId) }, _sum: { amount: true } }),
    // costs with no supplier: paid on the spot from the site's money
    prisma.site_expenses.groupBy({ by: ['project_id'], where: { organization_id: org, supplier_id: null, cancelled_at: null, ...only }, _sum: { amount: true } }),
  ])
  const sumOf = (rows: { project_id: bigint | null; _sum: { amount: Prisma.Decimal | null } }[], id: bigint) =>
    rows.filter((row) => row.project_id === id).reduce((total, row) => total.plus(row._sum.amount ?? 0), zero())
  return sites.map((site) => {
    const kind = (name: SiteMoneyKind) => sumOf(byKind.filter((row) => row.kind === name), site.id)
    const paidIn = kind('client_in').plus(kind('from_company')).plus(kind('other_in'))
    const paidOut = sumOf(suppliersPaid, site.id).plus(sumOf(costsPaid, site.id)).plus(kind('other_out'))
    return {
      project_id: site.id.toString(),
      client_paid: money(kind('client_in')),
      // everything that came in: the client's money, plus anything the company or anyone else put in
      paid_in: money(paidIn),
      // what actually went out to suppliers and on costs
      paid_out: money(paidOut),
      // the company's share, less anything it put back
      company_share: money(kind('to_company').minus(kind('from_company'))),
      left: money(paidIn.minus(paidOut).minus(kind('to_company'))),
    }
  })
}

export async function selectSiteMoneyEntries(organizationId: string, projectId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.site_money_entries.findMany({
    where: { organization_id: org, project_id: BigInt(projectId) },
    select: { id: true, kind: true, amount: true, entry_date: true, note: true, cancelled_at: true, cancel_reason: true },
    orderBy: [{ entry_date: 'asc' }, { created_at: 'asc' }, { id: 'asc' }],
  })
  // for the company share: the place it went into, when that was recorded
  const shares = rows.length === 0 ? [] : await prisma.account_book_entries.findMany({
    where: { organization_id: org, site_money_entry_id: { in: rows.map((row) => row.id) } },
    select: { site_money_entry_id: true, book_id: true },
  })
  const books = await booksById(prisma, org, shares.map((share) => share.book_id))
  const placeOf = new Map(shares.map((share) => [share.site_money_entry_id!.toString(), books.get(share.book_id.toString())?.name ?? null]))
  return rows.map((row) => ({
    id: row.id.toString(),
    kind: row.kind as SiteMoneyKind,
    amount: money(row.amount),
    date: dateOnly(row.entry_date),
    note: row.note,
    place_name: placeOf.get(row.id.toString()) ?? null,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
  }))
}

export async function insertSiteMoneyEntry(
  tx: Prisma.TransactionClient,
  organizationId: string,
  projectId: string,
  input: { kind: SiteMoneyKind; amount: number; entry_date: string; note: string | null },
  userId: string
) {
  const row = await tx.site_money_entries.create({
    data: { organization_id: BigInt(organizationId), project_id: BigInt(projectId), kind: input.kind, amount: input.amount, entry_date: toDate(input.entry_date), note: input.note, created_by_user_id: BigInt(userId) },
    select: { id: true },
  })
  return row.id.toString()
}

// The company's share going into one of its own places: one entry there, tied to the site entry
export async function insertShareIntoPlace(
  tx: Prisma.TransactionClient,
  organizationId: string,
  placeId: string,
  siteMoneyEntryId: string,
  input: { amount: number; entry_date: string; description: string; category: string },
  userId: string
) {
  await tx.account_book_entries.create({
    data: {
      organization_id: BigInt(organizationId),
      book_id: BigInt(placeId),
      direction: 'in',
      amount: input.amount,
      entry_date: toDate(input.entry_date),
      description: input.description,
      category: input.category,
      created_by_user_id: BigInt(userId),
      site_money_entry_id: BigInt(siteMoneyEntryId),
    },
  })
}

export async function updateShareInPlaceCancelled(tx: Prisma.TransactionClient, organizationId: string, siteMoneyEntryId: string, userId: string, reason: string) {
  await tx.account_book_entries.updateMany({
    where: { organization_id: BigInt(organizationId), site_money_entry_id: BigInt(siteMoneyEntryId), cancelled_at: null },
    data: { cancelled_at: new Date(), cancelled_by: BigInt(userId), cancel_reason: reason },
  })
}

// The places the company keeps its own money, for the "where did it go?" choice
export async function selectPlaces(organizationId: string) {
  const rows = await prisma.account_books.findMany({ where: { organization_id: BigInt(organizationId), kind: 'company', is_active: true }, select: { id: true, name: true } })
  return rows.sort((a, b) => compareNames(a.name, b.name)).map((row) => ({ id: row.id.toString(), name: row.name }))
}

export async function selectSiteMoneyEntryState(tx: Prisma.TransactionClient, organizationId: string, entryId: string) {
  return tx.site_money_entries.findFirst({ where: { id: BigInt(entryId), organization_id: BigInt(organizationId) }, select: { cancelled_at: true } })
}

// Cancels it only if it is not cancelled yet, and says whether it did: when two people cancel the same
// entry at the same moment, the database lets exactly one of them through
export async function updateSiteMoneyEntryCancelled(tx: Prisma.TransactionClient, organizationId: string, entryId: string, userId: string, reason: string) {
  const result = await tx.site_money_entries.updateMany({
    where: { id: BigInt(entryId), organization_id: BigInt(organizationId), cancelled_at: null },
    data: { cancelled_at: new Date(), cancelled_by: BigInt(userId), cancel_reason: reason },
  })
  return result.count === 1
}

// Every receipt filed under one division of one site, newest first
export async function selectDivisionReceipts(organizationId: string, projectId: string, divisionId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.site_expenses.findMany({
    where: { organization_id: org, project_id: BigInt(projectId), division_id: BigInt(divisionId) },
    select: { id: true, expense_date: true, amount: true, supplier_id: true, reference: true, note: true, cancelled_at: true, cancel_reason: true },
    orderBy: [{ expense_date: 'desc' }, { created_at: 'desc' }, { id: 'desc' }],
  })
  const [suppliers, withFile] = await Promise.all([
    supplierNamesById(prisma, org, rows.map((row) => row.supplier_id)),
    receiptsWithFile(prisma, org, rows.map((row) => row.id)),
  ])
  return rows.map((row) => ({
    id: row.id.toString(),
    date: dateOnly(row.expense_date),
    amount: money(row.amount),
    supplier_id: row.supplier_id === null ? null : row.supplier_id.toString(),
    supplier_name: row.supplier_id === null ? null : suppliers.get(row.supplier_id.toString()) ?? null,
    reference: row.reference,
    note: row.note,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
    has_file: withFile.has(row.id.toString()),
  }))
}

export async function selectSite(db: Db, organizationId: string, projectId: string) {
  const org = BigInt(organizationId)
  const row = await db.projects.findFirst({ where: { id: BigInt(projectId), organization_id: org }, select: { id: true, name: true, client_id: true, is_construction_site: true } })
  if (!row || !row.is_construction_site) return null
  const clients = await clientNamesById(db, org, [row.client_id])
  return { id: row.id.toString(), name: row.name, client_name: clients.get(row.client_id.toString()) ?? '' }
}

export async function selectCompanyName(organizationId: string) {
  const row = await prisma.organizations.findUnique({ where: { id: BigInt(organizationId) }, select: { name: true } })
  return row?.name ?? 'The company'
}

// The sites a supplier has bills on: where a payment to them can come out of
export async function selectSupplierSites(organizationId: string, supplierId: string) {
  const org = BigInt(organizationId)
  const used = await prisma.site_expenses.findMany({
    where: { organization_id: org, supplier_id: BigInt(supplierId), cancelled_at: null },
    select: { project_id: true },
    distinct: ['project_id'],
  })
  const projects = await projectsById(prisma, org, used.map((row) => row.project_id))
  return [...projects.values()].sort((a, b) => compareNames(a.name, b.name)).map((row) => ({ id: row.id.toString(), name: row.name }))
}
