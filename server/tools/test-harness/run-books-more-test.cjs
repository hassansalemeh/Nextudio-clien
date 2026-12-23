// Books (FEAT-08), the admin's additions: zero production connection (see books-harness.cjs).
//
// Partners with their own accounts and statements, supplier details and monthly service providers, the printable
// report documents (trial balance, profit and loss, balance sheet, cash flow, account balances, general ledger,
// statements) as rows and as PDF, the list filters, and the dashboard. Invented data, every figure worked out by
// hand in the comments.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-more-test.cjs

const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')

async function main() {
  const h = await startBooksHarness('books-more')
  const { db, record, today } = h

  const A = await h.seedCompany('Example Studio A')
  const B = await h.seedCompany('Example Studio B')
  const a = A.admin
  const b = B.admin
  const { acc, cat } = await h.seedChart(a)
  const chartB = await h.seedChart(b)
  const p1 = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 0)
  const post = async (client, url, body) => {
    const res = await client.post(url, body)
    if (res.status !== 201) throw new Error(`${url} failed: ${res.status} ${JSON.stringify(res.json)}`)
    return res.json
  }
  const partnerA = (await post(a, '/api/books/partners', { name: 'Example Partner A', code: 'P-1' })).id
  const partnerB = (await post(a, '/api/books/partners', { name: 'Example Partner B', code: 'P-2' })).id
  const landlord = (await post(a, '/api/books/suppliers', { name: 'Example Landlord', trade: 'Rent' })).id
  const cleaner = (await post(a, '/api/books/suppliers', { name: 'Example Cleaning Co', trade: 'Cleaning' })).id
  const architect = String((await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 600, $1) returning id", [A.orgId])).rows[0].id)
  const moneyIn = (account, category, amount, description, extra = {}) => post(a, '/api/books/money-in', { entry_date: today, money_account_id: account, category_id: category, amount, description, ...extra })
  const moneyOut = (account, category, amount, description, extra = {}) => post(a, '/api/books/money-out', { entry_date: today, money_account_id: account, category_id: category, amount, description, ...extra })

  // bank: +5000 +1000 +2000 -300 -400 -600 -250 = 6450; safe: +3000 -500 = 2500; wallet: +250. All money: 9200.
  const fromA = await moneyIn(acc.bank, cat.fromPartners, 5000, 'Partner A puts money in', { partner_id: partnerA })
  await moneyIn(acc.bank, cat.fromPartners, 1000, 'Partners put money in')
  await moneyIn(acc.bank, cat.designFee, 2000, 'Design fee', { project_id: p1.projectId })
  await moneyIn(acc.safe, cat.siteMoney, 3000, 'Client money for the site', { project_id: p1.projectId })
  const drawings = await moneyOut(acc.bank, cat.drawings, 300, 'Partner B drawings', { partner_id: partnerB })
  await moneyOut(acc.bank, cat.rent, 400, 'Office rent', { supplier_id: landlord })
  await moneyOut(acc.bank, cat.salaries, 600, 'Salary', { employee_id: architect })
  await moneyOut(acc.safe, cat.siteCosts, 500, 'Tiles for the site', { project_id: p1.projectId })
  await post(a, '/api/books/transfers', { entry_date: today, from_account_id: acc.bank, to_account_id: acc.wallet, amount: 250, description: 'To the wallet' })

  // ---- partners ----
  record('money from one partner posts to the partners account of its category and is marked with that partner', fromA.lines.some((l) => l.account_code === '3000' && l.credit === '5000.00') && fromA.partner_id === partnerA && fromA.who === 'Example Partner A', JSON.stringify(fromA.lines.map((l) => [l.account_code, l.debit, l.credit])))
  record('drawings for one partner post to the partners account and are marked with that partner', drawings.lines.some((l) => l.account_code === '3000' && l.debit === '300.00') && drawings.partner_id === partnerB)
  const notPartner = await a.post('/api/books/money-out', { entry_date: today, money_account_id: acc.bank, category_id: cat.rent, amount: 10, description: 'Rent to a partner?', partner_id: partnerA })
  const notAccount = await a.post('/api/books/money-out', { entry_date: today, money_account_id: acc.bank, category_id: cat.drawings, amount: 10, description: 'Drawings', partner_id: '999999' })
  record('a partner can only be chosen with a partners category, and must be a partner', notPartner.status === 400 && notAccount.status === 400)
  const partners = (await a.get('/api/books/partners')).json
  const rowA = partners.partners.find((p) => p.code === 'P-1')
  const rowB = partners.partners.find((p) => p.code === 'P-2')
  record('no joint account: a line for both partners is split 50/50 between the two statements (5,000 + 500 and 500 - 300)', partners.partners.length === 2 && rowA.put_in === '5500.00' && rowA.balance === '5500.00' && rowB.put_in === '500.00' && rowB.paid === '300.00' && rowB.balance === '200.00' && partners.totals.balance === '5700.00', JSON.stringify(partners.partners.map((p) => [p.code, p.put_in, p.paid, p.balance])))
  const { splitCents } = require(path.join(__dirname, '..', '..', 'dist', 'modules', 'books', 'partners.service.js'))
  record('the odd cent of a shared line goes to the last partner (1.01 -> 0.50 + 0.51, either sign)', JSON.stringify(splitCents(101, 2)) === '[50,51]' && JSON.stringify(splitCents(-101, 2)) === '[-50,-51]' && JSON.stringify(splitCents(100, 3)) === '[33,33,34]')
  const renamed = await a.put(`/api/books/partners/${partnerA}`, { name: 'Example Partner A', code: 'P-1' })
  const strangerPartner = await b.put(`/api/books/partners/${partnerA}`, { name: 'Taken over', code: 'X' })
  record("a partner's name and statement code are data the admin edits; another company cannot touch them", renamed.status === 200 && strangerPartner.status === 404 && (await b.get('/api/books/partners')).json.partners.length === 0)
  const corrected = await a.post(`/api/books/entries/${drawings.id}/correct`, { amount: 350 })
  const back = await a.post(`/api/books/entries/${corrected.json.id}/correct`, { amount: 300 })
  record('a corrected partner line stays with the same partner', back.status === 200 && back.json.partner_id === partnerB && back.json.amount === '300.00', `${back.status} ${JSON.stringify(back.json?.error ?? '')}`)

  // ---- report documents ----
  const doc = async (name, query = '') => (await a.get(`/api/books/documents/${name}${query}`)).json
  const tb = await doc('trial-balance')
  record('trial balance document: both columns total the same', tb.sections[0].total[1] === 'Total (balanced)' && tb.sections[0].total[2] === tb.sections[0].total[3], JSON.stringify(tb.sections[0].total))
  const pl = await doc('profit-and-loss')
  const result = pl.sections.find((s) => s.heading === 'Result')
  record('profit and loss document: income 2,000, costs 1,000, result 1,000, after partners 700', result.rows[0][1] === '2,000.00' && result.rows[1][1] === '1,000.00' && result.rows[2][1] === '1,000.00' && result.total[1] === '700.00', JSON.stringify(result.rows))
  const bs = await doc('balance-sheet')
  const holds = bs.sections.find((s) => s.heading === "In the company's accounts")
  const others = bs.sections.find((s) => s.heading === 'Held for others')
  const own = bs.sections.find((s) => s.heading === 'Partners and results')
  record('balance sheet: holds 9,200 = held for clients 2,500 + partners 5,700 + result 1,000, and balances', holds.total[2] === '9,200.00' && others.total[2] === '2,500.00' && own.total[2] === '6,700.00' && bs.sections[3].total[0] === 'Balanced' && bs.sections[3].total[1] === '0.00', JSON.stringify([holds.total, others.total, own.total, bs.sections[3].total]))
  const cf = await doc('cash-flow')
  const cfIn = cf.sections.find((s) => s.heading === "The company's accounts: money in")
  const cfOut = cf.sections.find((s) => s.heading === "The company's accounts: money out")
  const cfEnd = cf.sections.find((s) => s.heading === "The company's accounts")
  record('cash flow: 11,000 in, 1,800 out, 9,200 at the end; the transfer is neither', cfIn.total[1] === '11,000.00' && cfOut.total[1] === '1,800.00' && cfEnd.total[1] === '9,200.00' && !cfIn.rows.concat(cfOut.rows).some((r) => r[0] === 'Transfers'), JSON.stringify([cfIn.total, cfOut.total, cfEnd.total]))
  const balances = await doc('account-balances')
  const moneySection = balances.sections.find((s) => s.heading === "The company's money accounts")
  const bankRow = moneySection.rows.find((r) => r[0] === '1010')
  record('account balances: opening, in, out and closing per account (bank 0 / 8,000 / 1,550 / 6,450)', bankRow[2] === '0.00' && bankRow[3] === '8,000.00' && bankRow[4] === '1,550.00' && bankRow[5] === '6,450.00' && moneySection.total[5] === '9,200.00', JSON.stringify(bankRow))
  const ledger = await doc('general-ledger')
  record('general ledger: one section per account that moved, each ending on its balance', ledger.sections.length === 9 && ledger.sections.find((s) => s.heading.startsWith('1000')).total[5] === '2,500.00', `${ledger.sections.length}`)
  const statement = await doc('account-statement', `?account_id=${acc.bank}`)
  record('account statement document ends on the bank balance', statement.sections[0].total[5] === '6,450.00' && statement.sections[0].rows[0][1] === 'Opening balance')
  const noAccount = await a.get('/api/books/documents/account-statement')
  const strangerAccount = await b.get(`/api/books/documents/account-statement?account_id=${acc.bank}`)
  const noSuch = await a.get('/api/books/documents/made-up')
  record('a statement needs its account; another company\'s account and an unknown report are refused', noAccount.status === 400 && strangerAccount.status === 404 && noSuch.status === 400, `${noAccount.status} ${strangerAccount.status} ${noSuch.status}`)
  const partnersDoc = await doc('partners')
  const onePartner = await doc('partners', `?partner_id=${partnerA}`)
  record('partners statement: all together, then one statement per partner; or one partner alone', partnersDoc.sections.length === 3 && partnersDoc.sections[0].total[5] === '5,700.00' && onePartner.sections.length === 1 && onePartner.sections[0].total[5] === '5,500.00' && onePartner.sections[0].rows.some((row) => row[1].endsWith('(share)') && row[3] === '500.00'), `${partnersDoc.sections.length} ${onePartner.sections.length}`)
  const supplierDoc = await doc('supplier-statement', `?supplier_id=${landlord}`)
  const employeeDoc = await doc('employee-statement', `?employee_id=${architect}`)
  record('a statement per supplier and per employee', supplierDoc.sections[0].total[4] === '400.00' && supplierDoc.subtitle.startsWith('Example Landlord') && employeeDoc.sections[0].total[4] === '600.00')
  const strangerSupplier = await b.get(`/api/books/documents/supplier-statement?supplier_id=${landlord}`)
  record("another company cannot read a supplier's statement", strangerSupplier.status === 404)
  const pdf = await a.get('/api/books/documents/balance-sheet?format=pdf')
  record('every report document also prints as a PDF', pdf.status === 200 && pdf.type.includes('application/pdf') && pdf.buffer.subarray(0, 4).toString() === '%PDF', `status=${pdf.status} ${pdf.buffer?.length} bytes`)

  // ---- list filters ----
  const list = async (query) => (await a.get(`/api/books/entries?${query}`)).json
  record('lists filter by search text, type, supplier and employee', (await list('q=rent')).length === 1 && (await list(`category_id=${cat.siteCosts}`)).length === 1 && (await list(`supplier_id=${landlord}`)).length === 1 && (await list(`employee_id=${architect}`)).length === 1)
  record('"all company accounts" lists every line that touches a company money account', (await list('scope=company')).length === 9, `${(await list('scope=company')).length}`)

  // ---- dashboard ----
  const company = (await a.get('/api/books/dashboard')).json
  const month = today.slice(0, 7)
  const thisMonth = company.months.find((m) => m.month === month)
  record('dashboard, company: opening 0 + 11,000 in - 1,800 out = 9,200 now', company.opening === '0.00' && company.money_in === '11000.00' && company.money_out === '1800.00' && company.now === '9200.00', JSON.stringify([company.opening, company.money_in, company.money_out, company.now]))
  record('dashboard: twelve months, this month carrying the movement, and the month by category', company.months.length === 12 && thisMonth.in === '11000.00' && thisMonth.out === '1800.00' && company.categories.find((c) => c.label === 'From partners').in === '6000.00' && company.categories.find((c) => c.label === 'Rent').out === '400.00')
  record('dashboard: the year at a glance is the profit and loss of the year', company.glance.income === '2000.00' && company.glance.costs === '1000.00' && company.glance.result_after_partners === '700.00')
  const projects = (await a.get('/api/books/dashboard?scope=projects')).json
  const one = (await a.get(`/api/books/dashboard?scope=project&project_id=${p1.projectId}`)).json
  const noProject = await a.get('/api/books/dashboard?scope=project')
  record('dashboard, projects: no project has its own account yet, so nothing is shown; one project needs its id', projects.money_in === '0.00' && projects.now === '0.00' && one.now === '0.00' && projects.glance === null && noProject.status === 400)
  const strangerDash = (await b.get('/api/books/dashboard')).json
  record("another company's dashboard shows none of it", strangerDash.now === '0.00' && strangerDash.money_in === '0.00')

  // ---- supplier details and monthly service providers ----
  const details = await a.put(`/api/books/suppliers/${cleaner}/details`, { code: '4011', email: 'cleaning@example.test', is_monthly_provider: true, monthly_amount: 120, category_id: cat.rent })
  const badEmail = await a.put(`/api/books/suppliers/${cleaner}/details`, { code: '4011', email: 'not an email' })
  const strangerDetails = await b.put(`/api/books/suppliers/${cleaner}/details`, { code: 'X' })
  record('a supplier gets a chart code, an email and the monthly-provider mark; a bad email and another company are refused', details.status === 200 && badEmail.status === 400 && strangerDetails.status === 404, `${details.status} ${badEmail.status} ${strangerDetails.status}`)
  const shared = (await db.query('select name, trade from suppliers where id = $1', [cleaner])).rows[0]
  record('the shared supplier record itself is not changed', shared.name === 'Example Cleaning Co' && shared.trade === 'Cleaning')
  const notProvider = await a.post('/api/books/pay-provider', { supplier_id: landlord, month, entry_date: today, money_account_id: acc.bank })
  const paid = await a.post('/api/books/pay-provider', { supplier_id: cleaner, month, entry_date: today, money_account_id: acc.bank })
  const twice = await a.post('/api/books/pay-provider', { supplier_id: cleaner, month, entry_date: today, money_account_id: acc.bank })
  const meant = await a.post('/api/books/pay-provider', { supplier_id: cleaner, month, entry_date: today, money_account_id: acc.bank, amount: 30, confirm_again: true })
  record('"pay this month" records the provider\'s monthly amount, once per month unless confirmed', notProvider.status === 400 && paid.status === 201 && paid.json.amount === '120.00' && paid.json.who === 'Example Cleaning Co' && twice.status === 409 && meant.status === 201, `${notProvider.status} ${paid.status} ${twice.status} ${meant.status}`)
  const suppliers = (await a.get('/api/books/suppliers')).json.suppliers
  const cleanerRow = suppliers.find((s) => s.id === cleaner)
  record('the suppliers list carries code, email, the provider mark and this month\'s payment', cleanerRow.code === '4011' && cleanerRow.email === 'cleaning@example.test' && cleanerRow.is_monthly_provider === true && cleanerRow.provider_paid_this_month === true && cleanerRow.paid === '150.00' && suppliers.find((s) => s.id === landlord).provider_paid_this_month === false)
  record('monthly providers are not salaries: the staff cost account is untouched by them', Number((await db.query("select coalesce(sum(l.debit),0) as d from books_entry_lines l join books_accounts a on a.id = l.account_id where a.organization_id = $1 and a.code = '5000'", [A.orgId])).rows[0].d) === 600)

  // ---- a project's own account: client money in, a site cost, and the dashboard of the project ----
  const companyBefore = (await a.get('/api/books/dashboard')).json
  const villa = (await post(a, '/api/books/accounts', { code: '1110', name: 'Example Villa account', kind: 'money', money_type: 'cash', project_id: p1.projectId })).id
  await moneyIn(villa, cat.siteMoney, 800, 'Client money into the project account')
  await moneyOut(villa, cat.siteCosts, 300, 'Sand')
  const projectsAfter = (await a.get('/api/books/dashboard?scope=projects')).json
  const oneAfter = (await a.get(`/api/books/dashboard?scope=project&project_id=${p1.projectId}`)).json
  const companyAfter = (await a.get('/api/books/dashboard')).json
  record("dashboard, a project's own account: 800 in, 300 out, 500 left; the company's own money is unchanged", projectsAfter.money_in === '800.00' && projectsAfter.money_out === '300.00' && projectsAfter.now === '500.00' && oneAfter.now === '500.00' && companyAfter.now === companyBefore.now && companyAfter.money_in === companyBefore.money_in, JSON.stringify([projectsAfter.money_in, projectsAfter.money_out, projectsAfter.now, companyAfter.now]))

  await h.checkEveryEntryBalances()
  record('the other company has no entries', Number((await db.query('select count(*)::int as n from books_entries where organization_id = $1', [B.orgId])).rows[0].n) === 0 && !!chartB)
  await h.finish('partners have their own accounts and statements, every report prints from the same rows, lists filter, the dashboard adds up, and monthly providers stay out of salaries.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
