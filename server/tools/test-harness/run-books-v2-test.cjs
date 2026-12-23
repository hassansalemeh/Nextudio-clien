// Books (FEAT-08), the rules added in version 2 of the admin's notes: zero production connection (see
// books-harness.cjs).
//
// Client money is never added to the company's money (overview, dashboard, account balances, cash flow, balance
// sheet), the project accounts have their own "how we get to today's money" figures, customers are the app's
// clients with their own code (apart from suppliers), and a project has a type. Invented data, every figure worked
// out by hand in the comments.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-v2-test.cjs

const { startBooksHarness } = require('./books-harness.cjs')

async function main() {
  const h = await startBooksHarness('books-v2')
  const { record, today } = h

  const A = await h.seedCompany('Example Studio A')
  const B = await h.seedCompany('Example Studio B')
  const a = A.admin
  const b = B.admin
  const { acc, cat } = await h.seedChart(a)
  await h.seedChart(b)
  const villa = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 0)
  const strangerProject = await h.seedProject(B.orgId, 'Example Client Nine', 'Example Tower', 0)
  const post = async (url, body) => {
    const res = await a.post(url, body)
    if (res.status !== 201) throw new Error(`${url} failed: ${res.status} ${JSON.stringify(res.json)}`)
    return res.json
  }
  // the project's own account: the client's site money is kept apart from the company's accounts
  const site = (await post('/api/books/accounts', { code: '1100', name: 'Example Villa site account', kind: 'money', money_type: 'cash', project_id: villa.projectId })).id
  const line = (url, account, category, amount, description) => post(url, { entry_date: today, money_account_id: account, category_id: category, amount, description, project_id: villa.projectId })

  // company (bank): +2000 design fee, +300 moved from the site account, -100 put back      = 2200
  // site account:   +5000 from the client, -1200 site costs, -300 moved, +100 put back     = 3600
  await line('/api/books/money-in', acc.bank, cat.designFee, 2000, 'Design fee')
  await line('/api/books/money-in', site, cat.siteMoney, 5000, 'Site money from the client')
  await line('/api/books/money-out', site, cat.siteCosts, 1200, 'Site costs')
  await post('/api/books/transfers', { entry_date: today, from_account_id: site, to_account_id: acc.bank, amount: 300, description: 'Moved to the company' })
  await post('/api/books/transfers', { entry_date: today, from_account_id: acc.bank, to_account_id: site, amount: 100, description: 'Put back' })

  // ---- overview ----
  const ov = (await a.get('/api/books/overview')).json
  record("overview: the company's accounts (2200) and the project accounts (3600) have two totals, and no figure adds them", ov.company_accounts_total === '2200.00' && ov.project_accounts_total === '3600.00' && ov.money_total === undefined && !Object.values(ov).includes('5800.00'), JSON.stringify([ov.company_accounts_total, ov.project_accounts_total]))
  record('overview: each money account says whether it is a project account', ov.money_accounts.find((m) => m.id === site).project_id === villa.projectId && ov.money_accounts.find((m) => m.id === acc.bank).project_id === null)

  // ---- dashboard ----
  const company = (await a.get('/api/books/dashboard')).json
  const projects = (await a.get('/api/books/dashboard?scope=projects')).json
  const one = (await a.get(`/api/books/dashboard?scope=project&project_id=${villa.projectId}`)).json
  record("dashboard, company: 2200 now, without the client money; it has no client-money table", company.now === '2200.00' && company.client_money === null && company.accounts.every((row) => row.account_id !== site), JSON.stringify([company.now, company.client_money]))
  record("dashboard, company: cash moved in from a project's account is money in (2,000 + 300); putting 100 back is not money out", company.money_in === '2300.00' && company.money_out === '0.00' && company.categories.find((c) => c.label === 'Moved from project accounts')?.in === '300.00', JSON.stringify([company.money_in, company.money_out, company.categories]))
  const cm = projects.client_money
  record('dashboard, projects: opening 0 + received 5000 - paid out 1200 - moved to the company 300 + put back 100 = 3600 today', cm.opening === '0.00' && cm.received === '5000.00' && cm.paid_out === '1200.00' && cm.moved_to_company === '300.00' && cm.put_back === '100.00' && cm.today === '3600.00' && projects.now === '3600.00', JSON.stringify(cm))
  const sum = (m) => Number(m.opening) + Number(m.received) - Number(m.paid_out) - Number(m.moved_to_company) + Number(m.put_back)
  record('dashboard, one project: the same table, and it adds up to today', one.client_money.today === '3600.00' && Math.abs(sum(one.client_money) - 3600) < 0.001 && one.glance === null)

  // ---- report documents ----
  const doc = async (name, query = '') => (await a.get(`/api/books/documents/${name}${query}`)).json
  const balances = await doc('account-balances')
  const own = balances.sections.find((s) => s.heading === "The company's money accounts")
  const client = balances.sections.find((s) => s.heading === 'Project accounts (client money)')
  record('account balances: two sections with two totals (2,200 and 3,600), no section holds both', own.total[5] === '2,200.00' && client.total[5] === '3,600.00' && client.rows.length === 1 && own.rows.every((row) => row[0] !== '1100') && !balances.sections.some((s) => s.total && s.total.includes('5,800.00')), JSON.stringify([own.total, client.total]))
  const cf = await doc('cash-flow')
  const cfOwn = cf.sections.find((s) => s.heading === "The company's accounts")
  const cfClient = cf.sections.find((s) => s.heading === 'Project accounts (client money)')
  record('cash flow: the company ends on 2,200 and the project accounts on 3,600, each with its own money in and out', cfOwn.total[1] === '2,200.00' && cfClient.total[1] === '3,600.00' && cf.sections.find((s) => s.heading === 'Project accounts (client money): money in').total[1] === '5,100.00' && cf.sections.find((s) => s.heading === "The company's accounts: money in").total[1] === '2,300.00', JSON.stringify(cf.sections.map((s) => [s.heading, s.total])))
  const bs = await doc('balance-sheet')
  const bsOwn = bs.sections.find((s) => s.heading === "In the company's accounts")
  const bsClient = bs.sections.find((s) => s.heading === 'In project accounts (client money)')
  const last = bs.sections[bs.sections.length - 1]
  record('balance sheet: the two kinds of money are two sections (2,200 and 3,600), and it still balances', bsOwn.total[2] === '2,200.00' && bsClient.total[2] === '3,600.00' && last.total[0] === 'Balanced' && last.rows.length === 4 && !JSON.stringify(bs).includes('5,800.00'), JSON.stringify([bsOwn.total, bsClient.total, last]))

  // ---- customers ----
  await a.post('/api/books/suppliers', { name: 'Example Client One', trade: 'Also supplies stone' })
  await h.seedInvoice(A.orgId, villa.clientId, villa.projectId, 'EX_INV_1', 900)
  const list = (await a.get('/api/books/customers')).json
  record('customers: the clients of the app, with what was invoiced and is still to pay; no code yet', list.length === 1 && list[0].name === 'Example Client One' && list[0].code === null && list[0].invoiced === '900.00' && list[0].to_pay === '900.00' && list[0].projects === 'Example Villa', JSON.stringify(list))
  record('a customer who is also a supplier is pointed at, and stays a separate card', list[0].also_supplier_id !== null && (await h.db.query('select count(*)::int as n from clients where organization_id = $1', [A.orgId])).rows[0].n === 1 && (await h.db.query('select count(*)::int as n from suppliers where organization_id = $1', [A.orgId])).rows[0].n === 1)
  const saved = await a.put(`/api/books/customers/${villa.clientId}/details`, { code: ' C-100 ' })
  const after = (await a.get('/api/books/customers')).json
  record('a customer gets its code, and the supplier of the same name keeps none', saved.status === 200 && after[0].code === 'C-100' && (await h.db.query('select count(*)::int as n from books_supplier_details where organization_id = $1 and code is not null', [A.orgId])).rows[0].n === 0)
  const tooLong = await a.put(`/api/books/customers/${villa.clientId}/details`, { code: 'x'.repeat(41) })
  const noBody = await a.put(`/api/books/customers/${villa.clientId}/details`, {})
  const stranger = await a.put(`/api/books/customers/${strangerProject.clientId}/details`, { code: 'C-1' })
  record('a code that is too long, a body without a code and a customer of another company are refused', tooLong.status === 400 && noBody.status === 400 && stranger.status === 404, `${tooLong.status} ${noBody.status} ${stranger.status}`)
  const bList = (await b.get('/api/books/customers')).json
  record("another company sees only its own customers, without this company's code", bList.length === 1 && bList[0].name === 'Example Client Nine' && bList[0].code === null)
  const employee = await h.seedEmployeeLogin(A.orgId)
  const forbidden = [await employee.client.get('/api/books/customers'), await employee.client.put(`/api/books/customers/${villa.clientId}/details`, { code: 'C-2' }), await employee.client.get('/api/books/project-settings')]
  record('an employee cannot read or change customers or project types', forbidden.every((res) => res.status === 403), forbidden.map((res) => res.status).join(' '))

  // ---- project types ----
  const typed = await a.put(`/api/books/projects/${villa.projectId}/fee-settings`, { fee_percent: 0, fees_count_as: 'contracting', project_type: 'design_build' })
  record('a project gets a type: Design & build', typed.status === 200 && typed.json.project_type === 'design_build')
  const kept = await a.put(`/api/books/projects/${villa.projectId}/fee-settings`, { fee_percent: 5, fees_count_as: 'contracting' })
  record('saving the fee rate without a type keeps the type', kept.status === 200 && kept.json.project_type === 'design_build' && kept.json.fee_percent === '5.00')
  const odd = await a.put(`/api/books/projects/${villa.projectId}/fee-settings`, { fee_percent: 5, fees_count_as: 'contracting', project_type: 'gardening' })
  record('a type that is not one of the four is refused', odd.status === 400)
  const made = await a.post('/api/books/projects', { client_id: villa.clientId, name: 'Example Annex', project_type: 'project_management' })
  const settings = (await a.get('/api/books/project-settings')).json
  record('the new project form saves the type; the list gives the type of each project', made.status === 201 && settings.length === 2 && settings.find((row) => row.project_id === villa.projectId).project_type === 'design_build' && settings.find((row) => row.project_id === made.json.project.id).project_type === 'project_management', JSON.stringify(settings))
  for (const type of ['design', 'contracting', 'design_build', 'project_management']) {
    const res = await a.put(`/api/books/projects/${villa.projectId}/fee-settings`, { fee_percent: 5, fees_count_as: 'contracting', project_type: type })
    if (res.status !== 200 || res.json.project_type !== type) record(`the type ${type} is accepted`, false, `${res.status}`)
  }
  record('the four types are Design, Contracting, Design & build and Project management', (await a.get(`/api/books/projects/${villa.projectId}/fees`)).json.project_type === 'project_management')
  record("another company sees none of these types", (await b.get('/api/books/project-settings')).json.length === 0)

  await h.checkEveryEntryBalances()
  await h.finish("client money is never added to the company's money, customers have their own cards and codes, and projects have a type.")
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
