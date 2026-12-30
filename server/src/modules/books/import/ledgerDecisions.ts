import { csvRecords } from './projectMap'
import { type ExportData, key, usd } from './workbook'

// The ledger decisions: a CSV kept with the admin's files, OUTSIDE the repository, that holds the admin's decision
// about single money lines of the export's "General ledger".
//
// Columns: date, account_id, amount, description, decision, note
// - date, account_id (the ledger's "account id" column) and amount name one money line. The description is only
//   needed when two lines of that account share the date and the amount.
// - decision: client_money = the money that came into one of the company's accounts on this line is a project's
//   money on its way to the project's own account. It is posted to the money in transit account, never as income,
//   so it is in none of the company's figures.
// A line that still waits for the admin (its note says ASK or PENDING), or that names no line or more than one
// line of the ledger, stops the import: nothing is decided here.

export type LedgerDecisionRow = { line: number; date: string; accountId: string; cents: number; description: string; decision: string; note: string }
export type LedgerDecisions = { rows: LedgerDecisionRow[]; problems: string[] }

const COLUMNS = ['date', 'account_id', 'amount', 'description', 'decision', 'note']
const DECISIONS = ['client_money']
// the key the transit account has on the export's "Ledger codes" sheet
const TRANSIT_KEY = 'c58'

const toCents = (value: string) => {
  const number = Number(value.replace(/,/g, ''))
  return value.trim() === '' || !Number.isFinite(number) ? Number.NaN : Math.round(Math.abs(number) * 100 + 1e-7)
}

export function parseLedgerDecisions(text: string): LedgerDecisions {
  const records = csvRecords(text)
  const head = (records[0] ?? []).map((cell) => cell.trim().toLowerCase())
  const missing = COLUMNS.filter((column) => !head.includes(column))
  if (missing.length > 0) return { rows: [], problems: [`the ledger decisions file needs the columns ${COLUMNS.join(', ')} (missing: ${missing.join(', ')})`] }
  const cell = (cells: string[], column: string) => (cells[head.indexOf(column)] ?? '').trim()
  const rows = records.slice(1).map((cells, index) => ({ line: index + 2, date: cell(cells, 'date'), accountId: cell(cells, 'account_id'), cents: toCents(cell(cells, 'amount')), description: cell(cells, 'description'), decision: cell(cells, 'decision').toLowerCase(), note: cell(cells, 'note') }))
  const problems: string[] = []
  for (const row of rows) {
    const label = `ledger decisions line ${row.line}`
    const waiting = /\b(ASK|PENDING)\b/.exec(row.note)?.[1]
    if (waiting) problems.push(`${label} still says ${waiting}: it waits for the admin's answer (then clear the note)`)
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) || row.accountId === '' || !(row.cents > 0)) problems.push(`${label} needs a date like 2026-01-31, an account id and an amount`)
    else if (!DECISIONS.includes(row.decision)) problems.push(`${label}: the decision must be ${DECISIONS.join(' or ')}`)
  }
  return { rows, problems }
}

// Rewrites the ledger rows the decisions name, before anything is planned or checked, so that the plan and every
// check see one ledger. Total debits, total credits and every money account's balance stay what the export says.
export function applyLedgerDecisions(data: ExportData, decisions: LedgerDecisions): { problems: string[]; notes: string[] } {
  const problems = [...decisions.problems]
  const notes: string[] = []
  if (problems.length > 0 || decisions.rows.length === 0) return { problems, notes }
  const transit = data.ledgerCodes.find((row) => row.key === TRANSIT_KEY)
  if (!transit) return { problems: ['the ledger decisions need the money in transit account, and the "Ledger codes" sheet has none'], notes }
  const company = new Set(data.moneyAccounts.map((account) => account.code))
  const money = new Set([...company, ...data.projectAccounts.map((account) => account.code)])
  const used = new Set<number>()
  for (const decision of decisions.rows) {
    const label = `ledger decisions line ${decision.line}`
    const rows = data.ledger.filter((row) => row.accountId === decision.accountId && row.date === decision.date && row.debit + row.credit === decision.cents && (decision.description === '' || key(row.description) === key(decision.description)))
    const debits = rows.filter((row) => row.debit > 0 && company.has(row.code))
    if (debits.length !== 1) {
      problems.push(`${label}: ${debits.length === 0 ? 'no line' : `${debits.length} lines`} of the General ledger bring${debits.length === 1 ? 's' : ''} ${usd(decision.cents)} into the company account "${decision.accountId}" on ${decision.date}${debits.length > 1 ? ' (give the description too)' : ''}`)
      continue
    }
    const debit = debits[0]
    const credit = rows.find((row) => row.credit > 0 && row.code === debit.counterCode && row.counterCode === debit.code && !used.has(row.row))
    if (!credit || used.has(debit.row)) {
      problems.push(`${label}: General ledger row ${debit.row} has no matching credit row, or is named twice`)
      continue
    }
    if (money.has(credit.code) || credit.code === transit.code) {
      problems.push(`${label}: General ledger row ${debit.row} is not income (it is posted against ${credit.code} ${credit.name}), so there is nothing to decide`)
      continue
    }
    used.add(debit.row).add(credit.row)
    notes.push(`the admin's decision (${label}): ${usd(decision.cents)} into ${debit.name} on ${decision.date} is a project's money passing through. General ledger rows ${debit.row} and ${credit.row} are posted to ${transit.code} ${transit.name}, not to ${credit.code} ${credit.name}`)
    debit.counterCode = transit.code
    debit.counterName = transit.name
    credit.code = transit.code
    credit.name = transit.name
  }
  return { problems, notes }
}
