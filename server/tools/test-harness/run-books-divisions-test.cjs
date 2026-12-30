// Books (FEAT-09), construction divisions: zero production connection (see books-harness.cjs).
//
// The site costs paid from a project's own account are sorted by construction division. A payment has the division
// somebody chose for it; while nobody did, its division is worked out every time it is shown (the service on the
// supplier's card first, then the words of the line, then "01") and never stored. Which project accounts are
// sorted, and who is left "Not assigned", is the company's own data and comes with the import (or, for books loaded
// before, with `import-books --divisions`). So does the service of a supplier the app already had, when its card
// says none: a service the card already says is never changed.
//
// Invented data only (make-books-fixture.cjs, with the optional division columns added), every figure worked out by
// hand in the comments.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-divisions-test.cjs

const fs = require('fs')
const os = require('os')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')
const { makeBooksFixture, ACCOUNTS, CODES, NAMES } = require('./make-books-fixture.cjs')

const { VILLA, OFFICE, BANK } = ACCOUNTS
const LOCK = '2024-06-30'

// The invented export, saying what a source may say about divisions:
//   - "Project accounts" has a column "by division": the Villa's account yes, the Office's no (or as `office` says)
//   - "Source facts" names who is left without a division
//   - the "General ledger" has a column "division": one line of the closed books was given 05 by hand
//   - one more site cost of the closed books is dated after the lock (120, a stone wall), so it can still be edited;
//     its fee of 12 is a line of its own that those books work out, as the fee of the typed roof tiles is
//   - with `mason`, "Suppliers 2026" has a card for the mason who was paid for that wall, with that service
function change(sheets, { office = 'no', unknownAccount = false, mason = null } = {}) {
  const ledger = sheets['General ledger']
  ledger[1].push('part', 'counted', 'label', 'line', 'fee of', 'division')
  for (const row of ledger.slice(2)) {
    const fee = /^Fee on:/.test(String(row[11]))
    const part = row[12] ? '' : fee ? 'calculated' : row[0] <= LOCK ? 'history' : 'typed'
    row.push(part, '', '', fee ? 'fee-1' : row[0] > LOCK ? 'cost-1' : '', fee ? 'cost-1' : '', row[11] === 'Blocks and sand' ? '05' : '')
  }
  const shared = [VILLA.id, 'Example Villa', 'Example Mason', 'Site cost', 'Stone wall', null, 'history', '', '', 'h-wall', '', '']
  ledger.push(['2024-07-10', CODES.held, NAMES[CODES.held], 120, null, VILLA.code, VILLA.name, ...shared])
  ledger.push(['2024-07-10', VILLA.code, VILLA.name, null, 120, CODES.held, NAMES[CODES.held], ...shared])
  const fee = [VILLA.id, 'Example Villa', '', 'Contracting fee (charged automatically)', 'Fee on: Stone wall', null, 'calculated', '', '', 'hf-wall', 'h-wall', '']
  ledger.push(['2024-07-10', CODES.held, NAMES[CODES.held], 12, null, CODES.contracting, NAMES[CODES.contracting], ...fee])
  ledger.push(['2024-07-10', CODES.contracting, NAMES[CODES.contracting], null, 12, CODES.held, NAMES[CODES.held], ...fee])
  sheets['2026 book lines'].push(['wall', VILLA.id, VILLA.name, VILLA.code, '2024-07-10', 'out', 'Site cost', 'Example Villa', 'Example Mason', 'Stone wall', -120, 'no'])
  const accounts = sheets['Project accounts']
  accounts[1].push('by division')
  accounts[2][6] -= 120
  accounts[2].push('yes')
  accounts[3].push(office)
  if (unknownAccount) accounts.push(['shop', 'Example Shop', '1190', 'Example Client Three', 0, 0, 0, null, 'Shop', 'yes'])
  sheets['Source facts'] = [['fact', 'value'], ['division unassigned', 'Example Builder']]
  if (mason) sheets['Suppliers 2026'].push(['S-004', 'Example Mason', mason, 'Example Villa', 120, 0, 'yes', 'yes', null, 4])
}

async function main() {
  const h = await startBooksHarness('books-divisions')
  const { db, record, today } = h
  const dist = (...parts) => require(path.join(h.SERVER_DIR, 'dist', ...parts))
  const rule = dist('modules', 'books', 'divisions.js')
  const { runImport } = dist('modules', 'books', 'import', 'run.js')
  const { runDivisionFacts } = dist('modules', 'books', 'import', 'divisions.js')
  const { readWorkbook } = dist('modules', 'books', 'import', 'workbook.js')
  const { run: script, readArguments } = dist('scripts', 'import-books.js')
  const text = (value) => JSON.stringify(value)

  // ================= the rule, on its own =================
  const UNASSIGNED = rule.unassignedNames(' Example Builder ,Another Builder')
  const cost = (more) => ({ type: 'Site cost', siteCost: false, who: '', description: '', service: '', ...more })
  const guess = (more) => rule.guessDivision(cost(more), UNASSIGNED)
  record('there are 21 divisions, from 01 General requirements to 33 External utilities', rule.DIVISIONS.length === 21 && rule.DIVISIONS[0].join(' ') === '01 General requirements' && rule.DIVISIONS[20].join(' ') === '33 External utilities' && !rule.isDivision('11') && rule.isDivision('09'))
  record('a division reads "Div 09 Finishes"; none reads "Not assigned"', rule.divisionLabel('09') === 'Div 09 Finishes' && rule.divisionLabel('') === 'Not assigned')
  record("the supplier's service decides first, whatever the words of the line say", guess({ service: 'Tilling  Works', description: 'Electric cable' }) === '09' && guess({ service: 'electrical works', description: 'Paint' }) === '26' && guess({ service: 'Swimming pool' }) === '13')
  record('a service the list does not have leaves it to the words: the first that is found decides', guess({ service: 'Building', description: 'Concrete and blocks' }) === '03' && guess({ description: 'Blocks and sand' }) === '04' && guess({ description: 'Roof tiles' }) === '09' && guess({ who: 'Example Plumbing Co' }) === '22' && guess({ service: 'Garden design' }) === '32')
  record('no service and no word: 01, general requirements', guess({ who: 'Example Person', description: 'Works on site' }) === '01')
  record('paid to a name that is left unassigned: no division, unless a word of the line gives one', guess({ who: 'The Example Builder Co', description: 'Works on site' }) === '' && guess({ who: 'ANOTHER BUILDER', description: '' }) === '' && guess({ who: 'Example Builder', description: 'Painting' }) === '09')
  record('a line that is not a site cost has none; a line made in Books is one by its category, whatever it is called', guess({ type: 'Rent', description: 'Concrete' }) === '' && guess({ type: 'Fee taken from site money' }) === '' && guess({ type: 'Works', siteCost: true, description: 'Concrete' }) === '03' && guess({ type: 'Paid to supplier', description: 'Pipes' }) === '22')
  const line = (more) => ({ ...cost({ description: 'Concrete' }), stored: null, history: false, moneyOut: true, ...more })
  record('the division chosen stands; "none" stands only on a line of the closed books', rule.divisionOf(line({ stored: '26' }), UNASSIGNED) === '26' && rule.divisionOf(line({ stored: '', history: true }), UNASSIGNED) === '' && rule.divisionOf(line({ stored: '' }), UNASSIGNED) === '03' && rule.divisionOf(line({ history: true }), UNASSIGNED) === '03')
  record('a line typed after the closed books is only given a division when it is money out', rule.divisionOf(line({ moneyOut: false }), UNASSIGNED) === '' && !rule.isListed(line({ moneyOut: false }), '', UNASSIGNED))
  record('without a division a line is listed only when it is a site cost, or typed under an unassigned name', rule.isListed(line({ type: 'Site cost' }), '', UNASSIGNED) && rule.isListed(line({ type: 'Example Builder', history: true }), '', UNASSIGNED) && !rule.isListed(line({ type: 'Fee taken from site money', history: true }), '', UNASSIGNED) && rule.isListed(line({ type: 'Rent' }), '26', UNASSIGNED))

  // ================= the import brings the company's two facts =================
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'books-divisions-'))
  const fileOf = (name, options) => makeBooksFixture(h.SERVER_DIR, fs.mkdtempSync(path.join(tmp, name)), (sheets) => change(sheets, options))
  const A = await h.seedCompany('Example Studio A')
  const B = await h.seedCompany('Example Studio B')
  const a = A.admin
  await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1)", [A.orgId])
  const loaded = await runImport(await readWorkbook(await fileOf('good')), { organizationId: String(A.orgId), lockedThrough: LOCK, label: 'invented', apply: true, createMissingProjects: true, allowPending: true })
  record('the export loads, and every required check passes', loaded.applied === true && loaded.checks.filter((check) => check.required).every((check) => check.ok), [...loaded.problems, ...loaded.checks.filter((check) => !check.ok).map((check) => `${check.check}: ${check.workbook} / ${check.books}`)].join(' | '))
  if (!loaded.applied) return h.finish('nothing was loaded')
  record('the import says which accounts are sorted by division, and who is left without one', loaded.notes.some((note) => note.includes('1 project account(s)') && note.includes(VILLA.name)) && loaded.notes.some((note) => note.includes('"Example Builder"') && note.includes('Not assigned')), loaded.notes.join(' | '))

  const get = async (url, status = 200) => {
    const res = await a.get(url)
    if (res.status !== status) throw new Error(`${url} failed: ${res.status} ${JSON.stringify(res.json)}`)
    return res.json
  }
  const post = async (url, body, status = 201) => {
    const res = await a.post(url, body)
    if (res.status !== status) throw new Error(`${url} failed: ${res.status} ${JSON.stringify(res.json)}`)
    return res.json
  }
  const accountOf = async (code) => (await get('/api/books/accounts')).find((account) => account.code === code)
  const villa = await accountOf(VILLA.code)
  const office = await accountOf(OFFICE.code)
  const bank = await accountOf(BANK.code)
  record('the Villa account sorts its site costs by division, the Office account and the bank do not', villa.by_division === true && office.by_division === false && bank.by_division === false, text([villa.by_division, office.by_division, bank.by_division]))
  const kept = async () => (await db.query('select entry_date::text as date, description, division from books_entries where organization_id = $1 and division is not null order by id', [A.orgId])).rows
  record('only the line the source gave a division keeps one: nothing that is worked out is stored', text(await kept()) === text([{ date: '2024-02-12', description: 'Blocks and sand', division: '05' }]), text(await kept()))

  const list = await get('/api/books/divisions')
  record('the form is given the 21 divisions with their labels', list.divisions.length === 21 && list.divisions[8].code === '09' && list.divisions[8].label === 'Div 09 Finishes', text(list.divisions.slice(0, 2)))

  // what a table shows: [label, payments, total, one amount per account] per row, then the total row
  const table = (report) => [...report.rows.map((row) => [row.label, row.payments, row.total, ...report.accounts.map((account) => row.amounts[account.id] ?? '')]), ['Total', report.totals.payments, report.totals.total, ...report.accounts.map((account) => report.totals.amounts[account.id] ?? '')]]
  const all = async () => get('/api/books/reports/divisions')
  const same = (report, rows) => text(table(report)) === text(rows)

  // The Villa's payments: 1,000 concrete (the words: 03), 250.55 blocks (05, chosen in the source: the words would
  // say 04), 120 stone wall (04), 300 roof tiles typed after the lock (09). The fee taken from site money (200) is
  // not a site cost and the fee of 30 charged on the tiles never left the account: neither is listed.
  const first = await all()
  record('the table of the imported books: 03 1,000.00, 04 120.00, 05 250.55, 09 300.00, total 1,670.55 in 4 payments', same(first, [['Div 03 Concrete', 1, '1000.00', '1000.00'], ['Div 04 Masonry', 1, '120.00', '120.00'], ['Div 05 Metals', 1, '250.55', '250.55'], ['Div 09 Finishes', 1, '300.00', '300.00'], ['Total', 4, '1670.55', '1670.55']]), text(table(first)))
  record('it is of the Villa account alone, since the first day of the books', first.accounts.length === 1 && first.accounts[0].id === villa.id && first.since === '2024-01-01', text([first.accounts, first.since]))
  const concrete = first.rows[0].lines
  record('a division opens on its payments: the date, the account, who was paid, the words and the amount', concrete.length === 1 && concrete[0].date === '2024-02-10' && concrete[0].account === VILLA.name && concrete[0].who === 'Example Builder' && concrete[0].description === 'Concrete works' && concrete[0].amount === '1000.00', text(concrete))

  // ================= books loaded before the divisions existed: only the two facts are written =================
  const asLoaded = await h.fingerprint()
  const withOffice = await readWorkbook(await fileOf('office', { office: 'yes' }))
  const dry = await runDivisionFacts(withOffice, { organizationId: String(A.orgId), apply: false })
  record('--divisions without --apply says what it would write and changes nothing', dry.applied === false && dry.changed === 1 && dry.accounts === 2 && h.changedTables(asLoaded, await h.fingerprint()).length === 0, text(dry))
  const unknown = await runDivisionFacts(await readWorkbook(await fileOf('unknown', { office: 'yes', unknownAccount: true })), { organizationId: String(A.orgId), apply: true })
  record('an account the books do not have stops it: nothing is written', unknown.applied === false && unknown.problems.some((problem) => problem.includes('1190')) && h.changedTables(asLoaded, await h.fingerprint()).length === 0, text(unknown))
  const officeFile = await fileOf('office-script', { office: 'yes' })
  const said = []
  record('the script takes --divisions only with the organization, the source and the names file', readArguments(['--org', 'x', '--export', officeFile, '--divisions']) !== null && readArguments(['--org', 'x', '--export', officeFile, '--divisions', '--apply']) !== null && readArguments(['--org', 'x', '--export', officeFile, '--divisions', '--map', 'names.json', '--apply']) !== null && readArguments(['--org', 'x', '--export', officeFile, '--divisions', '--check']) === null && readArguments(['--org', 'x', '--export', officeFile, '--divisions', '--locked-through', LOCK]) === null)
  const tried = await script(['--org', 'Example Studio A', '--export', officeFile, '--divisions'], (row) => said.push(String(row)))
  record('the script, tried: exit 0, "Nothing was changed", and nothing is', tried === 0 && said.join('\n').includes('Nothing was changed (1 change(s) to write)') && h.changedTables(asLoaded, await h.fingerprint()).length === 0, said.join(' | '))
  said.length = 0
  const written = await script(['--org', 'Example Studio A', '--export', officeFile, '--divisions', '--apply'], (row) => said.push(String(row)))
  const changed = h.changedTables(asLoaded, await h.fingerprint())
  record('the script with --apply writes the one account, and no other table changes', written === 0 && said.join('\n').includes('Written: 1 change(s)') && text(changed) === text(['books_accounts']), `${said.join(' | ')} ${text(changed)}`)
  record('the Office account now sorts its site costs by division too', (await accountOf(OFFICE.code)).by_division === true)
  const again = await runDivisionFacts(withOffice, { organizationId: String(A.orgId), apply: true })
  record('run again, it has nothing left to write', again.applied === true && again.changed === 0, text(again))

  // ================= Money out =================
  const categories = await get('/api/books/categories')
  const siteCosts = categories.find((category) => category.direction === 'out' && category.to_project_account)
  const siteMoney = categories.find((category) => category.direction === 'in' && category.to_project_account)
  const rent = categories.find((category) => category.direction === 'out' && category.name === 'Rent')
  const projectOf = async (account) => String((await db.query('select project_id from books_accounts where id = $1', [account.id])).rows[0].project_id)
  const villaProject = await projectOf(villa)
  const officeProject = await projectOf(office)
  const tiler = String((await db.query("insert into suppliers (name, trade, organization_id) values ('Example Tiler', 'Tilling works', $1) returning id", [A.orgId])).rows[0].id)
  const pay = (account, project, amount, description, more = {}, status = 201) => post('/api/books/money-out', { entry_date: today, money_account_id: account.id, category_id: siteCosts.id, amount, description, project_id: project, external_ref: null, supplier_id: null, employee_id: null, counterparty_name: null, ...more }, status)
  const ask = async (query) => (await get(`/api/books/divisions/guess?${new URLSearchParams(query)}`)).division
  const picked = { account_id: villa.id, category_id: siteCosts.id }

  record('the form asks what to show: the tiler by his service (09), whatever is written', (await ask({ ...picked, supplier_id: tiler, description: 'Electric cable' })) === '09')
  record('a name with words: the words (03); without: 01; a name left unassigned: none', (await ask({ ...picked, who: 'Example Person', description: 'Concrete for the slab' })) === '03' && (await ask({ ...picked, who: 'Example Person' })) === '01' && (await ask({ ...picked, who: 'Example Builder Co', description: 'Works on site' })) === '')
  record('an account that is not sorted by division, or a type that is not a site cost, shows none', (await ask({ account_id: bank.id, category_id: siteCosts.id, description: 'Concrete' })) === '' && (await ask({ account_id: villa.id, category_id: rent.id, description: 'Concrete' })) === '' && (await ask({ account_id: villa.id })) === '')

  // the Office account needs money before it pays
  await post('/api/books/money-in', { entry_date: today, money_account_id: office.id, category_id: siteMoney.id, amount: 1000, description: 'Site money from the client', project_id: officeProject })
  // 400 to the tiler with no division chosen: nothing is kept, it is shown under 09 by his service
  const toTiler = await pay(villa, villaProject, 400, 'Electric cable', { supplier_id: tiler })
  // 150 to a builder who is left unassigned
  const toBuilder = await pay(villa, villaProject, 150, 'Works on site', { counterparty_name: 'Example Builder Co' })
  // 80 from the Office account, division 26 chosen in the form (the words alone would say 01)
  const cables = await pay(office, officeProject, 80, 'Works on site', { counterparty_name: 'Example Person', division: '26' })
  record('a division chosen in the form is kept on the line; one that was not chosen is not', cables.division === '26' && toTiler.division === null && toBuilder.division === null, text([cables.division, toTiler.division, toBuilder.division]))
  const none = await a.post('/api/books/money-out', { entry_date: today, money_account_id: villa.id, category_id: siteCosts.id, amount: 10, description: 'x', project_id: villaProject, external_ref: null, supplier_id: null, employee_id: null, counterparty_name: 'Example Person', division: '11' })
  const letters = await a.post('/api/books/money-out', { entry_date: today, money_account_id: villa.id, category_id: siteCosts.id, amount: 10, description: 'x', project_id: villaProject, external_ref: null, supplier_id: null, employee_id: null, counterparty_name: 'Example Person', division: 'ab' })
  record('a division that does not exist is refused, and nothing is saved', none.status === 400 && /division/i.test(text(none.json)) && letters.status === 400, text([none.status, none.json, letters.status]))
  const fromBank = await post('/api/books/money-out', { entry_date: today, money_account_id: bank.id, category_id: rent.id, amount: 20, description: 'Rent', project_id: null, external_ref: null, supplier_id: null, employee_id: null, counterparty_name: 'Example Landlord', division: '09' })
  record('a payment from an account that is not sorted by division keeps none', fromBank.division === null, text(fromBank.division))

  // Both accounts now: Villa 03 1,000 | 04 120 | 05 250.55 | 09 300 + 400 | not assigned 150 = 2,220.55;
  // Office 26 80. 7 payments, 2,300.55. The 1,000 that came into the Office account is not a payment.
  const both = await all()
  const BOTH = [
    ['Div 03 Concrete', 1, '1000.00', '1000.00', ''],
    ['Div 04 Masonry', 1, '120.00', '120.00', ''],
    ['Div 05 Metals', 1, '250.55', '250.55', ''],
    ['Div 09 Finishes', 2, '700.00', '700.00', ''],
    ['Div 26 Electrical', 1, '80.00', '', '80.00'],
    ['Not assigned', 1, '150.00', '150.00', ''],
    ['Total', 7, '2300.55', '2220.55', '80.00'],
  ]
  record('all projects: one column per account, the divisions in their order, "Not assigned" last, and the totals', both.accounts.map((account) => account.name).join() === [VILLA.name, OFFICE.name].join() && same(both, BOTH), text(table(both)))
  const finishes = both.rows.find((row) => row.division === '09').lines
  record('the payments of 09, by date: the roof tiles, then the tiler', finishes.length === 2 && finishes[0].description === 'Roof tiles' && finishes[0].who === 'Example Builder' && finishes[1].entry_id === toTiler.id && finishes[1].who === 'Example Tiler' && finishes[1].amount === '400.00', text(finishes))
  const ofOffice = await get(`/api/books/reports/divisions?account_id=${office.id}`)
  record('one account: its own payments only', ofOffice.accounts.length === 1 && same(ofOffice, [['Div 26 Electrical', 1, '80.00', '80.00'], ['Total', 1, '80.00', '80.00']]), text(table(ofOffice)))
  const ofBank = await get(`/api/books/reports/divisions?account_id=${bank.id}`)
  record('an account that is not sorted by division has no table', ofBank.accounts.length === 0 && ofBank.rows.length === 0, text(ofBank))

  // ================= Edit sets or corrects the division, history included =================
  const correct = (id, body, status = 200) => post(`/api/books/entries/${id}/correct`, body, status)
  const tilerNow = await correct(toTiler.id, { division: '26' })
  const afterEdit = await all()
  record('Edit gives the tiler\'s payment division 26: 09 goes back to 300.00, 26 is 400.00 + 80.00', tilerNow.division === '26' && tilerNow.id !== toTiler.id && text(table(afterEdit)[3]) === text(['Div 09 Finishes', 1, '300.00', '300.00', '']) && text(table(afterEdit)[4]) === text(['Div 26 Electrical', 2, '480.00', '400.00', '80.00']) && afterEdit.totals.total === '2300.55', text(table(afterEdit)))
  const tilerBack = await correct(tilerNow.id, { division: '' })
  record('set back to none on a line made in Books: nothing is kept, and it is worked out again (09)', tilerBack.division === null && same(await all(), BOTH), text(tilerBack.division))

  // the stone wall of the closed books (120, after the lock): shown under 04 by its words
  const wall = (await get('/api/books/entries/page?kind=money_out&from=2024-07-10&to=2024-07-10&live_only=1&limit=10')).entries[0]
  record('a line of the closed books opens in the form with the division it is shown under', wall.source_part === 'history' && wall.division === null && (await ask({ entry_id: wall.id })) === '04', text([wall.source_part, wall.division]))
  const wallNone = await correct(wall.id, { division: '' })
  const afterNone = await all()
  record('"None" is kept on a line of the closed books: it is not worked out again, and stands under "Not assigned"', wallNone.division === '' && wallNone.source_part === 'history' && (await ask({ entry_id: wallNone.id })) === '' && !afterNone.rows.some((row) => row.division === '04') && text(table(afterNone)[4]) === text(['Not assigned', 2, '270.00', '270.00', '']) && afterNone.totals.total === '2300.55', text(table(afterNone)))
  const wallFinishes = await correct(wallNone.id, { division: '09' })
  record('and it can be given a division: 09 is then 300.00 + 400.00 + 120.00 in 3 payments', wallFinishes.division === '09' && text(table(await all())[2]) === text(['Div 09 Finishes', 3, '820.00', '820.00', '']), text(table(await all())))
  // its fee of 12 is still charged once, as a line of its own, and the corrected site cost holds none inside itself
  const feeOfWall = (await db.query("select count(*)::int as n, coalesce(sum(amount), 0)::text as total from books_entries where organization_id = $1 and kind = 'fee_adjust' and entry_date = '2024-07-10' and reversal_of_id is null and reversed_at is null", [A.orgId])).rows[0]
  record('giving a division changes nothing else: the fee of 12 is still charged once, the type is still "Site cost"', feeOfWall.n === 1 && Number(feeOfWall.total) === 12 && wallFinishes.fee_amount === null && wallFinishes.fee_charged === '12.00' && wallFinishes.source_type === 'Site cost' && wallFinishes.amount === '120.00', text([feeOfWall, wallFinishes.fee_amount, wallFinishes.fee_charged, wallFinishes.source_type]))

  // a line of a locked month stays as it is, division included: its division is the one worked out
  const lockedLine = (await get('/api/books/entries/page?kind=money_out&from=2024-02-10&to=2024-02-10&live_only=1&limit=10')).entries[0]
  const lockedTry = await a.post(`/api/books/entries/${lockedLine.id}/correct`, { division: '09' })
  record('a line of a locked month cannot be edited, so it cannot be given a division either', lockedTry.status >= 400 && lockedTry.status < 500 && (await all()).rows[0].label === 'Div 03 Concrete', text([lockedTry.status, lockedTry.json]))
  const bankTry = await a.post(`/api/books/entries/${fromBank.id}/correct`, { division: '09' })
  record('a division sent for a line of an account that is not sorted changes nothing', bankTry.status === 400 && /Nothing was changed/.test(text(bankTry.json)), text([bankTry.status, bankTry.json]))
  const badTry = await a.post(`/api/books/entries/${tilerBack.id}/correct`, { division: '11' })
  record('Edit refuses a division that does not exist', badTry.status === 400, text([badTry.status, badTry.json]))
  // an edit of something else keeps the division chosen
  const cablesMore = await correct(cables.id, { amount: 90 })
  record('changing the amount of a line keeps its division', cablesMore.division === '26' && (await get(`/api/books/reports/divisions?account_id=${office.id}`)).totals.total === '90.00', text(cablesMore.division))

  // a deleted line leaves the table
  await post(`/api/books/entries/${cablesMore.id}/reverse`, { reason: 'Typed by mistake' }, 200)
  const afterDelete = await get(`/api/books/reports/divisions?account_id=${office.id}`)
  record('a deleted payment leaves the table, with the line it replaced and its reversal', afterDelete.rows.length === 0 && afterDelete.totals.payments === 0 && afterDelete.totals.total === '0.00', text(table(afterDelete)))

  // ================= the service of a supplier the app already had =================
  // Company C had two of the books' suppliers before its books were loaded: the mason, with no service on his card,
  // and the builder, with a service of his own (Painting works). The source says the mason does plaster works and
  // the builder "Building".
  const C = await h.seedCompany('Example Studio C')
  await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1)", [C.orgId])
  const mason = String((await db.query("insert into suppliers (name, organization_id) values ('Example Mason', $1) returning id", [C.orgId])).rows[0].id)
  await db.query("insert into suppliers (name, trade, organization_id) values ('Example Builder', 'Painting works', $1)", [C.orgId])
  const masonFile = await fileOf('mason', { mason: ' Plaster  Works ' })
  const masonBook = await readWorkbook(masonFile)
  const cardsOfA = async () => (await db.query("select coalesce(string_agg(name || '=' || coalesce(trade, '-'), ', ' order by id), '') as cards from suppliers where organization_id = $1", [A.orgId])).rows[0].cards
  const cardsBefore = await cardsOfA()
  const loadedC = await runImport(masonBook, { organizationId: String(C.orgId), lockedThrough: LOCK, label: 'invented', apply: true, createMissingProjects: true, allowPending: true })
  record('the books of a company that already had two of their suppliers load, and every required check passes', loadedC.applied === true && loadedC.checks.filter((check) => check.required).every((check) => check.ok), [...loadedC.problems, ...loadedC.checks.filter((check) => !check.ok).map((check) => `${check.check}: ${check.workbook} / ${check.books}`)].join(' | '))
  if (!loadedC.applied) return h.finish('the third company was not loaded')
  const serviceOf = async (id) => (await db.query('select name, trade from suppliers where id = $1', [id])).rows[0].trade
  const builderService = async () => (await db.query("select trade from suppliers where organization_id = $1 and name = 'Example Builder'", [C.orgId])).rows[0].trade
  record("the import writes the source's service on the card that had none, and says so", (await serviceOf(mason)) === 'Plaster  Works' && loadedC.notes.some((note) => note.includes('1 supplier card(s) had no service') && note.includes('Example Mason: Plaster  Works')), text([await serviceOf(mason), loadedC.notes.filter((note) => /supplier card/.test(note))]))
  record('a service the card already says is never changed: it is listed with what the source says', (await builderService()) === 'Painting works' && loadedC.notes.some((note) => note.includes('1 supplier card(s) keep their own service') && note.includes('Example Builder: "Painting works" (the source says "Building")')), text([await builderService(), loadedC.notes.filter((note) => /supplier card/.test(note))]))
  // The same four payments as company A, sorted by the cards: the builder's concrete (1,000) and roof tiles (300)
  // by his own service, painting works (09); his blocks keep the 05 the source chose; the mason's stone wall (120)
  // by his service, plaster works (09), where its words alone say 04.
  const tableOfC = async () => table((await C.admin.get('/api/books/reports/divisions')).json)
  const BY_CARDS = [['Div 05 Metals', 1, '250.55', '250.55'], ['Div 09 Finishes', 3, '1420.00', '1420.00'], ['Total', 4, '1670.55', '1670.55']]
  record('the table follows the cards: 05 250.55, 09 1,420.00 in 3 payments', text(await tableOfC()) === text(BY_CARDS), text(await tableOfC()))

  // books that were loaded before this: the mason's card still says no service, and the wall goes by its words
  await db.query('update suppliers set trade = null where id = $1', [mason])
  record('while the card says no service the wall is sorted by its words: 04 120.00, 09 1,300.00', text(await tableOfC()) === text([['Div 04 Masonry', 1, '120.00', '120.00'], ['Div 05 Metals', 1, '250.55', '250.55'], ['Div 09 Finishes', 2, '1300.00', '1300.00'], ['Total', 4, '1670.55', '1670.55']]), text(await tableOfC()))
  const unfilled = await h.fingerprint()
  const dryCards = await runDivisionFacts(masonBook, { organizationId: String(C.orgId), apply: false })
  record('--divisions without --apply names the card it would fill, and changes nothing', dryCards.applied === false && dryCards.changed === 1 && dryCards.services === 1 && dryCards.notes.some((note) => note.includes('Example Mason: Plaster  Works')) && h.changedTables(unfilled, await h.fingerprint()).length === 0, text(dryCards))
  said.length = 0
  const filled = await script(['--org', 'Example Studio C', '--export', masonFile, '--divisions', '--apply'], (row) => said.push(String(row)))
  const touched = h.changedTables(unfilled, await h.fingerprint())
  record('with --apply the card is filled, and no other table changes: no line of the books is touched', filled === 0 && said.join('\n').includes('Written: 1 change(s). No line of the books was read or written.') && text(touched) === text(['suppliers']) && (await serviceOf(mason)) === 'Plaster  Works', `${said.join(' | ')} ${text(touched)}`)
  record('the wall is sorted by the mason\'s service again: the table is the one of the cards', text(await tableOfC()) === text(BY_CARDS), text(await tableOfC()))
  const againCards = await runDivisionFacts(masonBook, { organizationId: String(C.orgId), apply: true })
  record("run again, it has nothing left to write; the builder's own service is still listed, and kept", againCards.applied === true && againCards.changed === 0 && againCards.services === 0 && againCards.notes.some((note) => note.includes('keep their own service')) && (await builderService()) === 'Painting works', text(againCards))
  record("the cards of another company are not read or written", (await cardsOfA()) === cardsBefore, text([cardsBefore, await cardsOfA()]))
  // a supplier the app spells otherwise is found only when the names file says so
  await db.query("update suppliers set name = 'Example Mason and Sons', trade = null where id = $1", [mason])
  const unnamed = await runDivisionFacts(masonBook, { organizationId: String(C.orgId), apply: true })
  const named = await runDivisionFacts(masonBook, { organizationId: String(C.orgId), apply: true, names: { 'Example Mason': 'Example Mason and Sons' } })
  record('a supplier the app spells otherwise is filled only when the names file names it', unnamed.services === 0 && named.services === 1 && named.notes.some((note) => note.includes('Example Mason and Sons: Plaster  Works')) && (await serviceOf(mason)) === 'Plaster  Works', text([unnamed.services, named]))

  // ================= who may see it =================
  const other = await B.admin.get('/api/books/reports/divisions')
  const otherGuess = await B.admin.get(`/api/books/divisions/guess?entry_id=${wallFinishes.id}`)
  record("another company sees none of it, and cannot ask about this company's lines", other.status === 200 && other.json.accounts.length === 0 && other.json.rows.length === 0 && otherGuess.status === 404, text([other.status, otherGuess.status]))
  const employee = await h.seedEmployeeLogin(A.orgId)
  const asEmployee = await employee.client.get('/api/books/reports/divisions')
  record('an employee is refused', asEmployee.status === 403, text(asEmployee.status))

  await h.checkEveryEntryBalances()
  await h.finish('site costs are sorted by construction division: chosen in the form or worked out when shown, never stored unless chosen; the two tables add up; Edit sets or corrects a division, a line of the closed books included.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
