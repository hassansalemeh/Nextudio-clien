// Reads the admin's reconciled workbook and the demo export into plain rows. Nothing here touches the database,
// and nothing here knows a real name: sheets are recognised by the shape of their heading row only.

export type Cell = string | number | boolean | Date | null
export type Grid = Cell[][]
export type Sheets = { sheet: string; data: Grid }[]

// read-excel-file ships its types as an ES module only; its CommonJS build is loaded directly
// eslint-disable-next-line @typescript-eslint/no-require-imports
const readXlsxFile: (file: string | Buffer) => Promise<Sheets> = require('read-excel-file/node').default

export const readWorkbook = (path: string) => readXlsxFile(path)

export const toCents = (value: Cell) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null)
export const usd = (cents: number) => (cents / 100).toFixed(2)
const text = (value: Cell) => (value === null ? '' : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).trim())
const isoDate = (value: Cell) => (value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString().slice(0, 10) : null)
const blank = (row: Cell[]) => row.every((cell) => cell === null || cell === '')

// One line of an account sheet. The amount is signed the way the sheet shows it: money in positive.
export type SheetLine = {
  sheet: string
  row: number
  date: string | null
  cents: number
  // what classifies the line: the Category (company account sheets) or the Type (project account sheets)
  label: string
  project: string | null
  who: string | null
  description: string
  reference: string | null
}

export type AccountSheet = {
  sheet: string
  // A: 9 columns with Who / Project / Category.  B: 11 columns from the accounting backup.  C: 6 simple columns.
  layout: 'A' | 'B' | 'C'
  openingCents: number
  lines: SheetLine[]
  closingCents: number
  totals: { inCents: number; outCents: number } | null
  // where the sheet's own running balance or totals disagree with its lines
  problems: string[]
}

const LAYOUTS = {
  A: { in: 'In', out: 'Out', label: 'Category', who: 'Who', project: 'Project', reference: null },
  B: { in: 'In', out: 'Out', label: 'Type', who: 'Paid to / received from', project: null, reference: 'JV no.' },
  C: { in: 'Money in', out: 'Money out', label: 'Type', who: null, project: null, reference: null },
} as const

// An account sheet has a heading row starting with "Date" and holding "Balance". Anything else is not one.
export function parseAccountSheet(sheet: string, data: Grid): AccountSheet | null {
  const headerIndex = data.findIndex((row) => text(row[0]) === 'Date' && row.some((cell) => text(cell) === 'Balance'))
  if (headerIndex < 0) return null
  const header = data[headerIndex].map(text)
  const layout = header.includes('Category') ? 'A' : header.includes('JV no.') ? 'B' : header.includes('Money in') ? 'C' : null
  if (!layout) return null
  const names = LAYOUTS[layout]
  const col = (name: string | null) => (name === null ? -1 : header.indexOf(name))
  const [cIn, cOut, cBalance, cLabel, cWho, cProject, cReference, cDescription] = [col(names.in), col(names.out), col('Balance'), col(names.label), col(names.who), col(names.project), col(names.reference), col('Description')]
  if (cIn < 0 || cOut < 0 || cLabel < 0) return null

  const problems: string[] = []
  const lines: SheetLine[] = []
  let openingCents = 0
  let running = 0
  let index = headerIndex + 1
  // the lines run from the heading to the first empty row; totals and summaries come after it
  for (; index < data.length && !blank(data[index]); index++) {
    const row = data[index]
    const rowNumber = index + 1
    const moneyIn = toCents(row[cIn]) ?? 0
    const moneyOut = toCents(row[cOut]) ?? 0
    const balance = toCents(row[cBalance])
    const label = text(row[cLabel]) || '(blank)'
    const date = isoDate(row[0])
    const isOpening = lines.length === 0 && openingCents === 0 && ((date === null && moneyIn === 0 && moneyOut === 0 && balance !== null) || /^opening/i.test(label))
    if (isOpening) {
      openingCents = moneyIn !== 0 || moneyOut !== 0 ? moneyIn - moneyOut : (balance ?? 0)
      running = openingCents
    } else {
      if (moneyIn !== 0 && moneyOut !== 0) problems.push(`row ${rowNumber} has both money in and money out`)
      const cents = moneyIn - moneyOut
      running += cents
      if (cents !== 0) {
        lines.push({
          sheet,
          row: rowNumber,
          date,
          cents,
          label,
          project: cProject >= 0 ? text(row[cProject]) || null : null,
          who: cWho >= 0 ? text(row[cWho]) || null : null,
          description: text(row[cDescription]) || label,
          reference: cReference >= 0 ? text(row[cReference]) || null : null,
        })
      }
    }
    if (balance !== null && balance !== running && problems.length < 5) problems.push(`row ${rowNumber}: the sheet's balance is ${usd(balance)} but its lines add up to ${usd(running)}`)
  }

  // the totals row, if there is one: the first row after the lines with numbers under both In and Out
  let totals: AccountSheet['totals'] = null
  for (; index < data.length; index++) {
    const moneyIn = toCents(data[index][cIn])
    const moneyOut = toCents(data[index][cOut])
    if (moneyIn !== null && moneyOut !== null) {
      totals = { inCents: moneyIn, outCents: moneyOut }
      break
    }
  }
  if (totals) {
    const sumIn = lines.filter((line) => line.cents > 0).reduce((sum, line) => sum + line.cents, 0)
    const sumOut = lines.filter((line) => line.cents < 0).reduce((sum, line) => sum - line.cents, 0)
    // an opening balance counted as money in on the totals row is accepted too
    const inOk = totals.inCents === sumIn || totals.inCents === sumIn + Math.max(openingCents, 0)
    const outOk = totals.outCents === sumOut || totals.outCents === sumOut + Math.max(-openingCents, 0)
    if (!inOk) problems.push(`the totals row says ${usd(totals.inCents)} came in but the lines add up to ${usd(sumIn)}`)
    if (!outOk) problems.push(`the totals row says ${usd(totals.outCents)} went out but the lines add up to ${usd(sumOut)}`)
  }
  return { sheet, layout, openingCents, lines, closingCents: running, totals, problems }
}

// ---- the demo export ----

export type ExportData = {
  // rows typed into the demo after the lock date (entries, receipts): the importer does not load these
  demoRows: { sheet: string; rows: number }[]
  feeRates: { project: string; percent: number | null }[]
  suppliers: { name: string; trade: string | null; paidCents: number }[]
  employees: { name: string; paidCents: number; payments: number | null; lastPaid: string | null }[]
  openInvoices: { label: string; reference: string; cents: number }[]
}

// The table of one export sheet: the rows under its heading row that hold more than a placeholder
function table(sheets: Sheets, pattern: RegExp): { header: string[]; rows: Cell[][] } | null {
  const found = sheets.find((entry) => pattern.test(entry.sheet))
  if (!found) return null
  const headerIndex = found.data.findIndex((row) => row.filter((cell) => typeof cell === 'string').length >= 2)
  if (headerIndex < 0) return { header: [], rows: [] }
  return { header: found.data[headerIndex].map(text), rows: found.data.slice(headerIndex + 1).filter((row) => row.filter((cell) => cell !== null && cell !== '').length >= 2) }
}

export function parseExport(sheets: Sheets): ExportData {
  const demoRows = ['Entries', 'Receipts', 'Invoices'].map((name) => ({ sheet: name, rows: table(sheets, new RegExp(`^${name}$`, 'i'))?.rows.length ?? 0 }))
  const numberAt = (row: Cell[]) => row.findIndex((cell) => typeof cell === 'number')
  const feeRates = (table(sheets, /^fee rates$/i)?.rows ?? []).map((row) => ({ project: text(row[0]), percent: typeof row[1] === 'number' ? row[1] : null }))
  const suppliers = (table(sheets, /^fixed .*suppliers$/i)?.rows ?? []).map((row) => ({ name: text(row[0]), trade: text(row[1]) || null, paidCents: toCents(row[2]) ?? 0 }))
  const employees = (table(sheets, /^fixed .*employees$/i)?.rows ?? []).map((row) => ({ name: text(row[0]), paidCents: toCents(row[1]) ?? 0, payments: typeof row[2] === 'number' ? row[2] : null, lastPaid: text(row[3]) || null }))
  const openInvoices = (table(sheets, /^fixed open invoices$/i)?.rows ?? []).map((row) => ({ label: text(row[1]), reference: text(row[2]) || text(row[0]), cents: toCents(row[numberAt(row)]) ?? 0 }))
  return { demoRows, feeRates: feeRates.filter((rate) => rate.project !== ''), suppliers, employees, openInvoices }
}

// ---- report-style sheets, read only to be checked against ----

// The amount written beside a label on a totals sheet (the first match from the top), in cents
export function labelledAmount(data: Grid, labelColumn: number, amountColumn: number, label: string): number | null {
  const wanted = label.trim().toLowerCase()
  const row = data.find((candidate) => text(candidate[labelColumn]).toLowerCase() === wanted && typeof candidate[amountColumn] === 'number')
  return row ? toCents(row[amountColumn]) : null
}

// A table with one row per project: its heading row and the rows under it, up to the first empty row
export function projectTable(data: Grid, projectColumn: number): { header: string[]; rows: Cell[][] } | null {
  const headerIndex = data.findIndex((row) => row.filter((cell) => typeof cell === 'string').length >= 3 && text(row[projectColumn]) !== '')
  if (headerIndex < 0) return null
  const rows: Cell[][] = []
  for (let index = headerIndex + 1; index < data.length && !blank(data[index]); index++) rows.push(data[index])
  return { header: data[headerIndex].map(text), rows }
}

export const cellText = text
