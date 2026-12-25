// Books (FEAT-08), fees on site costs and corrections: zero production connection (see books-harness.cjs).
//
// Checks, with invented data only:
// - every site cost is charged the project's fee rate when it is entered; the fee is charged, not collected;
// - the project's fee invoice: live preview, made official under a number with a discount, paid by one fee taken
//   from site money, cancelled; design-type projects post their fees to the design fee category;
// - the fee is income when charged (Dr client money held / Cr fee income); "Move earned fees" is cash only;
// - corrections: the line first entered is reversed, never overwritten; lists show the corrected version once,
//   marked edited; undo; what cannot be corrected; the lock is respected;
// - the duplicate warning and the configurable start date of the books.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-fees-test.cjs

const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')

async function main() {
  const h = await startBooksHarness('books-fees')
  const { db, record, today, pastMonth } = h

  const A = await h.seedCompany('Example Studio A')
  const B = await h.seedCompany('Example Studio B')
  const a = A.admin
  const b = B.admin
  const { acc, cat } = await h.seedChart(a)
  const chartB = await h.seedChart(b)
  const p1 = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
  const p2 = await h.seedProject(A.orgId, 'Example Client Two', 'Example Office', 0)
  const p3 = await h.seedProject(A.orgId, 'Example Client Three', 'Example Shop', 10)
  const pb = await h.seedProject(B.orgId, 'Example Client Four', 'Example Clinic', 10)

  const post = async (client, url, body) => {
    const res = await client.post(url, body)
    if (res.status !== 201) throw new Error(`${url} failed: ${res.status} ${JSON.stringify(res.json)}`)
    return res.json
  }
  const moneyIn = (client, account, category, amount, description, extra = {}) => post(client, '/api/books/money-in', { entry_date: today, money_account_id: account, category_id: category, amount, description, ...extra })
  const moneyOut = (client, account, category, amount, description, extra = {}) => post(client, '/api/books/money-out', { entry_date: today, money_account_id: account, category_id: category, amount, description, ...extra })
  const fees = async (client, projectId) => (await client.get(`/api/books/projects/${projectId}/fees`)).json
  const balanceOf = async (orgId, code) => Number((await db.query('select coalesce(sum(l.debit) - sum(l.credit), 0) as b from books_entry_lines l join books_accounts a on a.id = l.account_id where a.organization_id = $1 and a.code = $2', [orgId, code])).rows[0].b)

  // ================= fees: income when charged =================
  const lineOf = (entry, code) => entry.lines.filter((l) => l.account_code === code).map((l) => `${l.debit}/${l.credit}`).join(' ')
  // each project has its own account for the client's site money
  const villa = (await post(a, '/api/books/accounts', { code: '1110', name: 'Example Villa account', kind: 'money', money_type: 'cash', project_id: p1.projectId })).id
  const siteIn = await moneyIn(a, villa, cat.siteMoney, 10000, 'Client money for the site')
  record("client site money paid into a project's account takes that project by itself: Dr the account / Cr client money held", siteIn.project_id === p1.projectId && lineOf(siteIn, '1110') === '10000.00/0.00' && lineOf(siteIn, '2100') === '0.00/10000.00', JSON.stringify(siteIn.lines.map((l) => [l.account_code, l.debit, l.credit])))
  const wrongProject = await a.post('/api/books/money-out', { entry_date: today, money_account_id: villa, category_id: cat.siteCosts, amount: 5, description: 'Other project', project_id: p2.projectId })
  record("a project's account never pays another project's site cost", wrongProject.status === 400, `status=${wrongProject.status}`)
  const cost1 = await moneyOut(a, villa, cat.siteCosts, 1000, 'Tiles')
  record('a site cost is charged the project fee rate when it is entered (10% of 1,000)', cost1.fee_percent === '10.00' && cost1.fee_amount === '100.00', `${cost1.fee_percent} ${cost1.fee_amount}`)
  record('the fee is income when charged: Dr client money held / Cr contracting fees, in the same entry', cost1.lines.length === 4 && lineOf(cost1, '2100') === '1000.00/0.00 100.00/0.00' && lineOf(cost1, '4010') === '0.00/100.00' && lineOf(cost1, '1110') === '0.00/1000.00', JSON.stringify(cost1.lines.map((l) => [l.account_code, l.debit, l.credit])))
  record('charged, not collected: the cash stays in the project account (9,000) while 8,900 is still held for the client', (await balanceOf(A.orgId, '1110')) === 9000 && (await balanceOf(A.orgId, '2100')) === -8900)
  await moneyIn(a, acc.safe, cat.siteMoney, 500, 'Client money for the site', { project_id: p2.projectId })
  const noRate = await moneyOut(a, acc.safe, cat.siteCosts, 300, 'Paint', { project_id: p2.projectId })
  record('a project with no fee rate is charged nothing', noRate.fee_amount === '0.00' && noRate.lines.length === 2)
  const rent = await moneyOut(a, acc.safe, cat.rent, 200, 'Office rent')
  record('a cost that is not a site cost carries no fee', rent.fee_amount === null && rent.fee_percent === null)

  let f = await fees(a, p1.projectId)
  record('the fee panel shows charged 100, moved 0, due 100, with one line in the preview', f.charged === '100.00' && f.collected === '0.00' && f.outstanding === '100.00' && f.preview.lines.length === 1 && f.preview.total === '100.00', JSON.stringify({ c: f.charged, o: f.outstanding }))

  const rate = await a.put(`/api/books/projects/${p1.projectId}/fee-settings`, { fee_percent: 12.5, fees_count_as: 'design' })
  record('the fee rate and what the fees count as are editable per project', rate.status === 200 && rate.json.fee_percent === '12.50' && rate.json.fees_count_as === 'design')
  const badRate = await a.put(`/api/books/projects/${p1.projectId}/fee-settings`, { fee_percent: 120, fees_count_as: 'design' })
  record('a fee rate above 100 is refused', badRate.status === 400)
  const cost2 = await moneyOut(a, villa, cat.siteCosts, 333.33, 'Cement')
  f = await fees(a, p1.projectId)
  record('a later site cost uses the new rate (12.5% of 333.33 = 41.67); the earlier charge is unchanged', cost2.fee_amount === '41.67' && f.charged === '141.67' && f.preview.rounded_down_to_5 === '140.00', `${cost2.fee_amount} ${f.charged}`)
  record('a design-type project posts its fee to the design fee account', lineOf(cost2, '4000') === '0.00/41.67', JSON.stringify(cost2.lines.map((l) => [l.account_code, l.debit, l.credit])))
  const halfCent = await moneyOut(a, acc.safe, cat.siteCosts, 0.2, 'Half a cent of fee', { project_id: p3.projectId })
  record('amounts are rounded to cents at each step, half away from zero (10% of 0.25 would be 0.03; 10% of 0.20 is 0.02)', halfCent.fee_amount === '0.02')
  const { roundCents } = require(path.join(__dirname, '..', '..', 'dist', 'modules', 'books', 'books.shared.js'))
  record('the rounding rule: 2.345 -> 2.35, -2.345 -> -2.35, 1.005 -> 1.01, 0.025 -> 0.03', roundCents(2.345) === 2.35 && roundCents(-2.345) === -2.35 && roundCents(1.005) === 1.01 && roundCents(0.025) === 0.03 && roundCents(-0.025) === -0.03, [2.345, -2.345, 1.005, 0.025].map(roundCents).join(' '))
  await a.post(`/api/books/entries/${halfCent.id}/reverse`, { reason: 'Only a rounding check' })

  const badSettings = await a.put('/api/books/settings', { contracting_fee_category_id: cat.rent, design_fee_category_id: cat.designFee })
  record('a cost category cannot be chosen as a fee category', badSettings.status === 400)
  await a.put('/api/books/settings', { contracting_fee_category_id: null, design_fee_category_id: null })
  const noCategory = await a.post('/api/books/money-out', { entry_date: today, money_account_id: acc.safe, category_id: cat.siteCosts, amount: 10, description: 'No fee category yet', project_id: p3.projectId })
  record('with no fee categories chosen, a site cost that carries a fee is refused', noCategory.status === 400 && /fee categories/.test(noCategory.json.error), `${noCategory.status} ${noCategory.json?.error}`)
  const settings = await a.put('/api/books/settings', { contracting_fee_category_id: cat.contractingFee, design_fee_category_id: cat.designFee, receipt_voucher_prefix: 'DEMO-RV', payment_voucher_prefix: 'DEMO-PV' })
  record('the fee categories and the voucher prefixes are saved in Settings', settings.status === 200 && settings.json.design_fee_category_id === cat.designFee && settings.json.receipt_voucher_prefix === 'DEMO-RV' && settings.json.payment_voucher_prefix === 'DEMO-PV')
  record('there is no "income when collected" setting any more', settings.json.fee_income_timing === undefined)

  // ---- make it official, pay it ----
  const tooMuch = await a.post(`/api/books/projects/${p1.projectId}/fee-invoices`, { issued_on: today, discount_kind: 'amount', discount_amount: 141.67 })
  record('a discount as large as the fee is refused', tooMuch.status === 400)
  const official = await a.post(`/api/books/projects/${p1.projectId}/fee-invoices`, { issued_on: today, discount_kind: 'round5' })
  const inv = official.json
  record('"make it official" freezes the preview under a number, rounded down to the nearest 5', official.status === 201 && inv.invoice_number === 'FEE-0001' && inv.charged_total === '141.67' && inv.discount_amount === '1.67' && inv.total === '140.00' && inv.lines.length === 2 && inv.status === 'official', JSON.stringify({ n: inv.invoice_number, t: inv.total }))
  record('the discount is a negative fee: it comes off the fee income and goes back to what is held for the client', (await balanceOf(A.orgId, '4000')) === -40 && (await balanceOf(A.orgId, '4010')) === -100, `${await balanceOf(A.orgId, '4000')} ${await balanceOf(A.orgId, '4010')}`)
  f = await fees(a, p1.projectId)
  record('the preview is empty once its lines are on an official invoice', f.preview.lines.length === 0 && f.invoices.length === 1 && f.outstanding === '140.00' && f.invoiced_before === '141.67', f.outstanding)
  const nothing = await a.post(`/api/books/projects/${p1.projectId}/fee-invoices`, { issued_on: today })
  record('with nothing new charged, a second fee invoice is refused', nothing.status === 400)
  const reverseInvoiced = await a.post(`/api/books/entries/${cost1.id}/reverse`, { reason: 'Wrong' })
  const correctInvoiced = await a.post(`/api/books/entries/${cost1.id}/correct`, { amount: 900 })
  record('a site cost on an official fee invoice can be neither reversed nor corrected', reverseInvoiced.status === 400 && correctInvoiced.status === 400, `${reverseInvoiced.status} ${correctInvoiced.status}`)
  const strangerPay = await b.post(`/api/books/fee-invoices/${inv.id}/pay`, { entry_date: today, from_account_id: chartB.acc.safe, to_account_id: chartB.acc.bank })
  const strangerFees = await b.get(`/api/books/projects/${p1.projectId}/fees`)
  record("another company can neither see a project's fees nor pay its fee invoice", strangerPay.status === 404 && strangerFees.status === 404, `${strangerPay.status} ${strangerFees.status}`)

  const incomeBefore = (await balanceOf(A.orgId, '4000')) + (await balanceOf(A.orgId, '4010'))
  const paid = await a.post(`/api/books/fee-invoices/${inv.id}/pay`, { entry_date: today, from_account_id: villa, to_account_id: acc.bank })
  const payEntry = (await a.get(`/api/books/entries/${paid.json.payment_entry_id}`)).json
  record('"pay it" makes one "Move earned fees" transfer for the invoice total', paid.status === 200 && paid.json.status === 'paid' && payEntry.kind === 'fee_move' && payEntry.amount === '140.00' && payEntry.project_id === p1.projectId, `${paid.status} ${payEntry.kind}`)
  record('moving earned fees is cash only: the project account pays the bank, through money in transit, and no income is posted again', lineOf(payEntry, '1110') === '0.00/140.00' && lineOf(payEntry, '1010') === '140.00/0.00' && lineOf(payEntry, '1900') === '0.00/140.00 140.00/0.00' && !payEntry.lines.some((l) => l.account_kind === 'income' || l.account_kind === 'project') && (await balanceOf(A.orgId, '4000')) + (await balanceOf(A.orgId, '4010')) === incomeBefore, JSON.stringify(payEntry.lines.map((l) => [l.account_code, l.debit, l.credit])))
  f = await fees(a, p1.projectId)
  record('after paying: moved 140, discounted 1.67, nothing due', f.collected === '140.00' && f.discounted === '1.67' && f.outstanding === '0.00', JSON.stringify({ c: f.collected, d: f.discounted, o: f.outstanding }))
  const payTwice = await a.post(`/api/books/fee-invoices/${inv.id}/pay`, { entry_date: today, from_account_id: villa, to_account_id: acc.bank })
  const cancelPaid = await a.post(`/api/books/fee-invoices/${inv.id}/cancel`, { reason: 'Changed my mind' })
  record('a paid fee invoice can be neither paid twice nor cancelled', payTwice.status === 400 && cancelPaid.status === 400)
  await a.post(`/api/books/entries/${payEntry.id}/reverse`, { reason: 'Moved by mistake' })
  f = await fees(a, p1.projectId)
  record('reversing the transfer makes the invoice unpaid again', f.invoices[0].status === 'official' && f.collected === '0.00')
  const cancelled = await a.post(`/api/books/fee-invoices/${inv.id}/cancel`, { reason: 'Start again' })
  f = await fees(a, p1.projectId)
  record('cancelling the fee invoice puts its site costs back in the preview and takes the discount back', cancelled.status === 200 && cancelled.json.status === 'cancelled' && f.preview.lines.length === 2 && f.discounted === '0.00' && Math.round((await balanceOf(A.orgId, '4000')) * 100) === -4167)
  const second = await a.post(`/api/books/projects/${p1.projectId}/fee-invoices`, { issued_on: today, discount_kind: 'amount', discount_amount: 21.67 })
  record('the next fee invoice takes the next number, with a discount as an amount', second.status === 201 && second.json.invoice_number === 'FEE-0002' && second.json.total === '120.00', `${second.json.invoice_number} ${second.json.total}`)
  const partMove = await a.post('/api/books/fee-moves', { entry_date: today, project_id: p1.projectId, from_account_id: villa, to_account_id: acc.safe, amount: 50 })
  f = await fees(a, p1.projectId)
  record('fee due = fees charged - discounts - earned fees moved (141.67 - 21.67 - 50 = 70)', partMove.status === 201 && partMove.json.kind === 'fee_move' && f.collected === '50.00' && f.outstanding === '70.00', `${partMove.status} ${f.outstanding}`)
  const moveToProject = await a.post('/api/books/fee-moves', { entry_date: today, project_id: p1.projectId, from_account_id: acc.safe, to_account_id: villa, amount: 5 })
  record("earned fees only move to one of the company's own accounts", moveToProject.status === 400)

  // ---- the dashboard counts real cash: a fee is money in when it is moved, not when it is charged ----
  // company accounts so far: +500 client money paid into the safe, -300 paint, -200 rent, +50 earned fees moved.
  // Fees charged 141.67, less the 21.67 discount = 120 of income; 50 moved, 70 still in the project's account.
  const dash = (await a.get('/api/books/dashboard')).json
  record('dashboard, company: money in is cash only (500 + 50 moved = 550); the 120 of fees charged is not in it', dash.money_in === '550.00' && dash.money_out === '500.00', JSON.stringify([dash.money_in, dash.money_out]))
  record('dashboard: earned fees moved to a company account are money in, under their own name', dash.categories.find((c) => c.label === 'Earned fees moved')?.in === '50.00' && !dash.categories.some((c) => /charged/i.test(c.label)), JSON.stringify(dash.categories))
  record('dashboard: fees earned, not yet moved = 70, shown apart', dash.fees_not_moved === '70.00', dash.fees_not_moved)
  record('the profit and loss still counts a fee as income when it is charged (120)', dash.glance.income === '120.00', dash.glance.income)
  const dashVilla = (await a.get(`/api/books/dashboard?scope=project&project_id=${p1.projectId}`)).json
  const dashOffice = (await a.get(`/api/books/dashboard?scope=project&project_id=${p2.projectId}`)).json
  record("dashboard, one project: its own fees not yet moved (70), and the 50 moved to the company", dashVilla.fees_not_moved === '70.00' && dashVilla.client_money.moved_to_company === '50.00' && dashOffice.fees_not_moved === '0.00', JSON.stringify([dashVilla.fees_not_moved, dashVilla.client_money, dashOffice.fees_not_moved]))
  const feeMoves = (await db.query("select count(*)::int as n from books_entries where organization_id = $1 and kind = 'fee_move' and reversal_of_id is null", [A.orgId])).rows[0].n
  record('fee money never moves by itself: the only "Move earned fees" entries are the two made by hand above ("pay it", then reversed, and the move of 50)', feeMoves === 2, `${feeMoves}`)
  const tb = (await a.get('/api/books/reports/trial-balance')).json
  record('the trial balance still balances', tb.balanced === true)

  // ================= corrections =================
  const corrected = await a.post(`/api/books/entries/${rent.id}/correct`, { amount: 250, description: 'Office rent, corrected' })
  record('a money out line is corrected: the corrected version comes back marked edited', corrected.status === 200 && corrected.json.amount === '250.00' && corrected.json.edited === true && corrected.json.id !== rent.id, `status=${corrected.status} ${JSON.stringify(corrected.json?.error ?? '')}`)
  const original = (await db.query('select amount, description, reversed_at from books_entries where id = $1', [rent.id])).rows[0]
  record('the line first entered is never overwritten: it is still there, reversed', Number(original.amount) === 200 && original.description === 'Office rent' && original.reversed_at !== null)
  let list = (await a.get('/api/books/entries')).json
  const rentLines = list.filter((e) => e.description.startsWith('Office rent'))
  record('the lists show the corrected line once; the original and its reversal are hidden', rentLines.length === 1 && rentLines[0].amount === '250.00' && rentLines[0].edited === true, `${rentLines.length}`)
  record('balances use the corrected version (rent account holds 250)', (await balanceOf(A.orgId, '5100')) === 250)
  const sameAgain = await a.post(`/api/books/entries/${corrected.json.id}/correct`, { amount: 250 })
  const accountChange = await a.post(`/api/books/entries/${corrected.json.id}/correct`, { money_account_id: acc.bank })
  record('a correction that changes nothing is refused', sameAgain.status === 400)
  // a line made in Books can move to another account (the admin's own screen lets an entry's account be edited)
  const credited = (entry) => entry.lines.find((line) => line.account_kind === 'money' && Number(line.credit) > 0)?.account_id
  const firstAccount = credited(corrected.json)
  record('the account of a line made in Books can be corrected', accountChange.status === 200 && credited(accountChange.json) === String(acc.bank), `${accountChange.status} ${JSON.stringify(accountChange.json?.error ?? '')}`)
  const accountBack = await a.post(`/api/books/entries/${accountChange.json.id}/correct`, { money_account_id: firstAccount })
  record('and corrected back', accountBack.status === 200 && credited(accountBack.json) === firstAccount)
  // the line as it is now, for the checks below
  corrected.json = accountBack.json
  const oldAgain = await a.post(`/api/books/entries/${rent.id}/correct`, { amount: 300 })
  record('the reversed original cannot be corrected again', oldAgain.status === 400)

  const transfer = await post(a, '/api/books/transfers', { entry_date: today, from_account_id: acc.safe, to_account_id: acc.bank, amount: 400, description: 'To the bank' })
  const correctTransfer = await a.post(`/api/books/entries/${transfer.id}/correct`, { amount: 450 })
  record('a transfer cannot be corrected', correctTransfer.status === 400)

  await moneyIn(a, acc.safe, cat.siteMoney, 5000, 'Client money for the site', { project_id: p3.projectId })
  const cost3 = await moneyOut(a, acc.safe, cat.siteCosts, 500, 'Glass', { project_id: p3.projectId })
  await a.put(`/api/books/projects/${p3.projectId}/fee-settings`, { fee_percent: 20, fees_count_as: 'contracting' })
  const cost3b = await a.post(`/api/books/entries/${cost3.id}/correct`, { amount: 800 })
  f = await fees(a, p3.projectId)
  record("fees use the corrected version, at the project's rate of the day (20% of 800, not the 10% first charged)", cost3b.json.fee_amount === '160.00' && cost3b.json.fee_percent === '20.00' && f.charged === '160.00', `${cost3b.json?.fee_amount} ${f.charged}`)
  const moved = await a.post(`/api/books/entries/${cost3b.json.id}/correct`, { project_id: p1.projectId })
  record('moving a site cost to another project charges that project at its own rate (12.5% of 800)', moved.status === 200 && moved.json.fee_amount === '100.00' && (await fees(a, p3.projectId)).charged === '0.00', `${moved.json?.fee_amount}`)

  const paymentsBefore = (await a.get(`/api/payments?project_id=${p2.projectId}`)).json.length
  const feeIn = await moneyIn(a, acc.bank, cat.designFee, 300, 'Design fee, first part', { project_id: p2.projectId })
  const feeText = await a.post(`/api/books/entries/${feeIn.id}/correct`, { description: 'Design fee, first instalment' })
  const paymentsAfter = (await a.get(`/api/payments?project_id=${p2.projectId}`)).json.length
  record('correcting the text of a line that recorded a payment keeps the same payment (no second one)', feeText.status === 200 && feeText.json.payment_id === feeIn.payment_id && paymentsAfter === paymentsBefore + 1, `${paymentsBefore} ${paymentsAfter}`)
  const feeAmount = await a.post(`/api/books/entries/${feeText.json.id}/correct`, { amount: 350 })
  // corrected in Books, the payment the line recorded is corrected with it (what it was is kept as a revision)
  const paymentOf = async () => (await a.get(`/api/payments?project_id=${p2.projectId}`)).json.find((payment) => String(payment.id) === String(feeIn.payment_id))
  record('the amount of a line that recorded a payment is corrected in Books together with its payment (still one payment)', feeAmount.status === 200 && feeAmount.json.payment_id === feeIn.payment_id && Number((await paymentOf()).amount) === 350 && (await a.get(`/api/payments?project_id=${p2.projectId}`)).json.length === paymentsAfter, `${feeAmount.status} ${JSON.stringify(feeAmount.json).slice(0, 160)}`)
  // back to the first amount, so that the figures below stay what they were
  const feeBack = await a.post(`/api/books/entries/${feeAmount.json.id}/correct`, { amount: 300 })
  record('and corrected back the same way', feeBack.status === 200 && Number((await paymentOf()).amount) === 300)
  const who = await a.post(`/api/books/entries/${corrected.json.id}/correct`, { counterparty_name: 'Example Landlord', entry_date: today })
  record('the counterparty can be corrected', who.status === 200 && who.json.who === 'Example Landlord')

  // ---- the list of corrections, and undo ----
  let corrections = (await a.get('/api/books/corrections')).json
  const first = corrections.find((c) => c.original_entry_id === rent.id)
  const later = corrections.find((c) => c.replacement_entry_id === who.json.id)
  record('every correction is listed with what changed', corrections.length === 9 && first.changes.amount.from === 200 && first.changes.amount.to === 250 && later.can_undo === true && first.can_undo === false, `n=${corrections.length}`)
  const undoEarly = await a.post(`/api/books/corrections/${first.id}/undo`)
  record('a correction that was corrected again cannot be undone before the later one', undoEarly.status === 400)
  const undoLater = await a.post(`/api/books/corrections/${later.id}/undo`)
  record('undo posts the earlier values again', undoLater.status === 200 && undoLater.json.amount === '250.00' && undoLater.json.who === null, JSON.stringify(undoLater.json?.error ?? ''))
  const undoTwice = await a.post(`/api/books/corrections/${later.id}/undo`)
  const strangerUndo = await b.post(`/api/books/corrections/${first.id}/undo`)
  record('undo works once, and never from another company', undoTwice.status === 400 && strangerUndo.status === 404)
  list = (await a.get('/api/books/entries')).json
  const rentNow = list.filter((e) => e.description.startsWith('Office rent'))
  record('after undo the list shows one rent line, and the rent account still holds 250', rentNow.length === 1 && (await balanceOf(A.orgId, '5100')) === 250, `${rentNow.length}`)
  const strangerCorrect = await b.post(`/api/books/entries/${rentNow[0].id}/correct`, { amount: 1 })
  record("another company cannot correct this company's line", strangerCorrect.status === 404)

  // ================= duplicate warning =================
  const dup = await a.get(`/api/books/entries/possible-duplicates?account_id=${acc.safe}&amount=300&entry_date=${today}`)
  const near = new Date(Date.parse(today) - 3 * 86400000).toISOString().slice(0, 10)
  const far = new Date(Date.parse(today) - 4 * 86400000).toISOString().slice(0, 10)
  const dupNear = await a.get(`/api/books/entries/possible-duplicates?account_id=${acc.safe}&amount=300&entry_date=${near}`)
  const dupFar = await a.get(`/api/books/entries/possible-duplicates?account_id=${acc.safe}&amount=300&entry_date=${far}`)
  const dupOther = await a.get(`/api/books/entries/possible-duplicates?account_id=${acc.bank}&amount=999&entry_date=${today}`)
  const dupStranger = await b.get(`/api/books/entries/possible-duplicates?account_id=${acc.safe}&amount=300&entry_date=${today}`)
  record('the same account and amount within 3 days is flagged as a possible duplicate', dup.status === 200 && dup.json.length === 1 && dup.json[0].id === noRate.id && dupNear.json.length === 1, `${dup.json.length}`)
  record('4 days apart, another amount, or another company: nothing is flagged', dupFar.json.length === 0 && dupOther.json.length === 0 && dupStranger.json.length === 0)

  // ================= the start date of the books =================
  const monthStart = `${today.slice(0, 7)}-01`
  const lastMonth = pastMonth(1)
  const before = await post(a, '/api/books/money-out', { entry_date: lastMonth.day, money_account_id: acc.safe, category_id: cat.bankCharges, amount: 5, description: 'Old charge' })
  const start = await a.put('/api/books/locked-through', { locked_before: monthStart })
  const dayBefore = new Date(Date.parse(monthStart) - 86400000).toISOString().slice(0, 10)
  record('the start date locks everything before it', start.status === 200 && start.json.locked_through === dayBefore, start.json?.locked_through)
  const correctLocked = await a.post(`/api/books/entries/${before.id}/correct`, { amount: 6 })
  const correctIntoLocked = await a.post(`/api/books/entries/${rentNow[0].id}/correct`, { entry_date: lastMonth.day })
  record('a line dated before the start date cannot be corrected, and none can be moved before it', correctLocked.status === 409 && correctIntoLocked.status === 409, `${correctLocked.status} ${correctIntoLocked.status}`)
  record('a refused correction leaves the line as it was', (await a.get(`/api/books/entries/${rentNow[0].id}`)).json.reversed_at === null)
  const cleared = await a.put('/api/books/locked-through', { locked_before: null })
  record('with no import loaded, the start date can be cleared again', cleared.status === 200 && cleared.json.locked_through === null)

  await h.checkEveryEntryBalances()
  const tbA = (await a.get('/api/books/reports/trial-balance')).json
  record('the trial balance of the company with corrections balances', tbA.balanced === true)

  await h.finish('site costs are charged the project fee automatically, fee invoices are previewed, made official, paid and cancelled, corrections never overwrite and can be undone, duplicates are flagged, and the start date is configurable.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
