// Books (FEAT-08), a site cost typed in Books: zero production connection (see books-harness.cjs).
//
// A site cost paid from a project's own account charges the company's fee by itself. On every screen it must count
// the way the imported books count one: the fee is a line of its own of the month, it is part of the project's
// "new entries", and when the site cost is edited or deleted the screens and the reports show the books as they
// stand now, without the line it replaced and without its reversal. Invented data, every figure worked out by hand
// in the comments.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-site-cost-test.cjs

const { startBooksHarness } = require('./books-harness.cjs')

async function main() {
  const h = await startBooksHarness('books-site-cost')
  const { record, today } = h

  const A = await h.seedCompany('Example Studio A')
  const a = A.admin
  const { cat } = await h.seedChart(a)
  // the company's fee on this project's site costs is 10%
  const villa = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
  const post = async (url, body, status = 201) => {
    const res = await a.post(url, body)
    if (res.status !== status) throw new Error(`${url} failed: ${res.status} ${JSON.stringify(res.json)}`)
    return res.json
  }
  const get = async (url) => {
    const res = await a.get(url)
    if (res.status !== 200) throw new Error(`${url} failed: ${res.status} ${JSON.stringify(res.json)}`)
    return res.json
  }
  const site = (await post('/api/books/accounts', { code: '1100', name: 'Example Villa site account', kind: 'money', money_type: 'cash', project_id: villa.projectId })).id
  const month = today.slice(0, 7)

  // what the screens read
  const read = async () => {
    const projects = await get('/api/books/reports/projects')
    const locks = await get('/api/books/locks')
    const list = await get(`/api/books/entries/page?kind=money_out&live_only=1&limit=50`)
    const shown = await get(`/api/books/reports/account-statement?account_id=${site}&live_only=1`)
    const kept = await get(`/api/books/reports/account-statement?account_id=${site}`)
    const accounts = await get('/api/books/reports/money-accounts')
    const ledger = await get(`/api/books/documents/general-ledger?account_id=${site}`)
    const trial = await get('/api/books/reports/trial-balance')
    const rows = ledger.sections.length > 0 ? ledger.sections[0].rows.map((row) => (Array.isArray(row) ? row : row.cells)) : []
    return {
      newEntries: projects.projects.find((row) => String(row.project_id) === villa.projectId)?.since_import,
      lines: locks.open_months.find((row) => row.month === month)?.lines,
      list: { lines: list.lines, total: list.total, fees: list.entries.map((entry) => entry.fee_charged) },
      shown: { lines: shown.lines.map((line) => `${line.money_in}/${line.money_out}`), out: shown.total_out, closing: shown.closing_balance },
      kept: kept.lines.length,
      account: (({ in: moneyIn, out, closing }) => ({ in: moneyIn, out, closing }))(accounts.accounts.find((row) => row.account_id === site)),
      // fee income in the trial balance (an account with no balance is not listed)
      income: trial.accounts.filter((row) => row.kind === 'income').reduce((total, row) => total + Number(row.credit) - Number(row.debit), 0),
      ledger: { rows: rows.length, reversal: rows.some((row) => /reversal/i.test(JSON.stringify(row))), closing: rows.find((row) => row[1] === 'Closing balance') ?? [] },
    }
  }
  const text = (value) => JSON.stringify(value)

  // 5,000 of the client's money comes into the project's account
  await post('/api/books/money-in', { entry_date: today, money_account_id: site, category_id: cat.siteMoney, amount: 5000, description: 'Site money from the client', project_id: villa.projectId })
  const before = await read()
  record('before any site cost: one line this month, nothing new for the project', before.lines === 1 && Number(before.newEntries) === 0, text(before))

  // ---- a site cost of 800 typed in Books: fee 10% = 80 ----
  const cost = await post('/api/books/money-out', { entry_date: today, money_account_id: site, category_id: cat.siteCosts, amount: 800, description: 'Example tiles', project_id: villa.projectId, external_ref: null, supplier_id: null, employee_id: null, counterparty_name: 'Example Supplier' })
  record('the fee is charged with the site cost: 10% of 800 = 80', Number(cost.fee_amount) === 80 && Number(cost.fee_percent) === 10, `${cost.fee_amount} at ${cost.fee_percent}`)
  const typed = await read()
  record('the fee counts as a line of its own: the month has 3 lines (money in, site cost, fee)', typed.lines === 3, text(typed.lines))
  record("the fee charged is part of the project's new entries: 80", Number(typed.newEntries) === 80, text(typed.newEntries))
  record('Money out lists the site cost once, 800, with its fee of 80', typed.list.lines === 1 && Number(typed.list.total) === 800 && typed.list.fees.length === 1 && Number(typed.list.fees[0]) === 80, text(typed.list))
  record('the fee is income of the company: 80 in the trial balance', typed.income === 80, text(typed.income))
  record("the project's account: in 5,000, out 800, 4,200 left", Number(typed.account.in) === 5000 && Number(typed.account.out) === 800 && Number(typed.account.closing) === 4200, text(typed.account))

  // ---- the amount is changed to 1,200: the fee follows, 120 ----
  const edited = await post(`/api/books/entries/${cost.id}/correct`, { amount: 1200 }, 200)
  record('the fee follows the new amount: 10% of 1,200 = 120', Number(edited.fee_amount) === 120, `${edited.fee_amount}`)
  const changed = await read()
  record('after the edit the month still has 3 lines, and the fee income is 120', changed.lines === 3 && changed.income === 120, text([changed.lines, changed.income]))
  record("after the edit the project's new entries are 120", Number(changed.newEntries) === 120, text(changed.newEntries))
  record('after the edit Money out lists one line of 1,200 with a fee of 120', changed.list.lines === 1 && Number(changed.list.total) === 1200 && Number(changed.list.fees[0]) === 120, text(changed.list))
  record("after the edit the account shows two lines only (5,000 in, 1,200 out), 3,800 left", text(changed.shown.lines) === text(['5000.00/0.00', '0.00/1200.00']) && Number(changed.shown.out) === 1200 && Number(changed.shown.closing) === 3800, text(changed.shown))
  record('the line first entered and its reversal stay in the books (4 lines kept), they are only not shown', changed.kept === 4, text(changed.kept))
  record("after the edit the accounts list says in 5,000, out 1,200, 3,800 left", Number(changed.account.in) === 5000 && Number(changed.account.out) === 1200 && Number(changed.account.closing) === 3800, text(changed.account))
  record('after the edit the general ledger of the account has no reversal, and closes on debits 5,000 and credits 1,200', !changed.ledger.reversal && changed.ledger.closing[3] === '$5,000.00' && changed.ledger.closing[4] === '$1,200.00' && changed.ledger.closing[5] === '$3,800.00', text(changed.ledger))

  // ---- the fee is taken off on its own, then the site cost is edited: the fee is charged again ----
  const bare = await post(`/api/books/entries/${edited.id}/correct`, { remove_fee: true }, 200)
  record('the fee can be taken off on its own: the site cost stays, 1,200, with no fee', Number(bare.amount) === 1200 && Number(bare.fee_amount ?? 0) === 0, `${bare.amount} ${bare.fee_amount}`)
  const again = await post(`/api/books/entries/${bare.id}/correct`, { description: 'Example tiles, second delivery' }, 200)
  record('editing that site cost charges the fee again: 10% of 1,200 = 120', Number(again.fee_amount) === 120 && Number(again.fee_percent) === 10, `${again.fee_amount} at ${again.fee_percent}`)
  // ---- the project's rate is changed to 15%, then the site cost is edited: the rate of the day, 15% of 1,000 = 150 ----
  const rate = await a.put(`/api/books/projects/${villa.projectId}/fee-settings`, { fee_percent: 15, fees_count_as: 'contracting' })
  if (rate.status !== 200) throw new Error(`the rate was not changed: ${rate.status} ${JSON.stringify(rate.json)}`)
  const rated = await post(`/api/books/entries/${again.id}/correct`, { amount: 1000 }, 200)
  record("an edit charges the fee at the project's rate of the day: 15% of 1,000 = 150", Number(rated.fee_amount) === 150 && Number(rated.fee_percent) === 15, `${rated.fee_amount} at ${rated.fee_percent}`)
  const later = await read()
  record('after these edits there is still one site cost: 3 lines this month, 150 new for the project, 4,000 left in the account', later.lines === 3 && Number(later.newEntries) === 150 && later.income === 150 && later.list.lines === 1 && Number(later.shown.closing) === 4000 && later.shown.lines.length === 2, text(later))
  // undoing the last edit puts the line back as it was: 1,200 at the 10% it had
  const corrections = await get('/api/books/corrections')
  const last = (corrections.corrections ?? corrections).find((row) => String(row.replacement_entry_id ?? row.replacement?.id) === String(rated.id))
  const undone = last ? await post(`/api/books/corrections/${last.id}/undo`, {}, 200) : null
  record('a correction undone puts the line back at the rate it had: 10% of 1,200 = 120', undone !== null && Number(undone.amount) === 1200 && Number(undone.fee_amount) === 120 && Number(undone.fee_percent) === 10, text(undone && [undone.amount, undone.fee_amount, undone.fee_percent]))

  // ---- the site cost is deleted: everything is as it was ----
  const removed = await a.post(`/api/books/entries/${undone.id}/reverse`, { reason: 'Deleted', cancel_payment: true })
  if (removed.status >= 300) throw new Error(`the delete failed: ${removed.status} ${JSON.stringify(removed.json)}`)
  const gone = await read()
  record('after the delete the month has 1 line again and the project has nothing new', gone.lines === 1 && Number(gone.newEntries) === 0, text([gone.lines, gone.newEntries]))
  record('after the delete Money out lists nothing', gone.list.lines === 0 && Number(gone.list.total) === 0, text(gone.list))
  record("after the delete the account shows the money in only, 5,000 left", text(gone.shown.lines) === text(['5000.00/0.00']) && Number(gone.shown.closing) === 5000 && Number(gone.account.out) === 0 && Number(gone.account.in) === 5000, text([gone.shown, gone.account]))
  record('after the delete the general ledger of the account closes on debits 5,000 and no credit', !gone.ledger.reversal && gone.ledger.closing[3] === '$5,000.00' && gone.ledger.closing[5] === '$5,000.00', text(gone.ledger))
  record('after the delete no fee income is left in the trial balance', gone.income === 0, text(gone.income))

  await h.checkEveryEntryBalances()
  await h.finish('a site cost typed in Books counts its fee as a line and as a new entry of the project, and an edited or deleted one shows as the books stand now.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
