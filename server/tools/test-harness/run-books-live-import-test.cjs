// Books (FEAT-08): what the real import script does for a live company. Zero production connection (see
// books-harness.cjs). Every name, code and amount is invented.
//
// The script itself (dist/scripts/import-books.js) is run here the way the runbook runs it: dry run, --apply,
// --check, with the maps in files. It checks:
// - the script refuses two sources of the books, a demo folder or a result file inside the repository, and a map
//   that still waits for an answer, before anything is read;
// - an employee the books name and the app does not have stops it, unless --add-missing-employees asks for the
//   employee to be added; a supplier the app has under another spelling is that supplier (the names file says so),
//   never a second one;
// - an invoice the app already has (the invoice numbers file says which) is ONE invoice, the app's own row with the
//   books' number, lines and total. Its payments in the app stay when they agree with what the books say was paid;
//   a payment the books do not have is cancelled, never deleted, with its receipt, by the user --cancelled-by names,
//   and the dry run lists it first. Without that user, or when the import would have to choose a payment, it stops;
// - what only the demo holds is loaded in the same all-or-nothing transaction: its saved receipts with their own
//   numbers, the series of those numbers, the saved signature, and where new invoice numbers go on. A dry run
//   leaves none of it; a receipt whose line is gone is not made, and said;
// - the import never switches Books on;
// - the read-only server of the figure check answers while Books is off, and refuses anything but a GET;
// - the backup and restore scripts give back a database exactly as it was (the same-day undo): tables that point
//   at each other in a circle, tables the database fills by itself, and a table without an id are all restored.
//
// The demo itself as a source (--demo-live) needs the admin's page, which is never in the repository: that path is
// rehearsed on a copy of the live database by run-books-live-copy-test.cjs.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-live-import-test.cjs

const fs = require('fs')
const os = require('os')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')
const { makeBooksFixture } = require('./make-books-fixture.cjs')

const LOCK = '2024-06-30'

// the books say which typed line is which (as the demo does), so that a receipt can name its line
function withLineIds(sheets) {
  const ledger = sheets['General ledger']
  ledger[1].push('part', 'counted', 'label', 'line', 'fee of')
  for (const row of ledger.slice(2)) {
    const fee = /^Fee on:/.test(String(row[11]))
    const part = row[12] ? '' : fee ? 'calculated' : row[0] <= LOCK ? 'history' : 'typed'
    row.push(part, '', '', fee ? 'fee-1' : row[0] > LOCK ? 'cost-1' : '', fee ? 'cost-1' : '')
  }
}

async function main() {
  const h = await startBooksHarness('books-live-import')
  const { db, record } = h
  const dist = (...parts) => require(path.join(h.SERVER_DIR, 'dist', ...parts))
  const { run, readArguments } = dist('scripts', 'import-books.js')
  const { runImport } = dist('modules', 'books', 'import', 'run.js')
  const { readWorkbook } = dist('modules', 'books', 'import', 'workbook.js')
  const { numberPattern } = dist('modules', 'books', 'import', 'extras.js')
  const { startReadOnlyBooks } = dist('modules', 'books', 'import', 'readOnlyServer.js')

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'books-live-import-'))
  const write = (name, text) => {
    fs.writeFileSync(path.join(tmp, name), text)
    return path.join(tmp, name)
  }
  const csv = (head, lines) => '\ufeff' + [head, ...lines].join('\r\n') + '\r\n'
  const exportFile = await makeBooksFixture(h.SERVER_DIR, path.join(tmp, 'export'), withLineIds)

  // ---- a company as a live one is before the import: Books off, its own clients, projects and suppliers ----
  const A = await h.seedCompany('Example Studio Live', { books: false })
  const villa = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 0)
  const office = await h.seedProject(A.orgId, 'Mr. Example Client Two', 'Example Office', 5)
  // the app spells this supplier otherwise than the books do
  await db.query("insert into suppliers (name, organization_id) values ('Example Builder Ltd', $1)", [A.orgId])
  await h.seedInvoice(A.orgId, villa.clientId, villa.projectId, 'EX_INV_24_010', 50, '2024-06-20')
  // Two invoices the app already has, which the books have too under their own numbers:
  // - the first with two payments (one with a receipt) that add up to what the books say was paid;
  // - the second with a payment and its receipt, where the books say nothing was paid.
  const payment = async (invoiceId, amount, date, receiptNumber) => {
    const paid = await db.query("insert into payments (organization_id, project_id, invoice_id, payment_date, amount, reason, method) values ($1, $2, $3, $4, $5, 'Example payment', 'cash') returning id", [A.orgId, office.projectId, invoiceId, date, amount])
    if (receiptNumber) await db.query("insert into receipts (organization_id, receipt_number, receipt_date, client_id, project_id, receiver_name, amount, reason, issued_by_admin, payment_id) values ($1, $2, $3, $4, $5, 'Example Client Two', $6, 'Example payment', 'Example Admin', $7)", [A.orgId, receiptNumber, date, office.clientId, office.projectId, amount, paid.rows[0].id])
    return String(paid.rows[0].id)
  }
  const sameInvoice = await h.seedInvoice(A.orgId, office.clientId, office.projectId, 'APP-INV-0007', 1110, '2024-05-12')
  await db.query("insert into invoice_items (invoice_id, position, name, quantity, unit, unit_price) values ($1, 0, 'Example line of the app', 1, 'ls', 1110)", [sameInvoice])
  const keptPayments = [await payment(sameInvoice, 300, '2024-05-20', null), await payment(sameInvoice, 200, '2024-06-02', 'EX-REC-0001')]
  const replacedInvoice = await h.seedInvoice(A.orgId, office.clientId, office.projectId, 'EX-OLD-0002', 400, '2024-06-10')
  const replacedPayment = await payment(replacedInvoice, 150, '2024-06-11', 'EX-REC-0002')

  const projectMap = write('project-map.csv', csv('name_in_files,official_name,live_app_project,action,confidence,note', ['Example Villa,Example Villa,Example Villa,map,high,', 'Example Office,Example Office,Example Office,map,high,', 'Example Shop,Example Shop,,create,high,']))
  const CLIENTS = ['Example Client One,Example Client One,Example Client One,map,high,', 'Example Client Two,Example Client Two,Mr. Example Client Two,map,high,', 'Example Client Three,Example Client Three,,create,high,', 'Example Builder,Example Builder,,create,high,']
  const clientHead = 'name_in_files,official_name,live_app_client,action,confidence,note'
  const clientMap = write('client-map.csv', csv(clientHead, CLIENTS))
  const waiting = write('client-map-waiting.csv', csv(clientHead, [...CLIENTS.slice(0, 3), 'Example Builder,Example Builder,,,low,"ASK: is this the app\'s client ""Example Builders""?"']))
  const numberHead = 'invoice_no,wave_no,action,previous_number,app_invoice,note'
  const numbers = write('invoice-numbers.csv', csv(numberHead, ['EX_INV_24_002,102,keep,,APP-INV-0007,the first one keeps the number; the app has it too', 'EX_INV_24_002,105,renumber,,EX-OLD-0002,already sent under this number; the app has it too']))
  const numbersUnknown = write('invoice-numbers-unknown.csv', csv(numberHead, ['EX_INV_24_002,102,keep,,APP-INV-0099,', 'EX_INV_24_002,105,renumber,,EX-OLD-0002,']))
  const numbersTwice = write('invoice-numbers-twice.csv', csv(numberHead, ['EX_INV_24_002,102,keep,,EX-OLD-0002,', 'EX_INV_24_002,105,renumber,,EX-OLD-0002,']))
  const names = write('names.json', JSON.stringify({ suppliers: { 'Example Builder': 'Example Builder Ltd' } }))

  const said = []
  const script = async (argv) => {
    said.length = 0
    const code = await run(argv, (line) => said.push(String(line)))
    return { code, text: said.join('\n') }
  }
  const base = ['--org', 'Example Studio Live', '--export', exportFile, '--locked-through', LOCK, '--project-map', projectMap, '--client-map', clientMap, '--invoice-numbers', numbers, '--label', 'invented']
  const asItWas = await h.fingerprint()
  const untouched = async () => h.changedTables(asItWas, await h.fingerprint()).length === 0

  // ---- what the script refuses before anything is read ----
  record('the books come from one place: an export and a demo folder together are refused', readArguments([...base, '--demo-live', tmp]) === null && (await script([...base, '--demo-live', tmp])).code === 1)
  record('--figures-out belongs to the check of a demo: refused anywhere else', readArguments([...base, '--figures-out', path.join(tmp, 'figures.json')]) === null && readArguments([...base, '--check', '--figures-out', path.join(tmp, 'figures.json')]) === null)
  const demoArgs = ['--org', 'Example Studio Live', '--project-map', projectMap, '--client-map', clientMap]
  record('with a demo folder the lock date is the demo\'s own: --locked-through may be left out', readArguments([...demoArgs, '--demo-live', tmp]) !== null && readArguments([...demoArgs, '--export', exportFile]) === null)
  const insideRepo = await script([...demoArgs, '--demo-live', path.join(h.SERVER_DIR, 'tools')])
  record('a demo folder inside the repository is refused', insideRepo.code === 1 && insideRepo.text.includes('inside the repository'), insideRepo.text.slice(0, 200))
  const resultInside = await script([...demoArgs, '--demo-live', tmp, '--check', '--figures-out', path.join(h.SERVER_DIR, 'figures.json')])
  record('a result file inside the repository is refused', resultInside.code === 1 && resultInside.text.includes('inside the repository') && !fs.existsSync(path.join(h.SERVER_DIR, 'figures.json')))
  const missing = await script([...demoArgs, '--demo-live', path.join(tmp, 'no-such-folder')])
  record('a demo folder that is not there is said so', missing.code === 1 && missing.text.includes('Not found'))
  const open = await script(base.map((part) => (part === clientMap ? waiting : part)))
  record('a client map that still says ASK stops the script before anything is read', open.code === 1 && open.text.includes('still says ASK') && open.text.includes('Nothing was read or changed') && (await untouched()), open.text.slice(0, 300))

  // ---- an employee the app does not have ----
  const noEmployee = await script([...base, '--map', names])
  record('an employee the books name and the app does not have stops the import, naming the way out', noEmployee.code === 1 && noEmployee.text.includes('--add-missing-employees') && (await untouched()), noEmployee.text.slice(-400))

  // ---- a supplier the app has under another spelling ----
  const wrongSupplier = await script([...base, '--add-missing-employees', '--map', write('names-wrong.json', JSON.stringify({ suppliers: { 'Example Builder': 'Example Builders Inc' } }))])
  record('a supplier the names file says is in the app, and is not, stops the import', wrongSupplier.code === 1 && wrongSupplier.text.includes('the app has no such supplier') && (await untouched()), wrongSupplier.text.slice(-300))
  const twoForOne = await script([...base, '--add-missing-employees', '--map', write('names-two.json', JSON.stringify({ suppliers: { 'Example Builder': 'Example Builder Ltd', 'Example Landlord': 'Example Builder Ltd' } }))])
  record('two suppliers of the books cannot be one supplier of the app', twoForOne.code === 1 && twoForOne.text.includes('would be the same supplier of the app') && (await untouched()), twoForOne.text.slice(-300))
  const unknownSupplier = await script([...base, '--add-missing-employees', '--map', write('names-unknown.json', JSON.stringify({ suppliers: { 'Example Nobody': 'Example Builder Ltd' } }))])
  record('a supplier of the names file that the books do not have stops the import', unknownSupplier.code === 1 && unknownSupplier.text.includes('which the books do not have') && (await untouched()))

  // ---- an invoice the app already has: one invoice, the books' version; a payment the books do not have ----
  const ready = [...base, '--add-missing-employees', '--map', names]
  const noSuchInvoice = await script(ready.map((part) => (part === numbers ? numbersUnknown : part)))
  record('an invoice the numbers file says is in the app, and is not, stops the import', noSuchInvoice.code === 1 && noSuchInvoice.text.includes('the app has no invoice APP-INV-0099') && (await untouched()), noSuchInvoice.text.slice(-300))
  const namedTwice = await script(ready.map((part) => (part === numbers ? numbersTwice : part)))
  record('one invoice of the app cannot be two invoices of the books', namedTwice.code === 1 && namedTwice.text.includes('is named on two lines') && namedTwice.text.includes('Nothing was read or changed') && (await untouched()), namedTwice.text.slice(0, 300))
  const noUser = await script(ready)
  record(
    'without --cancelled-by the dry run lists the payment the books replace, with its receipt, and stops',
    noUser.code === 1 && noUser.text.includes('--cancelled-by <login email>') && noUser.text.includes(`payment ${replacedPayment}  2024-06-11  150.00`) && noUser.text.includes('its receipt EX-REC-0002') && noUser.text.includes('that --apply will CANCEL (1)') && (await untouched()),
    noUser.text.slice(-500)
  )
  const stranger = await script([...ready, '--cancelled-by', 'nobody@example.test'])
  record('--cancelled-by must be a user of the company', stranger.code === 1 && stranger.text.includes('--cancelled-by') && (await untouched()), stranger.text.slice(-200))
  const real = [...ready, '--cancelled-by', A.email]
  // more paid in the app than the books say, and the books do say something was paid: not the import's to choose
  const extra = await payment(sameInvoice, 100, '2024-06-05', null)
  const tooMuch = await script(real)
  record('payments of the app that add up to more than the books say was paid stop the import: which one goes is the admin\'s decision', tooMuch.code === 1 && tooMuch.text.includes("the admin's decision") && tooMuch.text.includes('600.00') && tooMuch.text.includes('500.00'), tooMuch.text.slice(-400))
  await db.query('delete from payments where id = $1', [extra])

  // ---- the dry run, the load and the check, as the runbook runs them ----
  const dry = await script(real)
  record('the dry run says everything checks out, and changes no row of any table', dry.code === 0 && dry.text.includes('Everything checks out. Nothing was changed') && (await untouched()), dry.text.slice(-400))
  record(
    'the dry run names the invoices that stay one invoice and every payment --apply will cancel',
    dry.text.includes('Invoices the app already has (2)') && /APP-INV-0007 -> EX_INV_24_002 .*2 payment\(s\) of the app stay \(500\.00\)/.test(dry.text) && /EX-OLD-0002 -> EX_INV_24_011 .*total 200\.00 \(the app said 400\.00\), paid 0\.00/.test(dry.text) && dry.text.includes('that --apply will CANCEL (1)') && dry.text.includes(`payment ${replacedPayment} `),
    dry.text.split('\n').filter((line) => / -> |payment \d/.test(line)).join(' | ')
  )
  const applied = await script([...real, '--apply'])
  record('--apply loads the books', applied.code === 0 && applied.text.includes('\nLoaded. ') && applied.text.includes('1 employee(s)'), applied.text.slice(-400))
  const invoicesNow = (await db.query('select id::text, invoice_number, previous_number, total::float as total, paid_before::float as paid_before, customer_ref, (select count(*)::int from invoice_items i where i.invoice_id = v.id) as lines, (select string_agg(name, \',\') from invoice_items i where i.invoice_id = v.id) as line_names, (select imported from books_paper_details d where d.invoice_id = v.id) as imported from invoices v where organization_id = $1 order by id', [A.orgId])).rows
  const one = invoicesNow.find((row) => row.id === sameInvoice)
  const two = invoicesNow.find((row) => row.id === replacedInvoice)
  record('each invoice both have is ONE invoice: 3 of the app and 5 of the books make 6', invoicesNow.length === 6 && invoicesNow.filter((row) => row.invoice_number.startsWith('EX_INV_24_002')).length === 1, invoicesNow.map((row) => row.invoice_number).join(', '))
  record(
    'the app\'s own invoice takes the books\' number, lines and total, and keeps its old number as its previous number',
    one.invoice_number === 'EX_INV_24_002' && one.previous_number === 'APP-INV-0007' && one.total === 1110 && one.customer_ref === '102' && one.lines === 1 && one.line_names === 'Project management' && one.imported === true,
    JSON.stringify(one)
  )
  const keptNow = (await db.query('select p.id::text, p.cancelled_at, r.cancelled_at as receipt_cancelled from payments p left join receipts r on r.payment_id = p.id where p.id::text = any($1) order by p.id', [keptPayments])).rows
  record('its payments in the app stay, with their receipt, and count as what was paid: nothing is counted twice', keptNow.length === 2 && keptNow.every((row) => row.cancelled_at === null && row.receipt_cancelled === null) && one.paid_before === 0, JSON.stringify({ keptNow, paid_before: one.paid_before }))
  record('the invoice that shares its number gets the next free number, as the admin decided, on the app\'s own row', two.invoice_number === 'EX_INV_24_011' && two.previous_number === 'EX-OLD-0002' && two.total === 200 && two.paid_before === 0 && two.customer_ref === '105', JSON.stringify(two))
  const gone = (await db.query('select p.cancelled_at, p.cancel_reason, p.cancelled_by::text, r.cancelled_at as receipt_cancelled, r.cancel_reason as receipt_reason, r.cancelled_by::text as receipt_by from payments p join receipts r on r.payment_id = p.id where p.id = $1', [replacedPayment])).rows
  record(
    'the payment the books do not have is cancelled, never deleted, with its receipt: the admin\'s reason, by the user named',
    gone.length === 1 && gone[0].cancelled_at !== null && gone[0].cancel_reason === "Replaced by the admin's books" && gone[0].cancelled_by === A.adminUserId && gone[0].receipt_cancelled !== null && gone[0].receipt_reason === "Replaced by the admin's books" && gone[0].receipt_by === A.adminUserId && applied.text.includes('Payments of the app CANCELLED (1)'),
    JSON.stringify(gone)
  )
  const employees = (await db.query('select full_name, position, monthly_salary::text as salary from employees where organization_id = $1', [A.orgId])).rows
  record('the employee the app did not have was added, with nothing the books do not say', employees.length === 1 && employees[0].full_name === 'Example Architect' && employees[0].position === '' && Number(employees[0].salary) === 0, JSON.stringify(employees))
  const builders = (await db.query("select s.name, d.code from suppliers s left join books_supplier_details d on d.supplier_id = s.id where s.organization_id = $1 and s.name like 'Example Builder%'", [A.orgId])).rows
  record('the supplier the app has under another spelling is the supplier of the books: one row, the app\'s name, the books\' code', builders.length === 1 && builders[0].name === 'Example Builder Ltd' && builders[0].code === 'S-001', JSON.stringify(builders))
  const paidToBuilder = (await db.query("select count(*)::int as n from books_entries e join suppliers s on s.id = e.supplier_id where e.organization_id = $1 and s.name = 'Example Builder Ltd'", [A.orgId])).rows[0].n
  record('and the payments of the books to that supplier are on it', paidToBuilder > 0 && applied.text.includes('OK    paid to each supplier'), String(paidToBuilder))
  const company = (await db.query('select books_enabled, books_locked_through::text as locked, site_accounts_archived_at from organizations where id = $1', [A.orgId])).rows[0]
  record('the history is locked, Site Accounts is archived, and Books is still off: the import never switches it on', company.locked === LOCK && company.site_accounts_archived_at !== null && company.books_enabled === false, JSON.stringify(company))
  const again = await script([...real, '--apply'])
  record('a second --apply is refused', again.code === 1 && again.text.includes('was already loaded for this company'))
  const afterLoad = await h.fingerprint()
  const checked = await script([...real, '--check'])
  record('--check says the books equal their source, and changes no row of any table', checked.code === 0 && checked.text.includes('The books equal their source.') && h.changedTables(afterLoad, await h.fingerprint()).length === 0, checked.text.slice(-300))

  // ---- the read-only server of the figure check ----
  const server = await startReadOnlyBooks({ id: String(A.orgId), name: 'Example Studio Live' })
  const accounts = await server.get('/api/books/accounts')
  const posted = await fetch(`${server.baseUrl}/api/books/money-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  const removed = await fetch(`${server.baseUrl}/api/books/accounts/1`, { method: 'DELETE' })
  record('the read-only server answers Books\' figures while Books is still off for the company', accounts.status === 200 && Array.isArray(accounts.json) && accounts.json.length > 0 && /^http:\/\/127\.0\.0\.1:\d+$/.test(server.baseUrl), `${accounts.status}`)
  record('and refuses anything but a GET', posted.status === 405 && removed.status === 405, `${posted.status} ${removed.status}`)
  const website = await A.admin.get('/api/books/accounts')
  record('the website itself still answers that Books is off', website.status === 403, String(website.status))
  await server.close()
  record('the read-only server changed no row of any table', h.changedTables(afterLoad, await h.fingerprint()).length === 0)

  // ---- what only the demo holds: receipts, their series, the signature and the numbering, in the same transaction ----
  const B = await h.seedCompany('Example Studio Demo', { books: false })
  const book = await readWorkbook(exportFile)
  const year = new Date().getFullYear() % 100
  const signature = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  const receipt = (number, entry, more = {}) => ({ number, kind: 'out', total: 0, party: 'Example Builder', signedBy: '', project: '', category: '', service: 'Building', phone: '', signature: '', companySignature: '', entry, items: [], ...more })
  const extras = {
    addMissingEmployees: true,
    receipts: [receipt('EX-PV-0007', 'cost-1', { signature }), receipt('EX-PV-0008', 'gone-1')],
    savedSignature: signature,
    nextNumbers: { invoice: `EX_INV_${year}_012`, estimate: '' },
  }
  const load = (apply) => runImport(book, { organizationId: String(B.orgId), lockedThrough: LOCK, label: 'invented demo', apply, createMissingProjects: true, allowPending: true, extras })
  const countB = async (table) => (await db.query(`select count(*)::int as n from ${table} where organization_id = $1`, [B.orgId])).rows[0].n
  const tried = await load(false)
  record('a dry run with the demo\'s receipts and numbering checks out and leaves none of them', tried.ok === true && tried.applied === false && tried.receipts.loaded === 1 && (await countB('books_vouchers')) === 0 && (await countB('document_number_patterns')) === 0 && (await countB('books_settings')) === 0 && (await countB('employees')) === 0, JSON.stringify(tried.problems))
  const loaded = await load(true)
  record('the load makes them with the books, in one transaction', loaded.applied === true && loaded.receipts.loaded === 1 && loaded.counts.employees_added === 1, JSON.stringify(loaded.problems))
  const vouchers = (await db.query('select v.id, v.voucher_number, v.voucher_type, v.created_by, v.party_name, v.service, (select sum(amount) from books_voucher_items i where i.voucher_id = v.id)::text as amount, (select count(*)::int from books_voucher_signatures s where s.voucher_id = v.id) as signatures from books_vouchers v where v.organization_id = $1', [B.orgId])).rows
  const line = (await db.query("select e.id, e.amount::text as amount from books_entries e where e.organization_id = $1 and e.source_line = 'cost-1' and e.kind = 'money_out' and not e.is_mirror", [B.orgId])).rows
  const linked = vouchers.length === 1 ? (await db.query('select entry_id from books_voucher_entries where voucher_id = $1', [vouchers[0].id])).rows : []
  record('the receipt keeps the number it has in the demo, for the line it was made for and for that line\'s amount', vouchers.length === 1 && vouchers[0].voucher_number === 'EX-PV-0007' && vouchers[0].voucher_type === 'payment' && line.length === 1 && Number(vouchers[0].amount) === Number(line[0].amount) && linked.length === 1 && String(linked[0].entry_id) === String(line[0].id), JSON.stringify(vouchers))
  record('it keeps its own party, service and signature, and is saved by no user', vouchers.length === 1 && vouchers[0].party_name === 'Example Builder' && vouchers[0].service === 'Building' && vouchers[0].signatures === 1 && vouchers[0].created_by === null)
  record('a receipt whose line is gone is not made, and the import says so', loaded.receipts.skipped.length === 1 && loaded.receipts.skipped[0].number === 'EX-PV-0008' && loaded.notes.some((note) => note.includes('EX-PV-0008') && note.includes('was not made')))
  const settings = (await db.query('select receipt_voucher_prefix, payment_voucher_prefix, saved_signature is not null as signed from books_settings where organization_id = $1', [B.orgId])).rows[0]
  record('new payment vouchers go on in the series of the loaded ones; the series of receipts, with none loaded, stays the app\'s own', settings.payment_voucher_prefix === 'EX-PV' && settings.receipt_voucher_prefix === 'RV', JSON.stringify(settings))
  record('the demo\'s saved signature is Books\' saved signature', settings.signed === true)
  const patterns = (await db.query('select document, pattern, next_number from document_number_patterns where organization_id = $1 order by document', [B.orgId])).rows
  record('new invoice numbers go on where the demo\'s stand (the year in the number follows the year); estimates, with no number given, keep the app\'s own numbering', patterns.length === 1 && patterns[0].document === 'invoice' && patterns[0].pattern === 'EX_INV_{YY}_{NNN}' && patterns[0].next_number === 12 && loaded.notes.some((note) => note.includes('EX_INV_{YY}_{NNN}')), JSON.stringify(patterns))
  record('a number without a counter gives no pattern', numberPattern('no counter') === null && numberPattern('') === null && JSON.stringify(numberPattern('AB-0041', 2031)) === JSON.stringify({ pattern: 'AB-{NNNN}', next_number: 41 }) && numberPattern('X_31_005', 2031).pattern === 'X_{YY}_{NNN}')
  await h.checkEveryEntryBalances('every entry of the two loads balances')

  // ---- the same-day undo: the backup and restore scripts give back the database as it was ----
  // (an employee with a login: three tables that point at each other in a circle)
  await h.seedEmployeeLogin(A.orgId, 'Example Draftsman')
  const backupFile = path.join(tmp, 'before.json')
  const saved = await h.runScript('backup', [backupFile])
  const before = await h.fingerprint()
  record('the backup script saves every table', saved.ok && fs.existsSync(backupFile) && Object.keys(JSON.parse(fs.readFileSync(backupFile, 'utf8')).tables).includes('books_entries'))
  // what a day's work after the backup would add
  await h.seedProject(A.orgId, 'Example Client Late', 'Example Late Project', 0)
  await db.query("insert into suppliers (name, organization_id) values ('Example Late Supplier', $1)", [A.orgId])
  record('the database is no longer what the backup holds', h.changedTables(before, await h.fingerprint()).length > 0)
  const restored = await h.runScript('restore', [backupFile, '--wipe', '--confirm=YES'])
  const after = await h.fingerprint()
  const different = h.changedTables(before, after).filter((table) => table !== 'schema_migrations')
  record('the restore script (with --wipe) gives back every table exactly as it was: circles of links, rows the database adds by itself, the locked books', restored.ok && different.length === 0, different.join(', '))
  record('and the books it gives back still balance and are still locked', (await db.query('select books_locked_through::text as locked from organizations where id = $1', [A.orgId])).rows[0].locked === LOCK)
  await h.checkEveryEntryBalances('every entry balances after the restore')

  fs.rmSync(tmp, { recursive: true, force: true })
  await h.finish('the real import script for a live company: refusals before anything is read, missing employees and other spellings of suppliers, an invoice the app already has and the payment the books replace, the demo\'s receipts and numbering in the same transaction, the read-only figure server, and the backup and restore scripts as the same-day undo')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
