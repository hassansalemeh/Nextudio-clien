import { prisma } from '../../db'
import { HttpError } from '../../shared'
import { cents, dateOnly, type Db, fromCents, LIVE_ENTRY, sourceTypeOf } from './books.shared'
import { DIVISIONS, divisionLabel, divisionOf, type DivisionFacts, type DivisionLine, guessDivision, isDivision, isListed, unassignedNames } from './divisions'

// Site costs by construction division: what the screens ask. The rule itself is in divisions.ts; this file reads
// the lines it is applied to. Nothing here stores a division: a line keeps one only when somebody chose it (Money
// out, when the line is saved or edited).

async function unassignedOf(organizationId: string, db: Db = prisma) {
  const row = await db.books_settings.findUnique({ where: { organization_id: BigInt(organizationId) }, select: { division_unassigned: true } })
  return unassignedNames(row?.division_unassigned)
}

// The 21 divisions, in their order
export function listDivisions() {
  return { divisions: DIVISIONS.map(([code, name]) => ({ code, name, label: divisionLabel(code) })) }
}

// What is kept on a money-out line for the division chosen in its form. Only an account that sorts its site costs
// by division keeps one. "None" is kept on a line of the imported closed books (so that it is not worked out
// again); on any other line it is simply not set.
export function divisionToStore(chosen: string | null | undefined, place: { by_division: boolean | null }, history: boolean): string | null {
  if (chosen === null || chosen === undefined || place.by_division !== true) return null
  if (chosen !== '' && !isDivision(chosen)) throw new HttpError(400, 'That division does not exist')
  return chosen === '' && !history ? null : chosen
}


type Payee = { supplier_id: bigint | null; employee_id: bigint | null; counterparty_name: string | null }

// who was paid, and the service on the supplier's card
async function payees(organizationId: string, rows: Payee[], db: Db = prisma) {
  const org = BigInt(organizationId)
  const ids = (pick: (row: Payee) => bigint | null) => [...new Set(rows.map(pick).filter((id): id is bigint => id !== null))]
  const [suppliers, employees] = await Promise.all([
    db.suppliers.findMany({ where: { organization_id: org, id: { in: ids((row) => row.supplier_id) } }, select: { id: true, name: true, trade: true } }),
    db.employees.findMany({ where: { organization_id: org, id: { in: ids((row) => row.employee_id) } }, select: { id: true, full_name: true } }),
  ])
  const supplierOf = new Map(suppliers.map((row) => [row.id.toString(), row]))
  const employeeOf = new Map(employees.map((row) => [row.id.toString(), row.full_name]))
  return (row: Payee) => {
    const supplier = row.supplier_id === null ? null : (supplierOf.get(row.supplier_id.toString()) ?? null)
    // the name written on the line itself comes first, as everywhere in Books
    const who = row.counterparty_name ?? supplier?.name ?? (row.employee_id === null ? null : employeeOf.get(row.employee_id.toString())) ?? ''
    return { who, service: supplier?.trade ?? '' }
  }
}

const ENTRY_FACTS = {
  id: true,
  entry_date: true,
  kind: true,
  description: true,
  division: true,
  source_part: true,
  source_label: true,
  import_source: true,
  source_type: true,
  counterparty_name: true,
  supplier_id: true,
  employee_id: true,
  category: { select: { name: true, direction: true, to_project_account: true } },
} as const

type EntryFacts = {
  kind: string
  description: string
  division: string | null
  source_part: string | null
  import_source: string | null
  source_type: string | null
  category: { name: string; direction: string; to_project_account: boolean } | null
}

function lineOf(entry: EntryFacts, payee: { who: string; service: string }): DivisionLine {
  const typed = sourceTypeOf(entry)
  return {
    stored: entry.division,
    history: entry.source_part === 'history',
    moneyOut: entry.kind === 'money_out',
    // a line of the imported books is a site cost by the type they gave it; a line made in Books by its category
    type: typed ?? entry.category?.name ?? '',
    siteCost: entry.source_part === null && entry.kind === 'money_out' && entry.category?.direction === 'out' && entry.category.to_project_account === true,
    who: payee.who,
    description: entry.description,
    service: payee.service,
  }
}

type GuessQuery = { entry_id: string | null; account_id: string | null; category_id: string | null; supplier_id: string | null; employee_id: string | null; who: string | null; description: string | null }

// The division the Money out form shows before one is chosen: of a line that is being edited (the one it has, else
// the one the rule gives), or of the line that is being typed (the account, the category and who was picked).
export async function guessFor(organizationId: string, query: GuessQuery) {
  const org = BigInt(organizationId)
  const unassigned = await unassignedOf(organizationId)
  if (query.entry_id) {
    const entry = await prisma.books_entries.findFirst({ where: { organization_id: org, id: BigInt(query.entry_id) }, select: { ...ENTRY_FACTS, lines: { where: { credit: { gt: 0 }, account: { by_division: true } }, select: { id: true }, take: 1 } } })
    if (!entry) throw new HttpError(404, 'Entry not found')
    if (entry.lines.length === 0) return { division: '' }
    const payee = (await payees(organizationId, [entry]))(entry)
    return { division: divisionOf(lineOf(entry, payee), unassigned) }
  }
  if (!query.account_id || !query.category_id) return { division: '' }
  const [place, category] = await Promise.all([
    prisma.books_accounts.findFirst({ where: { organization_id: org, id: BigInt(query.account_id) }, select: { by_division: true } }),
    prisma.books_categories.findFirst({ where: { organization_id: org, id: BigInt(query.category_id) }, select: { name: true, direction: true, to_project_account: true } }),
  ])
  if (!place || place.by_division !== true || !category) return { division: '' }
  const picked = { supplier_id: query.supplier_id ? BigInt(query.supplier_id) : null, employee_id: query.employee_id ? BigInt(query.employee_id) : null, counterparty_name: query.who }
  const payee = (await payees(organizationId, [picked]))(picked)
  const facts: DivisionFacts = { type: category.name, siteCost: category.direction === 'out' && category.to_project_account, who: payee.who, description: query.description ?? '', service: payee.service }
  return { division: guessDivision(facts, unassigned) }
}

// Every payment out of the accounts that sort their site costs by division (one of them, or all), by division:
// what each account paid, how many payments, the total, and the payments themselves. Reversed lines are left out.
// Every date counts: the table is of the whole books, whatever dates a screen shows.
export async function divisionReport(organizationId: string, accountId: string | null) {
  const org = BigInt(organizationId)
  const accounts = await prisma.books_accounts.findMany({
    where: { organization_id: org, kind: 'money', project_id: { not: null }, by_division: true, ...(accountId ? { id: BigInt(accountId) } : {}) },
    select: { id: true, name: true, code: true },
    orderBy: { id: 'asc' },
  })
  const first = await prisma.books_entries.findFirst({ where: { organization_id: org, ...LIVE_ENTRY }, orderBy: { entry_date: 'asc' }, select: { entry_date: true } })
  const answer = {
    since: first ? dateOnly(first.entry_date) : null,
    accounts: accounts.map((account) => ({ id: account.id.toString(), name: account.name, code: account.code })),
    rows: [] as { division: string; label: string; amounts: Record<string, string>; payments: number; total: string; lines: { entry_id: string; date: string; account_id: string; account: string; who: string; description: string; amount: string }[] }[],
    totals: { amounts: {} as Record<string, string>, payments: 0, total: '0.00' },
  }
  if (accounts.length === 0) return answer
  const unassigned = await unassignedOf(organizationId)
  const paid = await prisma.books_entry_lines.findMany({
    where: { organization_id: org, account_id: { in: accounts.map((account) => account.id) }, credit: { gt: 0 }, entry: LIVE_ENTRY },
    select: { account_id: true, credit: true, entry: { select: ENTRY_FACTS } },
    orderBy: [{ entry: { entry_date: 'asc' } }, { entry_id: 'asc' }, { id: 'asc' }],
  })
  const payeeOf = await payees(organizationId, paid.map((line) => line.entry))
  const nameOf = new Map(accounts.map((account) => [account.id.toString(), account.name]))
  const order = new Map(accounts.map((account, index) => [account.id.toString(), index]))
  const groups = new Map<string, { cents: Map<string, number>; lines: (typeof answer.rows)[number]['lines'] }>()
  for (const row of paid) {
    const payee = payeeOf(row.entry)
    const line = lineOf(row.entry, payee)
    const division = divisionOf(line, unassigned)
    if (!isListed(line, division, unassigned)) continue
    const account = row.account_id.toString()
    const group = groups.get(division) ?? { cents: new Map<string, number>(), lines: [] }
    group.cents.set(account, (group.cents.get(account) ?? 0) + cents(row.credit))
    // a line without words of its own does not repeat who it was paid to or its type
    const said = row.entry.description
    const description = said === payee.who || said === line.type || said === row.entry.source_label || said === row.entry.category?.name ? '' : said
    group.lines.push({ entry_id: row.entry.id.toString(), date: dateOnly(row.entry.entry_date), account_id: account, account: nameOf.get(account) ?? '', who: payee.who, description, amount: fromCents(cents(row.credit)) })
    groups.set(division, group)
  }
  // the divisions in their order, "Not assigned" last
  const keys = [...groups.keys()].sort((a, b) => (a || '99').localeCompare(b || '99'))
  const sumOf = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0)
  const totals = new Map<string, number>()
  for (const key of keys) {
    const group = groups.get(key)!
    for (const [account, value] of group.cents) totals.set(account, (totals.get(account) ?? 0) + value)
    answer.rows.push({
      division: key,
      label: divisionLabel(key),
      amounts: Object.fromEntries([...group.cents].map(([account, value]) => [account, fromCents(value)])),
      payments: group.lines.length,
      total: fromCents(sumOf(group.cents.values())),
      // by date; on one day, the accounts in their order
      lines: group.lines.sort((a, b) => a.date.localeCompare(b.date) || (order.get(a.account_id) ?? 0) - (order.get(b.account_id) ?? 0)),
    })
  }
  answer.totals = { amounts: Object.fromEntries([...totals].map(([account, value]) => [account, fromCents(value)])), payments: answer.rows.reduce((total, row) => total + row.payments, 0), total: fromCents(sumOf(totals.values())) }
  return answer
}
