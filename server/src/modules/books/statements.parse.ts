import { HttpError } from '../../shared'

// Turns an uploaded bank or Whish statement (xlsx or csv) into dated, signed amounts. Nothing here touches the
// database: a file goes in, a grid of cells comes out, and a column mapping turns the grid into statement lines.

export type Cell = string | number | boolean | Date | null
export type Grid = Cell[][]

export type Mapping = {
  // the row holding the column titles, counted from 1; the lines start on the next row
  header_row: number
  // columns counted from 0
  date: number
  description: number | null
  // 'single': one column, money in positive and money out negative; 'in_out': one column each
  amount_mode: 'single' | 'in_out'
  amount: number | null
  money_in: number | null
  money_out: number | null
  // for a 'single' column where spending is written as a positive number (some card statements)
  flip_sign: boolean
  date_format: 'dmy' | 'mdy'
}

export type ParsedLine = { position: number; line_date: string; amount: number; description: string }

// read-excel-file ships its types as an ES module only; its CommonJS build is loaded directly
// eslint-disable-next-line @typescript-eslint/no-require-imports
const readXlsxFile: (file: Buffer) => Promise<{ sheet: string; data: Grid }[]> = require('read-excel-file/node').default

export const MAX_STATEMENT_LINES = 5000
const MAX_GRID_ROWS = 20000

// ---- reading the file ----

// A small CSV reader: quoted cells, doubled quotes, line breaks inside quotes, and a comma, semicolon or tab
// between cells (whichever the first line uses most).
export function parseCsv(text: string): Grid {
  const clean = text.replace(/^\uFEFF/, '')
  const firstLine = clean.slice(0, clean.search(/\r?\n|$/))
  const count = (ch: string) => firstLine.split(ch).length - 1
  const delimiter = [',', ';', '\t'].sort((x, y) => count(y) - count(x))[0]

  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += ch
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows.map((r) => r.map((value) => (value.trim() === '' ? null : value.trim())))
}

const isXlsx = (file: Buffer) => file.length > 4 && file[0] === 0x50 && file[1] === 0x4b && file[2] === 0x03 && file[3] === 0x04

export async function readGrid(file: Buffer): Promise<Grid> {
  let grid: Grid
  if (isXlsx(file)) {
    try {
      // the first sheet of the workbook
      grid = (await readXlsxFile(file))[0]?.data ?? []
    } catch {
      throw new HttpError(400, 'This Excel file could not be opened. Save it again as .xlsx or .csv and retry')
    }
  } else {
    // old binary .xls files and other things that are not text
    if (file.subarray(0, 2000).includes(0)) throw new HttpError(400, 'Upload the statement as an .xlsx or .csv file')
    grid = parseCsv(file.toString('utf8'))
  }
  grid = grid.filter((row) => row.some((cell) => cell !== null && cell !== ''))
  if (grid.length === 0) throw new HttpError(400, 'The file is empty')
  if (grid.length > MAX_GRID_ROWS) throw new HttpError(400, 'The file has too many rows')
  return grid
}

// ---- reading one cell ----

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

function isoDate(year: number, month: number, day: number): string | null {
  if (year < 100) year += 2000
  const date = new Date(Date.UTC(year, month - 1, day))
  if (year < 1990 || year > 2100 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return date.toISOString().slice(0, 10)
}

export function cellDate(cell: Cell, format: 'dmy' | 'mdy'): string | null {
  if (cell instanceof Date) return Number.isNaN(cell.getTime()) ? null : cell.toISOString().slice(0, 10)
  // a date Excel stored as a plain day count
  if (typeof cell === 'number') {
    if (cell < 32874 || cell > 73415) return null
    return new Date(Math.round((cell - 25569) * 86400000)).toISOString().slice(0, 10)
  }
  if (typeof cell !== 'string') return null
  const text = cell.trim()
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(text)
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]))
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:\s.*)?$/.exec(text)
  if (m) {
    const [first, second, year] = [Number(m[1]), Number(m[2]), Number(m[3])]
    // a part over 12 can only be the day, whatever the chosen order
    const dayFirst = first > 12 ? true : second > 12 ? false : format === 'dmy'
    return dayFirst ? isoDate(year, second, first) : isoDate(year, first, second)
  }
  m = /^(\d{1,2})[\s-]([A-Za-z]{3})[A-Za-z]*[\s,-]+(\d{2}|\d{4})$/.exec(text)
  if (m) {
    const month = MONTHS.indexOf(m[2].toLowerCase())
    return month < 0 ? null : isoDate(Number(m[3]), month + 1, Number(m[1]))
  }
  return null
}

// "1,234.56", "(250.00)", "-250", "$ 40", "1.234,56" and plain numbers. Null when the cell holds no amount.
export function cellAmount(cell: Cell): number | null {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null
  if (typeof cell !== 'string') return null
  let text = cell.replace(/[^\d.,()\-+]/g, '')
  if (!/\d/.test(text)) return null
  const negative = text.includes('(') || text.startsWith('-') || text.endsWith('-')
  text = text.replace(/[()\-+]/g, '')
  const lastComma = text.lastIndexOf(',')
  const lastDot = text.lastIndexOf('.')
  if (lastComma >= 0 && lastDot >= 0) {
    // both are used: the one written last is the decimal mark
    text = lastComma > lastDot ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '')
  } else if (lastComma >= 0) {
    text = /,\d{1,2}$/.test(text) && text.indexOf(',') === lastComma ? text.replace(',', '.') : text.replace(/,/g, '')
  }
  const value = Number(text)
  if (!Number.isFinite(value)) return null
  return negative ? -value : value
}

const cellText = (cell: Cell) => (cell === null ? '' : cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell).trim())

// What the admin sees to choose the columns: the grid as plain text
export function gridPreview(grid: Grid, rows = 40) {
  return grid.slice(0, rows).map((row) => row.map(cellText))
}

// ---- guessing the columns ----

const looksLike = (title: string, words: string[]) => words.some((word) => title.includes(word))

// Finds the title row (the first row naming a date column and an amount column) and guesses each column from its
// title. Only a suggestion: the admin confirms or changes it before anything is saved.
export function guessMapping(grid: Grid): Mapping | null {
  for (let r = 0; r < Math.min(grid.length, 30); r++) {
    const titles = grid[r].map((cell) => cellText(cell).toLowerCase())
    const find = (words: string[], not: string[] = []) => titles.findIndex((t) => t !== '' && looksLike(t, words) && !looksLike(t, not))
    const date = find(['date', 'تاريخ'])
    if (date < 0) continue
    const moneyIn = find(['credit', 'money in', 'deposit', 'paid in', 'received', 'دائن'], ['card'])
    const moneyOut = find(['debit', 'money out', 'withdraw', 'paid out', 'مدين'], ['card'])
    const amount = find(['amount', 'المبلغ', 'value'], ['balance'])
    const description = find(['description', 'details', 'narrative', 'particulars', 'memo', 'reference', 'transaction', 'البيان', 'note'], ['date'])
    const base = { header_row: r + 1, date, description: description < 0 ? null : description }
    const rest = { flip_sign: false, date_format: 'dmy' as const }
    if (moneyIn >= 0 && moneyOut >= 0) return { ...base, amount_mode: 'in_out', amount: null, money_in: moneyIn, money_out: moneyOut, ...rest }
    if (amount >= 0) return { ...base, amount_mode: 'single', amount, money_in: null, money_out: null, ...rest }
  }
  return null
}

// The title of each mapped column, kept with the remembered mapping so next month's file is only trusted to have
// the same layout when its titles are the same.
export function mappingTitles(grid: Grid, mapping: Mapping): string[] {
  const titles = grid[mapping.header_row - 1] ?? []
  return [mapping.date, mapping.description, mapping.amount, mapping.money_in, mapping.money_out].map((column) => (column === null ? '' : cellText(titles[column] ?? null).toLowerCase()))
}

// ---- the lines ----

export function parseLines(grid: Grid, mapping: Mapping): { lines: ParsedLine[]; skipped: number } {
  if (mapping.header_row > grid.length) throw new HttpError(400, 'The title row is beyond the end of the file')
  const width = Math.max(...grid.map((row) => row.length))
  const columns = [mapping.date, mapping.description, ...(mapping.amount_mode === 'single' ? [mapping.amount] : [mapping.money_in, mapping.money_out])]
  if (columns.some((column) => column !== null && column >= width)) throw new HttpError(400, 'One of the chosen columns is not in the file')
  if (mapping.amount_mode === 'single' && mapping.amount === null) throw new HttpError(400, 'Choose the amount column')
  if (mapping.amount_mode === 'in_out' && (mapping.money_in === null || mapping.money_out === null)) throw new HttpError(400, 'Choose the money-in and the money-out columns')

  const lines: ParsedLine[] = []
  let skipped = 0
  for (const row of grid.slice(mapping.header_row)) {
    const date = cellDate(row[mapping.date] ?? null, mapping.date_format)
    let amount: number | null
    if (mapping.amount_mode === 'single') {
      amount = cellAmount(row[mapping.amount!] ?? null)
      if (amount !== null && mapping.flip_sign) amount = -amount
    } else {
      const moneyIn = Math.abs(cellAmount(row[mapping.money_in!] ?? null) ?? 0)
      const moneyOut = Math.abs(cellAmount(row[mapping.money_out!] ?? null) ?? 0)
      amount = moneyIn - moneyOut
    }
    const cents = amount === null ? 0 : Math.round(amount * 100)
    // rows that are not a movement of money: sub-titles, opening and closing balances, totals, blank lines
    if (date === null || cents === 0 || Math.abs(cents) > 99999999999999) {
      skipped++
      continue
    }
    const description = mapping.description === null ? '' : cellText(row[mapping.description] ?? null).slice(0, 500)
    lines.push({ position: lines.length + 1, line_date: date, amount: cents / 100, description })
  }
  if (lines.length === 0) throw new HttpError(400, 'No dated amounts were found with these columns. Check the title row and the columns')
  if (lines.length > MAX_STATEMENT_LINES) throw new HttpError(400, `A statement holds at most ${MAX_STATEMENT_LINES} lines. Upload it in smaller parts`)
  return { lines, skipped }
}

// ---- matching ----

export type BookLine = { id: string; date: string; cents: number }
export const MATCH_DAYS = 3

const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86400000)

// A statement line matches a line in the books on the same account with the same amount (to the cent, same sign)
// and a date at most 3 days away. Each line is used once. The nearest date wins, then the earlier statement line,
// then the lower id in the books.
export function matchLines(statementLines: { id: string; position: number; date: string; cents: number }[], bookLines: BookLine[]): Map<string, string> {
  const byAmount = new Map<number, BookLine[]>()
  for (const line of bookLines) byAmount.set(line.cents, [...(byAmount.get(line.cents) ?? []), line])
  const pairs: { statementId: string; bookId: string; distance: number; position: number; bookNumber: bigint }[] = []
  for (const line of statementLines) {
    for (const candidate of byAmount.get(line.cents) ?? []) {
      const distance = Math.abs(dayNumber(line.date) - dayNumber(candidate.date))
      if (distance <= MATCH_DAYS) pairs.push({ statementId: line.id, bookId: candidate.id, distance, position: line.position, bookNumber: BigInt(candidate.id) })
    }
  }
  pairs.sort((x, y) => x.distance - y.distance || x.position - y.position || (x.bookNumber < y.bookNumber ? -1 : x.bookNumber > y.bookNumber ? 1 : 0))
  const matches = new Map<string, string>()
  const used = new Set<string>()
  for (const pair of pairs) {
    if (matches.has(pair.statementId) || used.has(pair.bookId)) continue
    matches.set(pair.statementId, pair.bookId)
    used.add(pair.bookId)
  }
  return matches
}
