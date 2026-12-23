// Books (FEAT-08), bank and Whish statements: zero production connection (see books-harness.cjs).
//
// Uploads invented statements (a csv with money-in and money-out columns, an xlsx with one signed amount column)
// and checks the matching rules: same account, same amount to the cent, same direction, at most 3 days apart,
// each line used once, nearest date first. Then the two leftover lists, the one-click add (by category or as a
// transfer), setting a line aside, matching by hand, what a reversal does to a match, the month close, and that
// one company can never touch another's statements.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-statements-test.cjs

const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')

async function main() {
  const h = await startBooksHarness('books-statements')
  const { record, pastMonth } = h
  const writeXlsxFile = require(path.join(h.SERVER_DIR, 'node_modules', 'write-excel-file', 'node')).default

  const A = await h.seedCompany('Example Studio A')
  const B = await h.seedCompany('Example Studio B')
  const a = A.admin
  const { acc, cat } = await h.seedChart(a)
  const chartB = await h.seedChart(B.admin)
  const p1 = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)

  const month = pastMonth(1).month
  const day = (n) => `${month}-${String(n).padStart(2, '0')}`
  const dmy = (n) => `${String(n).padStart(2, '0')}/${month.slice(5)}/${month.slice(0, 4)}`

  const post = async (url, body) => {
    const res = await a.post(url, body)
    if (res.status !== 201) throw new Error(`${url} failed: ${res.status} ${JSON.stringify(res.json)}`)
    return res.json
  }
  const out = (n, amount, description, account = acc.bank, category = cat.rent) => post('/api/books/money-out', { entry_date: day(n), money_account_id: account, category_id: category, amount, description })
  const lineOn = (entry, account) => entry.lines.find((l) => l.account_id === account).id

  // ---- what is in the books for the bank ----
  const rent = await out(3, 300, 'Office rent')
  const fee = await post('/api/books/money-in', { entry_date: day(5), money_account_id: acc.bank, category_id: cat.designFee, amount: 1000, project_id: p1.projectId, description: 'Design fee' })
  const twinA = await out(10, 50, 'Printing, first')
  const twinB = await out(12, 50, 'Printing, second')
  const tooEarly = await out(1, 200, 'Legal fees')
  const onlyInBooks = await out(20, 75.25, 'Cleaning')
  await out(3, 640, 'Paid from the safe, not the bank', acc.safe)

  // ---- the bank's statement: a csv with a title block, text dates and money-in / money-out columns ----
  const csv = [
    'Example Bank,,,,',
    'Account EX-0001,,,,',
    'Date,Details,Money out,Money in,Balance',
    `,Opening balance,,,"5,000.00"`,
    `${dmy(4)},"Transfer to landlord, rent",300.00,,"4,700.00"`,
    `${dmy(5)},Incoming transfer,,"1,000.00","5,700.00"`,
    `${dmy(11)},Card payment,50.00,,"5,650.00"`,
    `${dmy(13)},Card payment,50.00,,"5,600.00"`,
    `${dmy(5)},Cheque,200.00,,"5,400.00"`,
    `${dmy(15)},Bank charges,7.50,,"5,392.50"`,
    `${dmy(16)},Transfer from wallet,,400.00,"5,792.50"`,
    `${dmy(17)},Refund of rent,,300.00,"6,092.50"`,
    `${dmy(18)},Payment of 640,640.00,,"5,452.50"`,
    ',Closing balance,,,"5,452.50"',
  ].join('\r\n')
  const csvBase64 = Buffer.from(csv, 'utf8').toString('base64')

  const preview = await a.post('/api/books/statements/preview', { account_id: acc.bank, file_base64: csvBase64 })
  const guessed = preview.json?.mapping
  record(
    'the columns are guessed from the title row, wherever it is',
    preview.status === 200 && guessed && guessed.header_row === 3 && guessed.date === 0 && guessed.description === 1 && guessed.amount_mode === 'in_out' && guessed.money_out === 2 && guessed.money_in === 3,
    JSON.stringify(guessed)
  )
  record('the preview counts the dated lines and leaves out the balance rows', preview.json.found.lines === 9 && preview.json.found.skipped === 2, JSON.stringify(preview.json.found && { lines: preview.json.found.lines, skipped: preview.json.found.skipped }))
  record('the preview saved nothing', (await a.get('/api/books/statements')).json.length === 0)

  const upload = await a.post('/api/books/statements', { account_id: acc.bank, file_name: 'example-bank.csv', file_base64: csvBase64, mapping: guessed })
  record('the statement is saved', upload.status === 201 && upload.json.lines.length === 9 && upload.json.period_from === day(4) && upload.json.period_to === day(18), `status=${upload.status} ${JSON.stringify(upload.json?.error ?? '')}`)
  const st = upload.json
  const stId = st.id
  const line = (statement, description, n = 0) => statement.lines.filter((l) => l.description === description)[n]

  record('amounts are read to the cent with their direction', line(st, 'Incoming transfer').amount === '1000.00' && line(st, 'Bank charges').amount === '-7.50' && line(st, 'Transfer to landlord, rent').amount === '-300.00')
  record('same amount one day apart is matched', line(st, 'Transfer to landlord, rent').status === 'matched' && line(st, 'Transfer to landlord, rent').matched_line_id === lineOn(rent, acc.bank))
  record('same amount on the same day is matched', line(st, 'Incoming transfer').matched_line_id === lineOn(fee, acc.bank))
  record(
    'two equal amounts each take their own line in the books, nearest date first',
    line(st, 'Card payment', 0).matched_line_id === lineOn(twinA, acc.bank) && line(st, 'Card payment', 1).matched_line_id === lineOn(twinB, acc.bank),
    `${line(st, 'Card payment', 0).matched_line_id},${line(st, 'Card payment', 1).matched_line_id}`
  )
  record('same amount four days apart is not matched', line(st, 'Cheque').status === 'unmatched')
  record('same amount in the other direction is not matched', line(st, 'Refund of rent').status === 'unmatched')
  record('the same amount on another account is not matched', line(st, 'Payment of 640').status === 'unmatched')
  record(
    '"on the statement, not in the books" lists exactly the leftovers',
    st.not_in_books.map((l) => l.description).sort().join('|') === ['Bank charges', 'Cheque', 'Payment of 640', 'Refund of rent', 'Transfer from wallet'].sort().join('|'),
    st.not_in_books.map((l) => l.description).join('|')
  )
  record(
    '"in the books, not on the statement" lists what the bank never showed in those dates',
    st.not_on_statement.length === 0 && st.totals.statement === '452.50',
    `${st.not_on_statement.map((l) => l.description).join('|')} total=${st.totals.statement}`
  )

  // a second file for later dates shows the entry the first one never had
  const laterCsv = ['Date,Details,Money out,Money in', `${dmy(19)},Something,1.00,`, `${dmy(21)},Something else,2.00,`].join('\n')
  const overlapCsv = ['Date,Details,Money out,Money in', `${dmy(18)},Again,1.00,`].join('\n')
  const overlap = await a.post('/api/books/statements', { account_id: acc.bank, file_name: 'again.csv', file_base64: Buffer.from(overlapCsv).toString('base64'), mapping: { ...guessed, header_row: 1 } })
  record('a second statement over the same dates is refused', overlap.status === 400, `status=${overlap.status}`)
  const laterPreview = await a.post('/api/books/statements/preview', { account_id: acc.bank, file_base64: Buffer.from(laterCsv).toString('base64') })
  record('a file with another layout is not trusted to the remembered columns', laterPreview.json.remembered === false && laterPreview.json.mapping.header_row === 1)
  const samePreview = await a.post('/api/books/statements/preview', { account_id: acc.bank, file_base64: csvBase64 })
  record('the same layout next time needs no mapping again', samePreview.json.remembered === true && JSON.stringify(samePreview.json.mapping) === JSON.stringify(guessed))
  const later = await a.post('/api/books/statements', { account_id: acc.bank, file_name: 'later.csv', file_base64: Buffer.from(laterCsv).toString('base64'), mapping: laterPreview.json.mapping })
  record('"in the books, not on the statement" shows an entry the bank never showed', later.status === 201 && later.json.not_on_statement.length === 1 && later.json.not_on_statement[0].entry_id === onlyInBooks.id && later.json.not_on_statement[0].amount === '-75.25', JSON.stringify(later.json?.not_on_statement))

  // ---- one click to add ----
  const act = (lineRow, action, body) => a.post(`/api/books/statements/${stId}/lines/${lineRow.id}/${action}`, body)
  const addNothing = await act(line(st, 'Bank charges'), 'add', {})
  record('adding needs a category or the other account of a transfer', addNothing.status === 400, `status=${addNothing.status}`)
  const addWrongWay = await act(line(st, 'Bank charges'), 'add', { category_id: cat.designFee, project_id: p1.projectId })
  record('money out on the statement cannot be added with a money-in category', addWrongWay.status === 400, `status=${addWrongWay.status}`)
  const added = await act(line(st, 'Bank charges'), 'add', { category_id: cat.bankCharges })
  const addedLine = added.json && line(added.json, 'Bank charges')
  record('a statement line is added to the books in one click', added.status === 201 && addedLine.status === 'added' && addedLine.entry.entry_date === day(15), `status=${added.status} ${JSON.stringify(added.json?.error ?? '')}`)
  const addedEntry = (await a.get(`/api/books/entries/${addedLine.entry.id}`)).json
  record(
    'the added entry has the statement date and amount and balances',
    addedEntry.kind === 'money_out' && addedEntry.amount === '7.50' && addedEntry.lines.some((l) => l.account_id === acc.bankCharges && l.debit === '7.50') && addedEntry.lines.some((l) => l.account_id === acc.bank && l.credit === '7.50')
  )
  const addedTwice = await act(line(st, 'Bank charges'), 'add', { category_id: cat.bankCharges })
  record('the same line cannot be added twice', addedTwice.status === 400, `status=${addedTwice.status}`)
  const transfer = await act(line(st, 'Transfer from wallet'), 'add', { transfer_account_id: acc.wallet })
  const transferEntry = (await a.get(`/api/books/entries/${line(transfer.json, 'Transfer from wallet').entry.id}`)).json
  record(
    'money that came from another of the company accounts is added as a transfer, never as income',
    transfer.status === 201 && transferEntry.kind === 'transfer' && transferEntry.lines.some((l) => l.account_id === acc.bank && l.debit === '400.00') && transferEntry.lines.some((l) => l.account_id === acc.wallet && l.credit === '400.00')
  )

  // ---- by hand ----
  const wrongAmount = await act(line(st, 'Cheque'), 'match', { entry_line_id: lineOn(rent, acc.bank) })
  record('a line already matched cannot be matched again', wrongAmount.status === 400, `status=${wrongAmount.status}`)
  const otherAmount = await act(line(st, 'Refund of rent'), 'match', { entry_line_id: lineOn(tooEarly, acc.bank) })
  record('matching by hand still needs the same amount and direction', otherAmount.status === 400, `status=${otherAmount.status}`)
  const safeLine = await act(line(st, 'Payment of 640'), 'match', { entry_line_id: (await a.get('/api/books/entries?account_id=' + acc.safe)).json[0].lines.find((l) => l.account_id === acc.safe).id })
  record('matching by hand still needs the same account', safeLine.status === 400, `status=${safeLine.status}`)
  const byHand = await act(line(st, 'Cheque'), 'match', { entry_line_id: lineOn(tooEarly, acc.bank) })
  record('the same amount more than 3 days apart can be matched by hand', byHand.status === 200 && line(byHand.json, 'Cheque').status === 'matched', `status=${byHand.status}`)
  const unmatched = await act(line(st, 'Cheque'), 'unmatch')
  record('a match can be undone', unmatched.status === 200 && line(unmatched.json, 'Cheque').status === 'unmatched')
  await act(line(st, 'Cheque'), 'match', { entry_line_id: lineOn(tooEarly, acc.bank) })
  const ignored = await act(line(st, 'Refund of rent'), 'ignore')
  record('a line can be set aside', ignored.status === 200 && line(ignored.json, 'Refund of rent').status === 'ignored')
  const back = await act(line(st, 'Refund of rent'), 'unignore')
  record('and brought back', back.status === 200 && line(back.json, 'Refund of rent').status === 'unmatched')

  // ---- a reversal frees the statement line; matching again finds the corrected entry ----
  await a.post(`/api/books/entries/${rent.id}/reverse`, { reason: 'Entered in the wrong category' })
  const afterReverse = (await a.get(`/api/books/statements/${stId}`)).json
  record('reversing a matched entry puts its statement line back on "not in the books"', line(afterReverse, 'Transfer to landlord, rent').status === 'unmatched')
  const rentAgain = await out(4, 300, 'Office rent, corrected')
  const rematch = await a.post(`/api/books/statements/${stId}/match`, {})
  record('matching again finds the corrected entry', rematch.status === 200 && line(rematch.json, 'Transfer to landlord, rent').matched_line_id === lineOn(rentAgain, acc.bank))

  // ---- an xlsx statement with real date cells and one signed amount column, for the wallet ----
  const cell = (value, type) => ({ value, type })
  const xlsx = await (
    await writeXlsxFile([
      [cell('Date', String), cell('Description', String), cell('Amount', String)],
      [cell(new Date(`${day(16)}T00:00:00Z`), Date), cell('To the bank', String), cell(-400, Number)],
      [cell(new Date(`${day(17)}T00:00:00Z`), Date), cell('Top up', String), cell(25.5, Number)],
    ].map((row) => row.map((c) => (c.type === Date ? { ...c, format: 'dd/mm/yyyy' } : c))))
  ).toBuffer()
  const xlsxBase64 = Buffer.from(xlsx).toString('base64')
  const walletPreview = await a.post('/api/books/statements/preview', { account_id: acc.wallet, file_base64: xlsxBase64 })
  record('an Excel statement is read and its single amount column recognised', walletPreview.status === 200 && walletPreview.json.mapping.amount_mode === 'single' && walletPreview.json.found.lines === 2, JSON.stringify(walletPreview.json?.mapping ?? walletPreview.json))
  const wallet = await a.post('/api/books/statements', { account_id: acc.wallet, file_name: 'example-wallet.xlsx', file_base64: xlsxBase64, mapping: walletPreview.json.mapping })
  record(
    'the other side of the transfer added from the bank statement matches on the wallet statement',
    wallet.status === 201 && line(wallet.json, 'To the bank').status === 'matched' && line(wallet.json, 'Top up').status === 'unmatched',
    `status=${wallet.status} ${JSON.stringify(wallet.json?.error ?? '')}`
  )

  // ---- files and columns that cannot be used ----
  const bad = async (name, body) => {
    const res = await a.post('/api/books/statements', { account_id: acc.safe, file_name: 'x.csv', file_base64: csvBase64, mapping: guessed, ...body })
    record(name, res.status === 400, `status=${res.status} ${JSON.stringify(res.json?.error ?? '')}`)
  }
  await bad('a statement for an account that is not a money account is refused', { account_id: acc.rent })
  await bad('a file that is not a spreadsheet is refused', { file_base64: Buffer.from([0, 1, 2, 3, 0, 0, 9, 9, 0]).toString('base64') })
  await bad('columns that are not in the file are refused', { mapping: { ...guessed, money_in: 40 } })
  await bad('columns that hold no dated amounts are refused', { mapping: { ...guessed, date: 1 } })
  await bad("another company's account is refused", { account_id: chartB.acc.bank })

  // ---- month close ----
  const lockBlocked = await a.post(`/api/books/locks/${month}`, {})
  record('a month with statement lines still not in the books is not locked without saying so', lockBlocked.status === 409, `status=${lockBlocked.status}`)
  await act(line(st, 'Refund of rent'), 'ignore')
  await act(line(st, 'Payment of 640'), 'ignore')
  for (const l of later.json.lines) await a.post(`/api/books/statements/${later.json.id}/lines/${l.id}/ignore`)
  await a.post(`/api/books/statements/${wallet.json.id}/lines/${line(wallet.json, 'Top up').id}/ignore`)
  const lock = await a.post(`/api/books/locks/${month}`, {})
  record('once every statement line is dealt with, the month locks', lock.status === 201, `status=${lock.status} ${JSON.stringify(lock.json?.error ?? '')}`)
  const lockedChanges = [
    await act(line(st, 'Refund of rent'), 'unignore'),
    await act(line(st, 'Cheque'), 'unmatch'),
    await act(line(st, 'Payment of 640'), 'add', { category_id: cat.rent }),
    await a.del(`/api/books/statements/${stId}`),
  ]
  record('in a locked month no statement line can change and the statement cannot be deleted', lockedChanges.every((r) => r.status === 409), lockedChanges.map((r) => r.status).join(','))
  await a.post(`/api/books/locks/${month}/reopen`, { reason: 'Reopened for the test' })

  // ---- one company never touches another's statements ----
  const b = B.admin
  const foreign = [
    await b.get(`/api/books/statements/${stId}`),
    await b.del(`/api/books/statements/${stId}`),
    await b.post(`/api/books/statements/${stId}/match`, {}),
    await b.post(`/api/books/statements/${stId}/lines/${line(st, 'Cheque').id}/unmatch`),
    await b.post(`/api/books/statements/${stId}/lines/${line(st, 'Payment of 640').id}/add`, { category_id: chartB.cat.rent }),
  ]
  record("another company gets 404 on a statement that isn't theirs", foreign.every((r) => r.status === 404), foreign.map((r) => r.status).join(','))
  record("another company's list is empty", (await b.get('/api/books/statements')).json.length === 0)

  const list = await a.get(`/api/books/statements?account_id=${acc.bank}`)
  record('the list counts matched, unmatched and set-aside lines per statement', list.json.length === 2 && list.json.find((s) => s.id === stId).matched === 7 && list.json.find((s) => s.id === stId).ignored === 2 && list.json.find((s) => s.id === stId).unmatched === 0, JSON.stringify(list.json.map((s) => [s.matched, s.unmatched, s.ignored])))

  const entriesBefore = (await a.get('/api/books/entries')).json.length
  const deleted = await a.del(`/api/books/statements/${stId}`)
  record('deleting a statement removes its lines but nothing from the books', deleted.status === 200 && (await a.get(`/api/books/statements/${stId}`)).status === 404 && (await a.get('/api/books/entries')).json.length === entriesBefore)

  await h.checkEveryEntryBalances()
  await h.finish('statement lines match only the same account, amount and direction within 3 days, each line once; leftovers are listed both ways; adding, setting aside and locking all behave.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
