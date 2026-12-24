import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import { escapeHtml } from '../documents/documents.layout'
import { renderHtmlPdf } from '../documents/documents.pdf'
import * as accountsRepository from './accounts.repository'
import { balanceCents, cents, dateInput, dateOnly, DEBIT_KINDS } from './books.shared'
import { partnerStatements } from './partners.service'
import * as reportsRepository from './reports.repository'
import { accountStatement, profitAndLoss, trialBalance } from './reports.service'

// Every printable Books report is built as one plain document: a title, and sections of rows. The page shows
// that document as tables and the PDF prints the very same rows, so the two can never disagree.

export type ReportSection = { heading?: string; columns: { label: string; right?: boolean }[]; rows: string[][]; total?: string[]; note?: string }
export type ReportDocument = { name: string; title: string; subtitle: string; sections: ReportSection[] }
export type DocumentQuery = { from: string | null; to: string | null; as_of: string | null; account_id: string | null; partner_id?: string | null; supplier_id: string | null; employee_id: string | null; project_id: string | null }

const usd = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const money = (valueInCents: number) => usd.format(valueInCents / 100)
const moneyOrBlank = (valueInCents: number) => (valueInCents === 0 ? '' : money(valueInCents))
const text = (value: string) => money(cents(value))
const sumOf = (values: number[]) => values.reduce((total, value) => total + value, 0)
const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)
const period = (range: { from: string | null; to: string | null }) => (range.from && range.to ? `${range.from} to ${range.to}` : range.from ? `From ${range.from}` : range.to ? `Up to ${range.to}` : 'All dates')
const R = true

const KIND_HEADINGS: [string, string][] = [
  ['money', 'Money accounts'],
  ['project', 'Client money held'],
  ['pass_through', 'Money passed on for others'],
  ['income', 'Income'],
  ['expense', 'Costs'],
  ['partners', 'Partners'],
  ['equity', 'Opening balances'],
  ['clearing', 'Clearing'],
]

// Opening, in, out and closing of every account over a period. "In" is what makes the account's own balance go up.
export async function accountBalances(organizationId: string, range: { from: string | null; to: string | null }) {
  const accounts = await reportsRepository.selectAccountList(organizationId)
  const before = range.from ? await reportsRepository.selectSumsByAccount(organizationId, { from: null, to: dayBefore(range.from) }) : new Map<string, { debit: number; credit: number }>()
  // in and out count live entries only: a line that was reversed or corrected is not shown as money in and out again
  const during = await reportsRepository.selectSumsByAccount(organizationId, range, true)
  return accounts.map((account) => {
    const opening = before.get(account.id)
    const moved = during.get(account.id) ?? { debit: 0, credit: 0 }
    const debitSide = DEBIT_KINDS.has(account.kind)
    const openingCents = opening ? balanceCents(account.kind, opening.debit, opening.credit) : 0
    const moneyIn = debitSide ? moved.debit : moved.credit
    const moneyOut = debitSide ? moved.credit : moved.debit
    return { ...account, opening: openingCents, in: moneyIn, out: moneyOut, closing: openingCents + moneyIn - moneyOut }
  })
}

async function accountBalancesDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const rows = (await accountBalances(organizationId, query)).filter((row) => row.opening !== 0 || row.in !== 0 || row.out !== 0)
  const columns = [{ label: 'Code' }, { label: 'Account' }, { label: 'Opening', right: R }, { label: 'In', right: R }, { label: 'Out', right: R }, { label: 'Closing', right: R }]
  // the company's own money accounts and the projects' accounts (client money) are two sections with two totals
  const groups: [string, (row: (typeof rows)[number]) => boolean][] = KIND_HEADINGS.flatMap(([kind, heading]): [string, (row: (typeof rows)[number]) => boolean][] =>
    kind === 'money'
      ? [
          ["The company's money accounts", (row) => row.kind === 'money' && row.project_id === null],
          ['Project accounts (client money)', (row) => row.kind === 'money' && row.project_id !== null],
        ]
      : [[heading, (row) => row.kind === kind]]
  )
  const sections = groups.map(([heading, belongs]) => {
    const mine = rows.filter(belongs)
    return {
      heading,
      columns,
      rows: mine.map((row) => [row.code, row.note ? `${row.name} (${row.note})` : row.name, money(row.opening), money(row.in), money(row.out), money(row.closing)]),
      total: ['', 'Total', money(sumOf(mine.map((row) => row.opening))), money(sumOf(mine.map((row) => row.in))), money(sumOf(mine.map((row) => row.out))), money(sumOf(mine.map((row) => row.closing)))],
    }
  }).filter((section) => section.rows.length > 0)
  return { name: 'account-balances', title: 'Account balances', subtitle: period(query), sections }
}

async function trialBalanceDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const report = await trialBalance(organizationId, query.as_of ?? query.to)
  return {
    name: 'trial-balance',
    title: 'Trial balance',
    subtitle: report.as_of ? `As of ${report.as_of}` : 'All dates',
    sections: [
      {
        columns: [{ label: 'Code' }, { label: 'Account' }, { label: 'Debit', right: R }, { label: 'Credit', right: R }],
        rows: report.accounts.map((account) => [account.code, account.name, Number(account.debit) ? text(account.debit) : '', Number(account.credit) ? text(account.credit) : '']),
        total: ['', report.balanced ? 'Total (balanced)' : 'Total (NOT balanced)', text(report.total_debit), text(report.total_credit)],
      },
    ],
  }
}

async function profitAndLossDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const report = await profitAndLoss(organizationId, query)
  const columns = [{ label: 'Code' }, { label: 'Account' }, { label: 'Amount', right: R }]
  const group = (heading: string, groups: typeof report.income) =>
    groups.filter((item) => item.accounts.length > 0).map((item) => ({ heading: `${heading}: ${item.label}`, columns, rows: item.accounts.map((account) => [account.code, account.name, text(account.amount)]), total: ['', item.label, text(item.total)] }))
  return {
    name: 'profit-and-loss',
    title: 'Profit and loss',
    subtitle: `${period(query)} (cash basis)`,
    sections: [
      ...group('Income', report.income),
      ...group('Costs', report.costs),
      {
        heading: 'Result',
        columns: [{ label: '' }, { label: 'Amount', right: R }],
        rows: [
          ['Income', text(report.income_total)],
          ['Costs', text(report.costs_total)],
          ['Result before partners', text(report.result_before_partners)],
          ['Paid to partners', text(report.partners.paid)],
        ],
        total: ['Result after partners', text(report.result_after_partners)],
        note: `Money put in by partners in the period: ${text(report.partners.received)} (not income).`,
      },
    ],
  }
}

// What the company has, what it owes, and what is left for the partners, on one day
async function balanceSheetDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const asOf = query.as_of ?? query.to
  const rows = await accountBalances(organizationId, { from: null, to: asOf })
  const columns = [{ label: 'Code' }, { label: 'Account' }, { label: 'Amount', right: R }]
  const list = (kinds: string[]) => rows.filter((row) => kinds.includes(row.kind) && row.closing !== 0)
  const section = (heading: string, mine: typeof rows, extra: string[][] = [], extraCents = 0) => ({
    heading,
    columns,
    rows: [...mine.map((row) => [row.code, row.name, money(row.closing)]), ...extra],
    total: ['', `Total ${heading.toLowerCase()}`, money(sumOf(mine.map((row) => row.closing)) + extraCents)],
  })
  const assets = list(['money', 'clearing'])
  const ownMoney = assets.filter((row) => row.kind === 'money' && row.project_id === null)
  const clientMoney = assets.filter((row) => row.kind === 'money' && row.project_id !== null)
  // money in transit is not the company's money: it has its own section and is never added to the company's accounts
  const transit = assets.filter((row) => row.kind === 'clearing')
  const transitSection = { ...section('Money in transit (not the company\'s money)', transit), note: "Money on its way between a company account and a project's own account. A minus amount is clients' money that is still inside the company's accounts." }
  const owed = list(['project', 'pass_through'])
  const own = list(['equity', 'partners'])
  const result = sumOf(rows.filter((row) => row.kind === 'income').map((row) => row.closing)) - sumOf(rows.filter((row) => row.kind === 'expense').map((row) => row.closing))
  const totalAssets = sumOf(assets.map((row) => row.closing))
  const totalOther = sumOf(owed.map((row) => row.closing)) + sumOf(own.map((row) => row.closing)) + result
  return {
    name: 'balance-sheet',
    title: 'Balance sheet',
    subtitle: asOf ? `As of ${asOf}` : 'To date',
    sections: [
      section("In the company's accounts", ownMoney),
      ...(clientMoney.length > 0 ? [section('In project accounts (client money)', clientMoney)] : []),
      ...(transit.length > 0 ? [transitSection] : []),
      section('Held for others', owed),
      section('Partners and results', own, [['', 'Result to date (income less costs)', money(result)]], result),
      { columns: [{ label: '' }, { label: 'Amount', right: R }], rows: [["In the company's accounts", money(sumOf(ownMoney.map((row) => row.closing)))], ...(clientMoney.length > 0 ? [['In project accounts (client money)', money(sumOf(clientMoney.map((row) => row.closing)))]] : []), ...(transit.length > 0 ? [['Money in transit (not the company\'s money)', money(sumOf(transit.map((row) => row.closing)))]] : []), ['Held for others', money(sumOf(owed.map((row) => row.closing)))], ['Partners and results', money(sumOf(own.map((row) => row.closing)) + result)]], total: [totalAssets === totalOther ? 'Balanced' : 'NOT balanced', money(totalAssets - totalOther)] },
    ],
  }
}

type Scope = { kind: 'money'; companyOnly: boolean; projectId?: string | null } | { kind: 'project'; projectId: string | null }

// What came into and went out of a set of accounts, per month, kind of entry and category. Each entry counts once,
// by its net effect on the set, so money moving between two accounts of the set is neither in nor out. Money that
// goes through the "money in transit" account is a transfer, whatever the line was called. Live entries only.
// entry_kind is the kind the entry was saved with, and with_project says that the entry also has a line on a
// project's own money account (so the money moved between a project's account and the rest).
export async function selectFlows(organizationId: string, range: { from: string | null; to: string | null }, scope: Scope) {
  const sign = Prisma.sql`l.debit - l.credit`
  const accountFilter =
    scope.kind === 'money'
      ? Prisma.sql`a.kind = 'money' ${scope.companyOnly ? Prisma.sql`AND a.project_id IS NULL` : Prisma.empty} ${scope.projectId ? Prisma.sql`AND a.project_id = ${BigInt(scope.projectId)}` : Prisma.empty}`
      : Prisma.sql`a.kind = 'money' AND a.project_id IS NOT NULL ${scope.projectId ? Prisma.sql`AND a.project_id = ${BigInt(scope.projectId)}` : Prisma.empty}`
  const rows = await prisma.$queryRaw<{ month: string; kind: string; category: string | null; entry_kind: string; with_project: boolean; counted: string | null; label: string | null; money_in: Prisma.Decimal | null; money_out: Prisma.Decimal | null }[]>`
    SELECT to_char(e.entry_date, 'YYYY-MM') AS month,
           CASE WHEN EXISTS (SELECT 1 FROM books_entry_lines t JOIN books_accounts ta ON ta.id = t.account_id WHERE t.entry_id = e.id AND ta.kind = 'clearing') THEN 'transfer' ELSE e.kind END AS kind,
           CASE WHEN EXISTS (SELECT 1 FROM books_entry_lines t JOIN books_accounts ta ON ta.id = t.account_id WHERE t.entry_id = e.id AND ta.kind = 'clearing') THEN NULL ELSE c.name END AS category,
           e.kind AS entry_kind,
           EXISTS (SELECT 1 FROM books_entry_lines p JOIN books_accounts pa ON pa.id = p.account_id WHERE p.entry_id = e.id AND pa.kind = 'money' AND pa.project_id IS NOT NULL) AS with_project,
           e.source_counted AS counted,
           CASE WHEN e.source_counted IS NULL THEN NULL ELSE e.source_label END AS label,
           sum(x.net) FILTER (WHERE x.net > 0) AS money_in, -sum(x.net) FILTER (WHERE x.net < 0) AS money_out
    FROM (
      SELECT l.entry_id, sum(${sign}) AS net
      FROM books_entry_lines l JOIN books_accounts a ON a.id = l.account_id
      WHERE l.organization_id = ${BigInt(organizationId)} AND ${accountFilter}
      GROUP BY l.entry_id
    ) x
    JOIN books_entries e ON e.id = x.entry_id
    LEFT JOIN books_categories c ON c.id = e.category_id
    WHERE x.net <> 0 AND e.reversal_of_id IS NULL AND e.reversed_at IS NULL
      ${range.from ? Prisma.sql`AND e.entry_date >= ${dateInput(range.from)}` : Prisma.empty}
      ${range.to ? Prisma.sql`AND e.entry_date <= ${dateInput(range.to)}` : Prisma.empty}
    GROUP BY 1, 2, 3, 4, 5, 6, 7
    ORDER BY 1, 2, 3, 4, 5, 6, 7`
  // counted and label: how the imported books themselves counted and named a line of theirs (empty for an entry
  // made in Books)
  return rows.map((row) => ({ month: row.month, kind: row.kind, category: row.category, entry_kind: row.entry_kind, with_project: row.with_project, counted: row.counted, label: row.label, in: cents(row.money_in ?? 0), out: cents(row.money_out ?? 0) }))
}

export const FLOW_LABELS: Record<string, string> = { money_in: 'Money in', money_out: 'Money out', transfer: 'Transfers', fee_from_site: 'Fees taken from site money', fee_adjust: 'Fees charged and discounts', fee_move: 'Earned fees moved', correction: 'Correction entries', opening: 'Opening balances' }

async function cashFlowDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const everyBalance = (await accountBalances(organizationId, query)).filter((row) => row.kind === 'money')
  const columns = [{ label: '' }, { label: 'Amount', right: R }]
  // The company's own money and the client money in project accounts are two cash flows: never one total.
  const part = async (name: string, scope: Scope, mine: (row: (typeof everyBalance)[number]) => boolean): Promise<ReportSection[]> => {
    const balances = everyBalance.filter(mine)
    const flows = await selectFlows(organizationId, query, scope)
    const byLabel = new Map<string, { in: number; out: number }>()
    for (const flow of flows) {
      const label = flow.category ?? FLOW_LABELS[flow.kind] ?? flow.kind
      const sum = byLabel.get(label) ?? { in: 0, out: 0 }
      byLabel.set(label, { in: sum.in + flow.in, out: sum.out + flow.out })
    }
    const rowsOf = (side: 'in' | 'out') => [...byLabel.entries()].filter(([, sum]) => sum[side] !== 0).map(([label, sum]) => [label, money(sum[side])])
    const totalIn = sumOf(flows.map((flow) => flow.in))
    const totalOut = sumOf(flows.map((flow) => flow.out))
    return [
      { heading: `${name}: money in`, columns, rows: rowsOf('in'), total: ['Total money in', money(totalIn)] },
      { heading: `${name}: money out`, columns, rows: rowsOf('out'), total: ['Total money out', money(totalOut)] },
      {
        heading: name,
        columns,
        rows: [['At the start', money(sumOf(balances.map((row) => row.opening)))], ['Money in', money(totalIn)], ['Money out', money(-totalOut)]],
        total: ['At the end', money(sumOf(balances.map((row) => row.closing)))],
        note: 'Money moved between two of these accounts is neither in nor out. Reversed entries are left out.',
      },
    ]
  }
  const company = await part("The company's accounts", { kind: 'money', companyOnly: true }, (row) => row.project_id === null)
  const hasClientMoney = everyBalance.some((row) => row.project_id !== null && (row.opening !== 0 || row.in !== 0 || row.out !== 0))
  const clients = hasClientMoney ? await part('Project accounts (client money)', { kind: 'project', projectId: null }, (row) => row.project_id !== null) : []
  return { name: 'cash-flow', title: 'Cash flow', subtitle: period(query), sections: [...company, ...clients] }
}

const LEDGER_COLUMNS = [{ label: 'Date' }, { label: 'Description' }, { label: 'Reference' }, { label: 'In', right: R }, { label: 'Out', right: R }, { label: 'Balance', right: R }]

async function statementSection(organizationId: string, accountId: string, range: { from: string | null; to: string | null }, heading?: string): Promise<{ section: ReportSection; moved: boolean }> {
  const statement = await accountStatement(organizationId, accountId, range)
  const section: ReportSection = {
    heading: heading ?? `${statement.account.code} · ${statement.account.name}`,
    columns: LEDGER_COLUMNS,
    rows: [
      ['', 'Opening balance', '', '', '', text(statement.opening_balance)],
      ...statement.lines.map((line) => [line.entry_date, [line.description, line.who].filter(Boolean).join(' · '), line.reference ?? '', moneyOrBlank(cents(line.money_in)), moneyOrBlank(cents(line.money_out)), text(line.balance)]),
    ],
    total: ['', 'Closing balance', '', text(statement.total_in), text(statement.total_out), text(statement.closing_balance)],
  }
  return { section, moved: statement.lines.length > 0 || cents(statement.opening_balance) !== 0 }
}

async function accountStatementDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  if (!query.account_id) throw new HttpError(400, 'Choose the account')
  const { section } = await statementSection(organizationId, query.account_id, query)
  return { name: 'account-statement', title: 'Account statement', subtitle: `${section.heading} · ${period(query)}`, sections: [{ ...section, heading: undefined }] }
}

async function generalLedgerDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const accounts = (await reportsRepository.selectAccountList(organizationId)).filter((account) => !query.account_id || account.id === query.account_id)
  const sections: ReportSection[] = []
  for (const account of accounts) {
    const { moved, section } = await statementSection(organizationId, account.id, query)
    if (moved) sections.push(section)
  }
  return { name: 'general-ledger', title: 'General ledger', subtitle: period(query), sections }
}

// One statement per partner, and all of them together. The split of shared lines is in partners.service.
async function partnersDoc(organizationId: string, query: DocumentQuery): Promise<ReportDocument> {
  const all = await partnerStatements(organizationId, query)
  const statements = query.partner_id ? all.filter((statement) => statement.partner.id === query.partner_id) : all
  if (query.partner_id && statements.length === 0) throw new HttpError(404, 'Partner not found')
  const sections: ReportSection[] = []
  if (!query.partner_id) {
    sections.push({
      heading: 'All partners',
      columns: [{ label: 'Code' }, { label: 'Partner' }, { label: 'Opening', right: R }, { label: 'Put in', right: R }, { label: 'Paid to them', right: R }, { label: 'Closing', right: R }],
      rows: statements.map((s) => [s.partner.code ?? '', s.partner.name, money(s.opening), money(s.put_in), money(s.paid), money(s.closing)]),
      total: ['', 'Total', money(sumOf(statements.map((s) => s.opening))), money(sumOf(statements.map((s) => s.put_in))), money(sumOf(statements.map((s) => s.paid))), money(sumOf(statements.map((s) => s.closing)))],
      note: 'A positive balance is money the partner has put in and not taken back. A line for all partners is split equally; the last partner takes the odd cent.',
    })
  }
  for (const s of statements) {
    sections.push({
      heading: [s.partner.code, s.partner.name].filter(Boolean).join(' · '),
      columns: [{ label: 'Date' }, { label: 'Description' }, { label: 'Type' }, { label: 'Put in', right: R }, { label: 'Paid to them', right: R }, { label: 'Balance', right: R }],
      rows: [['', 'Opening balance', '', '', '', money(s.opening)], ...s.lines.map((line) => [line.date, line.shared ? `${line.description} (share)` : line.description, line.type, line.amount > 0 ? money(line.amount) : '', line.amount < 0 ? money(-line.amount) : '', money(line.balance)])],
      total: ['', 'Closing balance', '', money(s.put_in), money(s.paid), money(s.closing)],
    })
  }
  return { name: 'partners', title: query.partner_id ? 'Partner statement' : 'Partners statement', subtitle: period(query), sections }
}

// Everything paid to (or received back from) one supplier or one employee
async function personDoc(organizationId: string, query: DocumentQuery, who: 'supplier' | 'employee'): Promise<ReportDocument> {
  const id = who === 'supplier' ? query.supplier_id : query.employee_id
  if (!id) throw new HttpError(400, `Choose the ${who}`)
  const org = BigInt(organizationId)
  const name =
    who === 'supplier'
      ? (await prisma.suppliers.findFirst({ where: { organization_id: org, id: BigInt(id) }, select: { name: true } }))?.name
      : (await prisma.employees.findFirst({ where: { organization_id: org, id: BigInt(id) }, select: { full_name: true } }))?.full_name
  if (!name) throw new HttpError(404, `${who === 'supplier' ? 'Supplier' : 'Employee'} not found`)
  const entries = await prisma.books_entries.findMany({
    where: {
      organization_id: org,
      [who === 'supplier' ? 'supplier_id' : 'employee_id']: BigInt(id),
      kind: { in: ['money_in', 'money_out'] },
      is_mirror: false,
      reversal_of_id: null,
      reversed_at: null,
      entry_date: { ...(query.from ? { gte: dateInput(query.from) } : {}), ...(query.to ? { lte: dateInput(query.to) } : {}) },
    },
    select: { entry_date: true, kind: true, amount: true, description: true, external_ref: true, project_id: true, category: { select: { name: true } } },
    orderBy: [{ entry_date: 'asc' }, { id: 'asc' }],
  })
  const projects = await reportsRepository.selectProjects(organizationId, [...new Set(entries.map((entry) => entry.project_id).filter((value): value is bigint => value !== null).map(String))])
  const projectName = new Map(projects.map((project) => [project.id, project.name]))
  let running = 0
  const rows = entries.map((entry) => {
    const paid = entry.kind === 'money_out' ? cents(entry.amount) : -cents(entry.amount)
    running += paid
    return [dateOnly(entry.entry_date), entry.description, entry.category?.name ?? '', entry.project_id === null ? '' : (projectName.get(entry.project_id.toString()) ?? ''), money(paid), money(running)]
  })
  return {
    name: `${who}-statement`,
    title: `${who === 'supplier' ? 'Supplier' : 'Employee'} statement`,
    subtitle: `${name} · ${period(query)}`,
    sections: [{ columns: [{ label: 'Date' }, { label: 'Description' }, { label: 'Type' }, { label: 'Project' }, { label: 'Paid', right: R }, { label: 'Total paid', right: R }], rows, total: ['', 'Total paid', '', '', money(running), ''] }],
  }
}

export const DOCUMENT_NAMES = ['trial-balance', 'profit-and-loss', 'balance-sheet', 'cash-flow', 'account-balances', 'general-ledger', 'account-statement', 'partners', 'supplier-statement', 'employee-statement'] as const
export type DocumentName = (typeof DOCUMENT_NAMES)[number]

export async function reportDocument(organizationId: string, name: DocumentName, query: DocumentQuery): Promise<ReportDocument> {
  if (query.account_id && !(await accountsRepository.selectAccountRow(organizationId, query.account_id))) throw new HttpError(404, 'Account not found')
  switch (name) {
    case 'trial-balance':
      return trialBalanceDoc(organizationId, query)
    case 'profit-and-loss':
      return profitAndLossDoc(organizationId, query)
    case 'balance-sheet':
      return balanceSheetDoc(organizationId, query)
    case 'cash-flow':
      return cashFlowDoc(organizationId, query)
    case 'account-balances':
      return accountBalancesDoc(organizationId, query)
    case 'general-ledger':
      return generalLedgerDoc(organizationId, query)
    case 'account-statement':
      return accountStatementDoc(organizationId, query)
    case 'partners':
      return partnersDoc(organizationId, query)
    case 'supplier-statement':
      return personDoc(organizationId, query, 'supplier')
    case 'employee-statement':
      return personDoc(organizationId, query, 'employee')
  }
}

export function reportHtml(document: ReportDocument, companyName: string): string {
  const table = (section: ReportSection) => `
    ${section.heading ? `<h2>${escapeHtml(section.heading)}</h2>` : ''}
    <table>
      <thead><tr>${section.columns.map((column) => `<th class="${column.right ? 'num' : ''}">${escapeHtml(column.label)}</th>`).join('')}</tr></thead>
      <tbody>${section.rows.map((row) => `<tr>${row.map((cell, index) => `<td class="${section.columns[index]?.right ? 'num' : ''}">${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody>
      ${section.total ? `<tfoot><tr>${section.total.map((cell, index) => `<td class="${section.columns[index]?.right ? 'num' : ''}">${escapeHtml(cell)}</td>`).join('')}</tr></tfoot>` : ''}
    </table>
    ${section.note ? `<p class="note">${escapeHtml(section.note)}</p>` : ''}`
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { font-family: Arial, Helvetica, sans-serif; font-size: 11px; color: #222; margin: 0; }
  .top { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #222; padding-bottom: 10px; margin-bottom: 14px; }
  .company { font-size: 15px; font-weight: bold; }
  h1 { font-size: 22px; font-weight: 300; letter-spacing: 0.5px; text-transform: uppercase; margin: 0; }
  .period { text-align: right; color: #555; }
  h2 { font-size: 12px; margin: 16px 0 4px; }
  table { border-collapse: collapse; width: 100%; page-break-inside: auto; }
  tr { page-break-inside: avoid; }
  th { text-align: left; border-bottom: 1px solid #222; padding: 5px 4px; font-size: 10px; text-transform: uppercase; color: #555; }
  td { border-bottom: 1px solid #e2e2e2; padding: 4px; vertical-align: top; }
  .num { text-align: right; white-space: nowrap; }
  tfoot td { font-weight: bold; border-top: 1px solid #222; border-bottom: none; }
  .note { color: #777; margin: 4px 0 0; }
</style></head><body>
  <div class="top">
    <div><div class="company">${escapeHtml(companyName)}</div><h1>${escapeHtml(document.title)}</h1></div>
    <div class="period">${escapeHtml(document.subtitle)}<br>Amounts in USD</div>
  </div>
  ${document.sections.map(table).join('')}
</body></html>`
}

export async function reportPdf(organizationId: string, name: DocumentName, query: DocumentQuery) {
  const document = await reportDocument(organizationId, name, query)
  const company = await prisma.organizations.findUnique({ where: { id: BigInt(organizationId) }, select: { name: true } })
  return { pdf: await renderHtmlPdf(reportHtml(document, company?.name ?? '')), fileName: `${document.name}.pdf` }
}
