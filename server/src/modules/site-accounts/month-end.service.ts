import * as repository from './month-end.repository'

const sum = (values: string[]) => values.reduce((total, value) => total + Number(value), 0).toFixed(2)

// The month-end page for one month ('YYYY-MM'; with none, the latest month that has anything).
// Four tables that each read "started with, came in, went out, ended with", then the list of things
// worth a second look. Every figure is worked out from the same entries the other pages show.
export async function loadMonthEnd(organizationId: string, asked: string | null) {
  const months = await repository.selectMonths(organizationId)
  const month = asked ?? months[0] ?? new Date().toISOString().slice(0, 7)
  const [year, monthNumber] = month.split('-').map(Number)
  const first = `${month}-01`
  const next = monthNumber === 12 ? `${year + 1}-01-01` : `${year}-${String(monthNumber + 1).padStart(2, '0')}-01`

  const [sites, books, suppliers, missing, twins, cancelled] = await Promise.all([
    repository.selectSites(organizationId, first, next),
    repository.selectBooks(organizationId, first, next),
    repository.selectSuppliers(organizationId, first, next),
    repository.selectMissingInMonth(organizationId, first, next),
    repository.selectTwins(organizationId, first, next),
    repository.selectCancelled(organizationId, first, next),
  ])

  const places = books.filter((book) => book.kind === 'company')
  const clientAccounts = books.filter((book) => book.kind === 'client')
  const totals = <T extends { start: string; end: string }>(rows: T[], keys: (keyof T)[]) =>
    Object.fromEntries([['start', sum(rows.map((row) => row.start))], ['end', sum(rows.map((row) => row.end))], ...keys.map((key) => [key, sum(rows.map((row) => String(row[key])))])])

  // only the suppliers something happened with, or who are not settled, are worth a line
  const supplierLines = suppliers.filter((supplier) => Number(supplier.billed) !== 0 || Number(supplier.paid) !== 0 || Number(supplier.end) !== 0)
  const owed = (value: string) => Math.max(Number(value), 0)

  return {
    month,
    months,
    sites,
    site_totals: totals(sites, ['money_in', 'money_out', 'share', 'costs']),
    places,
    place_totals: totals(places, ['money_in', 'money_out']),
    client_accounts: clientAccounts,
    suppliers: supplierLines,
    supplier_totals: {
      // what the company owes: a supplier paid in advance does not reduce it
      owed_start: suppliers.reduce((total, supplier) => total + owed(supplier.start), 0).toFixed(2),
      billed: sum(suppliers.map((supplier) => supplier.billed)),
      paid: sum(suppliers.map((supplier) => supplier.paid)),
      owed_end: suppliers.reduce((total, supplier) => total + owed(supplier.end), 0).toFixed(2),
    },
    checks: {
      // receipts entered this month with no photo or PDF yet
      missing_receipts: missing,
      // could be the same receipt entered twice
      twins,
      // sites that paid out more than they have received
      sites_overspent: sites.filter((site) => Number(site.end) < 0).map((site) => ({ id: site.id, name: site.name, end: site.end })),
      // suppliers who have been paid more than they billed
      suppliers_in_advance: suppliers.filter((supplier) => Number(supplier.end) < 0).map((supplier) => ({ id: supplier.id, name: supplier.name, end: supplier.end })),
      // entries with no date: counted from the very start, so months before the latest are approximate
      undated: books.filter((book) => book.undated > 0).map((book) => ({ id: book.id, name: book.name, entries: book.undated, net: book.undated_net })),
      cancelled,
    },
  }
}
