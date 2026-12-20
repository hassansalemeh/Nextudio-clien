import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { booksById, clientNamesById, compareNames, dateOnly, daysBetween, divisionsById, money, projectsById, receiptsWithFile, supplierNamesById, toDate, zero } from './lookups'

// The month-end page: for one month, what each site, each place the company keeps money, each client
// account and the suppliers started with, what moved, and what they ended with - plus the things worth
// a second look. Everything here only reads; cancelled entries never count.
//
// A month is [first, next): from its first day up to, not including, the first day of the month after.

type Sum = { _sum: { amount: Prisma.Decimal | null } }
const total = (rows: Sum[]) => rows.reduce((sum, row) => sum.plus(row._sum.amount ?? 0), zero())
const before = (first: string) => ({ lt: toDate(first) })
const during = (first: string, next: string) => ({ gte: toDate(first), lt: toDate(next) })

// Every month that has anything in it, newest first
export async function selectMonths(organizationId: string) {
  const org = BigInt(organizationId)
  const [bills, payments, siteMoney, entries] = await Promise.all([
    prisma.site_expenses.groupBy({ by: ['expense_date'], where: { organization_id: org } }),
    prisma.supplier_payments.groupBy({ by: ['payment_date'], where: { organization_id: org } }),
    prisma.site_money_entries.groupBy({ by: ['entry_date'], where: { organization_id: org } }),
    prisma.account_book_entries.groupBy({ by: ['entry_date'], where: { organization_id: org, entry_date: { not: null } } }),
  ])
  const days = [...bills.map((row) => row.expense_date), ...payments.map((row) => row.payment_date), ...siteMoney.map((row) => row.entry_date), ...entries.map((row) => row.entry_date!)]
  return [...new Set(days.map((day) => dateOnly(day).slice(0, 7)))].sort().reverse()
}

// Each site's money: in = from the client (and anything else put in); out = paid to suppliers from the
// site's money, plus costs with no supplier; share = what the company took. Same rule as the Sites page.
export async function selectSites(organizationId: string, first: string, next: string) {
  const org = BigInt(organizationId)
  const live = { organization_id: org, cancelled_at: null }
  const moves = (when: Prisma.DateTimeFilter) => Promise.all([
    prisma.site_money_entries.groupBy({ by: ['project_id', 'kind'], where: { ...live, entry_date: when }, _sum: { amount: true } }),
    prisma.supplier_payments.groupBy({ by: ['project_id'], where: { ...live, project_id: { not: null }, payment_date: when }, _sum: { amount: true } }),
    prisma.site_expenses.groupBy({ by: ['project_id'], where: { ...live, supplier_id: null, expense_date: when }, _sum: { amount: true } }),
  ])
  const [sites, earlier, inMonth, costs] = await Promise.all([
    prisma.projects.findMany({ where: { organization_id: org, is_construction_site: true }, select: { id: true, name: true, client_id: true } }),
    moves(before(first)),
    moves(during(first, next)),
    // the receipts dated this month, paid or not
    prisma.site_expenses.groupBy({ by: ['project_id'], where: { ...live, expense_date: during(first, next) }, _sum: { amount: true } }),
  ])
  const clients = await clientNamesById(prisma, org, sites.map((site) => site.client_id))

  const figures = ([byKind, suppliersPaid, costsPaid]: Awaited<ReturnType<typeof moves>>, site: bigint) => {
    const kind = (...names: string[]) => total(byKind.filter((row) => row.project_id === site && names.includes(row.kind)))
    return {
      money_in: kind('client_in', 'from_company', 'other_in'),
      money_out: kind('other_out').plus(total(suppliersPaid.filter((row) => row.project_id === site))).plus(total(costsPaid.filter((row) => row.project_id === site))),
      share: kind('to_company'),
    }
  }
  return sites
    .sort((a, b) => compareNames(a.name, b.name))
    .map((site) => {
      const past = figures(earlier, site.id)
      const now = figures(inMonth, site.id)
      const start = past.money_in.minus(past.money_out).minus(past.share)
      return {
        id: site.id.toString(),
        name: site.name,
        client_name: clients.get(site.client_id.toString()) ?? '',
        start: money(start),
        money_in: money(now.money_in),
        money_out: money(now.money_out),
        share: money(now.share),
        end: money(start.plus(now.money_in).minus(now.money_out).minus(now.share)),
        costs: money(total(costs.filter((row) => row.project_id === site.id))),
      }
    })
}

// Each place the company keeps money, and each account held for a client. Entries with no date are
// counted from the very start - the same way their own statement lists them first - so the latest
// figures are exact and earlier months are approximate. How many there are is returned so the page says so.
export async function selectBooks(organizationId: string, first: string, next: string) {
  const org = BigInt(organizationId)
  const live = { organization_id: org, cancelled_at: null }
  const byDirection = (when: Prisma.DateTimeNullableFilter | null) =>
    prisma.account_book_entries.groupBy({ by: ['book_id', 'direction'], where: { ...live, entry_date: when }, _sum: { amount: true }, _count: { _all: true } })
  const [books, earlier, undated, inMonth] = await Promise.all([
    prisma.account_books.findMany({ where: { organization_id: org, is_active: true }, select: { id: true, name: true, kind: true } }),
    byDirection(before(first)),
    byDirection(null),
    byDirection(during(first, next)),
  ])
  return books
    // the company's own places first, then the accounts held for clients, each in the order they were added
    .sort((a, b) => (a.kind === b.kind ? (a.id < b.id ? -1 : 1) : a.kind > b.kind ? -1 : 1))
    .map((book) => {
      const side = (rows: typeof earlier, direction: string) => total(rows.filter((row) => row.book_id === book.id && row.direction === direction))
      const net = (rows: typeof earlier) => side(rows, 'in').minus(side(rows, 'out'))
      const start = net(earlier).plus(net(undated))
      return {
        id: book.id.toString(),
        name: book.name,
        kind: book.kind as 'company' | 'client',
        start: money(start),
        money_in: money(side(inMonth, 'in')),
        money_out: money(side(inMonth, 'out')),
        end: money(start.plus(side(inMonth, 'in')).minus(side(inMonth, 'out'))),
        undated: undated.filter((row) => row.book_id === book.id).reduce((count, row) => count + row._count._all, 0),
        undated_net: money(net(undated)),
      }
    })
}

// What each supplier was owed at the start, what they billed and were paid in the month, and the end
export async function selectSuppliers(organizationId: string, first: string, next: string) {
  const org = BigInt(organizationId)
  const live = { organization_id: org, cancelled_at: null }
  const billed = (when: Prisma.DateTimeFilter) => prisma.site_expenses.groupBy({ by: ['supplier_id'], where: { ...live, supplier_id: { not: null }, expense_date: when }, _sum: { amount: true } })
  const paid = (when: Prisma.DateTimeFilter) => prisma.supplier_payments.groupBy({ by: ['supplier_id'], where: { ...live, payment_date: when }, _sum: { amount: true } })
  const [suppliers, billedBefore, paidBefore, billedMonth, paidMonth] = await Promise.all([
    prisma.suppliers.findMany({ where: { organization_id: org }, select: { id: true, name: true } }),
    billed(before(first)),
    paid(before(first)),
    billed(during(first, next)),
    paid(during(first, next)),
  ])
  const of = (rows: (Sum & { supplier_id: bigint | null })[], supplier: bigint) => total(rows.filter((row) => row.supplier_id === supplier))
  return suppliers
    .sort((a, b) => compareNames(a.name, b.name))
    .map((supplier) => {
      const start = of(billedBefore, supplier.id).minus(of(paidBefore, supplier.id))
      const billedNow = of(billedMonth, supplier.id)
      const paidNow = of(paidMonth, supplier.id)
      return { id: supplier.id.toString(), name: supplier.name, start: money(start), billed: money(billedNow), paid: money(paidNow), end: money(start.plus(billedNow).minus(paidNow)) }
    })
}

const RECEIPT_SELECT = { id: true, expense_date: true, amount: true, supplier_id: true, project_id: true, division_id: true } satisfies Prisma.site_expensesSelect
type Receipt = Prisma.site_expensesGetPayload<{ select: typeof RECEIPT_SELECT }>

// Receipt lines as the page shows them: who, and where (site · division)
async function receiptLines(organizationId: bigint, rows: Receipt[]) {
  const [suppliers, projects, divisions] = await Promise.all([
    supplierNamesById(prisma, organizationId, rows.map((row) => row.supplier_id)),
    projectsById(prisma, organizationId, rows.map((row) => row.project_id)),
    divisionsById(prisma, organizationId, rows.map((row) => row.division_id)),
  ])
  return rows.map((row) => ({
    id: row.id.toString(),
    date: dateOnly(row.expense_date),
    amount: money(row.amount),
    who: row.supplier_id === null ? null : suppliers.get(row.supplier_id.toString()) ?? null,
    site_id: row.project_id.toString(),
    division_id: row.division_id.toString(),
    where: `${projects.get(row.project_id.toString())?.name ?? ''} · ${divisions.get(row.division_id.toString())?.name ?? ''}`,
  }))
}

// Receipts entered in the app, dated in the month, that still have no photo or PDF
export async function selectMissingInMonth(organizationId: string, first: string, next: string) {
  const org = BigInt(organizationId)
  const entered = await prisma.site_expenses.findMany({
    where: { organization_id: org, cancelled_at: null, import_batch: null, expense_date: during(first, next) },
    select: RECEIPT_SELECT,
    orderBy: [{ expense_date: 'asc' }, { id: 'asc' }],
  })
  const withFile = await receiptsWithFile(prisma, org, entered.map((row) => row.id))
  return receiptLines(org, entered.filter((row) => !withFile.has(row.id.toString())))
}

// Two receipts that could be the same one entered twice: the same supplier, site, division and amount
// within three days of each other. Only the later one is listed, when it is dated in the month.
export async function selectTwins(organizationId: string, first: string, next: string) {
  const org = BigInt(organizationId)
  // the month's receipts, and the three days before it (an earlier twin may sit there)
  const rows = await prisma.site_expenses.findMany({
    where: { organization_id: org, cancelled_at: null, supplier_id: { not: null }, expense_date: { gte: new Date(toDate(first).getTime() - 3 * 86_400_000), lt: toDate(next) } },
    select: RECEIPT_SELECT,
    orderBy: [{ expense_date: 'asc' }, { id: 'asc' }],
  })
  const monthStart = toDate(first)
  const later: { row: Receipt; other: Date }[] = []
  // rows are oldest first, so everything before a row in the list is "earlier" than it
  const seen = new Map<string, Receipt[]>()
  for (const row of rows) {
    const key = `${row.supplier_id}|${row.project_id}|${row.division_id}|${row.amount.toFixed(2)}`
    const earlier = seen.get(key) ?? []
    // the nearest earlier one is the one named on the page
    const twin = [...earlier].reverse().find((other) => daysBetween(row.expense_date, other.expense_date) <= 3)
    if (twin && row.expense_date >= monthStart) later.push({ row, other: twin.expense_date })
    seen.set(key, [...earlier, row])
  }
  const lines = await receiptLines(org, later.map((item) => item.row))
  return lines.map((line, index) => ({ ...line, other_date: dateOnly(later[index].other) }))
}

// Everything dated in the month that was cancelled, with the reason given
export async function selectCancelled(organizationId: string, first: string, next: string) {
  const org = BigInt(organizationId)
  const gone = { organization_id: org, cancelled_at: { not: null } }
  const [bills, payments, siteMoney, entries] = await Promise.all([
    prisma.site_expenses.findMany({ where: { ...gone, expense_date: during(first, next) }, select: { expense_date: true, amount: true, supplier_id: true, project_id: true, cancel_reason: true } }),
    // a payment cancelled together with its receipt is already told by that receipt
    prisma.supplier_payments.findMany({ where: { ...gone, site_expense_id: null, payment_date: during(first, next) }, select: { payment_date: true, amount: true, supplier_id: true, cancel_reason: true } }),
    prisma.site_money_entries.findMany({ where: { ...gone, entry_date: during(first, next) }, select: { entry_date: true, amount: true, project_id: true, cancel_reason: true } }),
    // a share cancelled on its site is already told by that site entry
    prisma.account_book_entries.findMany({ where: { ...gone, site_money_entry_id: null, entry_date: during(first, next) }, select: { entry_date: true, amount: true, book_id: true, cancel_reason: true } }),
  ])
  const [suppliers, projects, books] = await Promise.all([
    supplierNamesById(prisma, org, [...bills.map((row) => row.supplier_id), ...payments.map((row) => row.supplier_id)]),
    projectsById(prisma, org, [...bills.map((row) => row.project_id), ...siteMoney.map((row) => row.project_id)]),
    booksById(prisma, org, entries.map((row) => row.book_id)),
  ])
  const projectName = (id: bigint) => projects.get(id.toString())?.name ?? null
  const lines = [
    ...bills.map((row) => ({ what: 'Receipt', day: row.expense_date, amount: row.amount, label: (row.supplier_id === null ? null : suppliers.get(row.supplier_id.toString())) ?? projectName(row.project_id), reason: row.cancel_reason })),
    ...payments.map((row) => ({ what: 'Payment', day: row.payment_date, amount: row.amount, label: suppliers.get(row.supplier_id.toString()) ?? null, reason: row.cancel_reason })),
    ...siteMoney.map((row) => ({ what: 'Site money', day: row.entry_date, amount: row.amount, label: projectName(row.project_id), reason: row.cancel_reason })),
    ...entries.map((row) => ({ what: 'Money entry', day: row.entry_date!, amount: row.amount, label: books.get(row.book_id.toString())?.name ?? null, reason: row.cancel_reason })),
  ]
  return lines
    .sort((a, b) => a.day.getTime() - b.day.getTime() || (a.what < b.what ? -1 : a.what > b.what ? 1 : 0))
    .map((row) => ({ what: row.what, date: dateOnly(row.day), amount: money(row.amount), label: row.label, reason: row.reason }))
}
