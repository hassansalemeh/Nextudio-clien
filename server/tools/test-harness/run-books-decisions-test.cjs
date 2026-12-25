// Books (FEAT-08), the import's decision files: zero production connection (see books-harness.cjs).
//
// What the admin decides is never decided by the import: it comes from files kept with the admin's files.
// - the invoice numbers file: of two invoices under one number, one keeps it and the other gets the next free
//   number of the series, worked out when the import runs, and keeps its previous number (found by it on the
//   invoices list and in Books, shown on the invoice page, never printed);
// - the client map: a client the app has under another spelling is the same customer, and is never added twice;
// - the workbook's "Projects overview": the project types, only when a type is exactly one of the four.
// Whatever still waits for the admin stops the real import. Invented data only.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-decisions-test.cjs

const fs = require('fs')
const os = require('os')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')
const { makeBooksFixture } = require('./make-books-fixture.cjs')

async function main() {
  const h = await startBooksHarness('books-decisions')
  const { db, record } = h
  const dist = (...parts) => require(path.join(h.SERVER_DIR, 'dist', ...parts))
  const { runImport, runCheck } = dist('modules', 'books', 'import', 'run.js')
  const { readWorkbook } = dist('modules', 'books', 'import', 'workbook.js')
  const { parseProjectMap } = dist('modules', 'books', 'import', 'projectMap.js')
  const { parseClientMap } = dist('modules', 'books', 'import', 'clientMap.js')
  const { parseInvoiceNumbers, nextFreeNumber } = dist('modules', 'books', 'import', 'invoices.js')
  const { invoiceDocument } = dist('modules', 'documents', 'documents.service.js')

  // ---- the next free number: the highest of the series plus one, with as many digits ----
  const taken = new Set(['ex_inv_24_001', 'ex_inv_24_009', 'ex_inv_23_500', 'ex_inv_24_002 (2)', 'other-77'])
  record('the next free number follows the highest of its own series (another year, another prefix and "(2)" do not count)', nextFreeNumber('EX_INV_24_002', taken) === 'EX_INV_24_010' && nextFreeNumber('EX_INV_23_001', taken) === 'EX_INV_23_501' && nextFreeNumber('NEW-07', taken) === 'NEW-01' && nextFreeNumber('no counter', taken) === null)

  const A = await h.seedCompany('Example Studio A')
  const a = A.admin
  const villa = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 0)
  // the app spells this client otherwise than the export's customer card does
  const office = await h.seedProject(A.orgId, 'Mr. Example Client Two', 'Example Office', 5)
  await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1)", [A.orgId])
  // the company already has a later invoice of the same series
  await h.seedInvoice(A.orgId, villa.clientId, villa.projectId, 'EX_INV_24_010', 50, '2024-06-20')
  const LOCK = '2024-06-30'

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'books-decisions-'))
  let folder = 0
  const file = async (change) => readWorkbook(await makeBooksFixture(h.SERVER_DIR, path.join(tmp, String(++folder)), change))
  const good = await file()
  const csv = (head, lines) => '\ufeff' + [head, ...lines].join('\r\n') + '\r\n'
  const projectMap = parseProjectMap(csv('name_in_files,official_name,live_app_project,action,confidence,note', ['Example Villa,Example Villa,Example Villa,map,high,', 'Example Office,Example Office,Example Office,map,high,', 'Example Shop,Example Shop,,create,high,']))
  const clientsOf = (...lines) => parseClientMap(csv('name_in_files,official_name,live_app_client,action,confidence,note', lines))
  const numbersOf = (...lines) => parseInvoiceNumbers(csv('invoice_no,wave_no,action,previous_number,note', lines))
  const CLIENTS = ['Example Client One,Example Client One,Example Client One,map,high,', 'Example Client Two,Example Client Two,Mr. Example Client Two,map,high,', 'Example Client Three,Example Client Three,,create,high,', 'Example Builder,Example Builder,,create,high,']
  const NUMBERS = ['EX_INV_24_002,102,keep,,the first one keeps the number', 'EX_INV_24_002,105,renumber,EX-OLD-0002,already sent under this number']
  // the admin's workbook: only "Projects overview" is read, and only its two columns
  const overview = (...rows) => [{ sheet: 'Summary', data: [['Summary']] }, { sheet: 'Projects overview', data: [['Projects overview'], [null], ['Project', 'Type', 'Received'], ...rows] }]
  const WORKBOOK = overview(['Example Villa', 'Contracting', 1], ['Example Office', 'Design + contracting', 2], ['Example Shop', 'Project management', 3], ['Example Partners', 'Partners', 4], ['TOTAL', null, 10])

  // the real import: nothing is allowed to wait for the admin
  const run = (options = {}, book = good) => runImport(book, { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented', apply: true, projectMap, clientMap: clientsOf(...CLIENTS), invoiceNumbers: numbersOf(...NUMBERS), workbook: WORKBOOK, ...options })
  const count = async (table) => (await db.query(`select count(*)::int as n from ${table} where organization_id = $1`, [A.orgId])).rows[0].n
  const untouched = async () => (await count('books_entries')) === 0 && (await count('clients')) === 2 && (await count('invoices')) === 1 && (await count('projects')) === 2
  const stopped = async (label, text, options, book) => {
    const result = await run(options, book)
    record(label, result.applied === false && result.ok === false && result.problems.some((problem) => problem.includes(text)) && (await untouched()), result.problems.join(' | ').slice(0, 260))
  }

  // ---- two invoices under one number: only the admin's complete answer is acted on ----
  await stopped('without the invoice numbers file two invoices under one number stop the real import', 'PENDING', { invoiceNumbers: undefined })
  await stopped('an answer for only one of the two invoices is no answer', 'PENDING', { invoiceNumbers: numbersOf(NUMBERS[1]) })
  await stopped('two invoices cannot both keep the number', 'PENDING', { invoiceNumbers: numbersOf(NUMBERS[0], 'EX_INV_24_002,105,keep,,') })
  await stopped('a line of the invoice numbers file that still says ASK stops the import', 'still says ASK', { invoiceNumbers: numbersOf(NUMBERS[0], 'EX_INV_24_002,105,renumber,EX-OLD-0002,ASK ADMIN: which one?') })
  const badNumbers = numbersOf('EX_INV_24_002,102,rename,,', 'EX_INV_24_002,102,keep,,')
  record('the invoice numbers file refuses an unknown action and an invoice on two lines', badNumbers.problems.some((p) => p.includes('keep or renumber')) && badNumbers.problems.some((p) => p.includes('on two lines')))

  // ---- the client map ----
  await stopped('a line of the client map that still says ASK stops the import', 'still says ASK', { clientMap: clientsOf(...CLIENTS.slice(0, 3), 'Example Builder,,,,low,"ASK: is this the app\'s client ""Example Builders""?"') })
  await stopped('a customer the client map does not have stops the import', 'is not in the client map', { clientMap: clientsOf(...CLIENTS.slice(0, 3)) })
  await stopped('a customer the map says is in the app, and is not, stops the import', 'the app has no such client', { clientMap: clientsOf(CLIENTS[0], 'Example Client Two,Example Client Two,Example Client Deux,map,high,', ...CLIENTS.slice(2)) })
  await stopped('a customer that is neither in the app nor to be created stops the import', 'have no client in the app', { clientMap: clientsOf(...CLIENTS.slice(0, 2), 'Example Client Three,Example Client Three,,map,high,', CLIENTS[3]) })
  await stopped('a customer of the map that is no card of the export stops the import', 'is not a name of the export\'s "Customers" sheet', { clientMap: clientsOf(...CLIENTS, 'Example Client Ten,Example Client Ten,,create,high,') })
  const billedOtherwise = await file((sheets) => (sheets['Invoices'][2][5] = 'Example Client Two Ltd'))
  await stopped('a client name of an invoice that the map does not have stops the import: it is never guessed or added', 'not in the client map', {}, billedOtherwise)
  const twoCards = clientsOf(CLIENTS[0], CLIENTS[1], 'Example Client Three,Example Client Three,Mr. Example Client Two,map,high,', 'Example Builder,Example Builder,Example Builders,create,high,')
  record('the client map refuses one client of the app for two customers, and "create" for a client the app has', twoCards.problems.some((p) => p.includes('is given two customers')) && twoCards.problems.some((p) => p.includes('create is for a customer the app does not have')))

  // ---- a project on the cards of two customers waits for the admin ----
  const onTwoCards = await file((sheets) => (sheets['Customers'][4][2] = 'Example Shop, Example Office'))
  await stopped('a project on the cards of two customers stops the real import, which chooses neither', 'named on the cards of two customers', {}, onTwoCards)
  await stopped('and a PENDING answer for it stops the import too', 'still says PENDING', { clientMap: clientsOf(...CLIENTS, 'Example Office,Example Client Two,,project_client,low,PENDING: which card?') }, onTwoCards)
  const answered = await run({ apply: false, clientMap: clientsOf(...CLIENTS, 'Example Office,Example Client Two,,project_client,high,') }, onTwoCards)
  record('with the admin\'s answer (a project_client line) the import goes on', answered.ok === true && answered.problems.length === 0 && (await untouched()), answered.problems.join(' | ').slice(0, 260))

  // ---- the workbook ----
  await stopped('a workbook without its "Projects overview" sheet stops the import', 'the workbook has no sheet "Projects overview"', { workbook: [{ sheet: 'Summary', data: [['Summary']] }] })

  // ---- the real load, with every decision given ----
  const withSpelling = clientsOf(...CLIENTS, 'Example Client Two Ltd,Example Client Two,,map,high,another spelling on an invoice')
  const loaded = await run({ clientMap: withSpelling }, billedOtherwise)
  record('with every decision given the real import loads, and every required check passes', loaded.applied === true && loaded.ok === true && loaded.checks.every((c) => c.ok || !c.required), loaded.problems.join(' | ').slice(0, 300))

  const invoices = (await a.get('/api/invoices')).json
  const kept = invoices.find((row) => row.invoice_number === 'EX_INV_24_002')
  const moved = invoices.find((row) => row.previous_number === 'EX-OLD-0002')
  record('the invoice the admin chose keeps the number, with no "(2)" anywhere', kept !== undefined && kept.total === '1110.00' && kept.previous_number === null && !invoices.some((row) => row.invoice_number.includes('(2)')))
  record('the other one gets the next free number of the series (after the 010 the company already has), not a fixed one', moved !== undefined && moved.invoice_number === 'EX_INV_24_011' && moved.total === '200.00' && loaded.notes.some((note) => note.includes('EX_INV_24_011') && note.includes('EX-OLD-0002')), moved && moved.invoice_number)
  const page = (await a.get(`/api/invoices/${moved.id}`)).json
  const collect = (await a.get('/api/books/to-collect')).json
  record('its previous number is kept: on the invoice page, on the invoices list and in Books, to be found by it', page.previous_number === 'EX-OLD-0002' && collect.invoices.find((row) => row.id === moved.id).previous_number === 'EX-OLD-0002' && invoices.filter((row) => [row.invoice_number, row.previous_number].some((value) => (value ?? '').includes('OLD-0002'))).length === 1)
  const printed = JSON.stringify(await invoiceDocument(String(A.orgId), moved.id))
  record('the printed invoice carries the new number and never the previous one', printed.includes('EX_INV_24_011') && !printed.includes('EX-OLD-0002') && !printed.includes('previous'))
  const check = await runCheck(billedOtherwise, { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented' })
  record('the check script finds the renumbered invoice again, and the books still equal the export', check.ok === true && check.checks.find((c) => c.check === 'total of each invoice').ok === true, check.checks.filter((c) => !c.ok).map((c) => c.check).join(', '))

  const clients = (await db.query('select c.id, c.name, d.code from clients c left join books_customer_details d on d.client_id = c.id where c.organization_id = $1 order by c.id', [A.orgId])).rows
  const two = clients.find((row) => row.name === 'Mr. Example Client Two')
  record('the client the app has under another spelling is the customer: it keeps its name, gets the code, and is not added twice', two !== undefined && two.code === 'C-002' && String(two.id) === office.clientId && !clients.some((row) => /^Example Client Two/.test(row.name)) && clients.length === 4, clients.map((row) => `${row.name}=${row.code}`).join(' | '))
  const billed = (await db.query("select count(*)::int as n from invoices where organization_id = $1 and client_id = $2 and invoice_number like 'EX_INV_24_00%'", [A.orgId, office.clientId])).rows[0].n
  record('the invoices of that customer, also the one billed under a third spelling, are on that one client', billed === 3 && (await db.query("select client_id from invoices where organization_id = $1 and invoice_number = 'EX_INV_24_011'", [A.orgId])).rows[0].client_id.toString() === office.clientId, String(billed))
  record('customers are checked by their code, whatever the app calls the client', loaded.checks.some((c) => c.check === 'customers with their code' && c.ok && c.required) && loaded.checks.find((c) => c.check === 'invoiced per customer').ok === true, JSON.stringify(loaded.checks.filter((c) => /customer/.test(c.check)).map((c) => [c.check, c.books, c.differences])))

  // ---- project types from the workbook ----
  const types = Object.fromEntries((await db.query('select p.name, s.project_type from projects p left join books_project_settings s on s.project_id = p.id where p.organization_id = $1', [A.orgId])).rows.map((row) => [row.name, row.project_type]))
  record('a type that is exactly one of the four is set from the workbook; a project that already had one keeps it', types['Example Villa'] === 'contracting' && types['Example Shop'] === 'design_build' && loaded.counts.project_types === 1, JSON.stringify(types))
  record('any other type is left empty and listed, and so is a row that is no project', types['Example Office'] === null && loaded.notes.some((note) => note.includes('left without a type') && note.includes('Example Office') && note.includes('Design + contracting')) && loaded.notes.some((note) => note.includes('not projects') && note.includes('Example Partners')) && loaded.notes.some((note) => note.includes('still have no type') && note.includes('Example Office')), loaded.notes.filter((note) => /type/.test(note)).join(' | '))

  fs.rmSync(tmp, { recursive: true, force: true })
  await h.finish("the import acts only on the admin's own decisions: which invoice keeps a shared number, which client of the app a customer is, and which type a project has.")
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
