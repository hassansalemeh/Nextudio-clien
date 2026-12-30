// Reads the export of the admin's demo into plain rows. Nothing here touches the database, and nothing here knows
// a real name or code: a sheet is found by its name and its columns by their headings, which are the contract.
// A sheet or a column that is missing is reported by name and stops the import.

export type Cell = string | number | boolean | Date | null
export type Grid = Cell[][]
export type Sheets = { sheet: string; data: Grid }[]

// read-excel-file ships its types as an ES module only; its CommonJS build is loaded directly
// eslint-disable-next-line @typescript-eslint/no-require-imports
const readXlsxFile: (file: string | Buffer) => Promise<Sheets> = require('read-excel-file/node').default

export const readWorkbook = (path: string) => readXlsxFile(path)

export const usd = (cents: number) => (cents / 100).toFixed(2)
export const key = (value: string) => value.trim().toLowerCase()
const text = (value: Cell) => (value === null || value === undefined ? '' : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).trim())
// half away from zero, like every Books amount
const toCents = (value: Cell) => {
  const number = typeof value === 'number' ? value : Number(text(value).replace(/,/g, ''))
  if (!Number.isFinite(number)) return 0
  return Math.sign(number) * Math.round(Math.abs(number) * 100 + 1e-7)
}
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))

type Row = { number: number; text: (column: string) => string; cents: (column: string) => number; value: (column: string) => Cell }

// The words of a paper (an invoice line's description, its terms) as they were written: the line breaks at their
// end are part of how the paper is laid out, so they are not trimmed away
const words = (row: Row, column: string) => {
  const cell = row.value(column)
  return typeof cell === 'string' && cell.trim() !== '' ? cell.replace(/\r\n/g, '\n') : row.text(column)
}

// The rows under the heading row that holds every wanted column. A heading matches a wanted column when it starts
// with it ("closing" finds "closing Dec 18 ..."), so a date inside a heading can change without a code change.
function table(sheets: Sheets, name: string, columns: string[], problems: string[], optional: string[] = [], book = 'the export'): Row[] {
  const sheet = sheets.find((entry) => entry.sheet === name)
  if (!sheet) {
    problems.push(`${book} has no sheet "${name}"`)
    return []
  }
  const find = (header: string[], column: string) => {
    const exact = header.indexOf(key(column))
    return exact >= 0 ? exact : header.findIndex((heading) => heading.startsWith(key(column)))
  }
  const headerIndex = sheet.data.findIndex((row) => {
    const header = row.map((cell) => key(text(cell)))
    return columns.every((column) => find(header, column) >= 0)
  })
  if (headerIndex < 0) {
    const first = sheet.data.find((row) => row.filter((cell) => cell !== null).length >= 2)?.map((cell) => key(text(cell))) ?? []
    const missing = columns.filter((column) => find(first, column) < 0)
    problems.push(`sheet "${name}" has no heading row with the column${missing.length === 1 ? '' : 's'} ${(missing.length > 0 ? missing : columns).map((column) => `"${column}"`).join(', ')}`)
    return []
  }
  const header = sheet.data[headerIndex].map((cell) => key(text(cell)))
  const index = new Map([...columns, ...optional].map((column) => [column, find(header, column)]))
  const rows: Row[] = []
  for (let at = headerIndex + 1; at < sheet.data.length; at++) {
    const cells = sheet.data[at]
    if (cells.every((cell) => cell === null || cell === '')) continue
    const cell = (column: string) => {
      const position = index.get(column) ?? -1
      return position < 0 ? null : (cells[position] ?? null)
    }
    rows.push({ number: at + 1, text: (column) => text(cell(column)), cents: (column) => toCents(cell(column)), value: cell })
  }
  return rows
}

export type LedgerRow = {
  row: number
  date: string
  code: string
  name: string
  debit: number
  credit: number
  counterCode: string
  counterName: string
  accountId: string
  project: string
  who: string
  type: string
  description: string
  opening: boolean
  // how the source itself read the line, when its sheet says so (see the three optional columns below)
  part: string
  counted: string
  label: string
  // the source's own name for the line a posting came from, and for a fee the line (a site cost) it was charged on
  line: string
  feeOf: string
  // the construction division chosen for the line in the source: its two digits, 'none', or '' (never chosen)
  division: string
}

export type ExportData = {
  // kept: clients' money the source states is in this account of the company's (null when it states none)
  moneyAccounts: { id: string; name: string; code: string; balance: number; kept: number | null; note: string }[]
  // keptElsewhere: client money of the project that the source states is still in one of the company's accounts
  // (keptIn: that account's name; keptLabel: the short name the source gives the project in a sentence)
  // byDivision: the source sorts the site costs of this account by construction division (null: it does not say)
  projectAccounts: { id: string; name: string; code: string; client: string; balance: number; feePercent: number | null; note: string; keptElsewhere: number | null; keptIn: string; keptLabel: string; byDivision: boolean | null }[]
  // the statement sheet of an account in the source's own workbook, as it is there: rows of cells (a row of one
  // cell of text is a title, an empty row a gap). code: the account's code.
  accountSheets: { code: string; rows: (string | number | null)[][] }[]
  // a few sentences of the source that are the admin's own words, by what they are about ('partners shared lines')
  screenNotes: { key: string; text: string }[]
  ledgerCodes: { key: string; code: string; name: string }[]
  inTypes: { name: string; code: string }[]
  outCategories: { name: string; code: string }[]
  partners: { name: string; code: string; lines: number; taken: number; putIn: number }[]
  partnerLines: { partner: string; date: string; accountId: string; description: string; cents: number }[]
  projects: { project: string; client: string }[]
  // the type of the projects that say one ("DB projects"), as the export writes it
  projectTypes: { project: string; type: string; feePercent: number | null }[]
  // the customers (their own cards and codes, apart from the suppliers); null when the export has no such sheet
  customers: { row: number; code: string; name: string; projects: string[]; contact: string; email: string; phone: string; address: string; invoiced: number; paid: number; open: number }[] | null
  company: Record<string, string>
  suppliers: { code: string; name: string; service: string; email: string; phone: string; note: string; paid: number }[]
  // role, status, salary, start, phone and nssf are what the source's own employee card says (often nothing)
  employees: { code: string; name: string; paid: number; role: string; status: string; salary: number; start: string; phone: string; nssf: string }[]
  // how many customers the source says it took from the invoicing program it was kept in before; null: not said
  waveCustomers: number | null
  // who the source leaves without a construction division (names separated by commas); null: not said
  divisionUnassigned: string | null
  providers: { name: string; service: string; category: string; monthly: number }[]
  ledger: LedgerRow[]
  // how the demo itself read each line (in, out or a transfer), used to tell a transfer from money in or out
  // mirror: the demo shows the same money on another account too (a company account and a project's own account)
  bookLines: { accountId: string; date: string; kind: string; cents: number; description: string; mirror: boolean }[]
  typedEntries: { date: string; cents: number; kind: string }[]
  monthly: { month: string; in: number; out: number }[]
  // what the source's own monthly figures hold on top of its lines ("small book corrections"), per month
  monthCorrections: { month: string; in: number; out: number }[]
  // the invoices list (amounts in cents), and the detail of each invoice as it was written in Wave
  invoices: { row: number; number: string; waveNo: string; kind: 'normal' | 'retention' | 'site_works'; date: string; client: string; project: string; total: number; paid: number; writtenOff: number; open: number; note: string; clientShown: string }[]
  waveInvoices: { number: string; waveNo: string; date: string; due: string; billTo: string; email: string; subject: string; subtotal: number; discount: number; vat: number; total: number; notes: string; discountName: string }[]
  waveLines: { number: string; waveNo: string; line: number; service: string; description: string; quantity: number; price: number; cents: number; vat: boolean }[]
}

// The "Projects overview" sheet of the admin's workbook (not the export): the type each project has there. Only the
// two columns "Project" and "Type" are read.
export function parseProjectOverview(sheets: Sheets): { rows: { row: number; project: string; type: string }[]; problems: string[] } {
  const problems: string[] = []
  const rows = table(sheets, 'Projects overview', ['project', 'type'], problems, [], 'the workbook').map((row) => ({ row: row.number, project: row.text('project'), type: row.text('type') }))
  return { rows: rows.filter((row) => row.project !== ''), problems }
}

const INVOICE_KINDS = [
  ['inv', 'normal'],
  ['ret', 'retention'],
  ['site', 'site_works'],
] as const

// a rate written as a number or as text ("10"); anything else (empty, a note) is no rate
const percent = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value.trim()) : null)

// One row of a statement sheet as it is kept: text and numbers only; the empty cells at the end of a row that
// holds one text (a title) or nothing are dropped, so that a title is a row of one cell and a gap an empty row
function sheetRow(row: Cell[] | null): (string | number | null)[] {
  const cells = (row ?? []).map((cell) => (typeof cell === 'number' ? cell : cell === null || cell === undefined || cell === '' ? null : cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell)))
  const filled = cells.filter((cell) => cell !== null)
  if (filled.length === 0) return []
  return filled.length === 1 && typeof cells[0] === 'string' ? [cells[0]] : cells
}

export function parseExport(sheets: Sheets): { data: ExportData; problems: string[] } {
  const problems: string[] = []
  const rows = (name: string, columns: string[], optional: string[] = []) => table(sheets, name, columns, problems, optional)
  const has = (name: string) => sheets.some((entry) => entry.sheet === name)

  const data: ExportData = {
    moneyAccounts: rows('Money accounts', ['id', 'name', 'code', 'balance today'], ['client money kept', 'note']).map((row) => ({ id: row.text('id'), name: row.text('name'), code: row.text('code'), balance: row.cents('balance today'), kept: row.text('client money kept') === '' ? null : row.cents('client money kept'), note: row.text('note') })),
    projectAccounts: rows('Project accounts', ['id', 'name', 'code', 'client', 'balance today', 'contracting fee %'], ['note', 'client money kept elsewhere', 'kept in', 'kept label', 'by division']).map((row) => ({
      id: row.text('id'),
      name: row.text('name'),
      code: row.text('code'),
      client: row.text('client'),
      balance: row.cents('balance today'),
      feePercent: percent(row.value('contracting fee %')),
      note: row.text('note'),
      keptElsewhere: row.text('client money kept elsewhere') === '' ? null : row.cents('client money kept elsewhere'),
      keptIn: row.text('kept in'),
      keptLabel: row.text('kept label'),
      byDivision: row.text('by division') === '' ? null : /^(y|true|1|x)/i.test(row.text('by division')),
    })),
    accountSheets: (['Money accounts', 'Project accounts'] as const).flatMap((name) =>
      (has(name) ? rows(name, ['code'], ['statement sheet']) : [])
        .map((row) => ({ code: row.text('code'), sheet: sheets.find((entry) => entry.sheet === row.text('statement sheet') && row.text('statement sheet') !== '') }))
        .filter((one): one is { code: string; sheet: Sheets[number] } => one.sheet !== undefined)
        .map((one) => ({ code: one.code, rows: one.sheet.data.map(sheetRow) })),
    ),
    screenNotes: has('Screen notes') ? rows('Screen notes', ['key', 'text']).map((row) => ({ key: row.text('key'), text: row.text('text') })).filter((row) => row.key !== '' && row.text !== '') : [],
    ledgerCodes: rows('Ledger codes', ['key', 'code', 'name']).map((row) => ({ key: row.text('key'), code: row.text('code'), name: row.text('name') })),
    inTypes: rows('Money-in types', ['type', 'account code']).map((row) => ({ name: row.text('type'), code: row.text('account code') })),
    outCategories: rows('Money-out categories', ['category', 'account code']).map((row) => ({ name: row.text('category'), code: row.text('account code') })),
    partners: rows('Partner accounts', ['partner', 'code', 'lines', 'taken', 'put in']).map((row) => ({ name: row.text('partner'), code: row.text('code'), lines: Number(row.value('lines') ?? 0), taken: row.cents('taken'), putIn: row.cents('put in') })),
    partnerLines: rows('Partner lines', ['partner', 'date', 'account id', 'description', 'amount']).map((row) => ({ partner: row.text('partner'), date: row.text('date'), accountId: row.text('account id'), description: row.text('description'), cents: row.cents('amount') })),
    projects: rows('Projects and clients', ['project', 'client']).map((row) => ({ project: row.text('project'), client: row.text('client') })),
    projectTypes: has('DB projects') ? rows('DB projects', ['name'], ['type', 'pct']).map((row) => ({ project: row.text('name'), type: row.text('type'), feePercent: percent(row.value('pct')) })).filter((row) => row.project !== '') : [],
    customers: has('Customers')
      ? rows('Customers', ['code', 'name', 'invoiced', 'paid', 'still to pay'], ['contact', 'email', 'phone', 'address', 'projects']).map((row) => ({ row: row.number, code: row.text('code'), name: row.text('name'), projects: row.text('projects').split(',').map((name) => name.trim()).filter((name) => name !== ''), contact: row.text('contact'), email: row.text('email'), phone: row.text('phone'), address: row.text('address'), invoiced: row.cents('invoiced'), paid: row.cents('paid'), open: row.cents('still to pay') }))
      : null,
    company: Object.fromEntries(rows('Company details', ['field', 'value']).map((row) => [key(row.text('field')), row.text('value')])),
    suppliers: rows('Suppliers 2026', ['code', 'name', 'service', 'paid in 2026', 'paid since'], ['email', 'phone', 'note']).map((row) => ({ code: row.text('code'), name: row.text('name'), service: row.text('service'), email: row.text('email'), phone: row.text('phone'), note: row.text('note'), paid: row.cents('paid in 2026') + row.cents('paid since') })),
    employees: rows('Employees 2026', ['code', 'name', 'paid in 2026', 'paid since'], ['role', 'status', 'monthly salary', 'start date', 'phone', 'nssf number']).map((row) => ({
      code: row.text('code'),
      name: row.text('name'),
      paid: row.cents('paid in 2026') + row.cents('paid since'),
      role: row.text('role'),
      status: row.text('status'),
      salary: row.cents('monthly salary'),
      start: row.text('start date'),
      phone: row.text('phone'),
      nssf: row.text('nssf number'),
    })),
    waveCustomers: has('Source facts') ? (rows('Source facts', ['fact', 'value']).filter((row) => key(row.text('fact')) === 'wave customers').map((row) => (row.text('value') === '' ? null : Number(row.value('value'))))[0] ?? null) : null,
    divisionUnassigned: has('Source facts') ? (rows('Source facts', ['fact', 'value']).filter((row) => key(row.text('fact')) === 'division unassigned').map((row) => row.text('value') || null)[0] ?? null) : null,
    providers: has('Service providers') ? rows('Service providers', ['name', 'service', 'category', 'monthly fee']).map((row) => ({ name: row.text('name'), service: row.text('service'), category: row.text('category'), monthly: row.cents('monthly fee') })) : [],
    // Optional columns, for a source that says how it read each line itself: "part" (history: a line of the year's
    // books; typed: a line typed after they were closed; calculated: a line it does not keep but works out from
    // another one), "counted" (how it counted the line in the year's money)
    // and "label" (the name it gives the line in its money in / money out by category); "line" (its own name for
    // the line) and "fee of" (for a fee charged on a site cost: the "line" of that site cost).
    ledger: rows('General ledger', ['date', 'account code', 'account name', 'debit', 'credit', 'counter code', 'counter name', 'account id', 'project', 'who', 'type', 'description', 'opening entry'], ['part', 'counted', 'label', 'line', 'fee of', 'division']).map((row) => ({
      row: row.number,
      date: row.text('date'),
      code: row.text('account code'),
      name: row.text('account name'),
      debit: row.cents('debit'),
      credit: row.cents('credit'),
      counterCode: row.text('counter code'),
      counterName: row.text('counter name'),
      accountId: row.text('account id'),
      project: row.text('project'),
      who: row.text('who'),
      type: row.text('type'),
      description: row.text('description'),
      opening: row.text('opening entry') !== '' && row.text('opening entry') !== '0',
      part: key(row.text('part')),
      counted: key(row.text('counted')),
      label: row.text('label'),
      line: row.text('line'),
      feeOf: row.text('fee of'),
      division: key(row.text('division')),
    })),
    bookLines: has('2026 book lines') ? rows('2026 book lines', ['account id', 'date', 'kind', 'description', 'amount'], ['mirror']).map((row) => ({ accountId: row.text('account id'), date: row.text('date'), kind: row.text('kind'), cents: Math.abs(row.cents('amount')), description: row.text('description'), mirror: /^(y|true|1|x)/i.test(row.text('mirror')) })) : [],
    typedEntries: has('DB entries') ? rows('DB entries', ['amount', 'date', 'kind']).map((row) => ({ date: row.text('date'), cents: Math.abs(row.cents('amount')), kind: row.text('kind') })) : [],
    invoices: has('Invoices')
      ? rows('Invoices', ['no', 'kind', 'date', 'client', 'project', 'total', 'paid total', 'written off', 'open'], ['wave no', 'note', 'client shown']).map((row) => ({
          row: row.number,
          number: row.text('no'),
          waveNo: row.text('wave no'),
          kind: INVOICE_KINDS.find(([start]) => key(row.text('kind')).startsWith(start))?.[1] ?? ('' as 'normal'),
          date: row.text('date'),
          client: row.text('client'),
          project: row.text('project'),
          total: row.cents('total'),
          paid: row.cents('paid total'),
          writtenOff: row.cents('written off'),
          open: row.cents('open'),
          note: row.text('note'),
          // the client's name as the source's own invoice list writes it (the 'client' column is the customer it is counted on)
          clientShown: row.text('client shown'),
        }))
      : [],
    waveInvoices: has('Wave invoices')
      ? rows('Wave invoices', ['invoice no', 'date', 'payment due', 'bill to', 'subtotal', 'discount', 'vat', 'total'], ['wave no', 'client email', 'summary', 'notes', 'discount name']).map((row) => ({
          number: row.text('invoice no'),
          waveNo: row.text('wave no'),
          date: row.text('date'),
          due: row.text('payment due'),
          billTo: row.text('bill to'),
          email: row.text('client email'),
          subject: row.text('summary'),
          subtotal: row.cents('subtotal'),
          discount: row.cents('discount'),
          vat: row.cents('vat'),
          total: row.cents('total'),
          notes: words(row, 'notes'),
          discountName: row.text('discount name'),
        }))
      : [],
    waveLines: has('Wave invoice lines')
      ? rows('Wave invoice lines', ['invoice no', 'line', 'service', 'description', 'qty', 'unit price', 'amount'], ['wave no', 'vat']).map((row) => ({
          number: row.text('invoice no'),
          waveNo: row.text('wave no'),
          line: Number(row.value('line') ?? 0),
          service: row.text('service'),
          description: words(row, 'description'),
          quantity: Number(row.value('qty') ?? 0),
          price: Number(row.value('unit price') ?? 0),
          cents: row.cents('amount'),
          vat: /^(y|true|1|x)/i.test(row.text('vat')),
        }))
      : [],
    monthly: has('Monthly 2026') ? rows('Monthly 2026', ['month', 'money in', 'money out']).map((row) => ({ month: row.text('month'), in: row.cents('money in'), out: row.cents('money out') })) : [],
    monthCorrections: has('Monthly corrections') ? rows('Monthly corrections', ['month', 'money in', 'money out']).map((row) => ({ month: row.text('month'), in: row.cents('money in'), out: row.cents('money out') })) : [],
  }
  for (const row of data.ledger) {
    if (!isDate(row.date)) problems.push(`General ledger row ${row.row}: "${row.date}" is not a date like 2026-01-31`)
    if (row.code === '' || row.counterCode === '') problems.push(`General ledger row ${row.row} has no account code or no counter code`)
    if (row.debit < 0 || row.credit < 0 || (row.debit > 0) === (row.credit > 0)) problems.push(`General ledger row ${row.row} needs either a debit or a credit`)
  }
  for (const row of data.monthCorrections) if (!/^\d{4}-\d{2}$/.test(row.month)) problems.push(`Monthly corrections: "${row.month}" is not a month like 2026-01`)
  for (const invoice of data.invoices) {
    if (invoice.number === '') problems.push(`Invoices row ${invoice.row} has no number`)
    if ((invoice.kind as string) === '') problems.push(`Invoices row ${invoice.row}: the kind must start with inv, ret or site`)
    if (invoice.total < 0 || invoice.paid < 0 || invoice.writtenOff < 0) problems.push(`Invoices row ${invoice.row} has a negative amount`)
    if (Math.max(invoice.total - invoice.paid - invoice.writtenOff, 0) !== invoice.open) problems.push(`Invoices row ${invoice.row}: open is not total - paid - written off`)
  }
  if (has('Open invoices') && data.invoices.length > 0) {
    // the export's own list of open invoices must say the same as its invoices list
    const listed = rows('Open invoices', ['no', 'open']).reduce((sum, row) => sum + row.cents('open'), 0)
    const open = data.invoices.reduce((sum, invoice) => sum + invoice.open, 0)
    if (listed !== open) problems.push(`the sheet "Open invoices" adds up to ${usd(listed)}, the open amounts of the sheet "Invoices" to ${usd(open)}`)
  }
  return { data, problems }
}
