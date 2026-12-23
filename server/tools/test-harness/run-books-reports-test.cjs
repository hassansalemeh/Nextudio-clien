// Books (FEAT-08), reports: zero production connection (see books-harness.cjs).
//
// Records a small invented set of entries over two months, with every expected figure worked out by hand in the
// comments, and checks the account statement (running balance), the profit and loss (fees, costs, result before
// and after partners), the trial balance (must balance), the per-project report, the overview, invoices to
// collect, suppliers with totals paid, and employees with "Pay salary". A reversed entry must vanish from every
// report, a transfer must never count as income, and client site money must stay out of the profit and loss.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-reports-test.cjs

const { startBooksHarness } = require('./books-harness.cjs')

async function main() {
  const h = await startBooksHarness('books-reports')
  const { db, record, today, pastMonth } = h

  const A = await h.seedCompany('Example Studio A')
  const B = await h.seedCompany('Example Studio B')
  const a = A.admin
  const { acc, cat } = await h.seedChart(a)
  await h.seedChart(B.admin)
  const p1 = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
  const p2 = await h.seedProject(A.orgId, 'Example Client Two', 'Example Office', 0)
  const supplier = (await a.post('/api/books/suppliers', { name: 'Example Surveyor', trade: 'Surveying' })).json.id
  const employee = String((await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 1200, $1) returning id", [A.orgId])).rows[0].id)

  const LM = pastMonth(1).month // last month
  const PM = pastMonth(2).month // the month before
  const lmEnd = new Date(Date.UTC(Number(LM.slice(0, 4)), Number(LM.slice(5)), 0)).toISOString().slice(0, 10)
  const post = async (url, body) => {
    const res = await a.post(url, body)
    if (res.status !== 201) throw new Error(`${url} failed: ${res.status} ${JSON.stringify(res.json)}`)
    return res.json
  }
  const moneyIn = (date, account, category, amount, description, extra = {}) => post('/api/books/money-in', { entry_date: date, money_account_id: account, category_id: category, amount, description, ...extra })
  const moneyOut = (date, account, category, amount, description, extra = {}) => post('/api/books/money-out', { entry_date: date, money_account_id: account, category_id: category, amount, description, ...extra })

  // ---- the month before last ----
  await moneyIn(`${PM}-05`, acc.bank, cat.fromPartners, 5000, 'Partners put money in') //            bank  +5000
  await moneyOut(`${PM}-10`, acc.bank, cat.rent, 600, 'Rent') //                                      bank   -600
  // ---- last month ----
  await post('/api/books/transfers', { entry_date: `${LM}-02`, from_account_id: acc.bank, to_account_id: acc.safe, amount: 500, description: 'Cash for the safe' }) // bank -500, safe +500
  await moneyIn(`${LM}-03`, acc.bank, cat.designFee, 2000, 'Design fee', { project_id: p1.projectId }) // bank  +2000
  const siteMoney = await moneyIn(`${LM}-04`, acc.bank, cat.siteMoney, 10000, 'Client money for the site', { project_id: p1.projectId }) // bank +10000, held +10000
  await post('/api/books/fees-from-site', { entry_date: `${LM}-04`, project_id: p1.projectId, category_id: cat.contractingFee, amount: 1000, fee_percent: 10, parent_entry_id: siteMoney.id, description: 'Fee from site money' }) // held -1000, fees +1000
  await moneyOut(`${LM}-06`, acc.bank, cat.siteCosts, 3000, 'Tiles for the site', { project_id: p1.projectId }) //  bank -3000, held -3000
  await moneyOut(`${LM}-10`, acc.bank, cat.rent, 600, 'Rent') //                                      bank   -600
  await moneyOut(`${LM}-12`, acc.bank, cat.subConsultants, 400, 'Survey', { project_id: p1.projectId, supplier_id: supplier }) // bank -400
  await moneyOut(`${LM}-13`, acc.safe, cat.clientCosts, 150, 'Permit paid for the client', { project_id: p2.projectId }) // safe -150
  const mistake = await moneyOut(`${LM}-15`, acc.bank, cat.bankCharges, 12.35, 'Entered by mistake')
  await a.post(`/api/books/entries/${mistake.id}/reverse`, { reason: 'Never happened' }) //            nothing
  await moneyIn(`${LM}-20`, acc.safe, cat.paidBack, 150, 'Client paid the permit back', { project_id: p2.projectId }) // safe +150
  const salary = await a.post('/api/books/pay-salary', { employee_id: employee, month: LM, entry_date: `${LM}-25`, money_account_id: acc.bank }) // bank -1200
  await moneyOut(`${LM}-28`, acc.bank, cat.drawings, 700, 'Partner drawing') //                        bank   -700
  // bank: 5000-600-500+2000+10000-3000-600-400-1200-700 = 10000.  safe: 500-150+150 = 500.  held for p1: 6000.

  // ---- pay salary ----
  record('"Pay salary" records the monthly salary with no amount typed', salary.status === 201 && salary.json.amount === '1200.00' && salary.json.employee_id === employee && salary.json.lines.some((l) => l.account_id === acc.salaries && l.debit === '1200.00'), `status=${salary.status} ${JSON.stringify(salary.json?.error ?? '')}`)
  const salaryTwice = await a.post('/api/books/pay-salary', { employee_id: employee, month: LM, entry_date: `${LM}-26`, money_account_id: acc.bank })
  record('the same salary is not paid twice by accident', salaryTwice.status === 409, `status=${salaryTwice.status}`)
  const salaryPart = await a.post('/api/books/pay-salary', { employee_id: employee, month: LM, entry_date: `${LM}-26`, money_account_id: acc.bank, amount: 100, confirm_again: true })
  record('a second payment for the month goes through once confirmed', salaryPart.status === 201 && salaryPart.json.amount === '100.00', `status=${salaryPart.status}`)
  await a.post(`/api/books/entries/${salaryPart.json.id}/reverse`, { reason: 'Test of the confirmation only' })
  const employees = await a.get(`/api/books/employees?month=${LM}`)
  const row = employees.json.employees.find((e) => e.id === employee)
  record('employees show the monthly salary and what was paid in the month', row.monthly_salary === '1200.00' && row.paid_in_month === '1200.00' && row.salary_paid_for_month === true && row.last_paid === `${LM}-25`, JSON.stringify(row))
  const otherMonth = (await a.get(`/api/books/employees?month=${PM}`)).json.employees.find((e) => e.id === employee)
  record('a month with no salary shows as not paid', otherMonth.paid_in_month === '0.00' && otherMonth.salary_paid_for_month === false)

  // ---- profit and loss ----
  const pl = (await a.get(`/api/books/reports/profit-and-loss?from=${LM}-01&to=${lmEnd}`)).json
  const group = (report, section, key) => report[section].find((g) => g.key === key)
  record('fees: the design fee, the fee taken from site money and the fee charged on the site cost (10% of 3000), 3300', group(pl, 'income', 'fees').total === '3300.00', group(pl, 'income', 'fees').total)
  record('costs paid back by a client are shown apart from fees', group(pl, 'income', 'paid_back').total === '150.00' && pl.income_total === '3450.00', pl.income_total)
  record(
    'costs by heading: staff 1200, office 600, sub-consultants 400, client costs 150',
    group(pl, 'costs', 'staff').total === '1200.00' && group(pl, 'costs', 'office').total === '600.00' && group(pl, 'costs', 'sub_consultants').total === '400.00' && group(pl, 'costs', 'client_costs').total === '150.00' && pl.costs_total === '2350.00',
    pl.costs_total
  )
  record('a reversed entry is in no heading', group(pl, 'costs', 'bank').total === '0.00' && group(pl, 'costs', 'bank').accounts.length === 0)
  record('the result before partners is 1100 and after partners 400', pl.result_before_partners === '1100.00' && pl.partners.paid === '700.00' && pl.result_after_partners === '400.00', `${pl.result_before_partners} / ${pl.result_after_partners}`)
  const incomeAccounts = pl.income.flatMap((g) => g.accounts.map((x) => x.account_id))
  record('client site money, transfers and partners money are never income', pl.partners.received === '0.00' && incomeAccounts.every((id) => [acc.designIncome, acc.contractingIncome, acc.paidBack].includes(id)))
  const both = (await a.get(`/api/books/reports/profit-and-loss?from=${PM}-01&to=${lmEnd}`)).json
  record(
    'over both months: income 3450, costs 2950, result 500, partners put in 5000 (shown, not counted) and took 700',
    both.income_total === '3450.00' && both.costs_total === '2950.00' && both.result_before_partners === '500.00' && both.partners.received === '5000.00' && both.result_after_partners === '-200.00',
    JSON.stringify([both.income_total, both.costs_total, both.result_before_partners, both.partners, both.result_after_partners])
  )

  // ---- trial balance ----
  const tb = (await a.get('/api/books/reports/trial-balance')).json
  record('the trial balance balances', tb.balanced === true && tb.total_debit === tb.total_credit && tb.total_debit === '13450.00', `${tb.total_debit} / ${tb.total_credit}`)
  const tbRow = (id) => tb.accounts.find((x) => x.account_id === id)
  record('each account sits on its own side', tbRow(acc.bank).debit === '10000.00' && tbRow(acc.safe).debit === '500.00' && tbRow(acc.partners).credit === '4300.00' && tbRow(acc.rent).debit === '1200.00')
  const tbBefore = (await a.get(`/api/books/reports/trial-balance?as_of=${PM}-28`)).json
  record('the trial balance as of an earlier date balances too', tbBefore.balanced === true && tbBefore.total_debit === '5000.00', tbBefore.total_debit)

  // ---- account statement ----
  const bank = (await a.get(`/api/books/reports/account-statement?account_id=${acc.bank}&from=${LM}-01&to=${lmEnd}`)).json
  record('the bank statement opens with what came before the period', bank.opening_balance === '4400.00', bank.opening_balance)
  record('and closes on the account balance', bank.closing_balance === '10000.00' && bank.lines[bank.lines.length - 1].balance === '10000.00', bank.closing_balance)
  record('money in and out add up, the two reversed pairs (12.35 and 100) included both ways', bank.total_in === '12112.35' && bank.total_out === '6512.35' && bank.lines.length === 12, `${bank.total_in} ${bank.total_out} ${bank.lines.length}`)
  let running = 440000
  const runningOk = bank.lines.every((l) => {
    running += Math.round(Number(l.money_in) * 100) - Math.round(Number(l.money_out) * 100)
    return Math.round(Number(l.balance) * 100) === running
  })
  record('every line carries the running balance', runningOk)
  record('lines are in date order', bank.lines.every((l, i) => i === 0 || bank.lines[i - 1].entry_date <= l.entry_date))
  const accounts = (await a.get('/api/books/accounts')).json
  const projectAccount = accounts.find((x) => x.kind === 'project')
  const held = (await a.get(`/api/books/reports/account-statement?account_id=${projectAccount.id}`)).json
  record('the client money account reads as money held: in 10000, out 4300 (site cost, fee taken, fee charged), held 5700', held.total_in === '10000.00' && held.total_out === '4300.00' && held.closing_balance === '5700.00', `${held.total_in} ${held.total_out} ${held.closing_balance}`)

  // ---- per project ----
  const projects = (await a.get(`/api/books/reports/projects?from=${LM}-01&to=${lmEnd}`)).json
  const r1 = projects.projects.find((p) => p.project_id === p1.projectId)
  const r2 = projects.projects.find((p) => p.project_id === p2.projectId)
  record('project one earned its fees less its sub-consultant: 2900', r1.fees === '3300.00' && r1.sub_consultants === '400.00' && r1.earnings === '2900.00', JSON.stringify(r1))
  record('its site money is apart: received 10000, costs 3000, fee charged 300, fee taken 1000, held 5700', r1.site_money_received === '10000.00' && r1.site_costs_paid === '3000.00' && r1.fees_charged === '300.00' && r1.fees_taken_from_site === '1000.00' && r1.site_money_held === '5700.00', JSON.stringify(r1))
  record('project two: a cost paid for the client and paid back nets to nothing', r2.client_costs === '150.00' && r2.paid_back === '150.00' && r2.earnings === '0.00' && r2.site_money_held === '0.00')
  record('project totals add up', projects.totals.fees === '3300.00' && projects.totals.earnings === '2900.00' && projects.totals.site_money_held === '5700.00')

  // ---- overview ----
  const ov = (await a.get('/api/books/overview')).json
  record("the overview separates the company's money from client money held", ov.money_total === undefined && ov.company_accounts_total === '10500.00' && ov.project_accounts_total === '0.00' && ov.client_money_held === '5700.00' && ov.company_money === '4800.00', `${ov.company_accounts_total} ${ov.client_money_held} ${ov.company_money}`)
  record('it lists each money account with its balance', ov.money_accounts.find((m) => m.id === acc.bank).balance === '10000.00' && ov.money_accounts.find((m) => m.id === acc.safe).balance === '500.00')

  // ---- suppliers ----
  const suppliers = (await a.get('/api/books/suppliers')).json
  const s = suppliers.suppliers.find((x) => x.id === supplier)
  record('suppliers show the total paid, how many payments and the last date', s.paid === '400.00' && s.payments === 1 && s.last_paid === `${LM}-12` && suppliers.total_paid === '400.00', JSON.stringify(s))
  record('the totals follow the dates asked for', (await a.get(`/api/books/suppliers?from=${PM}-01&to=${PM}-28`)).json.suppliers.find((x) => x.id === supplier).paid === '0.00')
  const dupSupplier = await a.post('/api/books/suppliers', { name: 'example surveyor' })
  record('a second supplier with the same name is refused', dupSupplier.status === 400, `status=${dupSupplier.status}`)

  // ---- invoices to collect ----
  const invoiceId = await h.seedInvoice(A.orgId, p1.clientId, p1.projectId, 'EX-INV-001', 5000)
  const openItem = await a.post('/api/books/open-items', { description: 'Carried-in invoice', external_ref: 'EX-OLD-7', amount_open: 900, as_of: `${PM}-01`, client_id: p1.clientId, project_id: p1.projectId })
  record('an open invoice from before Books is added as a reminder', openItem.status === 201 && openItem.json.total_to_collect === '5900.00', `status=${openItem.status} ${openItem.json?.total_to_collect}`)
  const openId = openItem.json.open_items[0].id
  record('adding it posted nothing', (await a.get('/api/books/reports/trial-balance')).json.total_debit === '13450.00')
  record('a second open invoice with the same number is refused', (await a.post('/api/books/open-items', { description: 'Again', external_ref: 'ex-old-7', amount_open: 5, as_of: today })).status === 400)
  await moneyIn(today, acc.bank, cat.designFee, 1500, 'Part of the invoice', { project_id: p1.projectId, invoice_id: invoiceId })
  await moneyIn(today, acc.bank, cat.designFee, 300, 'Part of the old invoice', { project_id: p1.projectId, open_item_id: openId })
  const collect = (await a.get('/api/books/to-collect')).json
  const inv = collect.invoices.find((i) => i.id === invoiceId)
  record('an invoice shows its total, what was paid and what is still to collect', inv.total === '5000.00' && inv.paid === '1500.00' && inv.to_collect === '3500.00' && inv.open === true, JSON.stringify([inv.total, inv.paid, inv.to_collect]))
  record('the carried-in invoice goes down by what was collected', collect.open_items[0].collected === '300.00' && collect.open_items[0].to_collect === '600.00' && collect.total_to_collect === '4100.00', collect.total_to_collect)
  const tooMuch = await a.post('/api/books/money-in', { entry_date: today, money_account_id: acc.bank, category_id: cat.designFee, amount: 601, description: 'Too much', project_id: p1.projectId, open_item_id: openId })
  record('collecting more than is open on it is refused', tooMuch.status === 400, `status=${tooMuch.status}`)
  record('the payment that paid the invoice was saved once', Number((await db.query('select count(*)::int as n from payments where invoice_id = $1', [invoiceId])).rows[0].n) === 1)
  const cancelOpen = await a.post(`/api/books/open-items/${openId}/cancel`, { reason: 'Written off' })
  record('an open invoice can be cancelled; what was collected stays', cancelOpen.status === 200 && cancelOpen.json.open_items[0].cancelled === true && cancelOpen.json.open_items[0].to_collect === '0.00' && cancelOpen.json.total_to_collect === '3500.00')
  record('the overview shows what is still to collect', (await a.get('/api/books/overview')).json.to_collect === '3500.00')

  // ---- another company sees none of it ----
  const b = B.admin
  const bPl = (await b.get(`/api/books/reports/profit-and-loss?from=${PM}-01&to=${today}`)).json
  const bTb = (await b.get('/api/books/reports/trial-balance')).json
  const bOv = (await b.get('/api/books/overview')).json
  record("another company's reports are empty", bPl.income_total === '0.00' && bPl.costs_total === '0.00' && bTb.accounts.length === 0 && bOv.company_accounts_total === '0.00' && bOv.to_collect === '0.00')
  record("another company cannot read this company's account statement", (await b.get(`/api/books/reports/account-statement?account_id=${acc.bank}`)).status === 404)
  record("another company's lists show none of this company's people or invoices", (await b.get('/api/books/suppliers')).json.suppliers.length === 0 && (await b.get(`/api/books/employees?month=${LM}`)).json.employees.length === 0 && (await b.get('/api/books/to-collect')).json.invoices.length === 0)
  const bSalary = await b.post('/api/books/pay-salary', { employee_id: employee, month: LM, entry_date: today, money_account_id: acc.bank })
  record("another company cannot pay this company's employee", bSalary.status === 400, `status=${bSalary.status}`)
  record('the final trial balance still balances', (await a.get('/api/books/reports/trial-balance')).json.balanced === true)

  await h.checkEveryEntryBalances()
  await h.finish('the account statement, profit and loss, trial balance, per-project report, overview, to-collect, suppliers and salaries all give the figures worked out by hand.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
