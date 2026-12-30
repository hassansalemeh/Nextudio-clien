// Books (FEAT-08): every figure on every screen of the admin's demo, against Books loaded from the same data.
// Zero production connection (see books-harness.cjs): the real server runs against an in-memory database, and
// nothing here reads server/.env.
//
// What it does:
//   1. runs the admin's demo page as it is (books-demo-live.cjs) and reads every screen of it: the tiles, the bars,
//      the tables, the amounts written in notes and sentences;
//   2. loads Books, in memory, from the demo's own data with the real import, and makes the demo's saved receipts;
//   3. asks Books' own API for the figure that stands in the same place, and compares the two to the cent;
//   4. prints how many figures agree per screen, and every figure that does not, with both values;
//   5. types the same new site cost into both (the demo's own Money out form, and Books' Money out the way its
//      screen saves it): $1,000 paid today from the first project account to the first supplier. Then it reads every
//      screen of both again and compares every figure once more. A site cost typed in Books must do to every screen
//      what the same site cost typed in the demo does. Both lines live in memory only;
//   6. changes the amount of that site cost in both (Edit, as each screen does it) and compares every figure again:
//      the fee must follow the new amount;
//   7. deletes that site cost in both and compares every figure a last time: everything must be as it was.
//
// A figure is an amount, a count ("15 lines") or a number of a document. A cell the demo leaves empty must be
// nothing or zero in Books; those are counted apart. An amount that is only wording typed into the demo page (not
// worked out from its data) is looked for among Books' figures of that screen, and listed when Books has no such
// figure.
//
// The admin's files stay OUTSIDE the repository (by default the folder "books-import" next to the repo folder, with
// the demo in "demo-live" inside it). Nothing of them is written anywhere: the result is printed, and saved only
// where --out says (never inside the repository).
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-demo-check.cjs [--files <folder>] [--demo <folder>] [--port <number>]
//        [--out <file.json>] [--with-decisions] [--all]
//   --port            the port of the in-memory server (4100 unless given)
//   --with-decisions  The demo wins: Books is loaded as the demo has its books. With this flag the admin's decisions
//                     that change a figure or a number (ledger-decisions.csv, invoice-numbers.csv) are applied too,
//                     to see what they change against the demo
//   --all             print every figure, not only those that differ
//   --site-cost       the amount of the site cost typed into both for steps 5 to 7 (1000 unless given; step 6
//                     changes it to one and a half times that)
//   --no-site-cost    leave steps 5 to 7 out
// Exit code: 0 when every figure agrees, 1 when one does not.

const fs = require('fs')
const path = require('path')

const live = require('./books-demo-live.cjs')
live.refuseRealDatabase()

const { REPO_ROOT, inside } = live
const { startBooksHarness } = require('./books-harness.cjs')

const OPTIONS = ['--files', '--demo', '--port', '--out', '--site-cost']
const FLAGS = ['--with-decisions', '--all', '--no-site-cost']

function readArguments(argv) {
  const values = {}
  for (let index = 0; index < argv.length; index++) {
    if (FLAGS.includes(argv[index])) values[argv[index]] = true
    else if (OPTIONS.includes(argv[index]) && argv[index + 1] !== undefined) values[argv[index]] = argv[++index]
    else return null
  }
  return values
}

const { Result, check, report: printReport } = require('./books-figure-check.cjs')

async function main() {
  const args = readArguments(process.argv.slice(2))
  if (!args) throw new Error(`Usage: run-books-demo-check.cjs ${OPTIONS.map((name) => `[${name} <value>]`).join(' ')} ${FLAGS.map((name) => `[${name}]`).join(' ')}`)
  const port = Number(args['--port'] ?? 4100)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be a port number')
  const folder = path.resolve(args['--files'] ?? path.join(REPO_ROOT, '..', 'books-import'))
  const demoFolder = path.resolve(args['--demo'] ?? path.join(folder, 'demo-live'))
  for (const place of [folder, demoFolder]) {
    if (!fs.existsSync(place)) throw new Error(`Not found: ${place} (give the folder of the admin's files with --files, the demo's with --demo)`)
    if (inside(REPO_ROOT, place)) throw new Error(`${place} is inside the repository: the admin's files must stay outside it`)
  }
  const outFile = args['--out'] ? path.resolve(args['--out']) : null
  if (outFile && inside(REPO_ROOT, outFile)) throw new Error('--out must be a file outside the repository: the result holds real figures')

  const demo = await live.openDemo(demoFolder)
  const book = live.sheetsFromDemo(demo)
  const receipts = live.receiptsFromDemo(demo)
  const screens = live.screensFromDemo(demo)
  const nextNumbers = live.nextNumbersFromDemo(demo)

  // the server's own request log would bury the result
  const print = console.log
  console.log = (...parts) => {
    if (!/^(GET|POST|PUT|PATCH|DELETE) \//.test(String(parts[0]))) print(...parts)
  }
  const h = await startBooksHarness('books-check', { port })
  const loaded = await live.loadCompany(h, book, folder, { decisions: Boolean(args['--with-decisions']), nextNumbers })
  if (!loaded.result.applied) {
    h.log(`The books were NOT loaded (${loaded.result.problems.length} problem(s)):`)
    for (const problem of loaded.result.problems.slice(0, 20)) h.log(`  - ${problem}`)
    process.exit(1)
  }
  const made = await live.loadReceipts(h, loaded.company, receipts)

  const cache = new Map()
  const api = async (url) => {
    if (!cache.has(url)) {
      const res = await loaded.company.admin.get(url)
      if (res.status !== 200) throw new Error(`${url} answered ${res.status}: ${JSON.stringify(res.json).slice(0, 200)}`)
      cache.set(url, res.json)
    }
    return cache.get(url)
  }
  const today = new Date().toISOString().slice(0, 10)
  // the demo's lists open on the period from the start of its open books to today
  const start = String(demo.ask('typeof START === "string" ? START : ""')) || `${today.slice(0, 7)}-01`
  const context = { api, demo, receipts: made, today, year: Number(today.slice(0, 4)), range: `from=${start}&to=${today}` }
  const result = new Result()
  await check({ ...context, screens, result })

  const report = (title, one) => printReport(print, title, one, { all: Boolean(args['--all']) })

  print('')
  print(`Books against the admin's demo, both from the data in ${demoFolder}`)
  print(`Period of the lists: ${start} to ${today}.${args['--with-decisions'] ? " The admin's decisions on ledger lines and invoice numbers were APPLIED." : ''}`)
  for (const note of loaded.result.notes.filter((entry) => /admin's decision/.test(entry))) print(`  applied: ${note}`)
  for (const receipt of made.skipped) print(`  receipt ${receipt.number} was not made: ${receipt.reason}`)
  const differing = report('1. As the books are', result)

  // ---- the same new site cost typed into both ----
  let typed = null
  let after = null
  let differingAfter = []
  let changed = null
  let differingChanged = []
  let deleted = null
  let differingDeleted = []
  if (!args['--no-site-cost']) {
    const amount = Number(args['--site-cost'] ?? 1000)
    if (!(amount > 0)) throw new Error('--site-cost must be an amount above zero')
    const choice = live.siteCostChoice(demo)
    // how many lines the general ledger of each account has in the demo, before and after: the accounts whose
    // ledger grows are the ones the new line posts to
    const ledgerSizes = () => JSON.parse(demo.ask('(function(){const before=REPS.r,account=REPS.acc,sizes={};REPS.r="gl";for(const p of GL())if(!(p.code in sizes)){REPS.acc=p.code;sizes[p.code]=REPF.gl[1]().rows.length}REPS.r=before;REPS.acc=account;return JSON.stringify(sizes)})()'))
    const sizesBefore = ledgerSizes()
    const description = 'Site cost typed for the check'
    // the demo takes a date from the start of its open books on
    const date = today < start ? start : today
    const answer = await live.typeMoneyOut(demo, { date, account: choice.account, category: choice.category, project: choice.project, who: choice.supplier, amount, description })
    // Books: what its Money out screen sends when the same is picked there
    const admin = loaded.company.admin
    const accounts = (await admin.get('/api/books/accounts')).json
    const place = accounts.filter((account) => account.kind === 'money' && account.project_id !== null && account.name === choice.accountName)
    if (place.length !== 1) throw new Error(`Books has ${place.length} project accounts named like the demo's first project account`)
    const categories = (await admin.get('/api/books/categories')).json
    const category = categories.find((entry) => entry.direction === 'out' && entry.to_project_account && entry.is_active)
    if (!category) throw new Error('Books offers no site-cost category on Money out')
    const suppliers = (await admin.get('/api/books/suppliers')).json.suppliers.filter((supplier) => supplier.name === choice.supplier)
    if (suppliers.length !== 1) throw new Error(`Books has ${suppliers.length} suppliers named like the demo's first supplier`)
    // (the division: the one Books' form fills in when the account, the category and who are picked)
    const guessed = await admin.get(`/api/books/divisions/guess?account_id=${place[0].id}&category_id=${category.id}&supplier_id=${suppliers[0].id}`)
    if (guessed.status !== 200) throw new Error(`Books did not work out the division: ${guessed.status} ${JSON.stringify(guessed.json).slice(0, 300)}`)
    const saved = await admin.post('/api/books/money-out', { entry_date: date, money_account_id: place[0].id, category_id: category.id, amount, project_id: place[0].project_id, description, external_ref: null, supplier_id: suppliers[0].id, employee_id: null, counterparty_name: null, division: guessed.json.division })
    if (saved.status !== 201) throw new Error(`Books did not save the site cost: ${saved.status} ${JSON.stringify(saved.json).slice(0, 300)}`)
    typed = { amount, date, demo_answer: answer.message, demo_lines: answer.added, demo_fee_percent: choice.percent, books_fee: Number(saved.json.fee_amount ?? 0), books_fee_percent: Number(saved.json.fee_percent ?? 0) }
    const sizesAfter = ledgerSizes()
    const ledgers = Object.keys(sizesAfter).filter((code) => sizesAfter[code] !== (sizesBefore[code] ?? 0))
    typed.ledgers = ledgers
    cache.clear()
    after = new Result()
    await check({ ...context, screens: live.screensFromDemo(demo), result: after, ledgers })
    // what the two said when the line was saved
    after.figure('out', 'the fee charged when the site cost was saved', String(Math.round(amount * choice.percent) / 100), typed.books_fee)
    after.figure('out', 'the fee percent of the project account', String(choice.percent), typed.books_fee_percent)
    after.text('out', 'the division both forms picked for the site cost', answer.division || 'none', saved.json.division || 'none', 'the two forms do not pick the same division')
    print('')
    print(`The demo answered: ${answer.message.replace(/\$[\d,.]+/g, '$…')} (${answer.added} line(s) added)`)
    differingAfter = report(`2. After the same site cost of ${amount} typed into both (first project account, first supplier, ${date})`, after)

    // ---- the amount of that site cost changed in both: the fee must follow ----
    const more = Math.round(amount * 150) / 100
    await live.changeMoneyOutAmount(demo, answer.id, more)
    // Books: what its Money out screen sends when Edit is pressed, the amount changed and the form saved
    const corrected = await admin.post(`/api/books/entries/${saved.json.id}/correct`, { amount: more })
    if (corrected.status >= 300) throw new Error(`Books did not change the site cost: ${corrected.status} ${JSON.stringify(corrected.json).slice(0, 300)}`)
    typed.changed_to = more
    typed.books_fee_after_change = Number(corrected.json.fee_amount ?? 0)
    cache.clear()
    changed = new Result()
    await check({ ...context, screens: live.screensFromDemo(demo), result: changed, ledgers })
    changed.figure('out', 'the fee charged when the changed site cost was saved', String(Math.round(more * choice.percent) / 100), typed.books_fee_after_change)
    differingChanged = report(`3. After the amount of that site cost is changed to ${more} in both`, changed)

    // ---- that site cost deleted in both: everything must be as it was ----
    typed.demo_lines_deleted = await live.deleteMoneyOut(demo, answer.id)
    // Books: what its Money out screen sends when Delete is pressed
    const removed = await admin.post(`/api/books/entries/${corrected.json.id}/reverse`, { reason: 'Deleted', cancel_payment: true })
    if (removed.status >= 300) throw new Error(`Books did not delete the site cost: ${removed.status} ${JSON.stringify(removed.json).slice(0, 300)}`)
    cache.clear()
    deleted = new Result()
    await check({ ...context, screens: live.screensFromDemo(demo), result: deleted, ledgers })
    differingDeleted = report('4. After that site cost is deleted in both', deleted)
  }
  demo.close()

  if (outFile) {
    const part = (one, list) => ({ agree: one.figures.length - list.length, total: one.figures.length, blanks: one.blanks, figures: one.figures })
    fs.writeFileSync(outFile, JSON.stringify({ demo: demoFolder, from: start, to: today, decisions: Boolean(args['--with-decisions']), ...part(result, differing), after_site_cost: after ? { typed, ...part(after, differingAfter) } : null, after_change: changed ? part(changed, differingChanged) : null, after_delete: deleted ? part(deleted, differingDeleted) : null }, null, 1))
    print(`\nSaved to ${outFile}`)
  }
  process.exit(differing.length + differingAfter.length + differingChanged.length + differingDeleted.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error.stack ?? error.message ?? error)
  process.exit(1)
})
