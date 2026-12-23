// Writes an INVENTED export of the demo, of the same shape as the admin's (same sheet names and headings), for the
// import test. Every name, code and amount here is made up: nothing comes from a real file.
//
// The ledger is described once, as posting pairs, and the sheets that must agree with it (account balances,
// suppliers, employees, partners, monthly totals) are written with the figures a correct load gives.

const fs = require('fs')
const path = require('path')

// account ids as the demo names them, with their invented codes
const SAFE = { id: 'safe', code: '1000', name: 'Example safe' }
const BANK = { id: 'bank', code: '1010', name: 'Example bank' }
const VILLA = { id: 'villa', code: '1100', name: 'Example Villa' }
const OFFICE = { id: 'office', code: '1110', name: 'Example Office' }
const CODES = { held: '2100', transit: '1900', opening: '3900', partners: '3000', fromPartners: '3001', drawings: '3002', paidForClients: '4100', design: '4000', contracting: '4010', pm: '4020', misc: '5800', sub: '5300', bankCharges: '5200', salaries: '5000', rent: '5100' }
const NAMES = {
  2100: 'Client money held', 1900: 'Money in transit', 3900: 'Opening balances', 3000: 'Partners current accounts', 3001: 'From partners', 3002: "Partners' drawings", 4100: 'Costs paid for clients',
  4000: 'Design fee', 4010: 'Contracting fee', 4020: 'Project management fee', 5800: 'Miscellaneous', 5300: 'Sub-consultants', 5200: 'Bank charges', 5000: 'Staff salaries', 5100: 'Rent',
  1000: SAFE.name, 1010: BANK.name, 1100: VILLA.name, 1110: OFFICE.name,
}

// One posting pair: debit code, credit code, the account the line is on, and how the demo read the line
// (in / out / tr; null = typed into the demo after the locked books, so not among the book lines)
function ledgerPairs() {
  const pair = (date, debit, credit, amount, account, read, description, more = {}) => ({ date, debit, credit, amount, account, read, description, project: '', who: '', type: '', opening: false, ...more })
  return [
    pair('2024-01-01', SAFE.code, CODES.opening, 500, SAFE, null, 'Opening balance', { opening: true }),
    pair('2024-01-01', BANK.code, CODES.opening, 1000, BANK, null, 'Opening balance', { opening: true }),
    pair('2024-01-01', VILLA.code, CODES.held, 200, VILLA, null, 'Opening balance', { opening: true, project: 'Example Villa' }),
    pair('2024-01-10', BANK.code, CODES.design, 1500, BANK, 'in', 'Design fee, first part', { project: 'Example Office', who: 'Example Client Two', type: 'Design fee' }),
    pair('2024-01-15', CODES.rent, BANK.code, 400, BANK, 'out', 'January rent', { who: 'Example Landlord', type: 'Rent' }),
    pair('2024-01-31', CODES.salaries, BANK.code, 600, BANK, 'out', 'January salary', { who: 'Example Architect', type: 'Salary' }),
    pair('2024-02-05', VILLA.code, CODES.held, 3000, VILLA, 'in', 'Site money from the client', { project: 'Example Villa', who: 'Example Client One', type: 'Client payment' }),
    pair('2024-02-10', CODES.held, VILLA.code, 1000, VILLA, 'out', 'Concrete works', { project: 'Example Villa', who: 'Example Builder', type: 'Site cost' }),
    pair('2024-02-12', CODES.held, VILLA.code, 250.55, VILLA, 'out', 'Blocks and sand', { project: 'Example Villa', who: 'Example Builder', type: 'Site cost' }),
    // a move from the safe to the bank: one leg on each account, through the money in transit account
    pair('2024-02-20', CODES.transit, SAFE.code, 300, SAFE, 'tr', 'Cash deposited', { type: 'Internal move' }),
    pair('2024-02-20', BANK.code, CODES.transit, 300, BANK, 'tr', 'Cash deposited', { type: 'Internal move' }),
    // a fee taken from site money: income on the company side, client money on the project side
    pair('2024-03-01', BANK.code, CODES.contracting, 200, BANK, 'tr', 'Fee taken from site money', { project: 'Example Villa', type: 'Fee taken from site money' }),
    pair('2024-03-01', CODES.held, VILLA.code, 200, VILLA, 'tr', 'Fee taken from site money', { project: 'Example Villa', type: 'Fee taken from site money' }),
    pair('2024-03-10', CODES.drawings, SAFE.code, 100.01, SAFE, 'out', 'Partners draw', { type: 'Partners' }),
    pair('2024-03-15', CODES.drawings, BANK.code, 80, BANK, 'out', 'Draw for Partner One', { type: 'Partners' }),
    pair('2024-03-20', SAFE.code, CODES.fromPartners, 60, SAFE, 'in', 'Cash from Partner Two', { type: 'From partners' }),
    pair('2024-04-01', CODES.misc, SAFE.code, 40, SAFE, 'out', 'Travel paid to Partner One', { type: 'Miscellaneous' }),
    pair('2024-04-10', CODES.bankCharges, BANK.code, 12.5, BANK, 'out', 'Bank charges', { type: 'Bank fees' }),
    pair('2024-04-12', CODES.paidForClients, BANK.code, 70, BANK, 'out', 'Permit paid for the client', { project: 'Example Office', type: 'Costs paid for a client' }),
    pair('2024-04-20', BANK.code, CODES.paidForClients, 70, BANK, 'in', 'Permit paid back', { project: 'Example Office', who: 'Example Client Two', type: 'Expenses paid back' }),
    pair('2024-05-05', CODES.sub, BANK.code, 150, BANK, 'out', 'Survey', { who: 'Example Surveyor', type: 'Sub-consultant' }),
    pair('2024-05-20', BANK.code, CODES.pm, 500, BANK, 'in', 'Project management fee', { project: 'Example Shop', who: 'Example Client Three', type: 'Project management fee' }),
    // typed into the demo after the locked books: a site cost and the fee charged on it
    pair('2024-07-03', CODES.held, VILLA.code, 300, VILLA, null, 'Roof tiles', { project: 'Example Villa', who: 'Example Builder', type: 'Site cost', typed: 'out' }),
    pair('2024-07-03', CODES.held, CODES.contracting, 30, VILLA, null, 'Fee on: Roof tiles', { project: 'Example Villa', type: 'Contracting fee (charged automatically)', typed: 'fee' }),
  ]
}

function exportSheets() {
  const pairs = ledgerPairs()
  const ledger = []
  for (const p of pairs) {
    const shared = [p.account.id, p.project, p.who, p.type, p.description, p.opening ? 1 : null]
    ledger.push([p.date, p.debit, NAMES[p.debit], p.amount, null, p.credit, NAMES[p.credit], ...shared])
    ledger.push([p.date, p.credit, NAMES[p.credit], null, p.amount, p.debit, NAMES[p.debit], ...shared])
  }
  ledger.sort((a, b) => a[0].localeCompare(b[0]))
  const signed = (p) => (p.debit === p.account.code ? p.amount : -p.amount)
  return {
    README: [['Invented export of the demo, for the import test.']],
    'Money accounts': [
      ['The company accounts.'],
      ['id', 'name', 'code', 'opening Jan 1 2024', 'closing Jun 30 2024 (locked books)', 'balance today (demo)', 'statement sheet', 'note'],
      [SAFE.id, SAFE.name, SAFE.code, 500, 119.99, 119.99, 'Safe', null],
      [BANK.id, BANK.name, BANK.code, 1000, 2257.5, 2257.5, 'Bank', null],
    ],
    'Project accounts': [
      ['The project accounts.'],
      ['id', 'name', 'code', 'client', 'opening Jan 1 2024', 'closing Jun 30 2024 (locked books)', 'balance today (demo)', 'contracting fee %', 'statement sheet'],
      // the rate is written as text, as the demo's export writes it
      [VILLA.id, VILLA.name, VILLA.code, 'Example Client One', 200, 1749.45, 1449.45, '10', 'Villa'],
      [OFFICE.id, OFFICE.name, OFFICE.code, 'Example Client Two', 0, 0, 0, null, 'Office'],
    ],
    'Partner accounts': [
      ['partner', 'code', 'lines', 'taken', 'put in', 'net taken'],
      ['Partner One', '3010', 3, 170, 0, 170],
      ['Partner Two', '3011', 2, 50.01, 60, -9.99],
    ],
    'Partner lines': [
      ['partner', 'date', 'account id', 'project', 'type', 'description', 'amount (+ put in / - taken)'],
      ['Partner One', '2024-03-10', SAFE.id, null, 'Partners', 'Partners draw (half each)', -50],
      ['Partner Two', '2024-03-10', SAFE.id, null, 'Partners', 'Partners draw (half each)', -50.01],
      ['Partner One', '2024-03-15', BANK.id, null, 'Partners', 'Draw for Partner One', -80],
      ['Partner Two', '2024-03-20', SAFE.id, null, 'From partners', 'Cash from Partner Two', 60],
      ['Partner One', '2024-04-01', SAFE.id, null, 'Miscellaneous', 'Travel paid to Partner One', -40],
    ],
    'Money-in types': [
      ['type', 'account code'],
      ['Design fee', CODES.design],
      ['Contracting fee', CODES.contracting],
      ['Project management fee', CODES.pm],
      ['Expenses paid back by client', CODES.paidForClients],
      ['From partners', CODES.fromPartners],
      ['Client site money', 'site'],
    ],
    'Money-out categories': [
      ['"site" = a site cost paid from a project account.'],
      ['category', 'account code'],
      ['Staff salaries', CODES.salaries],
      ['Rent', CODES.rent],
      ['Bank charges', CODES.bankCharges],
      ['Design sub-consultants', CODES.sub],
      ['Costs paid for a client', CODES.paidForClients],
      ['Miscellaneous', CODES.misc],
      ['Partners: drawings', CODES.drawings],
    ],
    'Ledger codes': [
      ['key', 'code', 'name'],
      ['c4192', CODES.held, NAMES[2100]],
      ['c58', CODES.transit, NAMES[1900]],
      ['c11', CODES.opening, NAMES[3900]],
      ['c455', CODES.partners, NAMES[3000]],
      ['c4671', CODES.paidForClients, NAMES[4100]],
      ['des', CODES.design, NAMES[4000]],
      ['con', CODES.contracting, NAMES[4010]],
      ['pm', CODES.pm, NAMES[4020]],
      ['misc', CODES.misc, NAMES[5800]],
      ['sub', CODES.sub, NAMES[5300]],
      ['bank', CODES.bankCharges, NAMES[5200]],
      ['ptin', CODES.fromPartners, NAMES[3001]],
    ],
    'Projects and clients': [
      ['project', 'client', 'source'],
      ['Example Villa', 'Example Client One', 'fixed'],
      ['Example Office', 'Example Client Two', 'fixed'],
      ['Example Shop', 'Example Client Three', 'fixed'],
    ],
    'Company details': [
      ['field', 'value'],
      ['name', 'Example Studio'],
      ['address line 1', '1 Example Street'],
      ['address line 2', 'Example City'],
      ['phone', '+000 0 000 000'],
      ['mobile', '+000 00 000 000'],
      ['website', 'www.example.test'],
      ['VAT number', '000000-000'],
      ['VAT rate %', 11],
      ['footer', 'Thank you'],
      ['bank details (invoice notes)', 'Example Bank, account 000'],
    ],
    'Suppliers 2026': [
      ['The suppliers of the year.'],
      ['code', 'name', 'service', 'projects', 'paid in 2026 books', 'paid since (demo entries)', 'site supplier', 'fixed list', 'email', 'id'],
      ['S-001', 'Example Builder', 'Building', 'Example Villa', 1250.55, 300, 'yes', 'yes', 'builder@example.test', 1],
      ['S-002', 'Example Landlord', 'Rent', null, 400, 0, 'no', 'yes', null, 2],
      ['S-003', 'Example Surveyor', 'Surveying', null, 150, 0, 'no', 'yes', null, 3],
    ],
    // The customers: their own cards and codes. One of them is also a supplier, and keeps both cards.
    Customers: [
      ['The customers. Totals come from the Invoices sheet.'],
      ['code', 'name', 'projects', 'contact', 'email', 'phone', 'address', 'in Wave', 'invoiced', 'paid', 'still to pay', 'also a supplier'],
      ['C-001', 'Example Client One', 'Example Villa', 'Mr One', 'one@example.test', '000-111', '1 Example Road', 'yes', 3000, 3000, 0, null],
      ['C-002', 'Example Client Two', 'Example Office', 'Ms Two', 'two@example.test', null, null, 'yes', 3110, 2000, 1060, null],
      ['C-003', 'Example Client Three', 'Example Shop', null, null, null, null, 'no', 0, 0, 0, null],
      ['C-004', 'Example Builder', null, null, null, null, null, 'no', 0, 0, 0, 'yes'],
    ],
    // The projects added in the demo itself, with their type
    'DB projects': [
      ['Projects added in the demo.'],
      ['doc id', 'version', 'updated at', 'client', 'created', 'fee', 'id', 'name', 'pct', 'phone', 'site', 'type'],
      ['d1', 1, '2024-06-01', 'Example Client Three', '2024-06-01', null, 'p1', 'Example Shop', '7.5', null, 'no', 'Design & build'],
    ],
    'Employees 2026': [
      ['Employees on fixed salaries.'],
      ['code', 'name', 'paid in 2026', 'salary payments', 'last paid', 'paid since (demo entries)'],
      ['E-001', 'Example Architect', 600, 1, '2024-01-31', 0],
    ],
    // The invoices list, and each invoice as it was written in the invoicing tool. One number is used twice, one
    // invoice has only a year for a date, one has no lines at all.
    Invoices: [
      ['Every invoice: what was paid, written off and is still open.'],
      ['id', 'no', 'Wave no', 'kind', 'date', 'client', 'project', 'total', 'paid in Wave / books', 'paid total', 'written off', 'open', 'note', 'from 2025', 'fee invoice'],
      ['i1', 'EX_INV_24_001', '101', 'inv', '2024-01-05', 'Example Client Two', 'Example Office', 1500, 1500, 1500, null, 0, null, null, null],
      ['i2', 'EX_INV_24_002', '102', 'inv', '2024-05-10', 'Example Client Two', 'Example Office', 1110, 500, 500, null, 610, null, null, null],
      ['i3', 'EX_INV_24_003', '103', 'ret', '2024', 'Example Client Two', 'Example Office', 300, 0, 0, 50, 250, 'Held back until handover', null, null],
      ['i4', 'EX_INV_24_004', '104', 'site', '2024-02-01', 'Example Client One', 'Example Villa', 3000, 3000, 3000, null, 0, null, null, null],
      ['i5', 'EX_INV_24_002', '105', 'inv', '2024', 'Example Client Two', 'Example Office', 200, 0, 0, null, 200, null, null, null],
    ],
    'Open invoices': [
      ['The invoices still to collect.'],
      ['id', 'no', 'Wave no', 'kind', 'date', 'client', 'project', 'total', 'paid in Wave / books', 'paid total', 'written off', 'open', 'note', 'from 2025', 'fee invoice'],
      ['i2', 'EX_INV_24_002', '102', 'inv', '2024-05-10', 'Example Client Two', 'Example Office', 1110, 500, 500, null, 610, null, null, null],
      ['i3', 'EX_INV_24_003', '103', 'ret', '2024', 'Example Client Two', 'Example Office', 300, 0, 0, 50, 250, 'Held back until handover', null, null],
      ['i5', 'EX_INV_24_002', '105', 'inv', '2024', 'Example Client Two', 'Example Office', 200, 0, 0, null, 200, null, null, null],
    ],
    'Wave invoices': [
      ['The invoices as written in the invoicing tool.'],
      ['invoice no', 'Wave no', 'date', 'payment due', 'bill to', 'client email', 'summary / subject', 'lines', 'subtotal', 'discount name', 'discount type', 'discount', 'VAT', 'total', 'paid', 'open', 'notes / terms', 'in the demo invoices list'],
      ['EX_INV_24_001', '101', '2024-01-05', '2024-02-04', 'Example Client Two Ltd', 'two@example.test', 'Design fee', 2, 1600, 'Goodwill', '$', 100, 0, 1500, 1500, 0, 'Pay within 30 days', 'yes'],
      ['EX_INV_24_002', '102', '2024-05-10', '2024-06-09', 'Example Client Two', null, 'Project management', 1, 1000, null, null, 0, 110, 1110, 500, 610, 'Pay within 30 days', 'yes'],
      ['EX_INV_24_003', '103', '2024-06-01', '2024-07-01', 'Example Client Two', null, 'Retention', 1, 300, null, null, 0, 0, 300, 0, 300, null, 'yes'],
    ],
    'Wave invoice lines': [
      ['invoice no', 'Wave no', 'line', 'service', 'description', 'qty', 'unit price', 'amount', 'VAT 11%'],
      ['EX_INV_24_001', '101', 1, 'Concept design', 'Phase one', 1, 1000, 1000, 'no'],
      ['EX_INV_24_001', '101', 2, 'Drawings', 'Set of drawings', 2, 300, 600, 'no'],
      ['EX_INV_24_002', '102', 1, 'Project management', 'May', 1, 1000, 1000, 'yes'],
      ['EX_INV_24_003', '103', 1, 'Retention', 'Held back', 1, 300, 300, 'no'],
    ],
    'Service providers': [['Recurring providers.'], ['name', 'service', 'category', 'monthly fee'], ['Example Cleaner', 'Cleaning', 'Miscellaneous', 50]],
    '2026 book lines': [
      ['Locked lines as the demo reads them. + = in, - = out.'],
      ['key', 'account id', 'account', 'account code', 'date', 'kind', 'type', 'project', 'who', 'description', 'amount', 'mirror (shown in another account too)'],
      ...pairs.filter((p) => p.read !== null).map((p, index) => [`${p.account.id}|${p.date}|${index}`, p.account.id, p.account.name, p.account.code, p.date, p.read, p.type, p.project || null, p.who || null, p.description, signed(p), 'no']),
    ],
    'DB entries': [
      ['Typed into the demo.'],
      ['doc id', 'version', 'updated at', 'account', 'amount', 'created', 'date', 'desc', 'id', 'kind', 'project', 'receipt', 'type', 'who'],
      ...pairs.filter((p) => p.typed).map((p, index) => [`e${index}`, 1, p.date, p.account.id, p.amount, p.date, p.date, p.description, index + 1, p.typed, p.project, null, p.type, p.who || null]),
    ],
    'Monthly 2026': [
      ["The company's own money in and out per month."],
      ['month', 'money in', 'money out'],
      ['2024-01', 1500, 1000],
      ['2024-02', 0, 0],
      ['2024-03', 260, 180.01],
      ['2024-04', 70, 122.5],
      ['2024-05', 500, 150],
      ['2024-06', 0, 0],
      // the fee of 30 charged in July is income, but not money in: its cash is still in the project's account
      ['2024-07', 0, 0],
    ],
    'General ledger': [
      ['Every posting, one row per side.'],
      ['date', 'account code', 'account name', 'debit', 'credit', 'counter code', 'counter name', 'account id', 'project', 'who', 'type', 'description', 'opening entry'],
      ...ledger,
    ],
  }
}

async function writeBook(serverDir, file, sheets) {
  const writeXlsxFile = require(path.join(serverDir, 'node_modules', 'write-excel-file', 'node')).default
  const cell = (value) => (value === null || value === undefined || value === '' ? null : typeof value === 'number' ? { value, type: Number } : { value: String(value), type: String })
  const buffer = await (await writeXlsxFile(Object.entries(sheets).map(([sheet, data]) => ({ sheet, data: data.map((row) => row.map(cell)) })))).toBuffer()
  fs.writeFileSync(file, Buffer.from(buffer))
  return file
}

// change(sheets): lets a test spoil the invented export before it is written
async function makeBooksFixture(serverDir, dir, change = () => undefined) {
  const sheets = exportSheets()
  change(sheets)
  fs.mkdirSync(dir, { recursive: true })
  return writeBook(serverDir, path.join(dir, 'invented-export.xlsx'), sheets)
}

module.exports = { makeBooksFixture, ledgerPairs, ACCOUNTS: { SAFE, BANK, VILLA, OFFICE }, CODES, NAMES }
