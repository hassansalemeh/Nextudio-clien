// Books (FEAT-08): books that say how they read their own lines. Zero production connection (see books-harness.cjs).
// Every name, code and amount is invented.
//
// An export can say, line by line, how its books counted the line (optional columns of the General ledger: part,
// counted, label, line, fee of), state the clients' money kept in a company account, keep a note with an account
// and state a month's small corrections. Books then shows the year those books closed with their own figures:
// - a line counted as money in / money out is counted so on the dashboard, under the name those books gave it,
//   also where Books on its own would call it money in transit; the import says which lines those are;
// - the clients' money a company account states is taken off the company's own money as stated, and what the lines
//   say otherwise shows as a difference;
// - a month's corrections are added to that month, and shown by name;
// - one line of those books that became two entries counts as one line of the month, and a line they only work out
//   is not a line;
// - the per-project report shows the locked history apart from what was entered since;
// - an opening balance inside a statement's period is its opening, not money in or out; an account whose debits
//   and credits cancel out is not in the trial balance; an account's note travels with it.
// A wrong "counted" value stops the import.

const fs = require('fs')
const os = require('os')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')
const { makeBooksFixture, ACCOUNTS, CODES, NAMES } = require('./make-books-fixture.cjs')

const { SAFE, BANK } = ACCOUNTS
const LOCK = '2024-06-30'

// [date, debit code, credit code, amount, account, how the books read it (in / out; null: typed after the lock),
//  description, { project, type }, { part, counted, label, line }]
const ADDED = [
  // a client's money for a supplier, through the company's bank: money in transit for Books, in and out for the source
  ['2024-05-10', BANK.code, CODES.transit, 70, BANK, 'in', 'Villa money for a supplier', { project: 'Example Villa', type: 'Client money' }, { part: 'history', counted: 'in', label: 'Client money for a supplier', line: 'h-1' }],
  ['2024-05-11', CODES.transit, BANK.code, 70, BANK, 'out', 'Villa money paid to the supplier', { project: 'Example Villa', type: 'Cash paid out' }, { part: 'history', counted: 'out', label: 'Client money paid to a supplier', line: 'h-2' }],
  // a move typed after the lock: one line of the source, two entries in Books
  ['2024-07-05', CODES.transit, BANK.code, 40, BANK, null, 'Bank to safe', { type: 'Move' }, { part: 'typed', counted: 'none', label: 'Move between accounts', line: 't-1' }],
  ['2024-07-05', SAFE.code, CODES.transit, 40, SAFE, null, 'Bank to safe', { type: 'Move' }, { part: 'typed', counted: 'none', label: 'Move between accounts', line: 't-1' }],
]

function change(sheets, { badCounted = false } = {}) {
  const ledger = sheets['General ledger']
  const head = ledger[1]
  head.push('part', 'counted', 'label', 'line', 'fee of')
  for (const row of ledger.slice(2)) {
    // the fixture's own lines: the locked books up to the lock, typed after it; the fee on the typed site cost is
    // worked out by the source, and knows its site cost
    const fee = /^Fee on:/.test(String(row[11]))
    const part = row[12] ? '' : fee ? 'calculated' : row[0] <= LOCK ? 'history' : 'typed'
    row.push(part, '', '', fee ? 'fee-1' : row[0] > LOCK ? 'cost-1' : '', fee ? 'cost-1' : '')
  }
  const lines = sheets['2026 book lines']
  ADDED.forEach(([date, debit, credit, amount, account, read, description, more, said], index) => {
    const shared = [account.id, more.project ?? '', '', more.type ?? '', description, null, said.part, badCounted && index === 0 ? 'sideways' : said.counted, said.label, said.line, '']
    ledger.push([date, debit, NAMES[debit], amount, null, credit, NAMES[credit], ...shared])
    ledger.push([date, credit, NAMES[credit], null, amount, debit, NAMES[debit], ...shared])
    if (read) lines.push([`source-${index}`, account.id, account.name, account.code, date, read, more.type ?? '', more.project ?? null, null, description, debit === account.code ? amount : -amount, 'no'])
  })
  // what the accounts hold after these lines; the bank states 25 of clients' money, and has a note
  const accounts = sheets['Money accounts']
  accounts[1].push('client money kept')
  accounts[2][5] += 40
  accounts[3][5] -= 40
  accounts[2].push(null)
  accounts[3][7] = 'Main account, with 25 kept for a client'
  accounts[3].push(25)
  // May as the source states it: its lines (500 + 70 in, 150 + 70 out) and a small correction of 5 on each side
  sheets['Monthly 2026'][6] = ['2024-05', 575, 225]
  sheets['Monthly corrections'] = [['What the books state on top of their lines.'], ['month', 'money in', 'money out'], ['2024-05', 5, 5]]
}

async function main() {
  const h = await startBooksHarness('books-source')
  const { db, record } = h
  const { runImport } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'books', 'import', 'run.js'))
  const { readWorkbook } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'books', 'import', 'workbook.js'))
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'books-source-'))
  const bookOf = async (name, options) => readWorkbook(await makeBooksFixture(h.SERVER_DIR, fs.mkdtempSync(path.join(tmp, name)), (sheets) => change(sheets, options)))
  const company = async (name) => {
    const seeded = await h.seedCompany(name)
    await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1)", [seeded.orgId])
    return seeded
  }
  const load = (seeded, book) => runImport(book, { organizationId: String(seeded.orgId), lockedThrough: LOCK, label: 'invented', apply: true, createMissingProjects: true, allowPending: true })

  // ---- a "counted" value the import does not know stops everything ----
  const R = await company('Example Studio Refused')
  const refused = await load(R, await bookOf('bad', { badCounted: true }))
  record('a "counted" value the import does not know stops the import', refused.applied === false && refused.problems.some((problem) => problem.includes('"counted" column')), refused.problems.join(' | '))

  // ---- the books that say how they read their lines ----
  const A = await company('Example Studio A')
  const a = A.admin
  const loaded = await load(A, await bookOf('good'))
  record('the export loads, and every required check passes', loaded.applied === true && loaded.checks.filter((check) => check.required).every((check) => check.ok), [...loaded.problems, ...loaded.checks.filter((check) => !check.ok).map((check) => `${check.check}: ${check.workbook} / ${check.books}`)].join(' | '))
  if (!loaded.applied) return h.finish('nothing was loaded')
  const monthly = loaded.checks.find((check) => /month/i.test(check.check))
  record("the months agree with what the export states, its corrections included", Boolean(monthly) && monthly.ok === true, JSON.stringify(monthly))
  record('the import says which lines are counted as the source counts them, not as Books would', loaded.notes.some((note) => note.startsWith('2 line(s) are counted') && note.includes('money in') && note.includes('money out')), loaded.notes.join(' | '))
  record('and that the clients\' money in the bank and the month\'s corrections are kept as stated', loaded.notes.some((note) => note.includes('25.00') && note.includes('stated')) && loaded.notes.some((note) => note.startsWith('2024-05') && note.includes('5.00')), loaded.notes.join(' | '))

  const board = (await a.get('/api/books/dashboard?year=2024&month=2024-05')).json
  const may = board.months.find((row) => row.month === '2024-05')
  record('May shows the money as the source counted it: 575 in and 225 out', may.in === '575.00' && may.out === '225.00', JSON.stringify(may))
  const category = (label) => board.categories.find((row) => row.label === label)
  record('the two lines stand under the names the source gave them', category('Client money for a supplier')?.in === '70.00' && category('Client money paid to a supplier')?.out === '70.00', JSON.stringify(board.categories))
  record("the month's corrections are shown by name", category('Small book corrections')?.in === '5.00' && category('Small book corrections')?.out === '5.00', JSON.stringify(board.categories))
  const bridge = board.bridge
  const cents = (value) => Math.round(Number(value) * 100)
  record("the clients' money is the 25 the bank states, and the company's own money is the rest", bridge.clients_money === '25.00' && bridge.clients_money_stated === true && cents(bridge.own_now) === cents(bridge.now) - 2500, JSON.stringify(bridge))
  record('the table still adds up: what the lines do not explain shows as a difference', cents(bridge.own_opening) + cents(bridge.money_in) - cents(bridge.money_out) + cents(bridge.corrections) - cents(bridge.put_back) + cents(bridge.other) === cents(bridge.own_now), JSON.stringify(bridge))
  record('the opening is given per account', bridge.opening_accounts.length === 2 && bridge.opening_accounts.find((row) => row.code === BANK.code)?.amount === '1000.00', JSON.stringify(bridge.opening_accounts))
  const bank = (await a.get('/api/books/accounts')).json.find((account) => account.code === BANK.code)
  record("the account's note travels with it, also to the dashboard", bank.note === 'Main account, with 25 kept for a client' && board.accounts.find((account) => account.code === BANK.code)?.note === bank.note, JSON.stringify([bank.note, board.accounts.map((account) => account.note)]))
  const saved = await a.put(`/api/books/accounts/${bank.id}`, { code: bank.code, name: bank.name, kind: bank.kind, money_type: bank.money_type, external_number: bank.external_number, is_active: true })
  const after = (await a.get('/api/books/accounts')).json.find((account) => account.code === BANK.code)
  record('saving an account without a note leaves its note as it is', saved.status === 200 && after.note === bank.note, JSON.stringify([saved.status, after.note]))

  // ---- the lines of the open months ----
  const locks = (await a.get('/api/books/locks')).json
  const july = locks.open_months.find((row) => row.month === '2024-07')
  const entriesInJuly = (await db.query("select count(*)::int as n from books_entries where organization_id = $1 and entry_date between '2024-07-01' and '2024-07-31'", [A.orgId])).rows[0].n
  record('July is the first open month, with its 2 lines: the move counts once, the fee the source works out is not a line', locks.open_months[0].month === '2024-07' && july.lines === 2 && entriesInJuly === 4, JSON.stringify([locks.open_months[0], entriesInJuly]))
  const boardJuly = (await a.get('/api/books/dashboard?year=2024')).json.months.find((row) => row.month === '2024-07')
  record("and the company's money in and out of the month, as the dashboard counts them", july.money_in === boardJuly.in && july.money_out === boardJuly.out, JSON.stringify([july, boardJuly]))
  const costs = (await a.get('/api/books/entries/page?kind=money_out&from=2024-07-01&to=2024-07-31')).json
  record('the typed site cost knows the fee the source charged on it', costs.entries.length === 1 && costs.entries[0].fee_charged === '30.00', JSON.stringify(costs.entries.map((entry) => entry.fee_charged)))

  // ---- per project: the locked history apart from what was entered since ----
  const report = (await a.get('/api/books/reports/projects?from=2024-01-01&to=2024-12-31')).json
  const villa = report.projects.find((project) => project.project_name === 'Example Villa')
  const office = report.projects.find((project) => project.project_name === 'Example Office')
  record('the office: 1570 received in the locked history, 1500 of design fees and the 70 of a cost paid back', office.imported.received === '1570.00' && office.imported.design_fees === '1500.00' && office.imported.paid_back === '70.00' && office.since_import === '0.00', JSON.stringify(office.imported))
  record('the villa: the 70 the source counted as money in is in what was received, and is no fee', cents(villa.imported.received) === cents(villa.imported.design_fees) + cents(villa.imported.contracting_fees) + cents(villa.imported.other_fees) + cents(villa.imported.paid_back) + 7000, JSON.stringify(villa.imported))
  record('the villa: the 30 charged since the lock is a new entry, and its account holds what the export says', villa.since_import === '30.00' && villa.project_account === '1449.45', JSON.stringify([villa.since_import, villa.project_account]))
  const historyIn = sumOf(board.months.filter((row) => row.month <= LOCK.slice(0, 7)).map((row) => cents(row.in)))
  record('the total received is the money in of the locked months, the stated corrections included', cents(report.totals.imported.received) === historyIn && historyIn > 0, JSON.stringify([report.totals.imported, historyIn]))

  // ---- statements and the trial balance ----
  const statement = (await a.get(`/api/books/reports/account-statement?account_id=${bank.id}&from=2024-01-01&to=2024-12-31`)).json
  record('an opening balance inside the period is the opening, not money in', statement.opening_balance === '1000.00' && !statement.lines.some((line) => line.kind === 'opening') && cents(statement.opening_balance) + cents(statement.total_in) - cents(statement.total_out) === cents(statement.closing_balance), JSON.stringify([statement.opening_balance, statement.total_in, statement.total_out, statement.closing_balance]))
  const trial = (await a.get('/api/books/reports/trial-balance')).json
  record('an account whose debits and credits cancel out is not in the trial balance', trial.balanced === true && trial.accounts.every((account) => account.debit !== '0.00' || account.credit !== '0.00') && !trial.accounts.some((account) => account.code === ACCOUNTS.OFFICE.code), JSON.stringify(trial.accounts.map((account) => account.code)))

  // ---- Edit on a line that came with the import ----
  // the site cost typed after the lock, 300 with the 30 the source charged on it: it becomes 310, the fee 31
  const typedCost = costs.entries[0]
  const edited = await a.post(`/api/books/entries/${typedCost.id}/correct`, { amount: 310 })
  record('a line that came with the import can be edited: 300 becomes 310', edited.status === 200 && edited.json.amount === '310.00' && edited.json.id !== typedCost.id, JSON.stringify([edited.status, edited.json.error ?? edited.json.amount]))
  record('the corrected line is still that line of the imported books: typed after the lock, of the type they gave it', edited.json.source_part === 'typed' && edited.json.source_type === typedCost.source_type && typedCost.source_type === 'Site cost' && edited.json.source_line === typedCost.source_line, JSON.stringify([edited.json.source_part, edited.json.source_type, typedCost.source_type]))
  const costsAfter = (await a.get('/api/books/entries/page?kind=money_out&from=2024-07-01&to=2024-07-31&live_only=1')).json
  record('the fee the source charged on it follows the new amount: 31', costsAfter.entries.length === 1 && costsAfter.entries[0].fee_charged === '31.00', JSON.stringify(costsAfter.entries.map((entry) => entry.fee_charged)))
  // charged once: the fee line of its own, on the corrected amount, and none inside the corrected site cost
  const feeIncome = (await db.query("select coalesce(sum(l.credit - l.debit), 0)::text as total from books_entry_lines l join books_entries e on e.id = l.entry_id join books_accounts a on a.id = l.account_id where e.organization_id = $1 and a.code = $2 and e.entry_date between '2024-07-01' and '2024-07-31'", [A.orgId, CODES.contracting])).rows[0].total
  record('the fee is charged once: July has 31 of contracting fee, and the corrected site cost holds none of its own', Number(feeIncome) === 31 && edited.json.fee_amount === null, JSON.stringify([feeIncome, edited.json.fee_amount]))
  const julyAfter = (await a.get('/api/books/locks')).json.open_months.find((row) => row.month === '2024-07')
  record('July still has its 2 lines', julyAfter.lines === 2, JSON.stringify(julyAfter))
  const editedAgain = await a.post(`/api/books/entries/${edited.json.id}/correct`, { description: 'Roof tiles, second lot' })
  record('and it can be edited again, still of that type', editedAgain.status === 200 && editedAgain.json.source_type === 'Site cost' && editedAgain.json.description === 'Roof tiles, second lot' && editedAgain.json.amount === '310.00', JSON.stringify([editedAgain.status, editedAgain.json.error ?? editedAgain.json.source_type]))

  await h.checkEveryEntryBalances('every entry of the load balances')
  fs.rmSync(tmp, { recursive: true, force: true })
  await h.finish('books that say how they read their own lines show their own figures: money in and out as they counted it, stated client money, month corrections, lines counted once, and the history apart from new entries.')
}

const sumOf = (values) => values.reduce((total, value) => total + value, 0)

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
