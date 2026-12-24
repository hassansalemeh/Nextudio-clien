// Books (FEAT-08), the admin's rules of 23 December and the screens that follow them: zero production connection
// (see books-harness.cjs). Everything here is INVENTED (make-books-fixture.cjs, with a few lines added).
//
// Checks that:
// - money the export shows on two accounts (a mirror line) is in the money lists and in people's totals once;
// - a money list comes a page at a time, with the total and the number of lines of EVERY line;
// - the fee summary under the money-out list adds up;
// - a salary line that names nobody goes to the one employee its description names, and is asked about otherwise;
// - an imported fee line carries its project, so the per-project report shows the fees;
// - the admin's decision about one line of the ledger (client money that was booked as income) is applied, and
//   anything unclear in the decisions file stops the import;
// - the dashboard's table adds up: opening + money in - money out = the company's own money, and with the
//   clients' money in the company's accounts (worked out from the lines) that is what the accounts hold;
// - the balance sheet shows money in transit apart from the company's accounts.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-rules-test.cjs

const fs = require('fs')
const os = require('os')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')
const { makeBooksFixture, ACCOUNTS, CODES, NAMES } = require('./make-books-fixture.cjs')

const { BANK, VILLA, OFFICE } = ACCOUNTS

// the lines added to the invented export: [date, debit, credit, amount, account the line is on, how the demo read it,
// description, { project, who, type, mirror }]
const ADDED = [
  // client money for the villa arrives in the bank, and the bank pays the builder from it: the demo shows both
  // on the bank (mirror) and on the villa's own account
  ['2024-05-02', BANK.code, CODES.transit, 800, BANK, 'in', 'Villa money by bank transfer', { project: 'Example Villa', who: 'Example Client One', type: 'Client money (contracting)', mirror: true }],
  ['2024-05-02', VILLA.code, CODES.held, 800, VILLA, 'in', 'Villa money by bank transfer', { project: 'Example Villa', who: 'Example Client One', type: 'Client payment' }],
  ['2024-05-06', CODES.transit, BANK.code, 500, BANK, 'out', 'Steel paid from the bank', { project: 'Example Villa', who: 'Example Builder', type: 'Cash paid out', mirror: true }],
  ['2024-05-06', CODES.held, VILLA.code, 500, VILLA, 'out', 'Steel paid from the bank', { project: 'Example Villa', who: 'Example Builder', type: 'Site cost' }],
  // a down payment for the office's own account that the export books as a design fee of the company
  ['2024-05-03', BANK.code, CODES.design, 900, BANK, 'in', 'Office down payment', { project: 'Example Office', who: 'Example Client Two', type: 'Down payment' }],
  ['2024-05-03', OFFICE.code, CODES.held, 900, OFFICE, 'in', 'Office down payment', { project: 'Example Office', who: 'Example Client Two', type: 'Client payment', mirror: true }],
  ['2024-05-07', CODES.transit, BANK.code, 890, BANK, 'tr', 'Cash out to the office account', { project: 'Example Office', type: 'Internal move' }],
  ['2024-05-07', CODES.transit, BANK.code, 10, BANK, 'out', 'Bank fees on the down payment', { project: 'Example Office', type: 'Bank fees', mirror: true }],
  ['2024-05-07', CODES.held, OFFICE.code, 10, OFFICE, 'out', 'Bank fees on the down payment', { project: 'Example Office', type: 'Site cost' }],
  // salary lines that name nobody
  ['2024-05-04', CODES.salaries, BANK.code, 45, BANK, 'out', 'Extra allowance example architect', { type: 'Salary' }],
  ['2024-05-04', CODES.salaries, BANK.code, 20, BANK, 'out', 'Extra allowance', { type: 'Salary' }],
  ['2024-05-04', CODES.salaries, BANK.code, 15, BANK, 'out', 'Allowance for Example Architect and Example Planner', { type: 'Salary' }],
]

function addLines(sheets) {
  const ledger = sheets['General ledger']
  const lines = sheets['2026 book lines']
  ADDED.forEach(([date, debit, credit, amount, account, read, description, more], index) => {
    const shared = [account.id, more.project ?? '', more.who ?? '', more.type ?? '', description, null]
    ledger.push([date, debit, NAMES[debit], amount, null, credit, NAMES[credit], ...shared])
    ledger.push([date, credit, NAMES[credit], null, amount, debit, NAMES[debit], ...shared])
    lines.push([`added-${index}`, account.id, account.name, account.code, date, read, more.type ?? '', more.project ?? null, more.who ?? null, description, debit === account.code ? amount : -amount, more.mirror ? 'yes' : 'no'])
  })
  // what the accounts hold after these lines
  sheets['Money accounts'][3][5] = 2477.5
  sheets['Project accounts'][2][6] = 1749.45
  sheets['Project accounts'][3][6] = 890
  // the export counts a supplier's money once: not again on the other account that shows the same line
  sheets['Suppliers 2026'][2][4] = 1750.55
  sheets['Employees 2026'][2][2] = 645
  sheets['Employees 2026'].push(['E-002', 'Example Planner', 0, 0, null, 0])
}

async function main() {
  const h = await startBooksHarness('books-rules')
  const { db, record } = h
  const { runImport, runCheck } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'books', 'import', 'run.js'))
  const { readWorkbook } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'books', 'import', 'workbook.js'))
  const { parseLedgerDecisions } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'books', 'import', 'ledgerDecisions.js'))

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'books-rules-'))
  const book = await readWorkbook(await makeBooksFixture(h.SERVER_DIR, tmp, addLines))
  const LOCK = '2024-06-30'
  const HEAD = 'date,account_id,amount,description,decision,note'
  const decisions = (...lines) => parseLedgerDecisions([HEAD, ...lines].join('\n'))
  const DECISION = '2024-05-03,bank,900,,client_money,the office is not a project of the company'
  const company = async (name) => {
    const seeded = await h.seedCompany(name)
    await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1), ('Example Planner', 'Planner', 500, $1)", [seeded.orgId])
    return seeded
  }
  const load = (seeded, options = {}) => runImport(book, { organizationId: String(seeded.orgId), lockedThrough: LOCK, label: 'invented', apply: true, createMissingProjects: true, allowPending: true, ...options })
  const cents = (value) => Math.round(Number(value) * 100)
  const entriesOf = async (orgId) => (await db.query('select count(*)::int as n from books_entries where organization_id = $1', [orgId])).rows[0].n

  // ---- a decisions file that is not clear stops everything ----
  const R = await company('Example Studio Refused')
  const refused = async (label, file, text) => {
    const result = await load(R, { ledgerDecisions: file })
    record(label, result.applied === false && result.problems.some((problem) => problem.includes(text)) && (await entriesOf(R.orgId)) === 0, result.problems.join(' | '))
  }
  await refused('a decision that still waits for the admin stops the import', decisions('2024-05-03,bank,900,,client_money,ASK the admin'), 'still says ASK')
  await refused('a decision the import does not know stops the import', decisions('2024-05-03,bank,900,,write_off,'), 'the decision must be client_money')
  await refused('a decision that names no line of the ledger stops the import', decisions('2024-05-03,bank,901,,client_money,'), 'no line of the General ledger')
  await refused('a decision about a line that is not income stops the import', decisions('2024-05-02,bank,800,,client_money,'), 'is not income')
  await refused('a decisions file without its columns stops the import', parseLedgerDecisions('date,amount\n2024-05-03,900'), 'needs the columns')

  // ---- company A: loaded with the admin's decision; company B: the same export without it ----
  const A = await company('Example Studio A')
  const B = await company('Example Studio B')
  const a = A.admin
  const b = B.admin
  const loadedA = await load(A, { ledgerDecisions: decisions(DECISION) })
  const loadedB = await load(B)
  record('the export loads with the decision, and every required check passes', loadedA.applied === true && loadedA.checks.filter((check) => check.required).every((check) => check.ok), loadedA.problems.join(' | '))
  record('the same export loads without the decision', loadedB.applied === true, loadedB.problems.join(' | '))
  record('the decision is written in the notes of the import, with the two rows of the ledger it changed', loadedA.notes.some((note) => note.includes("the admin's decision") && note.includes('900.00') && note.includes(NAMES[1900]) && note.includes(NAMES[4000])), loadedA.notes.join(' | '))
  const check = await runCheck(book, { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented', ledgerDecisions: decisions(DECISION) })
  record('the check script agrees with the books when it is given the same decision', check.ok === true, check.checks.filter((row) => !row.ok).map((row) => row.check).join(' | '))

  // ---- salary lines that name nobody ----
  const salaries = (await db.query("select e.description, p.full_name from books_entries e left join employees p on p.id = e.employee_id where e.organization_id = $1 and e.entry_date = '2024-05-04' order by e.amount desc", [A.orgId])).rows
  record('a salary line that names nobody goes to the one employee its description names', salaries.length === 3 && salaries[0].full_name === 'Example Architect', JSON.stringify(salaries))
  record('a salary line whose description names no employee, or two, gets none', salaries[1].full_name === null && salaries[2].full_name === null, JSON.stringify(salaries))
  record('the import says which line it gave to an employee, and asks about the two it could not', loadedA.notes.some((note) => note.startsWith('1 salary line(s) without a name')) && loadedA.notes.some((note) => note.startsWith('ASK: 2 salary line(s)') && note.includes('names no employee') && note.includes('Example Architect and Example Planner')), loadedA.notes.join(' | '))
  record("what the export says each employee was paid now agrees with the books", loadedA.checks.find((row) => row.check === 'paid to each employee').ok === true)

  // ---- mirror lines: in the money lists and in people's totals once ----
  const mirrors = (await db.query('select count(*)::int as n from books_entries where organization_id = $1 and is_mirror', [A.orgId])).rows[0].n
  record('the four lines the export marks as shown on another account too are marked in the books', mirrors === 4, String(mirrors))
  const page = async (client, query) => (await client.get(`/api/books/entries/page?${query}`)).json
  const moneyIn = await page(a, 'kind=money_in')
  record('money in: 7 lines and their total, the 2 mirror lines left out and counted apart', moneyIn.lines === 7 && moneyIn.count === 7 && moneyIn.total === '6830.00' && moneyIn.mirrors_hidden === 2 && moneyIn.entries.length === 7 && moneyIn.entries.every((entry) => entry.description !== 'Villa money by bank transfer' || entry.lines.some((line) => line.account_code === VILLA.code)), JSON.stringify([moneyIn.lines, moneyIn.count, moneyIn.total, moneyIn.mirrors_hidden]))
  const moneyOut = await page(a, 'kind=money_out')
  record('money out: 16 lines, the 2 mirror lines left out', moneyOut.lines === 16 && moneyOut.mirrors_hidden === 2 && moneyOut.total === '3593.06', JSON.stringify([moneyOut.lines, moneyOut.total, moneyOut.mirrors_hidden]))
  const raw = (await a.get('/api/books/entries?kind=money_in')).json
  record('the ledger still holds the mirror lines (the accounts need them)', raw.length === 9)
  const accounts = (await a.get('/api/books/accounts')).json
  const balance = (code) => accounts.find((account) => account.code === code).balance
  record('every account holds what the export says, mirror lines included', balance(BANK.code) === '2477.50' && balance(VILLA.code) === '1749.45' && balance(OFFICE.code) === '890.00', JSON.stringify([balance(BANK.code), balance(VILLA.code), balance(OFFICE.code)]))
  const suppliers = (await a.get('/api/books/suppliers')).json
  const builder = suppliers.suppliers.find((supplier) => supplier.name === 'Example Builder')
  record('a supplier paid through a mirror line is paid once: 2050.55, not 2550.55', builder.paid === '2050.55' && builder.payments === 4, JSON.stringify([builder.paid, builder.payments]))
  const statement = (await a.get(`/api/books/documents/supplier-statement?supplier_id=${builder.id}`)).json
  record("the supplier's statement lists the same 4 payments", statement.sections[0].rows.length === 4 && statement.sections[0].total[4] === '2,050.55', JSON.stringify(statement.sections[0].total))

  // ---- a page at a time, the totals of every line ----
  const first = await page(a, 'kind=money_out&limit=5')
  const last = await page(a, 'kind=money_out&limit=5&offset=15')
  record('a page holds its lines only; the total and the number of lines are of every line', first.entries.length === 5 && first.lines === 16 && first.count === 16 && first.total === '3593.06' && last.entries.length === 1 && last.total === '3593.06' && last.offset === 15, JSON.stringify([first.entries.length, first.lines, first.total, last.entries.length]))
  const everyPage = []
  for (let offset = 0; offset < 16; offset += 5) everyPage.push(...(await page(a, `kind=money_out&limit=5&offset=${offset}`)).entries)
  record('the pages together are every line, each once', everyPage.length === 16 && new Set(everyPage.map((entry) => entry.id)).size === 16 && everyPage.reduce((sum, entry) => sum + cents(entry.amount), 0) === 359306)
  const narrowed = await page(a, 'kind=money_out&from=2024-05-01&to=2024-05-31&limit=2')
  record('with dates chosen the totals are of those dates', narrowed.lines === 6 && narrowed.total === '740.00' && narrowed.entries.length === 2, JSON.stringify([narrowed.lines, narrowed.total]))
  record('a page larger than 500 lines is refused', (await a.get('/api/books/entries/page?kind=money_out&limit=501')).status === 400)

  // ---- the fee summary under the money-out list ----
  const projects = (await db.query('select id::text, name from projects where organization_id = $1', [A.orgId])).rows
  const project = (name) => projects.find((row) => row.name === name).id
  const villaOut = await page(a, `kind=money_out&project_id=${project('Example Villa')}`)
  const fees = villaOut.fee_summary
  record('the fee summary of a project: payments, the fees charged on them, the fees taken from site money, what is collected and what is not', fees && fees.payments === '2050.55' && fees.fees_on_payments === '30.00' && fees.payments_and_fees === '2080.55' && fees.taken_from_site === '200.00' && fees.fees_charged === '230.00' && fees.collected === '200.00' && fees.not_collected === '30.00', JSON.stringify(fees))
  const allOut = await page(a, 'kind=money_out')
  record('without a project the fee summary is of every project', allOut.fee_summary && allOut.fee_summary.payments === '3593.06' && allOut.fee_summary.not_collected === '30.00', JSON.stringify(allOut.fee_summary))
  const categories = (await a.get('/api/books/categories')).json
  const rent = categories.find((category) => category.direction === 'out' && category.name === 'Rent')
  record('no fee summary when the list is narrowed to a type, to the company accounts, or to dates without a fee', (await page(a, `kind=money_out&category_id=${rent.id}`)).fee_summary === null && (await page(a, 'kind=money_out&scope=company')).fee_summary === null && (await page(a, 'kind=money_out&from=2024-01-01&to=2024-06-30')).fee_summary === null && moneyIn.fee_summary === null)

  // ---- the admin's decision: client money is never the company's income or money in ----
  const dashboard = async (client) => (await client.get('/api/books/dashboard?scope=company&year=2024')).json
  const [dA, dB] = [await dashboard(a), await dashboard(b)]
  const pl = async (client) => (await client.get('/api/books/reports/profit-and-loss?from=2024-01-01&to=2024-12-31')).json
  const [plA, plB] = [await pl(a), await pl(b)]
  record('with the decision the down payment is not income: 900 less than without it', cents(plB.income_total) - cents(plA.income_total) === 90000, JSON.stringify([plA.income_total, plB.income_total]))
  record("with the decision it is not money in either: the company's money in is 2330, not 3230", dA.money_in === '2330.00' && dB.money_in === '3230.00' && dA.money_out === '1532.51' && dB.money_out === '1532.51', JSON.stringify([dA.money_in, dB.money_in, dA.money_out]))
  record('the bank holds the same money either way', dA.now === '2597.49' && dB.now === '2597.49')

  // ---- the dashboard's table adds up ----
  const adds = (d) => cents(d.bridge.own_opening) + cents(d.bridge.money_in) - cents(d.bridge.money_out) - cents(d.bridge.put_back) + cents(d.bridge.corrections) + cents(d.bridge.other) === cents(d.bridge.own_now) && cents(d.bridge.own_now) + cents(d.bridge.clients_money) === cents(d.bridge.now) && d.bridge.now === d.now
  record('the dashboard table adds up: opening + money in - money out = own money, + clients\' money = in the accounts', adds(dA) && adds(dB) && dA.bridge.other === '0.00' && dB.bridge.other === '0.00', JSON.stringify([dA.bridge, dB.bridge]))
  record("the company's own money: 1500 + 2330 - 1532.51 = 2297.49, and 300 of the villa's money is in the bank", dA.bridge.own_opening === '1500.00' && dA.bridge.own_now === '2297.49' && dA.bridge.clients_money === '300.00', JSON.stringify(dA.bridge))
  record("the clients' money is listed per project, worked out from the lines: the villa's 800 less the 500 passed on", dA.bridge.clients.length === 1 && dA.bridge.clients[0].project_name === 'Example Villa' && dA.bridge.clients[0].amount === '300.00', JSON.stringify(dA.bridge.clients))
  record('without the decision the books say the company passed on 900 of its own income: the office shows as minus 900', dB.bridge.clients.some((row) => row.project_name === 'Example Office' && row.amount === '-900.00') && dB.bridge.clients_money === '-600.00', JSON.stringify(dB.bridge.clients))
  const projectsBoard = (await a.get('/api/books/dashboard?scope=projects&year=2024')).json
  record('the projects have no such table (they have their own)', projectsBoard.bridge === null && projectsBoard.client_money !== null)
  const overview = (await a.get('/api/books/overview')).json
  record("the Today view takes the clients' money off the company's accounts", overview.company_accounts_total === '2597.49' && overview.clients_money_in_company_accounts === '300.00' && overview.own_money_in_company_accounts === '2297.49', JSON.stringify([overview.company_accounts_total, overview.clients_money_in_company_accounts, overview.own_money_in_company_accounts]))

  // ---- the balance sheet: money in transit apart ----
  const sheet = (await a.get('/api/books/documents/balance-sheet?as_of=2024-12-31')).json
  const section = (heading) => sheet.sections.find((row) => row.heading === heading)
  const transit = section("Money in transit (not the company's money)")
  const own = section("In the company's accounts")
  const summary = sheet.sections[sheet.sections.length - 1]
  record("the balance sheet lists money in transit in a section of its own, not in the company's accounts", transit && transit.rows.length === 1 && transit.rows[0][0] === CODES.transit && transit.rows[0][2] === '-300.00' && own.rows.every((row) => row[0] !== CODES.transit) && own.total[2] === '2,597.49', JSON.stringify([transit && transit.rows, own.total]))
  record('the balance sheet still balances', summary.total[0] === 'Balanced' && summary.total[1] === '0.00' && summary.rows.some((row) => row[0] === "Money in transit (not the company's money)" && row[1] === '-300.00'), JSON.stringify(summary))

  // ---- per project: an imported fee line carries its project ----
  const report = (await a.get('/api/books/reports/projects?from=2024-01-01&to=2024-12-31')).json
  const of = (name) => report.projects.find((row) => row.project_name === name)
  record('the per-project report shows the fees of a project that has no account of its own', of('Example Shop') && of('Example Shop').fees === '500.00')
  record('and of the others: the office 1500 (the down payment is not a fee), the villa 230 of which 30 charged on site costs', of('Example Office').fees === '1500.00' && of('Example Villa').fees === '230.00' && of('Example Villa').fees_charged === '30.00' && report.totals.fees === '2230.00', JSON.stringify([of('Example Office').fees, of('Example Villa').fees, of('Example Villa').fees_charged, report.totals.fees]))
  const feeLines = (await db.query("select count(*)::int as n from books_entry_lines l join books_accounts a on a.id = l.account_id where l.organization_id = $1 and a.kind = 'income' and a.report_group = 'fees' and l.project_id is null", [A.orgId])).rows[0].n
  record('no imported fee line is left without its project', feeLines === 0, String(feeLines))

  await h.checkEveryEntryBalances('every entry of the loads balances')
  fs.rmSync(tmp, { recursive: true, force: true })
  await h.finish("money shown on two accounts counts once, lists come a page at a time with the totals of every line, the fee summary adds up, salary lines find their employee, fee lines carry their project, the admin's decision keeps client money out of the company's figures, the dashboard's table adds up and money in transit stands apart.")
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
