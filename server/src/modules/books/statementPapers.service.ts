import fs from 'fs'
import path from 'path'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import { escapeHtml } from '../documents/documents.layout'
import { renderHtmlPdf } from '../documents/documents.pdf'
import { cents } from './books.shared'
import type { CompanyDetails } from './fees.repository'
import { loadCompanyDetails } from './fees.service'
import { partnerStatements } from './partners.service'
import { accountStatement } from './reports.service'

// The "STATEMENT OF ACCOUNT" paper of one money account and of one partner: the company's letterhead, who the
// statement is for, a few facts, and the lines. The screen shows it as it is here, and the PDF is the same paper.

const usd = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const cash = (valueInCents: number) => `${valueInCents < 0 ? '-' : ''}$${usd.format(Math.abs(valueInCents) / 100)}`
// a balance as the account's paper prints it: the minus after the dollar sign
const balance = (valueInCents: number) => `$${valueInCents < 0 ? '-' : ''}${usd.format(Math.abs(valueInCents) / 100)}`
// an amount inside a sentence: no cents when there are none
const plain = (valueInCents: number) => `$${new Intl.NumberFormat('en-US', { minimumFractionDigits: valueInCents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 }).format(Math.abs(valueInCents) / 100)}`
// "2026-12-01" -> "1 Dec 2026" and "December 1, 2026"
const shortDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const longDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const sameName = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase()

export type StatementPaper = {
  file_name: string
  // the words under the title
  about: string
  // who the statement is for: the name, and the line under it
  for_name: string
  for_line: string
  // the facts beside it (strong: the one that is set apart)
  facts: { label: string; value: string; strong?: boolean }[]
  columns: { label: string; number?: boolean }[]
  // muted: the words in grey after the second cell (the type of the line, its project)
  rows: { cells: string[]; muted?: string[]; bold?: boolean }[]
  // said in place of the lines when there are none
  empty: string | null
  // the totals under the lines (big: the last one)
  totals: { label: string; value: string; big?: boolean }[]
  company: Pick<CompanyDetails, 'name' | 'address' | 'phone' | 'mobile' | 'website'>
}

const companyOf = async (organizationId: string): Promise<StatementPaper['company']> => {
  const company = await loadCompanyDetails(organizationId)
  return { name: company.name, address: company.address, phone: company.phone, mobile: company.mobile, website: company.website }
}

// One money account over the dates: an opening line, every line with what is left after it, a closing line
export async function accountPaper(organizationId: string, query: { id: string; from?: string | null; to?: string | null; today?: string }): Promise<StatementPaper> {
  const today = query.today ?? new Date().toISOString().slice(0, 10)
  const to = query.to || today
  const statement = await accountStatement(organizationId, query.id, { from: query.from ?? null, to }, true)
  const org = BigInt(organizationId)
  const account = await prisma.books_accounts.findFirst({ where: { organization_id: org, id: BigInt(query.id) }, select: { name: true, code: true, project_id: true } })
  if (!account) throw new HttpError(404, 'Account not found')
  // a project's account is the client's money: the statement is for the client
  const project = account.project_id === null ? null : await prisma.projects.findFirst({ where: { organization_id: org, id: account.project_id }, select: { client_id: true } })
  const client = project ? await prisma.clients.findFirst({ where: { organization_id: org, id: project.client_id }, select: { name: true } }) : null
  const company = await companyOf(organizationId)
  const from = query.from ?? statement.lines[0]?.entry_date ?? to
  const rows: StatementPaper['rows'] = [{ cells: [from, 'Opening balance', '', '', balance(cents(statement.opening_balance))], bold: true }]
  for (const line of statement.lines) {
    const type = line.source_type ?? line.source_label ?? line.type ?? ''
    // a description that only repeats who or the kind of line says nothing more
    const description = line.description !== line.party && line.description !== line.type && line.description !== line.source_label ? line.description : ''
    const what = [line.party, description].filter(Boolean).join(' · ')
    const muted = [type ? `(${type})` : '', line.project_name && !sameName(line.project_name, account.name) ? `· ${line.project_name}` : ''].filter(Boolean)
    const moneyIn = cents(line.money_in)
    const moneyOut = cents(line.money_out)
    rows.push({ cells: [line.entry_date, `${what}${line.reversed ? ' (reversed)' : ''}`, moneyIn !== 0 ? balance(moneyIn) : '', moneyOut !== 0 ? balance(moneyOut) : '', balance(cents(line.balance))], muted })
    // the fee charged on a site cost stays in the account: a line of its own, with no money moving
    if (cents(line.fee_charged) !== 0 && !line.reversed) rows.push({ cells: [line.entry_date, `Nextudio fee charged: ${line.description}`, '', '', balance(cents(line.balance))], muted: [`(${balance(cents(line.fee_charged))}, stays here)`] })
  }
  rows.push({ cells: [to, 'Closing balance', balance(cents(statement.total_in)), balance(cents(statement.total_out)), balance(cents(statement.closing_balance))], bold: true })
  return {
    file_name: `Statement ${account.name.replace(/[^\w ]+/g, '')} ${from} to ${to}.pdf`,
    about: account.name,
    for_name: client?.name ?? 'Nextudio',
    for_line: `${account.name} · ${account.code}`,
    facts: [
      { label: 'Period:', value: `${shortDay(from)} to ${shortDay(to)}` },
      { label: 'Statement Date:', value: longDay(today) },
      { label: 'Opening Balance:', value: balance(cents(statement.opening_balance)) },
      { label: 'Closing Balance (USD):', value: balance(cents(statement.closing_balance)), strong: true },
    ],
    columns: [{ label: 'Date' }, { label: 'Description' }, { label: 'In', number: true }, { label: 'Out', number: true }, { label: 'Balance', number: true }],
    rows,
    empty: null,
    totals: [
      { label: 'Opening balance:', value: balance(cents(statement.opening_balance)) },
      { label: 'Money in:', value: balance(cents(statement.total_in)) },
      { label: 'Money out:', value: balance(cents(statement.total_out)) },
      { label: 'Closing balance (USD):', value: balance(cents(statement.closing_balance)), big: true },
    ],
    company,
  }
}

// Everything paid to one partner (and what the partner put in, as a minus), oldest first, with a running total.
// Every date: a statement of account is the whole account. A line booked for all the partners at once shows this
// partner's share, and says what the whole line was.
export async function partnerPaper(organizationId: string, query: { id: string; today?: string }): Promise<StatementPaper> {
  const today = query.today ?? new Date().toISOString().slice(0, 10)
  const statements = await partnerStatements(organizationId, { from: null, to: null })
  const statement = statements.find((one) => one.partner.id === query.id)
  if (!statement) throw new HttpError(404, 'Partner not found')
  const org = BigInt(organizationId)
  const ids = [...new Set(statement.lines.map((line) => BigInt(line.entry_id)))]
  const entries = await prisma.books_entries.findMany({ where: { organization_id: org, id: { in: ids } }, select: { id: true, project_id: true, source_label: true, source_part: true, import_source: true } })
  const entryOf = new Map(entries.map((entry) => [entry.id.toString(), entry]))
  const projectIds = [...new Set(entries.map((entry) => entry.project_id).filter((id): id is bigint => id !== null))]
  const projectName = new Map((await prisma.projects.findMany({ where: { organization_id: org, id: { in: projectIds } }, select: { id: true, name: true } })).map((project) => [project.id.toString(), project.name]))
  // the account the money was paid from: the entry's line on a money account
  const paidFrom = new Map<string, string>()
  const moneyLines = await prisma.books_entry_lines.findMany({ where: { organization_id: org, entry_id: { in: ids }, account: { kind: 'money' } }, select: { entry_id: true, account: { select: { name: true } } }, orderBy: { id: 'asc' } })
  for (const line of moneyLines) if (!paidFrom.has(line.entry_id.toString())) paidFrom.set(line.entry_id.toString(), line.account.name)
  const share = statements.length === 2 ? 'half share' : 'equal share'
  let running = 0
  const rows: StatementPaper['rows'] = statement.lines.map((line) => {
    const entry = entryOf.get(line.entry_id)
    // what was paid to the partner counts up; what the partner put in counts down
    const paid = -line.amount
    running += paid
    // the type the imported books gave the line, else how they named it, else its category here
    const type = (entry && entry.source_part !== null ? (entry.import_source?.match(/^[^:]*: (.+)$/s)?.[1] ?? null) : null) ?? entry?.source_label ?? line.type
    const project = entry?.project_id ? (projectName.get(entry.project_id.toString()) ?? '') : ''
    return {
      cells: [line.date, `${line.description}${line.shared ? ` (${share} of ${plain(line.whole)})` : ''}`, project, paidFrom.get(line.entry_id) ?? '', cash(paid), cash(running)],
      muted: type ? [`(${type})`] : [],
    }
  })
  rows.push({ cells: ['', 'Total paid', '', '', '', cash(running)], bold: true })
  return {
    file_name: `Statement ${statement.partner.name.replace(/[^\w ]+/g, '')}.pdf`,
    about: `Partner · ${statement.partner.name}`,
    for_name: statement.partner.name,
    for_line: `Partner${statement.partner.code ? ` · account ${statement.partner.code}` : ''}`,
    facts: [
      { label: 'Period:', value: statement.lines.length > 0 ? `${shortDay(statement.lines[0].date)} to ${shortDay(today)}` : '-' },
      { label: 'Statement Date:', value: longDay(today) },
      { label: 'Payments:', value: String(statement.lines.length) },
      { label: 'Total Paid (USD):', value: cash(running), strong: true },
    ],
    columns: [{ label: 'Date' }, { label: 'Description' }, { label: 'Project' }, { label: 'Paid from' }, { label: 'Amount', number: true }, { label: 'Total paid', number: true }],
    rows,
    empty: statement.lines.length === 0 ? 'No payments yet.' : null,
    totals: [],
    company: await companyOf(organizationId),
  }
}

// The logo, embedded so that it prints
let logo: string | null = null
const logoData = () => (logo ??= `data:image/webp;base64,${fs.readFileSync(path.resolve(__dirname, '../../../assets/nextudio-logo.webp')).toString('base64')}`)

// The paper as a sheet, the same as the one on the screen
export function paperHtml(paper: StatementPaper): string {
  const e = escapeHtml
  const company = paper.company
  const address = (company.address ?? '').split('\n').map((part) => part.trim()).filter(Boolean)
  const contact = [company.phone, company.mobile, company.website].filter((part): part is string => Boolean(part))
  const numbers = new Set(paper.columns.map((column, index) => (column.number ? index : -1)))
  const cell = (text: string, index: number, row: StatementPaper['rows'][number]) => {
    const words = index === 1 && row.muted && row.muted.length > 0 ? `${e(text)} <span class="mu">${e(row.muted.join(' '))}</span>` : e(text)
    return `<td${numbers.has(index) ? ' class="n"' : ''}>${row.bold ? `<b>${words}</b>` : words}</td>`
  }
  // the lines; when there are none, the words that say so, then the row of the total
  const lines = (paper.empty ? paper.rows.filter((row) => row.bold) : paper.rows).map((row) => `<tr>${row.cells.map((text, index) => cell(text, index, row)).join('')}</tr>`).join('')
  const rows = `${paper.empty ? `<tr><td colspan="${paper.columns.length}">${e(paper.empty)}</td></tr>` : ''}${lines}`
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { font-family: Arial, Helvetica, sans-serif; font-size: 12px; line-height: 1.35; color: #111; margin: 0; }
  .rh { display: flex; justify-content: space-between; gap: 12px; padding: 0 0 14px; }
  .lg img { display: block; width: 60mm; height: auto; margin-top: 2mm; }
  .rt { text-align: right; font-size: 11px; }
  .rt h3 { font-size: 28px; font-weight: 400; letter-spacing: 0.5px; margin: 0; line-height: 1; }
  .pj { color: #888; margin: 4px 0 12px; }
  .co b { font-size: 12px; }
  .mid { display: flex; justify-content: space-between; gap: 12px; border-top: 1px solid #ddd; padding: 14px 0; }
  .to span { color: #999; display: block; }
  .meta { display: grid; grid-template-columns: auto auto; gap: 3px 12px; align-content: start; font-size: 11px; margin: 0; }
  .meta dt { font-weight: 700; text-align: right; }
  .meta dd { margin: 0; }
  .meta .hl { background: #f0f0f0; padding: 3px 6px; }
  table { width: 100%; border-collapse: collapse; page-break-inside: auto; }
  tr { page-break-inside: avoid; }
  th { background: #000; color: #fff; font-weight: 600; padding: 7px 8px; text-align: left; font-size: 11px; }
  td { padding: 7px 8px; border-bottom: 2px solid #e6e6e6; vertical-align: top; font-size: 11px; white-space: nowrap; }
  td:nth-child(2) { white-space: normal; width: 100%; }
  .n { text-align: right; }
  .mu { color: #888; }
  .sum { display: grid; grid-template-columns: 1fr auto; gap: 4px 24px; justify-content: end; text-align: right; padding: 14px 8px 0; font-size: 11px; }
  .sum .big { font-size: 14px; }
  .ft { text-align: center; color: #888; font-size: 11px; padding: 14px 0 0; }
</style></head><body>
  <div class="rh">
    <div class="lg"><img src="${logoData()}" alt=""></div>
    <div class="rt"><h3>STATEMENT OF ACCOUNT</h3><div class="pj">${e(paper.about)}</div>
      <div class="co"><b>${e(company.name ?? '')}</b>${address.map((part) => `<br>${e(part)}`).join('')}${contact.length > 0 ? `<br><br>${contact.map((part) => e(part)).join('<br>')}` : ''}</div></div>
  </div>
  <div class="mid">
    <div class="to"><span>STATEMENT FOR</span><b>${e(paper.for_name)}</b><br>${e(paper.for_line)}</div>
    <dl class="meta">${paper.facts.map((fact) => `<dt${fact.strong ? ' class="hl"' : ''}>${e(fact.label)}</dt><dd${fact.strong ? ' class="hl"' : ''}>${fact.strong ? `<b>${e(fact.value)}</b>` : e(fact.value)}</dd>`).join('')}</dl>
  </div>
  <table>
    <thead><tr>${paper.columns.map((column) => `<th${column.number ? ' class="n"' : ''}>${e(column.label)}</th>`).join('')}</tr></thead>
    <tbody>${rows}</tbody>
  </table>
  ${paper.totals.length > 0 ? `<div class="sum">${paper.totals.map((total) => `<b${total.big ? ' class="big"' : ''}>${e(total.label)}</b>${total.big ? `<b class="big">${e(total.value)}</b>` : `<span>${e(total.value)}</span>`}`).join('')}</div>` : ''}
  <div class="ft">Thank you for your cooperation</div>
</body></html>`
}

export const paperPdf = (paper: StatementPaper) => renderHtmlPdf(paperHtml(paper))
