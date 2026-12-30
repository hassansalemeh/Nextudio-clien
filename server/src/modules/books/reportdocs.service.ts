import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import { escapeHtml } from '../documents/documents.layout'
import { renderHtmlPdf } from '../documents/documents.pdf'
import * as accountsRepository from './accounts.repository'
import { balanceCents, cents, dateInput, dateOnly, DEBIT_KINDS } from './books.shared'
import { partnerStatements } from './partners.service'
import { accountBalancesDoc, balanceSheetDoc, cashFlowDoc, generalLedgerDoc, profitAndLossDoc, trialBalanceDoc } from './reportdocs.layout'
import * as reportsRepository from './reports.repository'
import { accountStatement } from './reports.service'

// Every printable Books report is built as one plain document: a title, and sections of rows. The page shows
// that document as tables and the PDF prints the very same rows, so the two can never disagree.

// kinds: for a table with rows of several kinds, one per row: 'h' a heading across the table, 't' a total,
// 's' a quieter row, '' a plain one
export type ReportSection = { heading?: string; columns: { label: string; right?: boolean }[]; rows: string[][]; kinds?: string[]; total?: string[]; note?: string }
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

const LEDGER_COLUMNS = [{ label: 'Date' }, { label: 'Description' }, { label: 'Reference' }, { label: 'In', right: R }, { label: 'Out', right: R }, { label: 'Balance', right: R }]

async function statementSection(organizationId: string, accountId: string, range: { from: string | null; to: string | null }, heading?: string): Promise<{ section: ReportSection; moved: boolean }> {
  const statement = await accountStatement(organizationId, accountId, range, true)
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
      <tbody>${section.rows.map((row, r) => (section.kinds?.[r] === 'h' ? `<tr class="h"><td colspan="${section.columns.length}">${escapeHtml(row[0])}</td></tr>` : `<tr class="${section.kinds?.[r] ?? ''}">${row.map((cell, index) => `<td class="${section.columns[index]?.right ? 'num' : ''}">${escapeHtml(cell)}</td>`).join('')}</tr>`)).join('')}</tbody>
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
  tr.h td { font-weight: bold; padding-top: 10px; }
  tr.t td { font-weight: bold; border-top: 1px solid #222; }
  tr.s td { color: #666; }
  td { white-space: pre-wrap; }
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
