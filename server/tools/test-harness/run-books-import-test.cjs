// Books (FEAT-08), the import of the reconciled workbook: zero production connection (see books-harness.cjs).
//
// Uses an INVENTED workbook and demo export of the same shape as the admin's (make-books-fixture.cjs), written to
// a temporary folder. Checks that a dry run changes nothing, that the load is all or nothing and equals the
// workbook's own totals, that it refuses anything it cannot explain (a label with no rule, a transfer with one
// side, a sheet that does not add up, a total that differs), that it cannot be loaded twice, and that afterwards
// the history is locked, Site Accounts is archived, and the check script agrees.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-import-test.cjs

const fs = require('fs')
const os = require('os')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')
const { makeBooksFixture, fixtureMapping } = require('./make-books-fixture.cjs')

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
  const surveyor = String((await db.query("insert into suppliers (name, organization_id) values ('Example Surveyor', $1) returning id", [A.orgId])).rows[0].id)
  const architect = String((await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1) returning id", [A.orgId])).rows[0].id)
  const ids = { villa: villa.projectId, office: office.projectId, clientOne: villa.clientId, surveyor, architect }
  const LOCK = '2024-06-30'

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'books-import-'))
  let folder = 0
  const files = async (change) => {
    const made = await makeBooksFixture(h.SERVER_DIR, path.join(tmp, String(++folder)), change)
    return { workbook: await readWorkbook(made.workbook), exported: await readWorkbook(made.export) }
  }
  const run = (f, mapping, options = {}) => runImport(f.workbook, f.exported, mapping, { organizationId: String(A.orgId), lockedThrough: LOCK, apply: false, ...options })
  const count = async (table, orgId = A.orgId) => (await db.query(`select count(*)::int as n from ${table} where organization_id = $1`, [orgId])).rows[0].n
  const untouched = async () => (await count('books_entries')) === 0 && (await count('books_accounts')) === 0 && (await count('books_import_batches')) === 0 && (await count('books_open_items')) === 0
  const has = (result, text) => result.problems.some((problem) => problem.includes(text))

  const good = await files()
  const mapping = fixtureMapping(ids)

  // ---- a dry run ----
  const dry = await run(good, mapping)
  record('the dry run reads every sheet and plans 22 balanced entries', dry.counts.sheets === 5 && dry.counts.lines === 24 && dry.counts.entries === 22, JSON.stringify(dry.counts))
  record('the dry run passes every check and reports no problem', dry.ok === true && dry.problems.length === 0 && dry.checks.length > 15 && dry.checks.every((c) => c.ok), dry.problems.concat(dry.checks.filter((c) => !c.ok).map((c) => `${c.check}: ${c.workbook} / ${c.books}`)).join(' | '))
  record('the dry run changes nothing', dry.applied === false && (await untouched()))

  // ---- everything it must refuse, each time with nothing written even with --apply ----
  const noRule = fixtureMapping(ids)
  delete noRule.rules.Rent
  const r1 = await run(good, noRule, { apply: true })
  record('a label with no rule refuses the load', r1.ok === false && has(r1, 'no rule for company sheet label "Rent"') && (await untouched()), r1.problems.join(' | '))

  const oneSided = await files((workbook) => {
    const row = workbook['Example Wallet'].find((line) => line[1] === 'From the safe')
    row[5] = 301
    row[7] = 351
  })
  const r2 = await run(oneSided, mapping, { apply: true })
  record('a transfer written on one sheet only refuses the load', r2.ok === false && has(r2, 'has no matching line on another sheet') && (await untouched()), r2.problems.slice(0, 3).join(' | '))

  const wrongBalance = await files((workbook) => {
    workbook['Example Bank'].find((line) => line[1] === 'Bank charges')[7] = 900
  })
  const r3 = await run(wrongBalance, mapping, { apply: true })
  record('a sheet whose own balance does not follow its lines refuses the load', r3.ok === false && has(r3, 'sheet "Example Bank"') && (await untouched()), r3.problems.join(' | '))

  const wrongTotal = await files((workbook) => {
    workbook.Totals.find((line) => line[0] === 'Fees earned')[1] = 1751
  })
  const r4 = await run(wrongTotal, mapping, { apply: true })
  record("a total that differs from the workbook's own totals sheet refuses the load, and nothing is kept", r4.ok === false && r4.applied === false && has(r4, 'check failed: "Fees earned"') && (await untouched()), r4.problems.join(' | '))

  const newSheet = await files((workbook) => {
    workbook['A new sheet'] = [['Something added later']]
  })
  const r5 = await run(newSheet, mapping, { apply: true })
  record('a sheet the mapping does not know refuses the load', r5.ok === false && has(r5, 'sheet "A new sheet" is not in the mapping') && (await untouched()))

  const typed = await files((workbook, exported) => {
    exported.Entries.push(['2024-07-02', 'Typed in the demo', 40])
  })
  const r6 = await run(typed, mapping, { apply: true })
  const r6b = await run(typed, mapping, { demoRowsEnteredByHand: true })
  record('rows typed into the demo after the lock date stop the load until they are entered by hand', r6.ok === false && has(r6, 'rows typed after the lock date') && r6b.ok === true && (await untouched()))

  const r7 = await run(good, mapping, { apply: true, lockedThrough: '2024-03-01' })
  record('a line dated after the lock date refuses the load', r7.ok === false && has(r7, 'after the lock date') && (await untouched()))

  const badIds = fixtureMapping({ ...ids, villa: (await h.seedProject(B.orgId, 'Example Client Nine', 'Example Tower', 0)).projectId })
  const r8 = await run(good, badIds, { apply: true })
  record("a project of another company in the mapping refuses the load", r8.ok === false && has(r8, 'does not exist in this company') && (await untouched()), r8.problems.join(' | '))

  const wrongSupplier = await files((workbook, exported) => {
    exported['Fixed demo suppliers'].find((line) => line[0] === 'Example Builder')[2] = 1100
  })
  const r9 = await run(wrongSupplier, mapping, { apply: true })
  record("a supplier's total that differs from the export refuses the load", r9.ok === false && has(r9, 'paid to supplier "Example Builder"') && (await untouched()), r9.problems.join(' | '))

  // ---- the real load ----
  const applied = await run(good, mapping, { apply: true })
  record('the load is applied with every check passing', applied.applied === true && applied.ok === true && applied.checks.every((c) => c.ok), applied.problems.join(' | '))
  record('22 entries, 2 open invoices, 1 supplier added, 2 fee rates', (await count('books_entries')) === 22 && applied.counts.open_items === 2 && applied.counts.suppliers_added === 1 && applied.counts.fee_rates === 2, JSON.stringify(applied.counts))
  await h.checkEveryEntryBalances()

  const accounts = (await a.get('/api/books/accounts')).json
  const balance = (code) => accounts.find((account) => account.code === code)?.balance
  record('each account holds its sheet closing balance (safe 750, wallet 1630, bank 839.45)', balance('1000') === '750.00' && balance('1020') === '1630.00' && balance('1010') === '839.45', `${balance('1000')} ${balance('1020')} ${balance('1010')}`)
  record('client money held: villa 1800, office 320; the villa site cash box holds 500', balance('P-VILLA') === '1800.00' && balance('P-OFFICE') === '320.00' && balance('C-VILLA') === '500.00', `${balance('P-VILLA')} ${balance('P-OFFICE')} ${balance('C-VILLA')}`)
  record('the opening balances sit in equity (1050)', balance('3900') === '1050.00', balance('3900'))
  const tb = (await a.get('/api/books/reports/trial-balance')).json
  record('the trial balance balances', tb.balanced === true && tb.total_debit === tb.total_credit)
  const pl = (await a.get('/api/books/reports/profit-and-loss?from=2024-01-01&to=2024-12-31')).json
  record('the profit and loss of the locked year: fees 1750, costs 1030.55, result 719.45, after partners 619.45', pl.income_total === '1750.00' && pl.costs_total === '1030.55' && pl.result_before_partners === '719.45' && pl.result_after_partners === '619.45', JSON.stringify([pl.income_total, pl.costs_total, pl.result_before_partners, pl.result_after_partners]))
  const transfers = (await a.get('/api/books/entries?kind=transfer')).json
  record('the move between the safe and the wallet is one transfer, not income', transfers.length === 1 && transfers[0].amount === '300.00' && transfers[0].lines.length === 2)
  const feeEntries = (await a.get('/api/books/entries?kind=fee_from_site')).json
  record('the fee taken from site money is one entry with four lines; the fee put back is its mirror', feeEntries.length === 2 && feeEntries.every((e) => e.lines.length === 4), `${feeEntries.length}`)
  const siteCosts = (await a.get(`/api/books/entries?kind=money_out&project_id=${ids.villa}`)).json
  record('imported site costs are charged no fee (their fees are the ones the workbook lists)', siteCosts.length >= 2 && siteCosts.every((e) => e.fee_amount === null && e.imported === true))
  const collect = (await a.get('/api/books/to-collect')).json
  record('the open invoices are carried in as memo records', collect.open_items.length === 2 && collect.open_items.some((i) => i.external_ref === 'EX-INV-001' && i.project_id === ids.villa))
  const rates = (await db.query('select name, nextudio_share_percent::text as rate from projects where organization_id = $1 order by name', [A.orgId])).rows
  record('the fee rates of the export are set on the projects', rates.find((p) => p.name === 'Example Villa').rate === '12.50' && rates.find((p) => p.name === 'Example Office').rate === '0.00', JSON.stringify(rates))
  const builder = (await db.query("select count(*)::int as n from suppliers where organization_id = $1 and name = 'Example Builder'", [A.orgId])).rows[0].n
  record('a supplier marked "create" is added once; one marked "skip" is not', builder === 1 && (await db.query("select count(*)::int as n from suppliers where name = 'Example Printer'")).rows[0].n === 0)

  const org = (await db.query('select books_locked_through::text as locked, site_accounts_archived_at from organizations where id = $1', [A.orgId])).rows[0]
  const batch = (await db.query('select checked_at, jsonb_array_length(checked_totals) as n from books_import_batches where organization_id = $1', [A.orgId])).rows[0]
  record('after the load the history is locked through the lock date and Site Accounts is archived', org.locked === LOCK && org.site_accounts_archived_at !== null)
  record('the batch keeps every check it ran', batch.checked_at !== null && batch.n === applied.checks.length)
  const reverse = await a.post(`/api/books/entries/${transfers[0].id}/reverse`, { reason: 'Try' })
  const correct = await a.post(`/api/books/entries/${siteCosts[0].id}/correct`, { amount: 1 })
  const intoHistory = await a.post('/api/books/money-out', { entry_date: '2024-05-05', money_account_id: accounts.find((x) => x.code === '1000').id, category_id: (await a.get('/api/books/categories')).json.find((c) => c.name === 'Rent').id, amount: 5, description: 'Into history' })
  record('imported history can be neither reversed nor corrected, and nothing can be added to it', reverse.status === 409 && correct.status === 409 && intoHistory.status === 409, `${reverse.status} ${correct.status} ${intoHistory.status}`)
  const back = await a.put('/api/books/locked-through', { locked_before: '2024-01-01' })
  record('once history is imported the start date cannot move back', back.status === 400)

  // ---- twice, and the check script ----
  const again = await run(good, mapping, { apply: true })
  record('the same import cannot be loaded twice', again.applied === false && has(again, 'was already loaded') && (await count('books_entries')) === 22)
  const check = await runCheck(good.workbook, good.exported, mapping, { organizationId: String(A.orgId), lockedThrough: LOCK })
  record('the check script agrees: the books equal the workbook', check.ok === true && check.checks.every((c) => c.ok), check.problems.concat(check.checks.filter((c) => !c.ok).map((c) => c.check)).join(' | '))
  const checkWrong = await runCheck(wrongTotal.workbook, wrongTotal.exported, mapping, { organizationId: String(A.orgId), lockedThrough: LOCK })
  record('the check script fails when a workbook total differs', checkWrong.ok === false && checkWrong.checks.some((c) => !c.ok && c.check.includes('Fees earned')))
  const checkOther = await runCheck(good.workbook, good.exported, mapping, { organizationId: String(B.orgId), lockedThrough: LOCK })
  record('the check script says so when a company has no such import', checkOther.ok === false && checkOther.problems.some((p) => p.includes('no import named')))
  record('the other company was never touched', (await count('books_entries', B.orgId)) === 0 && (await count('books_accounts', B.orgId)) === 0)

  fs.rmSync(tmp, { recursive: true, force: true })
  await h.finish('the import loads the invented workbook all or nothing, equals its totals, refuses what it cannot explain, cannot run twice, and locks the history.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
