// Books (FEAT-08): what the screens say in words comes from the data, never from the code.
// Zero production connection (see books-harness.cjs). Every name, code and amount is invented.
//
// An export can say more than figures, and Books keeps it to show it the same way:
// - a project's account can state that part of its client money is still in one of the company's accounts, with
//   the short name the books use for the project: the dashboard, the Accounts screen and the account balances
//   report name whose money it is ("Villa $25"), and only when those parts add up to the stated client money;
// - a sheet of notes holds the admin's own words that stand inside two sentences (the lines shared by the
//   partners, how the cash flow report names the company's accounts);
// - the order of the projects in the export is the order of every list of projects.
// Books also hands the screens:
// - the calendar of the books: what is locked, month by month, and the last day of the imported history;
// - the projects that have a line with someone on it;
// - the company details as they were first filled in, to go back to them;
// - the "STATEMENT OF ACCOUNT" paper of a money account and of a partner, and the same paper as a PDF;
// - the accounts the general ledger can show: those that have a line, named as their latest line names them.

const fs = require('fs')
const os = require('os')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')
const { makeBooksFixture, ACCOUNTS, CODES, NAMES } = require('./make-books-fixture.cjs')

const { SAFE, BANK, VILLA } = ACCOUNTS
const LOCK = '2024-06-30'

function change(sheets) {
  // the ledger says which lines are the locked books and which were typed after them
  const ledger = sheets['General ledger']
  ledger[1].push('part', 'counted', 'label', 'line', 'fee of')
  for (const row of ledger.slice(2)) {
    const fee = /^Fee on:/.test(String(row[11]))
    const part = row[12] ? '' : fee ? 'calculated' : row[0] <= LOCK ? 'history' : 'typed'
    row.push(part, '', '', fee ? 'fee-1' : row[0] > LOCK ? 'cost-1' : '', fee ? 'cost-1' : '')
  }
  // a cost typed after the lock, that the books name in their own words (with a remark in brackets)
  const shared = [SAFE.id, '', 'Example Stationer', 'Stationery', 'Pens and paper', null, 'typed', 'out', 'Stationery (office)', 't-9', '']
  ledger.push(['2024-07-20', CODES.misc, NAMES[CODES.misc], 15, null, SAFE.code, SAFE.name, ...shared])
  ledger.push(['2024-07-20', SAFE.code, SAFE.name, null, 15, CODES.misc, NAMES[CODES.misc], ...shared])
  const accounts = sheets['Money accounts']
  accounts[1].push('client money kept')
  accounts[2][5] -= 15
  accounts[2].push(null)
  // the bank states 25 of clients' money...
  accounts[3].push(25)
  // ...and the villa's account says it is its own, and how the books call the project in a sentence
  const projects = sheets['Project accounts']
  projects[1].push('client money kept elsewhere', 'kept in', 'kept label')
  projects[2].push(25, BANK.name, 'Villa')
  projects[3].push(null, null, null)
  sheets['Screen notes'] = [['key', 'text'], ['partners shared lines', 'the draws taken together'], ['cash flow accounts', 'the safe and the bank'], ['not a note of the screens', 'left out']]
  // the safe's own statement sheet in the workbook (the accounts name it "Safe"); the bank's is not in the workbook
  sheets.Safe = [['Example safe: statement of account 2024'], ['Date', 'Description', 'In', 'Out', 'Balance', 'Note'], ['2024-01-01', 'Opening balance', null, null, 500, 'As counted'], ['2024-03-20', 'Cash from Partner Two', 60, null, 560, null], [null, 'Totals', 60, null, 560, null]]
  // the order of the lists of projects
  const list = sheets['Projects and clients']
  sheets['Projects and clients'] = [list[0], list[3], list[1], list[2]]
}

async function main() {
  const h = await startBooksHarness('books-words')
  const { db, record } = h
  const { runImport } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'books', 'import', 'run.js'))
  const { readWorkbook } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'books', 'import', 'workbook.js'))
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'books-words-'))
  const seeded = await h.seedCompany('Example Studio Words')
  await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1)", [seeded.orgId])
  const a = seeded.admin
  const book = await readWorkbook(await makeBooksFixture(h.SERVER_DIR, tmp, change))
  const loaded = await runImport(book, { organizationId: String(seeded.orgId), lockedThrough: LOCK, label: 'invented', apply: true, createMissingProjects: true, allowPending: true })
  record('the export loads, and every required check passes', loaded.applied === true && loaded.checks.filter((check) => check.required).every((check) => check.ok), [...loaded.problems, ...loaded.checks.filter((check) => !check.ok).map((check) => check.check)].join(' | '))
  if (!loaded.applied) return h.finish('nothing was loaded')

  // ---- whose client money a company account keeps ----
  const board = (await a.get('/api/books/dashboard?year=2024')).json
  const parts = board.bridge.clients_money_parts
  record('the dashboard says whose client money the bank keeps: the villa, 25, by its short name', parts.length === 1 && parts[0].label === 'Villa' && parts[0].amount === '25.00' && parts[0].account_name === BANK.name && board.bridge.clients_money === '25.00', JSON.stringify([parts, board.bridge.clients_money]))
  const list = (await a.get('/api/books/reports/money-accounts?from=2024-01-01&to=2024-12-31')).json
  record('and so does the list of accounts', list.kept_parts.length === 1 && list.kept_parts[0].label === 'Villa' && list.kept_parts[0].amount === '25.00', JSON.stringify(list.kept_parts))
  const balances = (await a.get('/api/books/documents/account-balances?from=2024-01-01&to=2024-12-31')).json
  const balancesNote = JSON.stringify(balances.sections.map((section) => section.note))
  record('the account balances report names it in its note', balancesNote.includes(`${BANK.name} is the full bank balance, including Villa $25 kept in the bank.`), balancesNote)

  // ---- the admin's own words inside two sentences ----
  const partners = (await a.get('/api/books/partners?from=2024-01-01&to=2024-12-31')).json
  record('the words about the lines the partners share are handed to the Partners screen', partners.shared_note === 'the draws taken together', JSON.stringify(partners.shared_note))
  const flow = (await a.get('/api/books/documents/cash-flow?from=2024-01-01&to=2024-12-31')).json
  const flowNote = JSON.stringify(flow.sections.map((section) => section.note))
  record('the cash flow report names the accounts in the admin\'s words', flowNote.includes('(the safe and the bank)'), flowNote)
  const notes = (await db.query('select key from books_screen_notes where organization_id = $1 order by key', [seeded.orgId])).rows.map((row) => row.key)
  record('a note the screens do not know is not kept', notes.join('|') === 'cash flow accounts|partners shared lines', notes.join('|'))

  // ---- the order of the projects ----
  const settings = (await a.get('/api/books/project-settings')).json
  const projectRows = (await db.query('select id, name from projects where organization_id = $1', [seeded.orgId])).rows
  const placeOf = (name) => settings.find((row) => String(row.project_id) === String(projectRows.find((project) => project.name === name)?.id))?.position
  record('the projects stand in the order of the export: the shop, the villa, the office', placeOf('Example Shop') === 0 && placeOf('Example Villa') === 1 && placeOf('Example Office') === 2, JSON.stringify(settings))
  const turned = await readWorkbook(await makeBooksFixture(h.SERVER_DIR, fs.mkdtempSync(path.join(tmp, 'again')), (sheets) => { change(sheets); const all = sheets['Projects and clients']; sheets['Projects and clients'] = [all[0], ...all.slice(1).reverse()] }))
  const again = await runImport(turned, { organizationId: String(seeded.orgId), lockedThrough: LOCK, label: 'invented', apply: false, createMissingProjects: true, allowPending: true })
  const still = (await a.get('/api/books/project-settings')).json
  record('reading the export again changes no place', again.applied === false && JSON.stringify(still) === JSON.stringify(settings), JSON.stringify(still))

  // ---- the calendar of the books ----
  const calendar = (await a.get('/api/books/calendar')).json
  const lastHistory = (await db.query("select max(entry_date)::text as day from books_entries where organization_id = $1 and source_part = 'history'", [seeded.orgId])).rows[0].day
  record('the calendar says what is locked and where the imported history ends', calendar.locked_through === LOCK && calendar.history_end === lastHistory.slice(0, 10) && calendar.history_end <= LOCK && Array.isArray(calendar.months), JSON.stringify(calendar))

  // ---- the projects that have a line with someone on it ----
  const withPeople = (await a.get('/api/books/projects-with-people')).json
  const named = (await db.query('select distinct project_id from books_entries where organization_id = $1 and project_id is not null and not is_mirror and reversal_of_id is null and reversed_at is null and (client_id is not null or supplier_id is not null or employee_id is not null or partner_id is not null or counterparty_name is not null)', [seeded.orgId])).rows.map((row) => String(row.project_id))
  const idOf = (name) => String(projectRows.find((project) => project.name === name)?.id)
  record('the projects that have a line with someone on it are listed, and no other', withPeople.includes(idOf('Example Villa')) && withPeople.length === named.length && withPeople.every((id) => named.includes(id)), JSON.stringify([withPeople, named]))

  // ---- the company details, and the way back to the first ones ----
  const first = (await a.get('/api/books/company')).json
  const fields = ['name', 'address', 'phone', 'mobile', 'website', 'vat_number', 'footer', 'bank_details']
  const typed = Object.fromEntries(fields.map((field) => [field, first[field]]))
  const changed = await a.put('/api/books/company', { ...typed, name: 'Example Studio Renamed', phone: '000 111' })
  const renamed = (await a.get('/api/books/company')).json
  const back = await a.post('/api/books/company/restore')
  const restored = (await a.get('/api/books/company')).json
  record('changed company details can be put back as they were first filled in', changed.status === 200 && renamed.name === 'Example Studio Renamed' && back.status === 200 && fields.every((field) => restored[field] === first[field]), JSON.stringify([changed.status, renamed.name, back.status, restored.name]))
  record('the company details say the VAT rate of the documents', typeof first.vat_rate === 'number' && first.vat_rate > 0, JSON.stringify(first.vat_rate))

  // ---- the statement of account of a money account ----
  const bookAccounts = (await a.get('/api/books/accounts')).json
  const bank = bookAccounts.find((account) => account.code === BANK.code)
  const villa = bookAccounts.find((account) => account.code === VILLA.code)
  const statement = (await a.get(`/api/books/reports/account-statement?account_id=${bank.id}&from=2024-01-01&to=2024-12-31`)).json
  const paper = (await a.get(`/api/books/statement-paper?kind=account&id=${bank.id}&from=2024-01-01&to=2024-12-31&today=2024-12-31`)).json
  const dollars = (value) => `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const lastRow = paper.rows[paper.rows.length - 1]
  record(
    "the bank's paper is for Nextudio: opening line, every line, closing line with the totals of the statement",
    paper.for_name === 'Nextudio' && paper.for_line === `${BANK.name} · ${BANK.code}` && paper.columns.map((column) => column.label).join('|') === 'Date|Description|In|Out|Balance' &&
      paper.rows[0].cells[1] === 'Opening balance' && paper.rows[0].cells[4] === dollars(statement.opening_balance) && paper.rows.length === statement.lines.length + 2 &&
      lastRow.cells[1] === 'Closing balance' && lastRow.cells[2] === dollars(statement.total_in) && lastRow.cells[3] === dollars(statement.total_out) && lastRow.cells[4] === dollars(statement.closing_balance),
    JSON.stringify([paper.for_name, paper.for_line, paper.rows.length, statement.lines.length, lastRow]),
  )
  record('its facts: the period, the day, the opening and the closing balance', paper.facts.map((fact) => fact.label).join('|') === 'Period:|Statement Date:|Opening Balance:|Closing Balance (USD):' && paper.facts[0].value === '1 Jan 2024 to 31 Dec 2024' && paper.facts[1].value === 'December 31, 2024' && paper.facts[3].strong === true, JSON.stringify(paper.facts))
  const villaPaper = (await a.get(`/api/books/statement-paper?kind=account&id=${villa.id}&from=2024-01-01&to=2024-12-31&today=2024-12-31`)).json
  const feeRows = villaPaper.rows.filter((row) => row.cells[1].startsWith('Nextudio fee charged: '))
  record("a project account's paper is for the client, and a fee charged on a site cost is a line with no money moving", villaPaper.for_name === 'Example Client One' && feeRows.length > 0 && feeRows.every((row) => row.cells[2] === '' && row.cells[3] === '' && /stays here\)$/.test(row.muted[0])), JSON.stringify([villaPaper.for_name, feeRows]))
  const pdf = await a.get(`/api/books/statement-paper?kind=account&id=${bank.id}&from=2024-01-01&to=2024-12-31&today=2024-12-31&format=pdf`)
  record('the same paper comes as a PDF', pdf.status === 200 && pdf.type.includes('application/pdf') && pdf.buffer.subarray(0, 4).toString() === '%PDF', `${pdf.status} ${pdf.type}`)
  const missing = await a.get('/api/books/statement-paper?kind=account&id=999999&from=2024-01-01&to=2024-12-31')
  record('an account that does not exist has no paper', missing.status === 404, String(missing.status))

  // ---- the statement sheet of the imported books, as it was ----
  const safe = bookAccounts.find((account) => account.code === SAFE.code)
  const kept = (await a.get(`/api/books/reports/account-sheet?account_id=${safe.id}`)).json
  record(
    "the safe's statement sheet is kept as the workbook has it: its title alone on a row, its headings, its numbers and its notes",
    kept.rows.length === 5 && kept.rows[0].length === 1 && kept.rows[0][0] === 'Example safe: statement of account 2024' && kept.rows[1].join('|') === 'Date|Description|In|Out|Balance|Note' && kept.rows[2][4] === 500 && kept.rows[2][5] === 'As counted' && kept.rows[4][1] === 'Totals' && kept.rows[4][2] === 60,
    JSON.stringify(kept.rows),
  )
  const none = await a.get(`/api/books/reports/account-sheet?account_id=${bank.id}`)
  const flags = Object.fromEntries(list.accounts.map((account) => [account.code, account.has_sheet]))
  record('an account whose sheet is not in the workbook has none, and the list of accounts says which have one', none.status === 404 && flags[SAFE.code] === true && flags[BANK.code] === false && flags[VILLA.code] === false, JSON.stringify([none.status, flags]))

  // ---- the statement of account of a partner ----
  const one = partners.partners.find((partner) => partner.name === 'Partner One')
  const two = partners.partners.find((partner) => partner.name === 'Partner Two')
  const onePaper = (await a.get(`/api/books/statement-paper?kind=partner&id=${one.id}&today=2024-12-31`)).json
  const sharedRow = onePaper.rows.find((row) => row.cells[1].startsWith('Partners draw'))
  record(
    "a partner's paper: what was paid counts up, and a line shared by the partners says the whole of it",
    onePaper.about === 'Partner · Partner One' && onePaper.columns.map((column) => column.label).join('|') === 'Date|Description|Project|Paid from|Amount|Total paid' &&
      sharedRow?.cells[1] === 'Partners draw (half share of $100.01)' && sharedRow.cells[3] === SAFE.name && sharedRow.cells[4] === '$50.00' &&
      onePaper.rows[onePaper.rows.length - 1].cells[1] === 'Total paid' && onePaper.rows[onePaper.rows.length - 1].cells[5] === dollars(one.paid) && onePaper.facts[2].value === String(onePaper.rows.length - 1),
    JSON.stringify([onePaper.about, sharedRow, onePaper.rows[onePaper.rows.length - 1], one.paid]),
  )
  const twoPaper = (await a.get(`/api/books/statement-paper?kind=partner&id=${two.id}&today=2024-12-31`)).json
  const putIn = twoPaper.rows.find((row) => row.cells[1].startsWith('Cash from Partner Two'))
  record('what a partner put in counts down: a minus, and a total that can go under zero', putIn?.cells[4] === '-$60.00' && twoPaper.rows[twoPaper.rows.length - 1].cells[5] === '-$9.99', JSON.stringify([putIn, twoPaper.rows[twoPaper.rows.length - 1]]))

  // ---- the accounts of the general ledger ----
  const ledgerAccounts = (await a.get('/api/books/reports/ledger-accounts')).json
  const withLines = (await db.query('select distinct account_id from books_entry_lines where organization_id = $1', [seeded.orgId])).rows.map((row) => String(row.account_id))
  const codes = ledgerAccounts.map((account) => account.code)
  record('the general ledger offers the accounts that have a line, by code', ledgerAccounts.length === withLines.length && ledgerAccounts.every((account) => withLines.includes(account.id)) && ledgerAccounts.length < bookAccounts.length && codes.join('|') === [...codes].sort().join('|'), JSON.stringify([ledgerAccounts.length, withLines.length, bookAccounts.length]))
  const misc = ledgerAccounts.find((account) => account.code === CODES.misc)
  record('an account whose latest line was typed into the books carries the name that line gave it, without its remark', misc?.name === 'Stationery' && ledgerAccounts.find((account) => account.code === BANK.code)?.name === BANK.name, JSON.stringify(misc))

  await h.checkEveryEntryBalances('every entry of the load balances')
  fs.rmSync(tmp, { recursive: true, force: true })
  await h.finish('the words of the screens come from the data: whose client money an account keeps, the admin\'s notes, the order of the projects, the calendar, the company details and the way back, the statement papers and the accounts of the ledger')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
