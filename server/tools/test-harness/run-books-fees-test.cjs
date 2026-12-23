// Books (FEAT-08), fees on site costs and corrections: zero production connection (see books-harness.cjs).
//
// Checks, with invented data only:
// - every site cost is charged the project's fee rate when it is entered; the fee is charged, not collected;
// - the project's fee invoice: live preview, made official under a number with a discount, paid by one fee taken
//   from site money, cancelled; design-type projects post their fees to the design fee category;
// - fee income "when collected" (default) and "when charged" (through a receivable account);
// - corrections: the line first entered is reversed, never overwritten; lists show the corrected version once,
//   marked edited; undo; what cannot be corrected; the lock is respected;
// - the duplicate warning and the configurable start date of the books.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-fees-test.cjs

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

  // ================= fees, income counted when collected (the default) =================
  await moneyIn(a, acc.safe, cat.siteMoney, 10000, 'Client money for the site', { project_id: p1.projectId })
  const cost1 = await moneyOut(a, acc.safe, cat.siteCosts, 1000, 'Tiles', { project_id: p1.projectId })
  record('a site cost is charged the project fee rate when it is entered (10% of 1,000)', cost1.fee_percent === '10.00' && cost1.fee_amount === '100.00', `${cost1.fee_percent} ${cost1.fee_amount}`)
  record('charging posts no income while income is counted when collected', cost1.lines.length === 2 && (await balanceOf(A.orgId, '4010')) === 0 && (await balanceOf(A.orgId, '4000')) === 0)
  await moneyIn(a, acc.safe, cat.siteMoney, 500, 'Client money for the site', { project_id: p2.projectId })
  const noRate = await moneyOut(a, acc.safe, cat.siteCosts, 300, 'Paint', { project_id: p2.projectId })
  record('a project with no fee rate is charged nothing', noRate.fee_amount === '0.00')
  const rent = await moneyOut(a, acc.safe, cat.rent, 200, 'Office rent')
  record('a cost that is not a site cost carries no fee', rent.fee_amount === null && rent.fee_percent === null)

  let f = await fees(a, p1.projectId)
  record('the fee panel shows charged 100, collected 0, outstanding 100, with one line in the preview', f.charged === '100.00' && f.collected === '0.00' && f.outstanding === '100.00' && f.preview.lines.length === 1 && f.preview.total === '100.00', JSON.stringify({ c: f.charged, o: f.outstanding }))

  const rate = await a.put(`/api/books/projects/${p1.projectId}/fee-settings`, { fee_percent: 12.5, fees_count_as: 'design' })
  record('the fee rate and what the fees count as are editable per project', rate.status === 200 && rate.json.fee_percent === '12.50' && rate.json.fees_count_as === 'design')
  const badRate = await a.put(`/api/books/projects/${p1.projectId}/fee-settings`, { fee_percent: 120, fees_count_as: 'design' })
  record('a fee rate above 100 is refused', badRate.status === 400)
  const cost2 = await moneyOut(a, acc.safe, cat.siteCosts, 333.33, 'Cement', { project_id: p1.projectId })
  f = await fees(a, p1.projectId)
  record('a later site cost uses the new rate (12.5% of 333.33 = 41.67); the earlier charge is unchanged', cost2.fee_amount === '41.67' && f.charged === '141.67' && f.preview.rounded_down_to_5 === '140.00', `${cost2.fee_amount} ${f.charged}`)

  const noCategory = await a.post(`/api/books/fees-from-site`, { entry_date: today, project_id: p3.projectId, amount: 10, description: 'No category yet' })
  record('with no fee categories chosen, a fee with no category is refused', noCategory.status === 400)
  const badSettings = await a.put('/api/books/settings', { fee_income_timing: 'collected', contracting_fee_category_id: cat.rent, design_fee_category_id: cat.designFee })
  record('a cost category cannot be chosen as a fee category', badSettings.status === 400)
  const settings = await a.put('/api/books/settings', { fee_income_timing: 'collected', contracting_fee_category_id: cat.contractingFee, design_fee_category_id: cat.designFee })
  record('the fee categories are saved in Settings', settings.status === 200 && settings.json.design_fee_category_id === cat.designFee)
  const chargedNoAccount = await a.put('/api/books/settings', { fee_income_timing: 'charged', contracting_fee_category_id: cat.contractingFee, design_fee_category_id: cat.designFee })
  record('"when charged" is refused until a receivable account exists', chargedNoAccount.status === 400)

  // ---- make it official, pay it ----
  const tooMuch = await a.post(`/api/books/projects/${p1.projectId}/fee-invoices`, { issued_on: today, discount_kind: 'amount', discount_amount: 141.67 })
  record('a discount as large as the fee is refused', tooMuch.status === 400)
  const official = await a.post(`/api/books/projects/${p1.projectId}/fee-invoices`, { issued_on: today, discount_kind: 'round5' })
  const inv = official.json
  record('"make it official" freezes the preview under a number, rounded down to the nearest 5', official.status === 201 && inv.invoice_number === 'FEE-0001' && inv.charged_total === '141.67' && inv.discount_amount === '1.67' && inv.total === '140.00' && inv.lines.length === 2 && inv.status === 'official', JSON.stringify({ n: inv.invoice_number, t: inv.total }))
  f = await fees(a, p1.projectId)
  record('the preview is empty once its lines are on an official invoice', f.preview.lines.length === 0 && f.invoices.length === 1 && f.outstanding === '140.00', f.outstanding)
  const nothing = await a.post(`/api/books/projects/${p1.projectId}/fee-invoices`, { issued_on: today })
  record('with nothing new charged, a second fee invoice is refused', nothing.status === 400)
  const reverseInvoiced = await a.post(`/api/books/entries/${cost1.id}/reverse`, { reason: 'Wrong' })
  const correctInvoiced = await a.post(`/api/books/entries/${cost1.id}/correct`, { amount: 900 })
  record('a site cost on an official fee invoice can be neither reversed nor corrected', reverseInvoiced.status === 400 && correctInvoiced.status === 400, `${reverseInvoiced.status} ${correctInvoiced.status}`)
  const strangerPay = await b.post(`/api/books/fee-invoices/${inv.id}/pay`, { entry_date: today })
  const strangerFees = await b.get(`/api/books/projects/${p1.projectId}/fees`)
  record("another company can neither see a project's fees nor pay its fee invoice", strangerPay.status === 404 && strangerFees.status === 404)

  const paid = await a.post(`/api/books/fee-invoices/${inv.id}/pay`, { entry_date: today })
  const payEntry = (await a.get(`/api/books/entries/${paid.json.payment_entry_id}`)).json
  record('"pay it" posts one fee taken from site money for the invoice total', paid.status === 200 && paid.json.status === 'paid' && payEntry.kind === 'fee_from_site' && payEntry.amount === '140.00')
  record('a design-type project posts its fee to the design fee account', payEntry.lines.some((l) => l.account_code === '4000' && l.credit === '140.00') && payEntry.lines.some((l) => l.account_kind === 'project' && l.debit === '140.00'), JSON.stringify(payEntry.lines.map((l) => [l.account_code, l.debit, l.credit])))
  f = await fees(a, p1.projectId)
  record('after paying: collected 140, discounted 1.67, nothing outstanding', f.collected === '140.00' && f.discounted === '1.67' && f.outstanding === '0.00', JSON.stringify({ c: f.collected, d: f.discounted, o: f.outstanding }))
  const payTwice = await a.post(`/api/books/fee-invoices/${inv.id}/pay`, { entry_date: today })
  const cancelPaid = await a.post(`/api/books/fee-invoices/${inv.id}/cancel`, { reason: 'Changed my mind' })
  record('a paid fee invoice can be neither paid twice nor cancelled', payTwice.status === 400 && cancelPaid.status === 400)
  await a.post(`/api/books/entries/${payEntry.id}/reverse`, { reason: 'Taken by mistake' })
  f = await fees(a, p1.projectId)
  record('reversing the fee taken makes the invoice unpaid again', f.invoices[0].status === 'official' && f.collected === '0.00')
  const cancelled = await a.post(`/api/books/fee-invoices/${inv.id}/cancel`, { reason: 'Start again' })
  f = await fees(a, p1.projectId)
  record('cancelling the fee invoice puts its site costs back in the preview', cancelled.status === 200 && cancelled.json.status === 'cancelled' && f.preview.lines.length === 2 && f.discounted === '0.00')
  const second = await a.post(`/api/books/projects/${p1.projectId}/fee-invoices`, { issued_on: today, discount_kind: 'amount', discount_amount: 21.67 })
  record('the next fee invoice takes the next number, with a discount as an amount', second.status === 201 && second.json.invoice_number === 'FEE-0002' && second.json.total === '120.00', `${second.json.invoice_number} ${second.json.total}`)

  // ================= fees, income counted when charged =================
  const receivable = (await post(b, '/api/books/accounts', { code: '1300', name: 'Fees charged, not collected', kind: 'receivable' })).id
  const chargedMode = await b.put('/api/books/settings', { fee_income_timing: 'charged', contracting_fee_category_id: chartB.cat.contractingFee, design_fee_category_id: chartB.cat.designFee })
  record('"when charged" is accepted once the receivable account exists', chargedMode.status === 200 && chargedMode.json.fee_income_timing === 'charged' && !!receivable)
  await moneyIn(b, chartB.acc.safe, chartB.cat.siteMoney, 5000, 'Client money for the site', { project_id: pb.projectId })
  const costB = await moneyOut(b, chartB.acc.safe, chartB.cat.siteCosts, 1000, 'Tiles', { project_id: pb.projectId })
  record('when charged: the site cost also posts Dr receivable / Cr fee income', costB.lines.length === 4 && (await balanceOf(B.orgId, '1300')) === 100 && (await balanceOf(B.orgId, '4010')) === -100, JSON.stringify(costB.lines.map((l) => [l.account_code, l.debit, l.credit])))
  const invB = await b.post(`/api/books/projects/${pb.projectId}/fee-invoices`, { issued_on: today, discount_kind: 'amount', discount_amount: 10 })
  record('when charged: the discount comes off the fee income (100 - 10)', invB.status === 201 && (await balanceOf(B.orgId, '4010')) === -90 && (await balanceOf(B.orgId, '1300')) === 90)
  const paidB = await b.post(`/api/books/fee-invoices/${invB.json.id}/pay`, { entry_date: today })
  record('when charged: taking the fee clears the receivable and is not income a second time', paidB.status === 200 && (await balanceOf(B.orgId, '4010')) === -90 && (await balanceOf(B.orgId, '1300')) === 0)
  const tb = (await b.get('/api/books/reports/trial-balance')).json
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
  record('a correction that changes nothing, or tries to change the account, is refused', sameAgain.status === 400 && accountChange.status === 400)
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
  record('fees use the corrected version, at the rate first charged (10% of 800, not 20%)', cost3b.json.fee_amount === '80.00' && cost3b.json.fee_percent === '10.00' && f.charged === '80.00', `${cost3b.json?.fee_amount} ${f.charged}`)
  const moved = await a.post(`/api/books/entries/${cost3b.json.id}/correct`, { project_id: p1.projectId })
  record('moving a site cost to another project charges that project at its own rate (12.5% of 800)', moved.status === 200 && moved.json.fee_amount === '100.00' && (await fees(a, p3.projectId)).charged === '0.00', `${moved.json?.fee_amount}`)

  const paymentsBefore = (await a.get(`/api/payments?project_id=${p2.projectId}`)).json.length
  const feeIn = await moneyIn(a, acc.bank, cat.designFee, 300, 'Design fee, first part', { project_id: p2.projectId })
  const feeText = await a.post(`/api/books/entries/${feeIn.id}/correct`, { description: 'Design fee, first instalment' })
  const paymentsAfter = (await a.get(`/api/payments?project_id=${p2.projectId}`)).json.length
  record('correcting the text of a line that recorded a payment keeps the same payment (no second one)', feeText.status === 200 && feeText.json.payment_id === feeIn.payment_id && paymentsAfter === paymentsBefore + 1, `${paymentsBefore} ${paymentsAfter}`)
  const feeAmount = await a.post(`/api/books/entries/${feeText.json.id}/correct`, { amount: 350 })
  record('the amount of a line that recorded a payment cannot be corrected in Books', feeAmount.status === 400)
  const who = await a.post(`/api/books/entries/${corrected.json.id}/correct`, { counterparty_name: 'Example Landlord', entry_date: today })
  record('the counterparty can be corrected', who.status === 200 && who.json.who === 'Example Landlord')

  // ---- the list of corrections, and undo ----
  let corrections = (await a.get('/api/books/corrections')).json
  const first = corrections.find((c) => c.original_entry_id === rent.id)
  const later = corrections.find((c) => c.replacement_entry_id === who.json.id)
  record('every correction is listed with what changed', corrections.length === 5 && first.changes.amount.from === 200 && first.changes.amount.to === 250 && later.can_undo === true && first.can_undo === false, `n=${corrections.length}`)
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
