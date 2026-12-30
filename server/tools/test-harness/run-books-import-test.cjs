// Books (FEAT-08), the import of the demo's export: zero production connection (see books-harness.cjs).
//
// Uses an INVENTED export of the same shape as the admin's (make-books-fixture.cjs), written to a temporary folder.
// Checks that a dry run changes nothing, that the load is all or nothing and equals the export's own totals, that
// it refuses anything it cannot explain (a missing sheet or column, an unknown code, a ledger that does not balance,
// a posting with no other side, a project or employee the app does not have, a total that differs), that it cannot
// be loaded twice, and that afterwards the history is locked, Site Accounts is archived, and the check script agrees.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-import-test.cjs

const fs = require('fs')
const os = require('os')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')
const { makeBooksFixture, ledgerPairs } = require('./make-books-fixture.cjs')

async function main() {
  const h = await startBooksHarness('books-import')
  const { db, record } = h
  const { runImport, runCheck } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'books', 'import', 'run.js'))
  const { readWorkbook } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'books', 'import', 'workbook.js'))

  const A = await h.seedCompany('Example Studio A')
  const B = await h.seedCompany('Example Studio B')
  const a = A.admin
  const villa = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 0)
  const office = await h.seedProject(A.orgId, 'Example Client Two', 'Example Office', 5)
  // the app calls this employee by a longer name than the export does: the map file says so
  await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect Senior', 'Architect', 600, $1)", [A.orgId])
  await db.query("insert into suppliers (name, organization_id) values ('Example Surveyor', $1)", [A.orgId])
  const LOCK = '2024-06-30'
  const PAIRS = ledgerPairs().length
  const names = { projects: { 'Example Shop': null }, employees: { 'Example Architect': 'Example Architect Senior' } }
  // the customers of the export that are not yet clients of a company (customers are never added unless asked)
  const seedCustomers = async (orgId) => db.query("insert into clients (name, organization_id) values ('Example Client Three', $1), ('Example Builder', $1)", [orgId])
  await seedCustomers(A.orgId)
  // what the app already says about a client is kept
  await db.query("update clients set email = 'kept@example.test' where organization_id = $1 and name = 'Example Client Two'", [A.orgId])

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'books-import-'))
  let folder = 0
  const file = async (change) => readWorkbook(await makeBooksFixture(h.SERVER_DIR, path.join(tmp, String(++folder)), change))
  const run = (book, options = {}) => runImport(book, { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented', apply: false, names, allowPending: true, ...options })
  const count = async (table, orgId = A.orgId) => (await db.query(`select count(*)::int as n from ${table} where organization_id = $1`, [orgId])).rows[0].n
  const untouched = async () => (await count('books_entries')) === 0 && (await count('books_accounts')) === 0 && (await count('books_import_batches')) === 0 && (await count('books_partners')) === 0 && (await count('projects')) === 2
  const has = (result, text) => result.problems.some((problem) => problem.includes(text))
  const refused = async (result, text) => result.ok === false && result.applied === false && has(result, text) && (await untouched())
  const rowsOf = (sheets, name) => sheets[name]

  const good = await file()

  // ---- a dry run ----
  const dry = await run(good)
  record(`the dry run reads ${PAIRS * 2} postings and plans ${PAIRS} balanced entries`, dry.counts.postings === PAIRS * 2 && dry.counts.entries === PAIRS, JSON.stringify(dry.counts))
  record('the dry run passes every check and reports no problem', dry.ok === true && dry.problems.length === 0 && dry.checks.length >= 12 && dry.checks.every((c) => c.ok), dry.problems.concat(dry.checks.filter((c) => !c.ok).map((c) => `${c.check}: ${(c.differences ?? []).join('; ')}`)).join(' | '))
  record('the dry run changes nothing', dry.applied === false && (await untouched()))

  // ---- everything it must refuse, each time with nothing written even with --apply ----
  const noSheet = await file((sheets) => delete sheets['General ledger'])
  record('an export without the General ledger sheet is refused, by name', await refused(await run(noSheet, { apply: true }), 'no sheet "General ledger"'))

  const noColumn = await file((sheets) => (rowsOf(sheets, 'Money accounts')[1][5] = 'something else'))
  record('a sheet without a needed column is refused, naming the column', await refused(await run(noColumn, { apply: true }), '"balance today"'))

  const unknownCode = await file((sheets) => {
    const ledger = rowsOf(sheets, 'General ledger')
    for (const row of ledger) {
      if (row[1] === '5100') row[1] = '9999'
      if (row[5] === '5100') row[5] = '9999'
    }
  })
  record('a ledger code that no sheet explains is refused', await refused(await run(unknownCode, { apply: true }), 'account code 9999'))

  const unbalanced = await file((sheets) => {
    const row = rowsOf(sheets, 'General ledger').find((line) => line[11] === 'January rent' && line[3] !== null)
    row[3] = 401
  })
  record('a ledger whose debits and credits differ is refused', await refused(await run(unbalanced, { apply: true }), 'does not balance'))

  const oneSided = await file((sheets) => {
    // both totals still agree, but two postings have lost their other side
    const ledger = rowsOf(sheets, 'General ledger')
    ledger.find((line) => line[11] === 'January rent' && line[3] !== null)[3] = 410
    ledger.find((line) => line[11] === 'January salary' && line[3] !== null)[3] = 590
  })
  record('a posting with no matching other side is refused', await refused(await run(oneSided, { apply: true }), 'has no matching'))

  const noProject = await run(good, { apply: true, names: { employees: names.employees } })
  record('a project the app does not have stops the load, by name', await refused(noProject, '"Example Shop"'))
  const noEmployee = await run(good, { apply: true, names: { projects: names.projects } })
  record('an employee the app does not have stops the load: employees are never added', await refused(noEmployee, 'employee "Example Architect"'))

  const wrongBalance = await file((sheets) => (rowsOf(sheets, 'Money accounts')[3][5] = 2257.51))
  const r1 = await run(wrongBalance, { apply: true })
  record("an account balance that differs from the export's refuses the load, and nothing is kept", (await refused(r1, 'check failed: balance of 1010')) && r1.checks.filter((c) => !c.ok).length === 1)

  const wrongSupplier = await file((sheets) => (rowsOf(sheets, 'Suppliers 2026')[2][4] = 1250))
  record("a supplier's total that differs from the export refuses the load", await refused(await run(wrongSupplier, { apply: true }), 'Example Builder: the export says 1550.00, the books say 1550.55'))

  const wrongPartner = await file((sheets) => (rowsOf(sheets, 'Partner accounts')[2][3] = 50))
  record("a partner's total that differs from the export refuses the load", await refused(await run(wrongPartner, { apply: true }), 'Partner Two: the export says 50.00, the books say 50.01'))

  const wrongMonth = await file((sheets) => (rowsOf(sheets, 'Monthly 2026')[2][1] = 1))
  const r2 = await run(wrongMonth)
  record('a monthly dashboard figure that differs is shown to look at, without refusing the load', r2.ok === true && r2.notes.some((note) => note.includes('money in per month') && note.includes('2024-01')) && (await untouched()), r2.problems.join(' | '))

  // ---- what waits for the admin is never decided by the import ----
  const shared = await run(good, { apply: true, allowPending: false })
  record('two invoices under one number stop the real import: it renumbers neither', (await refused(shared, 'PENDING')) && has(shared, 'EX_INV_24_002'))
  const newCustomer = await file((sheets) => rowsOf(sheets, 'Customers').push(['C-009', 'Example Client Nine', null, null, null, null, null, 'no', 0, 0, 0, null]))
  record('a customer the app does not have stops the load, by name', await refused(await run(newCustomer, { apply: true }), '"Example Client Nine"'))
  const sameCode = await file((sheets) => (rowsOf(sheets, 'Customers')[4][0] = 'C-001'))
  record('two customers with one code are refused', await refused(await run(sameCode, { apply: true }), 'the code C-001 is already used'))
  const oddType = await file((sheets) => (rowsOf(sheets, 'DB projects')[2][11] = 'Gardening') && (rowsOf(sheets, 'DB projects')[2][7] = 'Example Villa'))
  record('a project type the import does not know is refused', await refused(await run(oddType, { apply: true }), 'a type the import does not know'))

  // ---- the real load ----
  const applied = await run(good, { apply: true })
  const cardsA = (await db.query('select c.name, c.email, c.contact_name, d.code from clients c left join books_customer_details d on d.client_id = c.id where c.organization_id = $1 order by c.name', [A.orgId])).rows
  const cardA = (name) => cardsA.find((row) => row.name === name)
  record('customers: each client gets its code; empty details are filled, and what the app already says is kept', applied.counts.customers === 4 && applied.counts.customers_added === 0 && cardsA.length === 4 && cardA('Example Client One').code === 'C-001' && cardA('Example Client One').email === 'one@example.test' && cardA('Example Client Two').email === 'kept@example.test' && cardA('Example Client Two').contact_name === 'Ms Two', JSON.stringify(cardsA))
  const builderCards = (await db.query("select (select count(*)::int from clients where organization_id = $1 and name = 'Example Builder') as clients, (select count(*)::int from suppliers where organization_id = $1 and name = 'Example Builder') as suppliers, (select code from books_customer_details d join clients c on c.id = d.client_id where c.organization_id = $1 and c.name = 'Example Builder') as customer_code, (select code from books_supplier_details d join suppliers s on s.id = d.supplier_id where s.organization_id = $1 and s.name = 'Example Builder') as supplier_code", [A.orgId])).rows[0]
  record('a customer who is also a supplier keeps one card of each, each with its own code: never merged', builderCards.clients === 1 && builderCards.suppliers === 1 && builderCards.customer_code === 'C-004' && builderCards.supplier_code === 'S-001', JSON.stringify(builderCards))
  record('the customer checks ran: the codes are required, the amounts per customer agree', applied.checks.some((c) => c.check === 'customers with their code' && c.ok && c.required) && applied.checks.some((c) => c.check === 'invoiced per customer' && c.ok && !c.required) && applied.checks.some((c) => c.check === 'still to pay per customer' && c.ok))
  const customersApi = (await a.get('/api/books/customers')).json
  const cardTwo = customersApi.find((row) => row.name === 'Example Client Two')
  record('the Customers list shows the code, what was invoiced, paid and is still to pay (3110 / 2000 / 1060)', customersApi.length === 4 && cardTwo.code === 'C-002' && cardTwo.invoiced === '3110.00' && cardTwo.paid === '2000.00' && cardTwo.written_off === '50.00' && cardTwo.to_pay === '1060.00' && cardTwo.projects === 'Example Office' && customersApi.find((row) => row.name === 'Example Builder').also_supplier_id !== null, JSON.stringify(cardTwo))
  record('the load is applied with every check passing', applied.applied === true && applied.ok === true && applied.checks.every((c) => c.ok), applied.problems.join(' | '))
  record(`${PAIRS} entries; 3 suppliers and no project added; 2 partners; 1 fee rate`, (await count('books_entries')) === PAIRS && applied.counts.suppliers_added === 3 && applied.counts.projects_added === 0 && applied.counts.partners === 2 && applied.counts.fee_rates === 1, JSON.stringify(applied.counts))
  await h.checkEveryEntryBalances()

  const accounts = (await a.get('/api/books/accounts')).json
  const account = (code) => accounts.find((row) => row.code === code)
  const balance = (code) => account(code)?.balance
  record('each account holds the balance of the export (safe 119.99, bank 2257.50, villa 1449.45)', balance('1000') === '119.99' && balance('1010') === '2257.50' && balance('1100') === '1449.45', `${balance('1000')} ${balance('1010')} ${balance('1100')}`)
  record("the chart comes from the export's own sheets: control accounts, a project's money account, partners accounts", account('2100').kind === 'project' && account('1900').kind === 'clearing' && account('3900').kind === 'equity' && account('4100').kind === 'pass_through' && account('3002').kind === 'partners' && account('3001').kind === 'partners' && account('1100').kind === 'money' && account('1100').project_id === villa.projectId && account('1110').project_id === office.projectId && account('5000').report_group === 'staff', JSON.stringify(accounts.map((row) => [row.code, row.kind])))
  const tb = (await a.get('/api/books/reports/trial-balance')).json
  record('the trial balance balances', tb.balanced === true && tb.total_debit === tb.total_credit)

  const categories = (await a.get('/api/books/categories')).json
  const category = (direction, name) => categories.find((row) => row.direction === direction && row.name === name)
  record('the categories come from the export; the site categories post to the project account', category('out', 'Rent').account_id === account('5100').id && category('in', 'Client site money').to_project_account === true && category('out', 'Site cost').to_project_account === true && category('in', 'Design fee').records_payment === true)
  const settings = (await a.get('/api/books/settings')).json
  record('the fee categories are chosen from the export', settings.contracting_fee_category_id === category('in', 'Contracting fee').id && settings.design_fee_category_id === category('in', 'Design fee').id, JSON.stringify(settings))

  const kinds = Object.fromEntries((await db.query('select kind, count(*)::int as n from books_entries where organization_id = $1 group by kind', [A.orgId])).rows.map((row) => [row.kind, row.n]))
  record('each posting has its kind: 3 openings, 3 transfer legs, 1 fee taken from site money, 1 fee charged', kinds.opening === 3 && kinds.transfer === 3 && kinds.fee_from_site === 1 && kinds.fee_adjust === 1 && kinds.money_in === 5 && kinds.money_out === 11, JSON.stringify(kinds))
  const siteCosts = (await a.get(`/api/books/entries?kind=money_out&project_id=${villa.projectId}`)).json
  record('imported site costs carry the site category and the supplier, and are charged no second fee', siteCosts.length === 3 && siteCosts.every((e) => e.fee_amount === null && e.imported === true && e.category_id === category('out', 'Site cost').id && e.supplier_id !== null), JSON.stringify(siteCosts.map((e) => [e.category_id, e.supplier_id, e.fee_amount])))
  const fees = (await a.get(`/api/books/projects/${villa.projectId}/fees`)).json
  record("the fee charged in the export counts as the project's fee charged (30), at the export's rate (10%)", fees.charged === '30.00' && fees.outstanding === '30.00' && Number(fees.fee_percent) === 10, JSON.stringify([fees.charged, fees.outstanding, fees.fee_percent]))

  const partners = (await a.get('/api/books/partners')).json.partners
  const partner = (name) => partners.find((row) => row.name === name)
  record('partners: a shared line is split with the odd cent to the second, a named line goes to its partner, whatever its category', partner('Partner One').paid === '170.00' && partner('Partner One').put_in === '0.00' && partner('Partner Two').paid === '50.01' && partner('Partner Two').put_in === '60.00' && partner('Partner One').code === '3010', JSON.stringify(partners))

  const suppliers = (await db.query('select s.name, d.code, d.email, d.is_monthly_provider, d.monthly_amount::text as monthly from suppliers s join books_supplier_details d on d.supplier_id = s.id where s.organization_id = $1 order by s.name', [A.orgId])).rows
  const supplier = (name) => suppliers.find((row) => row.name === name)
  record('suppliers get their code and email; the existing one is not added twice; the service provider is monthly', suppliers.length === 4 && supplier('Example Builder').code === 'S-001' && supplier('Example Builder').email === 'builder@example.test' && supplier('Example Surveyor').code === 'S-003' && supplier('Example Cleaner').is_monthly_provider === true && supplier('Example Cleaner').monthly === '50.00' && (await count('suppliers')) === 4, JSON.stringify(suppliers))
  const salary = (await db.query("select e.employee_id, m.full_name from books_entries e join employees m on m.id = e.employee_id where e.organization_id = $1 and e.description = 'January salary'", [A.orgId])).rows
  record('the salary is linked to the employee the map file names', salary.length === 1 && salary[0].full_name === 'Example Architect Senior')
  const shop = (await db.query("select project_id, counterparty_name from books_entries where organization_id = $1 and description = 'Project management fee'", [A.orgId])).rows[0]
  record('a project mapped to "no project" loads its line without one, keeping the name it was paid by', shop.project_id === null && shop.counterparty_name === 'Example Client Three')
  const company = (await db.query('select * from books_company_details where organization_id = $1', [A.orgId])).rows[0]
  record('the company details come from the export', company?.name === 'Example Studio' && company.address === '1 Example Street\nExample City' && company.vat_number === '000000-000' && company.bank_details === 'Example Bank, account 000' && company.website === 'www.example.test', JSON.stringify(company))
  const rate = (await db.query('select nextudio_share_percent::text as rate from projects where id = $1', [villa.projectId])).rows[0].rate
  const officeRate = (await db.query('select nextudio_share_percent::text as rate from projects where id = $1', [office.projectId])).rows[0].rate
  record('the fee rate of the export is set on its project; a project without one keeps its own', rate === '10.00' && officeRate === '5.00', `${rate} ${officeRate}`)

  const org = (await db.query('select books_locked_through::text as locked, site_accounts_archived_at from organizations where id = $1', [A.orgId])).rows[0]
  const batch = (await db.query('select checked_at, jsonb_array_length(checked_totals) as n from books_import_batches where organization_id = $1', [A.orgId])).rows[0]
  record('after the load the history is locked through the lock date and Site Accounts is archived', org.locked === LOCK && org.site_accounts_archived_at !== null)
  record('the batch keeps every check it ran', batch.checked_at !== null && batch.n === applied.checks.length)
  const rent = (await a.get('/api/books/entries?kind=money_out')).json.find((e) => e.description === 'January rent')
  const reverse = await a.post(`/api/books/entries/${rent.id}/reverse`, { reason: 'Try' })
  const correct = await a.post(`/api/books/entries/${rent.id}/correct`, { amount: 1 })
  const intoHistory = await a.post('/api/books/money-out', { entry_date: '2024-05-05', money_account_id: account('1000').id, category_id: category('out', 'Rent').id, amount: 5, description: 'Into history' })
  record('imported history can be neither reversed nor corrected, and nothing can be added to it', reverse.status === 409 && correct.status === 409 && intoHistory.status === 409, `${reverse.status} ${correct.status} ${intoHistory.status}`)
  const back = await a.put('/api/books/locked-through', { locked_before: '2024-01-01' })
  record('once history is imported the start date cannot move back', back.status === 400)

  // ---- the invoices of the export: into the app's own invoices, nothing posted ----
  const invoices = (await db.query('select i.*, p.name as project_name from invoices i left join projects p on p.id = i.project_id where i.organization_id = $1 order by i.invoice_number', [A.orgId])).rows
  const invoice = (number) => invoices.find((row) => row.invoice_number === number)
  const itemsOf = async (number) => (await db.query('select name, quantity, unit_price, amount, vat from invoice_items where invoice_id = $1 order by position', [invoice(number).id])).rows
  const day = (value) => new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  record('the 5 invoices of the export are in the app, and no posting was made for them', dry.counts.invoices === 5 && applied.counts.invoices === 5 && invoices.length === 5 && (await count('books_entries')) === PAIRS && (await count('payments')) === 0, `${invoices.length}`)
  const one = invoice('EX_INV_24_001')
  const oneItems = await itemsOf('EX_INV_24_001')
  record('an invoice keeps its lines, discount, due date, terms and the name it was billed to', one.subtotal === '1600.00' && one.discount === '100.00' && one.total === '1500.00' && oneItems.length === 2 && oneItems[1].amount === '600.00' && day(one.due_date) === '2024-02-04' && one.notes === 'Pay within 30 days' && one.client_name === 'Example Client Two Ltd' && one.client_email === 'two@example.test' && one.title === 'Design fee' && one.customer_ref === '101', JSON.stringify(oneItems))
  record('what was paid is kept as paid before the app: the invoice is settled', one.paid_before === '1500.00' && one.invoice_type === 'professional_services' && one.is_retention === false)
  const two = invoice('EX_INV_24_002')
  record('VAT comes with its line', two.vat === '110.00' && two.total === '1110.00' && (await itemsOf('EX_INV_24_002'))[0].vat === true && two.paid_before === '500.00')
  const three = invoice('EX_INV_24_003')
  record('a retention is marked as one, with what was written off; a year-only date takes the date of its detail', three.is_retention === true && three.written_off === '50.00' && day(three.invoice_date) === '2024-06-01')
  const four = invoice('EX_INV_24_004')
  const fourItems = await itemsOf('EX_INV_24_004')
  record('a site-works invoice goes on its project; an invoice without lines gets one line for its total', four.invoice_type === 'client_funds' && four.project_name === 'Example Villa' && fourItems.length === 1 && fourItems[0].amount === '3000.00')
  const five = invoice('EX_INV_24_002 (2)')
  record('a number used twice is loaded with "(2)"; without any full date the first day of its year is used', five !== undefined && five.total === '200.00' && day(five.invoice_date) === '2024-01-01' && applied.notes.some((note) => note.includes('PENDING') && note.includes('shared by two invoices')) && applied.notes.some((note) => note.includes('no full date')) && applied.notes.some((note) => note.includes('one line for its total')))
  record('the invoice checks ran and agree', ['total of each invoice', 'still to collect on each invoice', 'still to collect on all invoices'].every((name) => applied.checks.some((c) => c.check === name && c.ok && c.required)))
  const collect = (await a.get('/api/books/to-collect')).json
  record('Books shows what is still to collect: 610 + 250 + 200, the retention apart, site works apart', collect.total_to_collect === '1060.00' && collect.retention_to_collect === '250.00' && collect.site_works_to_collect === '0.00' && collect.invoices.find((row) => row.invoice_number === 'EX_INV_24_002').paid === '500.00', `${collect.total_to_collect}/${collect.retention_to_collect}/${collect.site_works_to_collect}`)
  const twoApi = (await a.get(`/api/invoices/${two.id}`)).json
  const overpay = await a.post('/api/payments', { project_id: String(office.projectId), invoice_id: String(two.id), payment_date: h.today, amount: 610.01, reason: 'Too much', method: 'bank_transfer', reference: null })
  record('the invoice page says the same, and no more than what is open can be paid on it', twoApi.amount_due === 610 && twoApi.status === 'partially_paid' && twoApi.kind === 'normal' && overpay.status === 400, `due=${twoApi.amount_due} overpay=${overpay.status}`)

  // ---- twice, and the check script ----
  const again = await run(good, { apply: true })
  record('the same import cannot be loaded twice', again.applied === false && has(again, 'was already loaded') && (await count('books_entries')) >= PAIRS)
  const check = await runCheck(good, { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented', names })
  record('the check script agrees: the books equal the export', check.ok === true && check.checks.every((c) => c.ok), check.problems.concat(check.checks.filter((c) => !c.ok).map((c) => c.check)).join(' | '))
  await db.query("update books_customer_details set code = 'C-777' where organization_id = $1 and code = 'C-003'", [A.orgId])
  const checkCode = await runCheck(good, { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented', names })
  record('the check script fails when a customer no longer has the code of the export', checkCode.ok === false && checkCode.checks.some((c) => !c.ok && c.check === 'customers with their code'))
  await db.query("update books_customer_details set code = 'C-003' where organization_id = $1 and code = 'C-777'", [A.orgId])
  const checkWrong = await runCheck(wrongBalance, { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented' })
  record('the check script fails when a balance of the export differs', checkWrong.ok === false && checkWrong.checks.some((c) => !c.ok && c.check.includes('balance of 1010')))
  const tiles = siteCosts.find((e) => e.description === 'Roof tiles')
  const correctOpen = await a.post(`/api/books/entries/${tiles.id}/correct`, { description: 'Roof tiles and ridge' })
  record('an imported line dated after the lock date is an ordinary open line: it can be corrected', correctOpen.status === 200, `${correctOpen.status}`)
  await db.query("update invoices set written_off = 60 where organization_id = $1 and invoice_number = 'EX_INV_24_003'", [A.orgId])
  const checkInvoice = await runCheck(good, { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented', names })
  record('the check script fails when an imported invoice no longer says what the export says', checkInvoice.ok === false && checkInvoice.checks.some((c) => !c.ok && c.check === 'still to collect on each invoice' && c.differences.length === 1))
  await db.query("update invoices set written_off = 50 where organization_id = $1 and invoice_number = 'EX_INV_24_003'", [A.orgId])
  const checkOther = await runCheck(good, { organizationId: String(B.orgId), lockedThrough: LOCK, label: 'invented' })
  record('the check script says so when a company has no such import', checkOther.ok === false && checkOther.problems.some((p) => p.includes('no import named')))
  record('the other company was never touched', (await count('books_entries', B.orgId)) === 0 && (await count('books_accounts', B.orgId)) === 0 && (await count('suppliers', B.orgId)) === 0)

  // ---- a second company: projects added on request ----
  await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1)", [B.orgId])
  const created = await runImport(good, { organizationId: String(B.orgId), lockedThrough: LOCK, label: 'invented', apply: true, createMissingProjects: true, allowPending: true })
  const made = (await db.query('select p.name, c.name as client from projects p join clients c on c.id = p.client_id where p.organization_id = $1 order by p.name', [B.orgId])).rows
  record('with --create-missing-projects the projects and their clients are added from the export', created.applied === true && created.counts.projects_added === 3 && made.length === 3 && made.find((row) => row.name === 'Example Shop').client === 'Example Client Three' && made.find((row) => row.name === 'Example Villa').client === 'Example Client One', created.problems.join(' | ') + JSON.stringify(made))

  const shopB = (await db.query("select p.nextudio_share_percent as rate, s.project_type, s.fees_count_as from projects p left join books_project_settings s on s.project_id = p.id where p.organization_id = $1 and p.name = 'Example Shop'", [B.orgId])).rows[0]
  const villaRateB = (await db.query("select nextudio_share_percent as rate from projects where organization_id = $1 and name = 'Example Villa'", [B.orgId])).rows[0].rate
  record('a project added in the demo keeps its type (Design & build) and its rate; a rate written as text is read', shopB.project_type === 'design_build' && shopB.rate === '7.50' && shopB.fees_count_as === 'contracting' && villaRateB === '10.00', JSON.stringify([shopB, villaRateB]))
  const cardsB = (await db.query('select c.name, d.code from clients c left join books_customer_details d on d.client_id = c.id where c.organization_id = $1 order by c.name', [B.orgId])).rows
  record('with --create-missing-projects the customers are added as clients, once each, and a project is on the card that names it', created.counts.customers_added === 4 && cardsB.length === 4 && cardsB.every((row) => row.code !== null) && made.find((row) => row.name === 'Example Villa').client === 'Example Client One', JSON.stringify(cardsB))

  const madeInvoices = (await db.query('select i.invoice_number, c.name as client from invoices i join clients c on c.id = i.client_id where i.organization_id = $1', [B.orgId])).rows
  record('its invoices are loaded too, on the clients just added', created.counts.invoices === 5 && madeInvoices.length === 5 && madeInvoices.every((row) => row.client.startsWith('Example Client')))

  // ---- invoices the import refuses, in a third company ----
  const C = await h.seedCompany('Example Studio C')
  await h.seedProject(C.orgId, 'Example Client One', 'Example Villa', 0)
  const officeC = await h.seedProject(C.orgId, 'Example Client Two', 'Example Office', 0)
  await seedCustomers(C.orgId)
  await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect Senior', 'Architect', 600, $1)", [C.orgId])
  const runC = (book, options = {}) => runImport(book, { organizationId: String(C.orgId), lockedThrough: LOCK, label: 'invented', apply: true, names, allowPending: true, ...options })
  const nothingC = async () => (await count('invoices', C.orgId)) === 0 && (await count('books_entries', C.orgId)) === 0
  const spoiled = async (label, change, text) => {
    const result = await runC(await file(change))
    record(label, result.applied === false && has(result, text) && (await nothingC()), result.problems.join(' | ').slice(0, 200))
  }
  await spoiled('an invoice whose open amount is not total - paid - written off is refused', (sheets) => (rowsOf(sheets, 'Invoices')[3][11] = 600), 'open is not total - paid - written off')
  await spoiled('a list of open invoices that adds up differently is refused', (sheets) => (rowsOf(sheets, 'Open invoices')[2][11] = 611), 'the sheet "Open invoices" adds up to')
  await spoiled('an invoice of an unknown kind is refused', (sheets) => (rowsOf(sheets, 'Invoices')[2][3] = 'gift'), 'the kind must start with')
  await spoiled('an invoice for a client the app does not have stops the load, by name', (sheets) => (rowsOf(sheets, 'Invoices')[2][5] = 'Example Client Nine') && (rowsOf(sheets, 'Invoices')[2][6] = 'Example Shop'), '"Example Client Nine"')
  await spoiled('a site-works invoice without a project of the app stops the load', (sheets) => (rowsOf(sheets, 'Invoices')[5][6] = 'Example Shop'), 'a site-works invoice needs a project')
  // an invoice the app already has under that number is left as it is: a different total fails the check
  await h.seedInvoice(C.orgId, officeC.clientId, officeC.projectId, 'EX_INV_24_001', 999, '2024-01-05')
  const clash = await runC(good)
  record('an invoice already in the app is never overwritten; a different total refuses the whole load', clash.applied === false && has(clash, 'check failed: total of each invoice') && (await count('invoices', C.orgId)) === 1 && (await count('books_entries', C.orgId)) === 0, clash.problems.join(' | ').slice(0, 200))

  // ---- the project map: every name becomes its official project (a fourth company) ----
  const { parseProjectMap } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'books', 'import', 'projectMap.js'))
  const HEAD = 'name_in_files,official_name,live_app_project,action,confidence,note'
  const mapOf = (...lines) => parseProjectMap('\ufeff' + [HEAD, ...lines].join('\r\n') + '\r\n')
  const D = await h.seedCompany('Example Studio D')
  // the app spells one project in capitals and calls another by a longer name; the third is not in the app
  const villaD = await h.seedProject(D.orgId, 'Example Client One', 'EXAMPLE VILLA', 0)
  const officeD = await h.seedProject(D.orgId, 'Example Client Two', 'Example Office Tower', 0)
  await seedCustomers(D.orgId)
  await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1)", [D.orgId])
  // the export names the third project with its client, as the admin's files do
  const variant = await file((sheets) => {
    for (const row of rowsOf(sheets, 'General ledger')) for (let i = 0; i < row.length; i++) if (row[i] === 'Example Shop') row[i] = 'Example Shop (Example Client Three)'
  })
  const READY = ['Example Villa,Example Villa,EXAMPLE VILLA,rename_live,high,', 'Example Office,Example Office,Example Office Tower,rename_live,high,', '"Example Shop (Example Client Three)",Example Shop,,map,high,official name plus its client', 'Example Shop,Example Shop,,create,high,']
  const runD = (projectMap, options = {}) => runImport(variant, { organizationId: String(D.orgId), lockedThrough: LOCK, label: 'invented', apply: true, projectMap, allowPending: true, ...options })
  const namesD = async () => (await db.query('select name from projects where organization_id = $1 order by id', [D.orgId])).rows.map((row) => row.name).join(' | ')
  const nothingD = async () => (await count('books_entries', D.orgId)) === 0 && (await namesD()) === 'EXAMPLE VILLA | Example Office Tower'
  const stopped = async (label, projectMap, text, options) => {
    const result = await runD(projectMap, options)
    record(label, result.applied === false && has(result, text) && (await nothingD()), result.problems.join(' | ').slice(0, 200))
  }
  const quoted = mapOf('"Example, Shop ""A""",Example Shop,,map,high,"two\nlines"')
  record('the project map is read as a spreadsheet saves it: quotes, commas and line breaks inside a cell', quoted.problems.length === 0 && quoted.rows[0].name === 'Example, Shop "A"' && quoted.rows[0].note === 'two\nlines')
  await stopped('a line of the map that still says ASK stops the import', mapOf(...READY.slice(0, 3), 'Example Shop,Example Shop,,create,low,ASK ADMIN: which one?'), 'still says ASK')
  await stopped('a line of the map that says PENDING stops the import too', mapOf(...READY.slice(0, 3), 'Example Shop,Example Shop,,create,low,PENDING admin confirmation'), 'still says PENDING')
  const byLine = mapOf(...READY, 'Example Host,,,by_line,high,each line is on its own project')
  record('a name that is no single project (by_line) needs no official name and does not stop the import', byLine.problems.length === 0 && byLine.rows.length === 5)
  await stopped('a line of the map without an official name stops the import', mapOf(...READY.slice(0, 3), 'Example Shop,,,create,low,'), 'has no official name')
  await stopped('an official name that is not in the export\'s list stops the import', mapOf(...READY.slice(0, 3), 'Example Shop,Example Shop,,create,high,', 'Example Kiosk,Example Kiosk,,create,high,'), 'is not a name of the export')
  await stopped('a project name of the export that the map does not have stops the import', mapOf(...READY.slice(0, 2), 'Example Shop,Example Shop,,create,high,'), 'is not in the project map')
  await stopped('one official project given two projects of the app stops the import: no duplicates', mapOf(...READY, 'Example Villa (Example Client One),Example Villa,Example Office Tower,map,high,'), 'would make a duplicate')
  await stopped('a project the map says is in the app, and is not, stops the import', mapOf(READY[0], 'Example Office,Example Office,Example Office Block,rename_live,high,', ...READY.slice(2)), 'the app has no such project')
  const kept = await runD(mapOf(...READY), { apply: false })
  record('without --rename-projects the app keeps its own names, and the import says which', kept.ok === true && kept.notes.filter((note) => note.includes('--rename-projects')).length === 2 && (await nothingD()), kept.problems.join(' | '))
  const mapped = await runD(mapOf(...READY), { renameProjects: true })
  const projectsD = (await db.query('select p.id, p.name, c.name as client from projects p join clients c on c.id = p.client_id where p.organization_id = $1 order by p.id', [D.orgId])).rows
  record('with --rename-projects the app\'s projects get their official names, and the missing one is added with its own', mapped.applied === true && mapped.counts.projects_renamed === 2 && mapped.counts.projects_added === 1 && projectsD.map((row) => row.name).join(' | ') === 'Example Villa | Example Office | Example Shop' && String(projectsD[0].id) === villaD.projectId && String(projectsD[1].id) === officeD.projectId && projectsD[2].client === 'Example Client Three', mapped.problems.join(' | ') + ' ' + projectsD.map((row) => row.name).join(' | '))
  const shopLines = (await db.query("select count(*)::int as n from books_entries e join projects p on p.id = e.project_id where e.organization_id = $1 and p.name = 'Example Shop'", [D.orgId])).rows[0].n
  record('a line the export names "project (client)" is on the official project, and every project has an official name once', shopLines === 1 && new Set(projectsD.map((row) => row.name.toLowerCase())).size === 3 && !mapped.notes.some((note) => note.includes('do not have an official name')))

  // ---- only for the demo on a throw-away database: unsettled names go to one stand-in project ----
  const E = await h.seedCompany('Example Studio E')
  await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1)", [E.orgId])
  const demo = await runImport(variant, { organizationId: String(E.orgId), lockedThrough: LOCK, label: 'invented', apply: true, createMissingProjects: true, projectMap: mapOf('Example Villa,Example Villa,,create,high,', 'Example Office,Example Office,,create,high,', '"Example Shop (Example Client Three)",,,,low,PENDING: candidates: Example Shop'), unmappedProject: 'Unmapped', allowPending: true })
  const projectsE = (await db.query('select name from projects where organization_id = $1 order by name', [E.orgId])).rows.map((row) => row.name).join(' | ')
  record('the demo loads with an unfinished map: settled names get their official project, the rest go to "Unmapped", and every official project is there', demo.applied === true && projectsE === 'Example Office | Example Shop | Example Villa | Unmapped' && demo.notes.some((note) => note.includes('PENDING')), demo.problems.join(' | ') + ' ' + projectsE)

  fs.rmSync(tmp, { recursive: true, force: true })
  await h.finish("the import loads the invented export all or nothing, equals its totals, refuses what it cannot explain, cannot run twice, and locks the history.")
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
