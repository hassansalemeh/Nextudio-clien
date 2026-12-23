// Builds an INVENTED workbook and an invented demo export with the same shapes as the admin's real files, for the
// import test. Every name and amount here is made up; the real files are never read by tests and never in the repo.
//
// The workbook has the three account-sheet layouts the importer recognises (by their heading rows), a totals
// sheet, a per-project table and a line list:
//   A  company accounts:  Date | Description | Who | Project | Category | In | Out | Balance | Note
//   B  project accounts:  Date | JV no. | Type | Description | Paid to / received from | Account | Code | In | Out | Balance | Note
//   C  project accounts:  Date | Description | Type | Money in | Money out | Balance

const path = require('path')
const fs = require('fs')

const d = (day) => new Date(`2024-${day}T00:00:00Z`)

// Each account sheet is described by its opening balance and its lines; the running balance and totals row are
// worked out here, the way the real sheets carry them.
function sheetA(title, opening, lines) {
  const rows = [[title], [], ['Date', 'Description', 'Who', 'Project', 'Category', 'In', 'Out', 'Balance', 'Note'], [null, 'Opening balance', null, null, null, null, null, opening, null]]
  let balance = opening
  for (const [day, description, who, project, category, moneyIn, moneyOut] of lines) {
    balance = Math.round((balance + (moneyIn ?? 0) - (moneyOut ?? 0)) * 100) / 100
    rows.push([d(day), description, who, project, category, moneyIn, moneyOut, balance, null])
  }
  const sum = (index) => Math.round(lines.reduce((total, line) => total + (line[index] ?? 0), 0) * 100) / 100
  rows.push([], [null, 'Totals', null, null, null, sum(5), sum(6), balance, null])
  return rows
}

function sheetB(title, lines) {
  const rows = [[title], [], ['Date', 'JV no.', 'Type', 'Description', 'Paid to / received from', 'Account', 'Code', 'In', 'Out', 'Balance', 'Note']]
  let balance = 0
  lines.forEach(([day, type, description, who, moneyIn, moneyOut], index) => {
    balance = Math.round((balance + (moneyIn ?? 0) - (moneyOut ?? 0)) * 100) / 100
    rows.push([d(day), `JV-${String(index + 1).padStart(3, '0')}`, type, description, who, 'Example account', '10000001', moneyIn, moneyOut, balance, null])
  })
  const sum = (index) => Math.round(lines.reduce((total, line) => total + (line[index] ?? 0), 0) * 100) / 100
  rows.push([], [null, null, null, 'Totals', null, null, null, sum(4), sum(5), balance, null], [], [null, null, null, 'Summary', null, null, null, null, null, null, null], [null, null, null, 'Money still held', null, null, null, null, null, balance, null])
  return rows
}

function sheetC(title, lines) {
  const rows = [[title], [], ['Date', 'Description', 'Type', 'Money in', 'Money out', 'Balance']]
  let balance = 0
  for (const [day, description, type, moneyIn, moneyOut] of lines) {
    balance = Math.round((balance + (moneyIn ?? 0) - (moneyOut ?? 0)) * 100) / 100
    rows.push([d(day), description, type, moneyIn, moneyOut, balance])
  }
  const sum = (index) => Math.round(lines.reduce((total, line) => total + (line[index] ?? 0), 0) * 100) / 100
  rows.push([], [null, 'Totals', null, sum(3), sum(4), balance])
  return rows
}

// The invented books. Worked out by hand:
//   safe   1000 +500 -200 -300 -150 +400 -600 +250 -100 -50          =  750.00
//   wallet   50 +300 -20 +2000 -700                                  = 1630.00
//   bank      0 +900 -60.55                                          =  839.45
//   villa (client money held)  300 +2000 +1000 -700 -450 -400 +50    = 1800.00
//   office (client money held) +600 -250 -30                         =  320.00
//   fees 500 + 900 (design) + 400 - 50 (from site money) = 1750.00; costs 200 + 150 + 600 + 20 + 60.55 = 1030.55
function workbookSheets() {
  return {
    Totals: [
      ['Example Studio, the year in totals'],
      [],
      ['Fees earned', 1750],
      ['Design fees', 1400],
      ['Costs', 1030.55],
      ['Result before partners', 719.45],
      ['Paid to partners', 100],
      ['Money in company accounts', 3219.45],
      ['Client money held', 2120],
    ],
    Projects: [
      ['Projects'],
      [],
      ['Project', 'Client', 'Site money in', 'Site costs', 'Fees taken', 'Balance'],
      ['Example Villa', 'Example Client One', 3300, 1150, 350, 1800],
      ['Example Office', 'Example Client Two', 600, 280, 0, 320],
      [],
      ['Total', null, 3900, 1430, 350, 2120],
    ],
    'Example Safe': sheetA('Example Safe', 1000, [
      ['01-05', 'Design fee, first part', 'Example Client One', 'Example Villa', 'Design fee', 500, null],
      ['01-10', 'Office rent', 'Example Landlord', null, 'Rent', null, 200],
      ['01-12', 'To the wallet', null, null, 'Safe to wallet', null, 300],
      ['02-01', 'Site survey', 'Example Surveyor', 'Example Villa', 'Sub-consultants', null, 150],
      ['02-10', 'Fee taken from the site money', null, 'Example Villa', 'Fee from site money', 400, null],
      ['03-01', 'Salary', 'Example Architect', null, 'Salaries', null, 600],
      ['03-05', 'Partners put money in', 'Example Partner', null, 'From partners', 250, null],
      ['03-20', 'Drawings', 'Example Partner', null, "Partners' drawings", null, 100],
      ['03-25', 'Fee given back to the site', null, 'Example Villa', 'Fee put back', null, 50],
    ]),
    'Example Wallet': sheetA('Example Wallet', 50, [
      ['01-13', 'From the safe', null, null, 'Safe to wallet', 300, null],
      ['01-20', 'Wallet charges', null, null, 'Bank charges', null, 20],
      ['02-15', 'Client money for the site', 'Example Client One', 'Example Villa', 'Client site money', 2000, null],
      ['02-20', 'Tiles paid for the site', 'Example Builder', 'Example Villa', 'Site cost paid', null, 700],
    ]),
    'Example Bank': sheetA('Example Bank', 0, [
      ['03-10', 'Design fee', 'Example Client Two', 'Example Office', 'Design fee', 900, null],
      ['03-15', 'Bank charges', null, null, 'Bank charges', null, 60.55],
    ]),
    'Villa site': sheetB('Example Villa, site account', [
      ['01-01', 'Opening balance', 'Brought forward', null, 300, null],
      ['02-15', 'Client payment', 'Paid into the wallet', 'Example Client One', 2000, null],
      ['02-18', 'Client payment', 'Cash at the site', 'Example Client One', 1000, null],
      ['02-20', 'Site cost', 'Tiles', 'Example Builder', null, 700],
      ['02-25', 'Site cost', 'Labour', 'Example Builder', null, 450],
      ['02-11', 'Fee', 'Fee taken', null, null, 400],
      ['03-25', 'Fee put back', 'Fee given back', null, 50, null],
    ]),
    'Office site': sheetC('Example Office, site account', [
      ['03-01', 'Client payment', 'Client payment', 600, null],
      ['03-03', 'Paint', 'Site cost', null, 250],
      ['03-04', 'Small items', null, null, 30],
    ]),
    'Site money in': [
      ['Client money received for sites'],
      [],
      ['Date', 'Project', 'Amount'],
      [d('02-15'), 'Example Villa', 2000],
      [d('02-18'), 'Example Villa', 1000],
      [d('03-01'), 'Example Office', 600],
      [],
      [null, 'Total', 3600],
    ],
    Notes: [['Nothing to import on this sheet']],
  }
}

function exportSheets() {
  return {
    Entries: [['Date', 'Description', 'Amount'], ['(none yet)']],
    Receipts: [['Date', 'Received from', 'Amount'], ['(none yet)']],
    Invoices: [['Date', 'Client', 'Total'], ['(none yet)']],
    'Fee rates': [['Project', 'Fee rate (%)'], ['Example Villa', 12.5], ['Example Office', 0]],
    'Fixed demo suppliers': [['Supplier', 'What for', 'Paid in year'], ['Example Surveyor', 'Surveying', 150], ['Example Builder', 'Building', 1150], ['Example Printer', 'Printing', 75]],
    'Fixed demo employees': [['Employee', 'Paid', 'Payments', 'Last paid'], ['Example Architect', 600, 1, '1 Mar']],
    'Fixed open invoices': [['ID', 'Client / project', 'Invoice', 'Still to collect'], [1, 'Example Client One / Example Villa', 'EX-INV-001', 1200], [2, 'Example Client Two / Example Office', 'EX-INV-002', 300.5]],
  }
}

// The mapping file the admin keeps beside the workbook, here for the invented one. ids: what the test seeded.
function fixtureMapping(ids) {
  return {
    label: 'Example import 2024',
    year: 2024,
    opening_date: '2023-12-31',
    equity_account: { code: '3900', name: 'Opening balance equity', kind: 'equity' },
    accounts: [
      { code: '4000', name: 'Design fees', kind: 'income', report_group: 'fees' },
      { code: '4010', name: 'Contracting fees', kind: 'income', report_group: 'fees' },
      { code: '5000', name: 'Salaries', kind: 'expense', report_group: 'staff' },
      { code: '5100', name: 'Rent', kind: 'expense', report_group: 'office' },
      { code: '5200', name: 'Bank charges', kind: 'expense', report_group: 'bank' },
      { code: '5300', name: 'Sub-consultants', kind: 'expense', report_group: 'sub_consultants' },
      { code: '3000', name: 'Partners', kind: 'partners' },
    ],
    categories: [
      { name: 'Design fee', direction: 'in', account: '4000', needs_project: true },
      { name: 'Rent', direction: 'out', account: '5100' },
      { name: 'Site costs', direction: 'out', to_project_account: true },
    ],
    sheets: {
      Totals: { check: true },
      Projects: { check: true },
      'Site money in': { check: true },
      Notes: { ignore: true },
      'Example Safe': { account: { code: '1000', name: 'Example safe', kind: 'money', money_type: 'cash' } },
      'Example Wallet': { account: { code: '1020', name: 'Example wallet', kind: 'money', money_type: 'wallet' } },
      'Example Bank': { account: { code: '1010', name: 'Example bank', kind: 'money', money_type: 'bank' } },
      'Villa site': { project_id: ids.villa, account: { code: 'P-VILLA', name: 'Client money: Example Villa', kind: 'project' }, cash_account: { code: 'C-VILLA', name: 'Site cash: Example Villa', kind: 'money', money_type: 'cash' } },
      'Office site': { project_id: ids.office, account: { code: 'P-OFFICE', name: 'Client money: Example Office', kind: 'project' }, cash_account: { code: 'C-OFFICE', name: 'Site cash: Example Office', kind: 'money', money_type: 'cash' } },
    },
    rules: {
      'Design fee': { post: '4000', category: 'Design fee' },
      Rent: { post: '5100', category: 'Rent' },
      'Safe to wallet': { pair: 'between company accounts' },
      'Sub-consultants': { post: '5300' },
      'Fee from site money': { pair: 'site fee', fee: '4010' },
      'Fee put back': { pair: 'site fee', fee: '4010' },
      Salaries: { post: '5000' },
      'From partners': { post: '3000' },
      "Partners' drawings": { post: '3000' },
      'Bank charges': { post: '5200' },
      'Client site money': { pair: 'client money' },
      'Site cost paid': { pair: 'site cost' },
      'Client payment': { pair: 'client money', else: 'site' },
      'Site cost': { pair: 'site cost', else: 'site', category: 'Site costs' },
      Fee: { pair: 'site fee', fee: '4010' },
      '(blank)': { site: true },
    },
    projects: { 'Example Villa': ids.villa, 'Example Office': ids.office },
    who: {
      'Example Surveyor': { supplier_id: ids.surveyor },
      'Example Builder': { supplier_name: 'Example Builder' },
      'Example Architect': { employee_id: ids.architect },
      'Example Client One': { client_id: ids.clientOne },
    },
    export: {
      fee_rates: { 'Example Villa': ids.villa, 'Example Office': ids.office },
      suppliers: { 'Example Surveyor': ids.surveyor, 'Example Builder': 'create', 'Example Printer': 'skip' },
      employees: { 'Example Architect': ids.architect },
      open_invoices: { 'EX-INV-001': { client_id: ids.clientOne, project_id: ids.villa } },
    },
    checks: {
      labelled: [
        {
          sheet: 'Totals',
          label_column: 0,
          amount_column: 1,
          rows: {
            'Fees earned': { figure: 'income' },
            'Design fees': { accounts: ['4000'] },
            Costs: { figure: 'costs' },
            'Result before partners': { figure: 'result_before_partners' },
            'Paid to partners': { figure: 'partners_paid' },
            'Money in company accounts': { figure: 'money' },
            'Client money held': { figure: 'site_money_held' },
          },
        },
      ],
      by_project: [{ sheet: 'Projects', project_column: 0, columns: { 'Site money in': 'site_in', 'Site costs': 'site_out', 'Fees taken': 'fees_from_site', Balance: 'held' }, projects: { Total: null } }],
      line_lists: [{ sheet: 'Site money in', amount_column: 'Amount', from: { sheets: ['Villa site', 'Office site'], direction: 'in', labels: ['Client payment'] } }],
    },
  }
}

async function writeBook(serverDir, file, sheets) {
  const writeXlsxFile = require(path.join(serverDir, 'node_modules', 'write-excel-file', 'node')).default
  const cell = (value) => (value === null || value === undefined ? null : value instanceof Date ? { value, type: Date, format: 'dd/mm/yyyy' } : typeof value === 'number' ? { value, type: Number } : { value: String(value), type: String })
  const buffer = await (await writeXlsxFile(Object.entries(sheets).map(([sheet, data]) => ({ sheet, data: data.map((row) => row.map(cell)) })))).toBuffer()
  fs.writeFileSync(file, Buffer.from(buffer))
  return file
}

// change(workbook, exported): lets a test spoil the invented files before they are written
async function makeBooksFixture(serverDir, dir, change = () => undefined) {
  const workbook = workbookSheets()
  const exported = exportSheets()
  change(workbook, exported)
  fs.mkdirSync(dir, { recursive: true })
  return { workbook: await writeBook(serverDir, path.join(dir, 'invented-books.xlsx'), workbook), export: await writeBook(serverDir, path.join(dir, 'invented-export.xlsx'), exported) }
}

module.exports = { makeBooksFixture, fixtureMapping }
