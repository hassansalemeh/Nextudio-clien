// Books (FEAT-08), the core: zero production connection (see books-harness.cjs).
//
// Drives the real HTTP API as admins of three invented companies and checks: the chart of accounts and categories
// are validated; money in, money out, transfers and fees taken from site money each post one balanced entry with
// the right lines; a fee is only ever suggested; a reversal cancels an entry without editing it; a payment is in
// the books at most once, and correcting or cancelling it reverses its entry; locked dates and locked months refuse
// every change (in the program and in the database itself); one company can never see or use another's books;
// every Books route is admin-only and answers 403 when Books is off; and Site Accounts turns read-only only once
// it is archived.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-test.cjs

const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')

async function main() {
  const h = await startBooksHarness('books')
  const { db, record, today, pastMonth } = h

  const A = await h.seedCompany('Example Studio A', { siteAccounts: true })
  const B = await h.seedCompany('Example Studio B')
  const C = await h.seedCompany('Example Studio C', { books: false })
  const a = A.admin

  // no automatic fee rate here: charging fees on site costs has its own test (run-books-fees-test.cjs)
  const p1 = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 0)
  const p2 = await h.seedProject(A.orgId, 'Example Client Two', 'Example Office', 0)

  // ---- chart of accounts: neutral example codes only ----
  async function account(body, client = a) {
    const res = await client.post('/api/books/accounts', body)
    if (res.status !== 201) throw new Error(`account ${body.code} not created: ${res.status} ${JSON.stringify(res.json)}`)
    return res.json.id
  }
  const safe = await account({ code: '1000', name: 'Example safe', kind: 'money', money_type: 'cash' })
  const bank = await account({ code: '1010', name: 'Example bank', kind: 'money', money_type: 'bank', external_number: 'EX-0001' })
  const siteBox = await account({ code: '1020', name: 'Example site cash box', kind: 'money', money_type: 'cash', project_id: p1.projectId })
  const feeIncome = await account({ code: '4000', name: 'Design fees', kind: 'income', report_group: 'fees' })
  const contractingIncome = await account({ code: '4010', name: 'Contracting fees', kind: 'income', report_group: 'fees' })
  const rentExpense = await account({ code: '5000', name: 'Rent', kind: 'expense', report_group: 'office' })
  const partners = await account({ code: '3000', name: 'Partners', kind: 'partners' })
  await account({ code: '3900', name: 'Opening balance equity', kind: 'equity' })

  const noType = await a.post('/api/books/accounts', { code: '1099', name: 'No type', kind: 'money' })
  record('a money account without a place type is refused', noType.status === 400, `status=${noType.status}`)
  const dupCode = await a.post('/api/books/accounts', { code: '1000', name: 'Same code', kind: 'money', money_type: 'cash' })
  record('a second account with the same code is refused', dupCode.status === 400, `status=${dupCode.status}`)
  const secondEquity = await a.post('/api/books/accounts', { code: '3901', name: 'Another equity', kind: 'equity' })
  record('a second opening-equity account is refused', secondEquity.status === 400, `status=${secondEquity.status}`)

  async function category(body) {
    const res = await a.post('/api/books/categories', body)
    if (res.status !== 201) throw new Error(`category ${body.name} not created: ${res.status} ${JSON.stringify(res.json)}`)
    return res.json.find((c) => c.name === body.name && c.direction === body.direction).id
  }
  const catDesign = await category({ name: 'Design fee', direction: 'in', account_id: feeIncome, needs_project: true, records_payment: true })
  const catContracting = await category({ name: 'Contracting fee', direction: 'in', account_id: contractingIncome, needs_project: true, records_payment: true })
  const catSiteMoney = await category({ name: 'Client site money', direction: 'in', to_project_account: true, needs_project: true })
  const catPartners = await category({ name: 'From partners', direction: 'in', account_id: partners })
  const catRent = await category({ name: 'Rent', direction: 'out', account_id: rentExpense })
  const catSiteCost = await category({ name: 'Site costs', direction: 'out', to_project_account: true, needs_project: true })

  const wrongKind = await a.post('/api/books/categories', { name: 'Wrong', direction: 'in', account_id: rentExpense })
  record('a money-in category cannot post to an expense account', wrongKind.status === 400, `status=${wrongKind.status}`)

  const linesOf = (entry) => entry.lines.map((l) => `${l.account_code}:${l.debit}/${l.credit}`).sort().join(' ')
  const balances = async (client = a) => Object.fromEntries((await client.get('/api/books/accounts')).json.map((acc) => [acc.code, acc.balance]))

  // ---- money in ----
  const fromPartners = await a.post('/api/books/money-in', { entry_date: today, money_account_id: safe, category_id: catPartners, amount: 500, description: 'Partners put money in' })
  record('money in from partners posts Dr safe / Cr partners', fromPartners.status === 201 && linesOf(fromPartners.json) === '1000:500.00/0.00 3000:0.00/500.00', linesOf(fromPartners.json ?? { lines: [] }))

  const designFee = await a.post('/api/books/money-in', {
    entry_date: today, money_account_id: bank, category_id: catDesign, amount: 1000, project_id: p1.projectId, description: 'Design fee, first part',
  })
  record('a design fee posts Dr bank / Cr fees', designFee.status === 201 && linesOf(designFee.json) === '1010:1000.00/0.00 4000:0.00/1000.00', `status=${designFee.status}`)
  const paymentsP1 = await a.get(`/api/payments?project_id=${p1.projectId}`)
  record('a fee entered in Books is also saved as one payment', paymentsP1.json.length === 1 && paymentsP1.json[0].amount === '1000.00' && designFee.json.payment_id === paymentsP1.json[0].id, `payments=${paymentsP1.json.length}`)

  const feeNoProject = await a.post('/api/books/money-in', { entry_date: today, money_account_id: bank, category_id: catDesign, amount: 10, description: 'No project' })
  record('a fee without a project is refused', feeNoProject.status === 400, `status=${feeNoProject.status}`)
  const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)
  const inFuture = await a.post('/api/books/money-in', { entry_date: future, money_account_id: safe, category_id: catPartners, amount: 10, description: 'Future' })
  record('an entry dated in the future is refused', inFuture.status === 400, `status=${inFuture.status}`)
  const zero = await a.post('/api/books/money-in', { entry_date: today, money_account_id: safe, category_id: catPartners, amount: 0, description: 'Zero' })
  record('an amount of zero is refused', zero.status === 400, `status=${zero.status}`)
  const intoIncome = await a.post('/api/books/money-in', { entry_date: today, money_account_id: feeIncome, category_id: catPartners, amount: 10, description: 'Wrong place' })
  record('money can only arrive in a money account', intoIncome.status === 400, `status=${intoIncome.status}`)

  // ---- client site money, the suggested fee, and the fee taken from site money ----
  const siteMoney = await a.post('/api/books/money-in', {
    entry_date: today, money_account_id: siteBox, category_id: catSiteMoney, amount: 10000, project_id: p1.projectId, description: 'Client paid for site works',
  })
  const projectAccount = siteMoney.json?.lines.find((l) => l.account_kind === 'project')
  record('client site money posts Dr the project\'s account / Cr client money held', siteMoney.status === 201 && !!projectAccount && projectAccount.credit === '10000.00', `status=${siteMoney.status}`)
  record('client site money is not saved as a payment', siteMoney.json?.payment_id === null && (await a.get(`/api/payments?project_id=${p1.projectId}`)).json.length === 1)

  const suggestion = await a.get(`/api/books/fee-suggestion?project_id=${p1.projectId}&amount=10000`)
  record('the old fee suggestion is gone: fees are charged on site costs, not suggested on client payments', suggestion.status === 404, `status=${suggestion.status}`)
  record('client site money coming in is charged no fee', siteMoney.json?.fee_amount === null && siteMoney.json?.fee_percent === null)
  const entriesBeforeFee = (await db.query('select count(*)::int as n from books_entries where organization_id = $1', [A.orgId])).rows[0].n
  record('nothing else was posted', entriesBeforeFee === 3, `entries=${entriesBeforeFee}`)

  const fee = await a.post('/api/books/fees-from-site', {
    entry_date: today, project_id: p1.projectId, category_id: catContracting, amount: 1000, fee_percent: 10, parent_entry_id: siteMoney.json.id,
    from_account_id: siteBox, to_account_id: safe, description: 'Contracting fee, 10% of the site payment',
  })
  record(
    'a fee from site money posts Dr project / Cr fees, and the cash move as its own two lines',
    fee.status === 201 && fee.json.lines.length === 4 && linesOf(fee.json).includes('4010:0.00/1000.00') && linesOf(fee.json).includes('1000:1000.00/0.00') && linesOf(fee.json).includes('1020:0.00/1000.00'),
    linesOf(fee.json ?? { lines: [] })
  )
  record('the fee points to the site payment it came from', fee.json.parent_entry_id === siteMoney.json.id && fee.json.fee_percent === '10.00')
  const feeWrongParent = await a.post('/api/books/fees-from-site', {
    entry_date: today, project_id: p2.projectId, category_id: catContracting, amount: 5, parent_entry_id: siteMoney.json.id, description: 'Wrong project',
  })
  record("a fee cannot come from another project's site payment", feeWrongParent.status === 400, `status=${feeWrongParent.status}`)

  // ---- money out, transfers ----
  const siteCost = await a.post('/api/books/money-out', {
    entry_date: today, money_account_id: siteBox, category_id: catSiteCost, amount: 2000, project_id: p1.projectId, counterparty_name: 'Example Contractor', description: 'Paid for site works',
  })
  record('a site cost posts Dr client money held / Cr the project\'s account', siteCost.status === 201 && siteCost.json.lines.some((l) => l.account_kind === 'project' && l.debit === '2000.00'), `status=${siteCost.status}`)
  const rent = await a.post('/api/books/money-out', { entry_date: today, money_account_id: safe, category_id: catRent, amount: 300, counterparty_name: 'Example Landlord', description: 'Office rent' })
  record('rent posts Dr rent / Cr safe', rent.status === 201 && linesOf(rent.json) === '1000:0.00/300.00 5000:300.00/0.00', linesOf(rent.json ?? { lines: [] }))
  const transfer = await a.post('/api/books/transfers', { entry_date: today, from_account_id: safe, to_account_id: bank, amount: 200, description: 'Safe to bank' })
  record('a transfer posts Dr to / Cr from and touches no income', transfer.status === 201 && linesOf(transfer.json) === '1000:0.00/200.00 1010:200.00/0.00', linesOf(transfer.json ?? { lines: [] }))
  const sameAccount = await a.post('/api/books/transfers', { entry_date: today, from_account_id: safe, to_account_id: safe, amount: 1, description: 'Same' })
  record('a transfer to the same account is refused', sameAccount.status === 400)
  const mixed = await a.post('/api/books/transfers', { entry_date: today, from_account_id: safe, to_account_id: projectAccount.account_id, amount: 1, description: 'Mixed' })
  record('a transfer to the client money control account is refused: it is not a place money sits', mixed.status === 400)

  let bal = await balances()
  record(
    'account balances add up: safe 1000, bank 1200, project\'s account 7000, client money held 7000',
    bal['1000'] === '1000.00' && bal['1010'] === '1200.00' && bal['1020'] === '7000.00' && bal[projectAccount.account_code] === '7000.00',
    JSON.stringify(bal)
  )
  record('fees are income only once: 1000 design + 1000 contracting', bal['4000'] === '1000.00' && bal['4010'] === '1000.00')

  // ---- the database refuses what the program would never send ----
  async function refusedByDatabase(sql) {
    try {
      await db.exec(sql)
      await db.exec('rollback').catch(() => {})
      return null
    } catch (err) {
      await db.exec('rollback').catch(() => {})
      return String(err.message)
    }
  }
  const unbalanced = await refusedByDatabase(`
    begin;
    insert into books_entries (organization_id, entry_date, kind, amount, description) values (${A.orgId}, current_date, 'money_in', 10, 'unbalanced');
    insert into books_entry_lines (organization_id, entry_id, account_id, debit) values (${A.orgId}, currval(pg_get_serial_sequence('books_entries', 'id')), ${safe}, 10);
    insert into books_entry_lines (organization_id, entry_id, account_id, credit) values (${A.orgId}, currval(pg_get_serial_sequence('books_entries', 'id')), ${partners}, 9);
    commit;`)
  record('the database itself refuses an unbalanced entry', !!unbalanced && unbalanced.includes('BOOKS_UNBALANCED'), unbalanced?.slice(0, 60))
  const edited = await refusedByDatabase(`update books_entries set amount = 1 where id = ${rent.json.id}`)
  record('the database itself refuses editing a posted entry', !!edited && edited.includes('BOOKS_IMMUTABLE'))
  const deletedLine = await refusedByDatabase(`delete from books_entry_lines where entry_id = ${rent.json.id}`)
  record('the database itself refuses deleting a posted line', !!deletedLine && deletedLine.includes('BOOKS_IMMUTABLE'))
  const crossCompanyLine = await refusedByDatabase(`
    begin;
    insert into books_entries (organization_id, entry_date, kind, amount, description) values (${B.orgId}, current_date, 'money_in', 10, 'cross');
    insert into books_entry_lines (organization_id, entry_id, account_id, debit) values (${B.orgId}, currval(pg_get_serial_sequence('books_entries', 'id')), ${safe}, 10);
    insert into books_entry_lines (organization_id, entry_id, account_id, credit) values (${B.orgId}, currval(pg_get_serial_sequence('books_entries', 'id')), ${partners}, 10);
    commit;`)
  record("the database itself refuses a line on another company's account", !!crossCompanyLine && /foreign key|violates/i.test(crossCompanyLine))

  // ---- reversal ----
  const reversed = await a.post(`/api/books/entries/${rent.json.id}/reverse`, { reason: 'Entered twice' })
  record('reversing marks the entry reversed, keeping it', reversed.status === 200 && reversed.json.reversed_at !== null && reversed.json.amount === '300.00')
  const allEntries = (await a.get('/api/books/entries')).json
  const reversal = allEntries.find((e) => e.reversal_of_id === rent.json.id)
  record('the reversal has every line swapped', !!reversal && linesOf(reversal) === '1000:300.00/0.00 5000:0.00/300.00', reversal && linesOf(reversal))
  bal = await balances()
  record('after the reversal the safe is back to 1300 and rent to 0', bal['1000'] === '1300.00' && bal['5000'] === '0.00', `${bal['1000']} ${bal['5000']}`)
  const reverseTwice = await a.post(`/api/books/entries/${rent.json.id}/reverse`, { reason: 'Again' })
  record('an entry cannot be reversed twice', reverseTwice.status === 400)
  const reverseReversal = await a.post(`/api/books/entries/${reversal.id}/reverse`, { reason: 'Undo the undo' })
  record('a reversal cannot itself be reversed', reverseReversal.status === 400)
  const noReason = await a.post(`/api/books/entries/${transfer.json.id}/reverse`, {})
  record('a reversal needs a reason', noReason.status === 400)

  // ---- payments: in the books at most once; a change on the Payments page reverses the entry ----
  const payment = await a.post('/api/payments', { project_id: p2.projectId, invoice_id: null, payment_date: today, amount: 400, reason: 'Fee received', method: 'bank_transfer' })
  let toPost = (await a.get('/api/books/payments-to-post')).json
  record('a payment saved on the Payments page waits to be put in the books', payment.status === 201 && toPost.some((p) => p.id === payment.json.id), `to post=${toPost.length}`)
  record('a fee entered in Books itself is not on that list', !toPost.some((p) => p.id === designFee.json.payment_id))
  const posted = await a.post(`/api/books/payments-to-post/${payment.json.id}`, { money_account_id: bank, category_id: catDesign })
  record('posting the payment makes one entry linked to it', posted.status === 201 && posted.json.payment_id === payment.json.id && posted.json.amount === '400.00')
  const postedTwice = await a.post(`/api/books/payments-to-post/${payment.json.id}`, { money_account_id: bank, category_id: catDesign })
  record('the same payment cannot be posted twice', postedTwice.status === 400, `status=${postedTwice.status}`)
  const liveForPayment = async (paymentId) =>
    (await db.query('select count(*)::int as n from books_entries where payment_id = $1 and reversal_of_id is null and reversed_at is null', [paymentId])).rows[0].n
  record('exactly one live entry exists for the payment', (await liveForPayment(payment.json.id)) === 1)
  const twoLive = await refusedByDatabase(`
    begin;
    insert into books_entries (organization_id, entry_date, kind, amount, description, payment_id) values (${A.orgId}, current_date, 'money_in', 400, 'second posting', ${payment.json.id});
    insert into books_entry_lines (organization_id, entry_id, account_id, debit) values (${A.orgId}, currval(pg_get_serial_sequence('books_entries', 'id')), ${bank}, 400);
    insert into books_entry_lines (organization_id, entry_id, account_id, credit) values (${A.orgId}, currval(pg_get_serial_sequence('books_entries', 'id')), ${feeIncome}, 400);
    commit;`)
  record('the database itself refuses a second live entry for one payment', !!twoLive && /unique|duplicate/i.test(twoLive))

  const corrected = await a.put(`/api/payments/${payment.json.id}`, { project_id: p2.projectId, invoice_id: null, payment_date: today, amount: 450, reason: 'Fee received', method: 'bank_transfer' })
  toPost = (await a.get('/api/books/payments-to-post')).json
  record(
    'correcting the payment reverses its entry and puts it back on the list',
    corrected.status === 200 && (await liveForPayment(payment.json.id)) === 0 && toPost.some((p) => p.id === payment.json.id && p.amount === '450.00'),
    `status=${corrected.status}`
  )
  const repost = await a.post(`/api/books/payments-to-post/${payment.json.id}`, { money_account_id: bank, category_id: catDesign })
  record('the corrected payment is posted again, once, with the new amount', repost.status === 201 && repost.json.amount === '450.00' && (await liveForPayment(payment.json.id)) === 1)
  const cancelled = await a.post(`/api/payments/${payment.json.id}/cancel`, { reason: 'Entered by mistake' })
  toPost = (await a.get('/api/books/payments-to-post')).json
  record('cancelling the payment reverses its entry; a cancelled payment is never listed', cancelled.status === 200 && (await liveForPayment(payment.json.id)) === 0 && !toPost.some((p) => p.id === payment.json.id))
  bal = await balances()
  record('after all that the bank and the fees are unchanged by the cancelled payment', bal['1010'] === '1200.00' && bal['4000'] === '1000.00', `${bal['1010']} ${bal['4000']}`)

  const unpost = await a.post(`/api/books/entries/${designFee.json.id}/reverse`, { reason: 'Posted to the wrong account' })
  toPost = (await a.get('/api/books/payments-to-post')).json
  const stillActive = (await a.get(`/api/payments/${designFee.json.payment_id}`)).json
  record('reversing a fee entry in Books leaves its payment alone and lists it to post again', unpost.status === 200 && stillActive.cancelled_at === null && toPost.some((p) => p.id === designFee.json.payment_id))

  // ---- locks ----
  const old = pastMonth(4)
  const lockDay = pastMonth(3)
  const lastMonth = pastMonth(1)
  const beforeLock = await a.post('/api/books/money-in', { entry_date: old.day, money_account_id: safe, category_id: catPartners, amount: 50, description: 'Old money' })
  record('with nothing locked, an old date is accepted', beforeLock.status === 201)
  const setLock = await a.put('/api/books/locked-through', { locked_through: lockDay.day })
  record('the start-of-books lock date is set', setLock.status === 200 && setLock.json.locked_through === lockDay.day)
  const intoLocked = await a.post('/api/books/money-in', { entry_date: old.day, money_account_id: safe, category_id: catPartners, amount: 50, description: 'Into locked history' })
  record('nothing can be posted on or before the lock date', intoLocked.status === 409, `status=${intoLocked.status}`)
  const onLockDay = await a.post('/api/books/money-in', { entry_date: lockDay.day, money_account_id: safe, category_id: catPartners, amount: 50, description: 'On the lock day' })
  record('the lock date itself is locked', onLockDay.status === 409)
  const reverseLocked = await a.post(`/api/books/entries/${beforeLock.json.id}/reverse`, { reason: 'Too late' })
  record('an entry in the locked history cannot be reversed', reverseLocked.status === 409, `status=${reverseLocked.status}`)
  const lockBack = await a.put('/api/books/locked-through', { locked_through: old.day })
  const lockSetAgain = await a.put('/api/books/locked-through', { locked_before: new Date(Date.parse(lockDay.day) + 86400000).toISOString().slice(0, 10) })
  record('with no import loaded the start date can move back, and is set again as "locked before" a day', lockBack.status === 200 && lockBack.json.locked_through === old.day && lockSetAgain.status === 200 && lockSetAgain.json.locked_through === lockDay.day, `${lockBack.status} ${lockSetAgain.status} ${lockSetAgain.json?.locked_through}`)
  const lockedInDb = await refusedByDatabase(`
    begin;
    insert into books_entries (organization_id, entry_date, kind, amount, description) values (${A.orgId}, '${old.day}', 'money_in', 10, 'locked');
    commit;`)
  record('the database itself refuses an entry in the locked history', !!lockedInDb && lockedInDb.includes('BOOKS_PERIOD_LOCKED'))

  const inLastMonth = await a.post('/api/books/money-in', { entry_date: lastMonth.day, money_account_id: safe, category_id: catPartners, amount: 70, description: 'Last month' })
  const paymentLastMonth = await a.post('/api/payments', { project_id: p2.projectId, invoice_id: null, payment_date: lastMonth.day, amount: 90, reason: 'Fee last month', method: 'cash' })
  const postedLastMonth = await a.post(`/api/books/payments-to-post/${paymentLastMonth.json.id}`, { money_account_id: safe, category_id: catDesign })
  record('an open month accepts entries', inLastMonth.status === 201 && postedLastMonth.status === 201)
  const lockThisMonth = await a.post(`/api/books/locks/${today.slice(0, 7)}`, {})
  record('a month that is not over cannot be locked', lockThisMonth.status === 400, `status=${lockThisMonth.status}`)
  const lock = await a.post(`/api/books/locks/${lastMonth.month}`, {})
  record('last month is locked', lock.status === 201 && lock.json.months.some((m) => m.month === lastMonth.month), `status=${lock.status}`)
  const lockAgain = await a.post(`/api/books/locks/${lastMonth.month}`, {})
  record('a month cannot be locked twice', lockAgain.status === 400)
  const intoLockedMonth = await a.post('/api/books/money-in', { entry_date: lastMonth.day, money_account_id: safe, category_id: catPartners, amount: 5, description: 'Into a locked month' })
  record('a locked month refuses new entries', intoLockedMonth.status === 409)
  const reverseInLockedMonth = await a.post(`/api/books/entries/${inLastMonth.json.id}/reverse`, { reason: 'Too late' })
  record('a locked month refuses reversals', reverseInLockedMonth.status === 409)
  const correctInLockedMonth = await a.put(`/api/payments/${paymentLastMonth.json.id}`, { project_id: p2.projectId, invoice_id: null, payment_date: lastMonth.day, amount: 95, reason: 'Fee last month', method: 'cash' })
  const paymentAfter = (await a.get(`/api/payments/${paymentLastMonth.json.id}`)).json
  record('a payment posted in a locked month can no longer be corrected', correctInLockedMonth.status === 409 && paymentAfter.amount === '90.00', `status=${correctInLockedMonth.status} amount=${paymentAfter.amount}`)
  const cancelInLockedMonth = await a.post(`/api/payments/${paymentLastMonth.json.id}/cancel`, { reason: 'Too late' })
  record('...nor cancelled', cancelInLockedMonth.status === 409 && (await a.get(`/api/payments/${paymentLastMonth.json.id}`)).json.cancelled_at === null)
  const latePayment = await a.post('/api/payments', { project_id: p2.projectId, invoice_id: null, payment_date: lastMonth.day, amount: 33, reason: 'Entered late', method: 'cash' })
  toPost = (await a.get('/api/books/payments-to-post')).json
  record('a payment entered late into a locked month is listed as locked', toPost.some((p) => p.id === latePayment.json.id && p.locked === true))
  const postLate = await a.post(`/api/books/payments-to-post/${latePayment.json.id}`, { money_account_id: safe, category_id: catDesign })
  record('...and cannot be posted while the month is locked', postLate.status === 409)
  const reopenNoReason = await a.post(`/api/books/locks/${lastMonth.month}/reopen`, { reason: '   ' })
  record('a month is not reopened without a written reason', reopenNoReason.status === 400 && (await a.get("/api/books/locks")).json.months.some((m) => m.month === lastMonth.month), `status=${reopenNoReason.status}`)
  const unlock = await a.post(`/api/books/locks/${lastMonth.month}/reopen`, { reason: 'A payment was entered on the wrong day' })
  record('reopening keeps a record that the month was reopened, with the reason', unlock.status === 200 && unlock.json.months.length === 0 && unlock.json.reopened.some((m) => m.month === lastMonth.month && m.reason === 'A payment was entered on the wrong day'), `status=${unlock.status}`)
  const log = unlock.json.log ?? []
  record('the lock log has the lock and the reopening, with who and why', log.some((l) => l.action === 'lock' && l.month === lastMonth.month) && log.some((l) => l.action === 'reopen' && l.month === lastMonth.month && l.reason === 'A payment was entered on the wrong day' && !!l.by && !!l.at), JSON.stringify(log.map((l) => l.action)))
  const tamper = async (sql) => db.query(sql, [A.orgId]).then(() => 'allowed', (err) => String(err.message))
  const changed = await tamper("update books_lock_log set reason = 'rewritten' where organization_id = $1")
  const removed = await tamper('delete from books_lock_log where organization_id = $1')
  record('the database itself refuses to change or delete the lock log', changed.includes('BOOKS_IMMUTABLE') && removed.includes('BOOKS_IMMUTABLE') && (await db.query('select count(*)::int as n from books_lock_log where organization_id = $1', [A.orgId])).rows[0].n === log.length, `${changed} | ${removed}`)
  const afterUnlock = await a.post(`/api/books/entries/${inLastMonth.json.id}/reverse`, { reason: 'Now allowed' })
  record('once reopened, the month can change again', afterUnlock.status === 200)

  // ---- one company never sees or uses another's books ----
  const b = B.admin
  const balancesBefore = JSON.stringify(await balances())
  const bSafe = await account({ code: '1000', name: 'Their safe', kind: 'money', money_type: 'cash' }, b)
  record("company B's accounts list holds only its own account", (await b.get('/api/books/accounts')).json.length === 1)
  record("company B's entries list is empty", (await b.get('/api/books/entries')).json.length === 0)
  record("company B cannot open company A's entry", (await b.get(`/api/books/entries/${transfer.json.id}`)).status === 404)
  record("company B cannot reverse company A's entry", (await b.post(`/api/books/entries/${transfer.json.id}/reverse`, { reason: 'Not mine' })).status === 404)
  record("company B cannot post into company A's account", (await b.post('/api/books/transfers', { entry_date: today, from_account_id: bSafe, to_account_id: bank, amount: 1, description: 'Cross' })).status === 400)
  record("company B cannot use company A's category", (await b.post('/api/books/money-in', { entry_date: today, money_account_id: bSafe, category_id: catPartners, amount: 1, description: 'Cross' })).status === 400)
  record("company B cannot post company A's payment", (await b.post(`/api/books/payments-to-post/${latePayment.json.id}`, { money_account_id: bSafe, category_id: catDesign })).status === 404)
  record("company B cannot change company A's account", (await b.put(`/api/books/accounts/${safe}`, { code: 'X', name: 'Taken', kind: 'money', money_type: 'cash' })).status === 404)
  record("company B cannot make an account for company A's project", (await b.post('/api/books/accounts', { code: '2000', name: 'Their project', kind: 'project', project_id: p1.projectId })).status === 400)
  record("company B's locks are its own", (await b.get('/api/books/locks')).json.locked_through === null)
  record("company A's balances are unchanged by all of that", JSON.stringify(await balances()) === balancesBefore)

  // ---- roles, and the switch ----
  const { listApiRoutes } = require(path.join(h.SERVER_DIR, 'dist', 'middleware', 'auth.js'))
  const { app } = require(path.join(h.SERVER_DIR, 'dist', 'app.js'))
  const booksRoutes = listApiRoutes(app).filter((r) => r.path.startsWith('/api/books'))
  record('every Books route is declared admin-only', booksRoutes.length > 15 && booksRoutes.every((r) => r.allowedRoles.length === 1 && r.allowedRoles[0] === 'admin'), `${booksRoutes.length} routes`)
  const employee = (await h.seedEmployeeLogin(A.orgId)).client
  const call = (client, route) => {
    const url = route.path.replace(':id', '1').replace(':month', '2027-01').replace(':lineId', '1')
    return route.method === 'GET' ? client.get(url) : route.method === 'PUT' ? client.put(url, {}) : route.method === 'DELETE' ? client.del(url) : client.post(url, {})
  }
  const employeeStatuses = []
  const offStatuses = []
  for (const route of booksRoutes) {
    employeeStatuses.push((await call(employee, route)).status)
    offStatuses.push((await call(C.admin, route)).status)
  }
  record('an employee gets 403 on every Books route', employeeStatuses.every((s) => s === 403), [...new Set(employeeStatuses)].join(','))
  record('a company with Books switched off gets 403 on every Books route', offStatuses.every((s) => s === 403), [...new Set(offStatuses)].join(','))
  record('the session says whether Books is on', (await a.get('/api/auth/me')).json.user.booksEnabled === true && (await C.admin.get('/api/auth/me')).json.user.booksEnabled === false)

  // ---- Site Accounts: untouched until archived, then read-only ----
  const divisionBefore = await a.post('/api/site-accounts/divisions', { name: 'Example division' })
  record('with Books on but nothing imported, Site Accounts still accepts changes', divisionBefore.status === 201, `status=${divisionBefore.status}`)
  await db.query('update organizations set site_accounts_archived_at = now() where id = $1', [A.orgId])
  record('once archived, the session says so', (await a.get('/api/auth/me')).json.user.siteAccountsArchived === true)
  record('once archived, Site Accounts can still be read', (await a.get('/api/site-accounts')).status === 200)
  const divisionAfter = await a.post('/api/site-accounts/divisions', { name: 'Another division' })
  record('once archived, Site Accounts refuses changes', divisionAfter.status === 403, `status=${divisionAfter.status}`)
  await db.query('update organizations set books_enabled = false where id = $1', [A.orgId])
  const divisionBooksOff = await a.post('/api/site-accounts/divisions', { name: 'Another division' })
  record('the archive only applies while Books is on', divisionBooksOff.status === 201, `status=${divisionBooksOff.status}`)
  await db.query('update organizations set books_enabled = true where id = $1', [A.orgId])

  await h.checkEveryEntryBalances()
  await h.finish('postings always balance, reversals never edit, a payment is posted at most once, locked periods refuse every change, companies are isolated, and Books is admin-only.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
