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

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'books-import-'))
  let folder = 0
  const file = async (change) => readWorkbook(await makeBooksFixture(h.SERVER_DIR, path.join(tmp, String(++folder)), change))
  const run = (book, options = {}) => runImport(book, { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented', apply: false, names, ...options })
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

  // ---- the real load ----
  const applied = await run(good, { apply: true })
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

  // ---- twice, and the check script ----
  const again = await run(good, { apply: true })
  record('the same import cannot be loaded twice', again.applied === false && has(again, 'was already loaded') && (await count('books_entries')) >= PAIRS)
  const check = await runCheck(good, { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented', names })
  record('the check script agrees: the books equal the export', check.ok === true && check.checks.every((c) => c.ok), check.problems.concat(check.checks.filter((c) => !c.ok).map((c) => c.check)).join(' | '))
  const checkWrong = await runCheck(wrongBalance, { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented' })
  record('the check script fails when a balance of the export differs', checkWrong.ok === false && checkWrong.checks.some((c) => !c.ok && c.check.includes('balance of 1010')))
  const tiles = siteCosts.find((e) => e.description === 'Roof tiles')
  const correctOpen = await a.post(`/api/books/entries/${tiles.id}/correct`, { description: 'Roof tiles and ridge' })
  record('an imported line dated after the lock date is an ordinary open line: it can be corrected', correctOpen.status === 200, `${correctOpen.status}`)
  const checkOther = await runCheck(good, { organizationId: String(B.orgId), lockedThrough: LOCK, label: 'invented' })
  record('the check script says so when a company has no such import', checkOther.ok === false && checkOther.problems.some((p) => p.includes('no import named')))
  record('the other company was never touched', (await count('books_entries', B.orgId)) === 0 && (await count('books_accounts', B.orgId)) === 0 && (await count('suppliers', B.orgId)) === 0)

  // ---- a second company: projects added on request ----
  await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1)", [B.orgId])
  const created = await runImport(good, { organizationId: String(B.orgId), lockedThrough: LOCK, label: 'invented', apply: true, createMissingProjects: true })
  const made = (await db.query('select p.name, c.name as client from projects p join clients c on c.id = p.client_id where p.organization_id = $1 order by p.name', [B.orgId])).rows
  record('with --create-missing-projects the projects and their clients are added from the export', created.applied === true && created.counts.projects_added === 3 && made.length === 3 && made.find((row) => row.name === 'Example Shop').client === 'Example Client Three' && made.find((row) => row.name === 'Example Villa').client === 'Example Client One', created.problems.join(' | ') + JSON.stringify(made))

  fs.rmSync(tmp, { recursive: true, force: true })
  await h.finish("the import loads the invented export all or nothing, equals its totals, refuses what it cannot explain, cannot run twice, and locks the history.")
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
