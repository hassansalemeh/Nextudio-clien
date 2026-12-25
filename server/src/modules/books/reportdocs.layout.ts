import { prisma } from '../../db'
import { cents, dateOnly, DEBIT_KINDS } from './books.shared'
import type { DocumentQuery, ReportDocument, ReportSection } from './reportdocs.service'
import * as reportsRepository from './reports.repository'
import { accountStatement, moneyAccounts, trialBalance } from './reports.service'

// The six reports of the Reports screen, laid out as the books the admin kept lay them out: one table per report,
// with heading rows ('h'), total rows ('t') and quieter rows ('s'). Amounts carry "$" and a minus is in brackets.
// The page shows these rows and the PDF prints the very same rows.

type Row = { cells: string[]; kind?: 'h' | 't' | 's' }
type Range = { from: string | null; to: string }

const usd = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const dollars = (valueInCents: number) => `$${usd.format(Math.abs(valueInCents) / 100)}`
const signed = (valueInCents: number) => (valueInCents < 0 ? `(${dollars(valueInCents)})` : dollars(valueInCents))
const sumOf = (values: number[]) => values.reduce((total, value) => total + value, 0)
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const monthOf = (date: string) => MONTHS[Number(date.slice(5, 7)) - 1] ?? ''
// "December 25, 2026", "25 Dec 2026" and "Dec 25, 2026"
const longDate = (date: string) => `${monthOf(date)} ${Number(date.slice(8, 10))}, ${date.slice(0, 4)}`
const shortDate = (date: string) => `${Number(date.slice(8, 10))} ${monthOf(date).slice(0, 3)} ${date.slice(0, 4)}`
const shortDateMonthFirst = (date: string) => `${monthOf(date).slice(0, 3)} ${Number(date.slice(8, 10))}, ${date.slice(0, 4)}`
const today = () => new Date().toISOString().slice(0, 10)
const period = (range: Range) => (range.from ? `${shortDate(range.from)} to ${shortDate(range.to)}` : `Up to ${shortDate(range.to)}`)
const rangeOf = (query: DocumentQuery): Range => ({ from: query.from, to: query.to ?? today() })
const heading = (text: string, columns: number): Row => ({ cells: [text, ...Array(columns - 1).fill('')], kind: 'h' })

// "A", "A and B", "A, B and C"
const listOf = (names: string[]) => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// "2026-12-01" -> "Dec 1, 2026"
const dayName = (day: string) => `${MONTHS_SHORT[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}, ${day.slice(0, 4)}`

function table(columns: ReportSection['columns'], rows: Row[], note: string): ReportSection {
  return { columns, rows: rows.map((row) => row.cells), kinds: rows.map((row) => row.kind ?? ''), note }
}

const NAME_AND_AMOUNT = [{ label: '' }, { label: 'USD', right: true }]

// ---- trial balance ----

export async function trialBalanceDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const to = query.as_of ?? query.to ?? today()
  const report = await trialBalance(organizationId, to)
  const rows: Row[] = report.accounts.map((account) => ({ cells: [account.code, account.name, Number(account.debit) ? dollars(cents(account.debit)) : '', Number(account.credit) ? dollars(cents(account.credit)) : ''] }))
  rows.push({ cells: ['', 'Total', dollars(cents(report.total_debit)), dollars(cents(report.total_credit))], kind: 't' })
  const columns = [{ label: 'Account' }, { label: 'Name' }, { label: 'Debit', right: true }, { label: 'Credit', right: true }]
  return { name: 'trial-balance', title: 'Trial balance', subtitle: `As at ${longDate(to)}`, sections: [table(columns, rows, report.balanced ? 'Debits equal credits: the books balance.' : 'Not balanced: check the entries.')] }
}

// ---- profit and loss ----

// What each account earned (plus) or cost (minus) between two dates, in the order the report prints them: fees
// with the largest first; the staff, then the other costs with the largest first, then the sub-consultants; the
// costs paid for clients less what clients paid back; and the partners' accounts.
async function results(organizationId: string, range: { from: string | null; to: string | null }) {
  const accounts = await reportsRepository.selectAccountList(organizationId)
  const sums = await reportsRepository.selectSumsByAccount(organizationId, range)
  const ofKind = (kind: string) =>
    accounts
      .filter((account) => account.kind === kind)
      .map((account) => ({ name: account.name, group: account.report_group, amount: (sums.get(account.id)?.credit ?? 0) - (sums.get(account.id)?.debit ?? 0) }))
      .filter((row) => row.amount !== 0)
  const income = ofKind('income').sort((x, y) => y.amount - x.amount)
  const costs = ofKind('expense')
  const staff = costs.filter((row) => row.group === 'staff')
  const subConsultants = costs.filter((row) => row.group === 'sub_consultants')
  const office = costs.filter((row) => row.group !== 'staff' && row.group !== 'sub_consultants').sort((x, y) => x.amount - y.amount)
  const clientCosts = sumOf(ofKind('pass_through').map((row) => row.amount))
  // Partners: what was paid to them (the debits of their accounts) comes off the result; what they put in (the
  // credits) is their own money coming in, shown apart. Live lines only, so a reversed line is neither.
  const live = await reportsRepository.selectSumsByAccount(organizationId, range, true)
  const partners = accounts.filter((account) => account.kind === 'partners').map((account) => ({ name: account.name, paid: live.get(account.id)?.debit ?? 0, putIn: live.get(account.id)?.credit ?? 0 }))
  const paidToPartners = partners.filter((row) => row.paid !== 0).map((row) => ({ name: row.name, amount: -row.paid }))
  const fees = sumOf(income.map((row) => row.amount))
  const beforePartners = fees + sumOf(costs.map((row) => row.amount)) + clientCosts
  return { income, staff, office, subConsultants, clientCosts, paidToPartners, fees, beforePartners, afterPartners: beforePartners + sumOf(paidToPartners.map((row) => row.amount)), putIn: sumOf(partners.map((row) => row.putIn)) }
}

export async function profitAndLossDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const range = rangeOf(query)
  const r = await results(organizationId, range)
  const line = (row: { name: string; amount: number }): Row => ({ cells: [row.name, signed(row.amount)] })
  const rows: Row[] = [
    heading('Income: Nextudio fees', 2),
    ...r.income.map(line),
    { cells: ['Total fees', signed(r.fees)], kind: 't' },
    heading('Costs to run the office', 2),
    ...r.staff.map(line),
    ...r.office.map(line),
    ...r.subConsultants.map(line),
    { cells: ['Client costs: paid back less paid for clients', signed(r.clientCosts)] },
    { cells: ['Profit before partners', signed(r.beforePartners)], kind: 't' },
    heading('Partners', 2),
    ...r.paidToPartners.map(line),
    { cells: ['Result after partners', signed(r.afterPartners)], kind: 't' },
    { cells: ['Not profit: money put in by the partners', signed(r.putIn)], kind: 's' },
  ]
  // since when a fee is charged on every site cost by itself: the first day one was
  const firstFee = await reportsRepository.selectFirstFeeDay(organizationId)
  return { name: 'profit-and-loss', title: 'Profit and loss', subtitle: period(range), sections: [table(NAME_AND_AMOUNT, rows, `Contracting fees count when charged (${firstFee ? `from ${dayName(firstFee)} ` : ''}automatically on every site cost). Amounts in brackets are costs.`)] }
}

// ---- balance sheet ----

export async function balanceSheetDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const to = query.as_of ?? query.to ?? today()
  const accounts = await reportsRepository.selectAccountList(organizationId)
  const sums = await reportsRepository.selectSumsByAccount(organizationId, { from: null, to })
  const balance = (account: { id: string }) => (sums.get(account.id)?.debit ?? 0) - (sums.get(account.id)?.credit ?? 0)
  const ofKind = (kind: string) => accounts.filter((account) => account.kind === kind)
  // the money accounts in the order they were added
  const money = ofKind('money').sort((x, y) => Number(x.id) - Number(y.id))
  // whose client money a company account still holds, when the projects' own accounts say
  const kept = await reportsRepository.selectKeptElsewhere(organizationId)
  const own = money.filter((account) => account.project_id === null)
  const held = money.filter((account) => account.project_id !== null && balance(account) !== 0)
  const ownTotal = sumOf(own.map(balance))
  const heldTotal = sumOf(held.map(balance))
  const transit = sumOf(ofKind('clearing').map(balance))
  const clientMoney = -sumOf(ofKind('project').map(balance))
  const r = await results(organizationId, { from: null, to })
  const first = await prisma.books_entries.findFirst({ where: { organization_id: BigInt(organizationId) }, orderBy: { entry_date: 'asc' }, select: { entry_date: true } })
  const opened = await prisma.books_entries.findFirst({ where: { organization_id: BigInt(organizationId), kind: 'opening' }, orderBy: { entry_date: 'asc' }, select: { entry_date: true } })
  const equity = [
    [opened ? `Opening balances (${shortDateMonthFirst(dateOnly(opened.entry_date))})` : 'Opening balances', -sumOf(ofKind('equity').map(balance))],
    ['Money put in by the partners', r.putIn],
    [first ? `Result after partners, ${dateOnly(first.entry_date).slice(0, 4)} to date` : 'Result after partners, to date', r.afterPartners],
  ] as [string, number][]
  const assets = ownTotal + heldTotal + Math.max(transit, 0)
  const liabilities = clientMoney + Math.max(-transit, 0)
  const equityTotal = sumOf(equity.map(([, amount]) => amount))
  const feesInside = heldTotal - clientMoney
  const rows: Row[] = [
    heading('Assets', 2),
    { cells: ['Nextudio money', ''], kind: 's' },
    ...own.map((account): Row => ({ cells: [`   ${account.name}`, signed(balance(account))] })),
    { cells: ['Project accounts (client money in hand)', ''], kind: 's' },
    ...held.map((account): Row => ({ cells: [`   ${account.name}`, signed(balance(account))] })),
    ...(transit > 0 ? [{ cells: ['Money in transit between accounts', dollars(transit)] }] : []),
    { cells: ['Total assets', dollars(assets)], kind: 't' },
    heading('Liabilities', 2),
    { cells: ['Client money held for projects', dollars(clientMoney)] },
    ...(feesInside !== 0 ? [{ cells: [`(project accounts ${dollars(heldTotal)} less Nextudio fees charged, still in them, ${dollars(feesInside)})`, ''], kind: 's' as const }] : []),
    ...(transit < 0 ? [{ cells: [kept.length > 0 ? `Client money still in ${listOf([...new Set(kept.map((part) => part.in_account_name))])} (${kept.map((part) => part.label).join(', ')}) and bank difference` : "Client money still in Nextudio's accounts, and money in transit", dollars(-transit)] }] : []),
    { cells: ['Total liabilities', dollars(liabilities)], kind: 't' },
    heading('Equity (owners)', 2),
    ...equity.map(([label, amount]): Row => ({ cells: [label, signed(amount)] })),
    { cells: ['Total equity', signed(equityTotal)], kind: 't' },
    { cells: ['Liabilities + equity', dollars(liabilities + equityTotal)], kind: 't' },
  ]
  const difference = assets - liabilities - equityTotal
  return { name: 'balance-sheet', title: 'Balance sheet', subtitle: `As at ${longDate(to)}`, sections: [table(NAME_AND_AMOUNT, rows, difference === 0 ? 'Assets equal liabilities plus equity.' : `Difference ${dollars(difference)}: check the entries.`)] }
}

// ---- cash flow ----

const FLOW_GROUPS = ['Fees received', 'Client costs', 'Running the office', 'Partners', 'Client money passing through', 'Between Nextudio accounts', 'Other']
type StatementLine = Awaited<ReturnType<typeof accountStatement>>['lines'][number]

// The books this layout comes from keep the office's own lines under a project they call the office: such a
// project is not shown beside a line, and money moved for it is money moved between Nextudio's own accounts.
const projectOf = (line: StatementLine) => (line.project_name && !/office/i.test(line.project_name) ? line.project_name : null)

// The name of the other side of a line. A money in or money out line typed into the imported books after their
// year keeps the name they gave it, without what it says in brackets at its end (as those books print it); every
// other line has the name of the account on the other side of its entry.
function otherName(line: StatementLine) {
  const typed = line.source_part === 'typed' && (line.kind === 'money_in' || line.kind === 'money_out')
  const given = typed ? (line.source_label ?? line.category_name) : null
  return given?.replace(/\s*\(.*\)$/, '') || line.other_account?.name || line.type || ''
}

// Where one line of a Nextudio account belongs in the cash flow: by the account on the other side of its entry.
// Money moved between accounts: for a project that has its own account it is client money passing through; for
// another project it is fee money (taken out of the bank, with what the bank charged for it); else it is a move
// between Nextudio's own accounts.
function flowOf(line: StatementLine, amount: number, withOwnAccount: Set<string>): [string, string] {
  const other = line.other_account
  const name = otherName(line) || 'Other'
  if (other?.kind === 'income') return ['Fees received', name]
  if (other?.kind === 'pass_through') return ['Client costs', amount > 0 ? 'Paid back by clients' : 'Paid for clients']
  if (other?.kind === 'expense') return ['Running the office', name]
  if (other?.kind === 'partners') return ['Partners', amount > 0 ? 'Money put in by the partners' : name]
  if (line.kind === 'fee_move') return ['Fees received', 'Fees moved from project accounts']
  if (other?.kind === 'clearing' || other?.kind === 'money' || other?.kind === 'project') {
    const project = projectOf(line)
    if (project === null) return other.of_project ? ['Client money passing through', 'Other client money'] : ['Between Nextudio accounts', "Moves between Nextudio's own accounts"]
    return line.project_id !== null && withOwnAccount.has(line.project_id) ? ['Client money passing through', `${project} money`] : ['Fees received', `Design fees (${project} cash taken from the bank)`]
  }
  return ['Other', name]
}

export async function cashFlowDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const range = rangeOf(query)
  const money = (await reportsRepository.selectAccountList(organizationId)).filter((account) => account.kind === 'money').sort((x, y) => Number(x.id) - Number(y.id))
  const own = money.filter((account) => account.project_id === null)
  const withOwnAccount = new Set(money.map((account) => account.project_id).filter((id): id is string => id !== null))
  let start = 0
  const groups = new Map<string, Map<string, number>>()
  for (const account of own) {
    const statement = await accountStatement(organizationId, account.id, range, true)
    start += cents(statement.opening_balance)
    for (const line of statement.lines) {
      // a line that was reversed, and its reversal, moved no money
      if (line.reversed || line.is_reversal) continue
      const amount = cents(line.debit) - cents(line.credit)
      const [group, label] = flowOf(line, amount, withOwnAccount)
      const labels = groups.get(group) ?? new Map<string, number>()
      labels.set(label, (labels.get(label) ?? 0) + amount)
      groups.set(group, labels)
    }
  }
  const rows: Row[] = [{ cells: ['Nextudio money at the start', signed(start)], kind: 't' }]
  let change = 0
  for (const group of FLOW_GROUPS) {
    const labels = [...(groups.get(group) ?? [])].filter(([, amount]) => amount !== 0).sort((x, y) => y[1] - x[1])
    if (labels.length === 0) continue
    rows.push(heading(group, 2), ...labels.map(([label, amount]): Row => ({ cells: [`   ${label}`, signed(amount)] })))
    const net = sumOf(labels.map(([, amount]) => amount))
    rows.push({ cells: [`Net ${group.toLowerCase()}`, signed(net)], kind: 's' })
    change += net
  }
  rows.push({ cells: ['Net change', signed(change)], kind: 't' }, { cells: ['Nextudio money at the end', signed(start + change)], kind: 't' })
  // the accounts as the admin names them in this note, when Books has those words; and whose money a company
  // account still holds, when the projects' own accounts say
  const named = (await reportsRepository.selectScreenNote(organizationId, 'cash flow accounts')) ?? own.map((account) => account.name).join(', ')
  const kept = await reportsRepository.selectKeptElsewhere(organizationId)
  const keeps = own
    .filter((account) => account.clients_money_kept !== null && account.clients_money_kept !== 0)
    .map((account) => {
      const whose = kept.filter((part) => part.in_account_id === account.id).map((part) => part.label)
      return `${account.name} includes the ${whose.length > 0 ? `${listOf(whose)} money` : 'client money'} still in the bank.`
    })
  const note = `Nextudio's ${own.length} accounts (${named}).${keeps.length > 0 ? ` ${keeps.join(' ')}` : ''} Brackets = money out.`
  return { name: 'cash-flow', title: 'Cash flow', subtitle: period(range), sections: [table(NAME_AND_AMOUNT, rows, note)] }
}

// ---- account balances ----

export async function accountBalancesDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const range = rangeOf(query)
  const accounts = (await moneyAccounts(organizationId, range)).accounts.map((account) => ({ ...account, amounts: [cents(account.opening), cents(account.in), cents(account.out), cents(account.closing)] }))
  const columns = [{ label: 'Account' }, { label: 'Name' }, { label: 'Opening', right: true }, { label: 'In', right: true }, { label: 'Out', right: true }, { label: 'Closing', right: true }]
  const part = (title: string, total: string, mine: typeof accounts): Row[] => [
    heading(title, 6),
    ...mine.map((account): Row => ({ cells: [account.code, account.name, ...account.amounts.map(signed)] })),
    { cells: ['', total, ...[0, 1, 2, 3].map((index) => signed(sumOf(mine.map((account) => account.amounts[index]))))], kind: 't' },
  ]
  const own = accounts.filter((account) => account.project_id === null)
  const rows = [...part('Nextudio accounts', 'Total Nextudio', own), ...part('Project accounts (client money)', 'Total project accounts', accounts.filter((account) => account.project_id !== null && account.amounts.some((amount) => amount !== 0)))]
  // what an account says about the clients' money it keeps is the note typed on that account
  // (or, when the projects' own accounts say whose money it is, built from them)
  const kept = await reportsRepository.selectKeptElsewhere(organizationId)
  const note = own
    .filter((account) => account.clients_money_kept !== null && (account.note || kept.some((part) => part.in_account_id === account.account_id)))
    .map((account) => {
      const whose = kept.filter((part) => part.in_account_id === account.account_id).map((part) => `${part.label} ${dollars(part.cents).replace(/\.00$/, '')}`)
      return whose.length > 0 ? `${account.name} is the full bank balance, including ${listOf(whose)} kept in the bank.` : `${account.name}: ${account.note}`
    })
    .join(' ')
  return { name: 'account-balances', title: 'Account balances', subtitle: period(range), sections: [table(columns, rows, note)] }
}

// ---- general ledger ----

export async function generalLedgerDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const range = rangeOf(query)
  const accounts = (await reportsRepository.selectAccountList(organizationId)).filter((account) => !query.account_id || account.id === query.account_id)
  const columns = [{ label: 'Date' }, { label: 'Description' }, { label: 'Other account' }, { label: 'Debit', right: true }, { label: 'Credit', right: true }, { label: 'Balance', right: true }]
  const rows: Row[] = []
  for (const account of accounts) {
    // a line that was edited or deleted shows as it stands now: the line it replaced and its reversal are left out
    const statement = await accountStatement(organizationId, account.id, range, true)
    // here a balance is always debits less credits, whatever the kind of account
    let balance = (DEBIT_KINDS.has(account.kind) ? 1 : -1) * cents(statement.opening_balance)
    if (statement.lines.length === 0 && balance === 0) continue
    rows.push(heading(`${account.code} ${account.name}`, 6), { cells: [range.from ? shortDate(range.from) : '', 'Opening balance', '', '', '', signed(balance)], kind: 's' })
    let debits = 0
    let credits = 0
    for (const line of statement.lines) {
      const debit = cents(line.debit)
      const credit = cents(line.credit)
      balance += debit - credit
      debits += debit
      credits += credit
      // a description that only repeats the kind of line says nothing more than the next column
      const description = line.description === line.type || line.description === line.source_label ? '' : line.description
      const what = line.party && description && description !== line.party ? `${line.party} · ${description}` : description || line.party || line.type || ''
      const project = projectOf(line)
      rows.push({ cells: [line.entry_date, project ? `${what} · ${project}` : what, otherName(line), debit ? dollars(debit) : '', credit ? dollars(credit) : '', signed(balance)] })
    }
    rows.push({ cells: ['', 'Closing balance', '', dollars(debits), dollars(credits), signed(balance)], kind: 't' })
  }
  const one = query.account_id ? accounts[0] : null
  return { name: 'general-ledger', title: 'General ledger', subtitle: `${one ? `${one.code} ${one.name}` : 'All accounts'} · ${period(range)}`, sections: rows.length > 0 ? [table(columns, rows, 'Every line, with the account on the other side of the entry. Debit = money in for a cash account.')] : [] }
}
