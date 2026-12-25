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

// ---- reading figures ----

// "$1,234.50", "-$2,000", "1,500", "45" -> whole cents; null when the text is not one number
function centsOf(text) {
  const match = /^([-−])?\$?([-−])?([\d,]*\.?\d+)$/.exec(String(text ?? '').replace(/\s/g, ''))
  if (!match) return null
  const value = Math.round(Number(match[3].replace(/,/g, '')) * 100)
  return match[1] || match[2] ? -value : value
}
const booksCents = (value) => (value === null || value === undefined || value === '' ? null : Math.round(Number(value) * 100))
const shown = (cents) => (cents === null ? 'nothing' : (cents / 100).toFixed(2))
const AMOUNTS = /[-−]?\$[\d,]*\.?\d+/g
const sum = (values) => values.reduce((total, value) => total + value, 0)

class Result {
  constructor() {
    this.figures = []
    this.blanks = { agree: 0, total: 0 }
    this.handled = new WeakSet()
  }
  add(screen, where, demo, books, ok, why) {
    this.figures.push({ screen, where, demo, books, ok, why: ok ? '' : why || '' })
  }
  // an amount or a count of the demo against Books' value (in the unit Books gives: "12.50", 3)
  figure(screen, where, demoText, booksValue, why) {
    const demo = centsOf(demoText)
    const books = booksCents(booksValue)
    this.add(screen, where, demoText, books === null ? 'nothing' : shown(books), demo !== null && books !== null && demo === books, why ?? (books === null ? 'Books has no figure in this place' : ''))
  }
  text(screen, where, demoText, booksText, why) {
    this.add(screen, where, demoText, booksText ?? 'nothing', booksText !== null && booksText !== undefined && String(demoText).trim() === String(booksText).trim(), why)
  }
  // a cell the demo leaves empty: Books must have nothing or zero there
  blank(screen, where, booksValue) {
    const books = booksCents(booksValue)
    this.blanks.total++
    if (books === null || books === 0) this.blanks.agree++
    else this.add(screen, where, '(empty)', shown(books), false, 'the demo shows nothing here')
  }
  // one cell of a demo table: a figure, or an empty cell
  cell(screen, where, cell, booksValue, why) {
    if (!cell) return
    this.handled.add(cell)
    const text = cell.input !== null && cell.input !== undefined ? cell.input : cell.text
    if (String(text).trim() === '') this.blank(screen, where, booksValue)
    else this.figure(screen, where, text, booksValue, why)
  }
  item(screen, where, item, booksValue, why) {
    this.handled.add(item)
    this.figure(screen, where, item.text, booksValue, why)
  }
  // every "$ amount" written in a piece of text: Books must have that figure among those of the screen
  amountsIn(screen, where, text, candidates) {
    for (const found of String(text).match(AMOUNTS) ?? []) {
      const demo = centsOf(found)
      const same = candidates.find((candidate) => candidate.cents !== null && Math.abs(candidate.cents) === Math.abs(demo))
      this.add(screen, `${where}: "${found}" in the wording`, found, same ? `${shown(same.cents)} (${same.name})` : 'nothing', Boolean(same), 'an amount typed into the wording of the demo page: Books has no such figure on this screen')
    }
  }
}

// ---- the screens ----

const tablesOf = (items) => items.filter((item) => item.type === 'table')
const column = (table, pattern) => table.head.findIndex((heading) => pattern.test(heading))
const labelOf = (row) => (row.cells.find((cell) => cell.text !== '') ?? { text: '' }).text
const rowName = (row) => row.cells[0]?.text ?? ''

async function check(context) {
  const { api, demo, screens, result, range, year, today } = context
  const candidates = {}
  const accounts = await api('/api/books/accounts')
  const moneyAccounts = accounts.filter((account) => account.kind === 'money')
  const accountNamed = (name) => {
    const found = moneyAccounts.filter((account) => account.name === name)
    return found.length === 1 ? found[0] : null
  }
  const feesOfProject = async (projectId) => (projectId ? api(`/api/books/projects/${projectId}/fees`) : null)
  const yearRange = `from=${year}-01-01&to=${year}-12-31`
  const company = await api('/api/books/dashboard')
  const clientMoney = await api('/api/books/dashboard?scope=projects')
  const overview = await api('/api/books/overview')
  const bridge = company.bridge
  const typedMoney = [
    { name: 'in the company accounts', cents: booksCents(company.now) },
    { name: "clients' money in the company accounts", cents: booksCents(bridge.clients_money) },
    ...bridge.clients.map((row) => ({ name: `${row.project_name ?? 'no project'}: money in the company accounts`, cents: booksCents(row.amount) })),
    ...moneyAccounts.filter((account) => account.project_id !== null).map((account) => ({ name: `${account.name}: cash`, cents: booksCents(account.balance) })),
    // the admin's own words under an account's name: Books shows the same note with the account
    ...moneyAccounts.flatMap((account) => (String(account.note ?? '').match(AMOUNTS) ?? []).map((found) => ({ name: `the note of ${account.name}`, cents: centsOf(found) }))),
  ]

  // -- dashboard --
  {
    const screen = 'dash'
    const items = screens[screen]
    const month = company.months.find((row) => row.month === company.month)
    for (const tile of items.filter((item) => item.type === 'tile')) {
      const where = `tile "${tile.label}"`
      if (/money (left )?today/i.test(tile.label)) result.item(screen, where, tile, bridge.own_now)
      else if (/^money in\b/i.test(tile.label)) result.item(screen, where, tile, month.in)
      else if (/^money out\b/i.test(tile.label)) result.item(screen, where, tile, month.out)
      else if (/still to collect/i.test(tile.label)) result.item(screen, where, tile, company.glance.to_collect)
      else if (/total received/i.test(tile.label)) result.item(screen, where, tile, company.money_in)
      else if (/total money out/i.test(tile.label)) result.item(screen, where, tile, company.money_out)
      else if (/fees \d{4}/i.test(tile.label)) result.item(screen, where, tile, company.glance.income, "Books' fee income of the year")
    }
    for (const table of tablesOf(items)) {
      const where = (row, what) => `${table.section || 'table'}: ${labelOf(row)}${what ? `, ${what}` : ''}`
      if (column(table, /fees inside/i) >= 0) {
        const report = await api('/api/books/reports/projects')
        for (const row of table.rows) {
          if (row.total) {
            result.cell(screen, where(row, 'cash'), row.cells[1], clientMoney.now)
            result.cell(screen, where(row, 'fees inside'), row.cells[2], company.fees_not_moved)
            result.cell(screen, where(row, "client's money"), row.cells[3], overview.client_money_held)
            continue
          }
          const account = accountNamed(rowName(row))
          const fees = account ? await feesOfProject(account.project_id) : null
          const held = account ? report.projects.find((project) => project.project_id === account.project_id) : null
          result.cell(screen, where(row, 'cash'), row.cells[1], account?.balance)
          result.cell(screen, where(row, 'fees inside'), row.cells[2], fees?.outstanding)
          result.cell(screen, where(row, "client's money"), row.cells[3], held ? held.site_money_held : account?.balance)
        }
      } else if (/month/i.test(table.head[0] ?? '')) {
        const [inAt, outAt, differenceAt] = [column(table, /money in/i), column(table, /money out/i), column(table, /difference/i)]
        table.rows.forEach((row, index) => {
          const books = row.total ? { in: company.money_in, out: company.money_out } : company.months[index]
          result.cell(screen, where(row, 'money in'), row.cells[inAt], books?.in)
          result.cell(screen, where(row, 'money out'), row.cells[outAt], books?.out)
          result.cell(screen, where(row, 'difference'), row.cells[differenceAt], books ? (booksCents(books.in) - booksCents(books.out)) / 100 : null)
        })
      } else if (/project accounts/i.test(table.head[0] ?? '')) {
        const money = clientMoney.client_money
        let minus = 0
        for (const row of table.rows) {
          const label = rowName(row)
          const value = row.total ? money.today : /^opening/i.test(label) ? money.opening : /^\+/.test(label) ? money.received : /^[−-]/.test(label) ? (minus++ === 0 ? -Number(money.paid_out) : -(Number(money.moved_to_company) - Number(money.put_back))) : null
          result.cell(screen, where(row), row.cells[1], value)
        }
        typedMoney.push({ name: "put back into projects' accounts", cents: booksCents(money.put_back) })
      } else if (/how we get/i.test(table.head[0] ?? '')) {
        for (const row of table.rows) {
          const label = rowName(row)
          const value = row.total ? bridge.own_now : /^opening/i.test(label) ? bridge.own_opening : /^\+/.test(label) ? bridge.money_in : /^[−-]/.test(label) ? -Number(bridge.money_out) : bridge.other
          result.cell(screen, where(row), row.cells[1], value)
        }
        for (const row of bridge.opening_accounts) typedMoney.push({ name: `${row.name}: opening`, cents: booksCents(row.amount) })
      } else if (table.head.length === 2) {
        let totals = 0
        for (const row of table.rows) {
          const account = accountNamed(rowName(row))
          const value = row.total ? (totals++ === 0 ? company.now : bridge.own_now) : account ? account.balance : -Number(bridge.clients_money)
          result.cell(screen, where(row), row.cells[1], value)
        }
      }
    }
    for (const bar of items.filter((item) => item.type === 'bar')) {
      const side = /money out$/i.test(bar.section) ? 'out' : 'in'
      const category = company.categories.find((row) => row.label === bar.label)
      result.item(screen, `${bar.section}: ${bar.label}`, bar, /^total$/i.test(bar.label) ? month[side] : category ? category[side] : null)
    }
    candidates[screen] = typedMoney
  }

  // -- money in, money out --
  const moneyList = async (screen, kind) => {
    const table = tablesOf(screens[screen])[0]
    if (!table) return
    const page = await api(`/api/books/entries/page?kind=${kind}&${range}&live_only=1&limit=500`)
    if (page.count > page.entries.length) throw new Error(`The ${kind} list has more than 500 lines in the period: the check reads one page only`)
    const [dateAt, accountAt, amountAt, feeAt] = [column(table, /^date$/i), column(table, /^account$/i), column(table, /^amount$/i), column(table, /fee charged/i)]
    const pool = page.entries.map((entry) => ({
      date: entry.entry_date,
      account: entry.lines.find((line) => line.account_kind === 'money' && Number(kind === 'money_in' ? line.debit : line.credit) > 0)?.account_name ?? null,
      cents: booksCents(entry.amount),
      fee: booksCents(entry.fee_charged) ?? 0,
      used: false,
    }))
    for (const row of table.rows) {
      if (row.total) {
        const counted = row.cells.find((cell) => /^\d+ lines?$/.test(cell.text))
        if (counted) result.figure(screen, 'total: number of lines', counted.text.replace(/ lines?$/, ''), page.lines)
        result.cell(screen, 'total', row.cells[amountAt], page.total)
        if (feeAt >= 0) result.cell(screen, 'total of the fees charged', row.cells[feeAt], page.fee_summary?.fees_on_payments)
        continue
      }
      const [date, account, amount] = [row.cells[dateAt].text, row.cells[accountAt].text, centsOf(row.cells[amountAt].text)]
      const fee = feeAt >= 0 ? (centsOf(row.cells[feeAt].text) ?? 0) : 0
      const fits = pool.filter((line) => !line.used && line.date === date && line.account === account && line.cents === amount)
      const line = fits.find((candidate) => candidate.fee === fee) ?? fits[0] ?? null
      if (line) line.used = true
      const where = `${date}, ${account}`
      result.cell(screen, `${where}: amount`, row.cells[amountAt], line ? line.cents / 100 : null, 'Books has no line with this date, account and amount')
      if (feeAt >= 0) result.cell(screen, `${where}, ${row.cells[amountAt].text}: fee charged`, row.cells[feeAt], line ? line.fee / 100 : null)
    }
    for (const line of pool.filter((candidate) => !candidate.used)) result.add(screen, `${line.date}, ${line.account}: a line only Books lists`, 'nothing', shown(line.cents), false, 'the demo does not list this line')
    // the box under the money-out list: payments, fees on them, and what was collected
    const box = tablesOf(screens[screen])[1]
    if (box) {
      const fees = page.fee_summary
      const keys = box.rows.length >= 7 ? ['payments', 'fees_on_payments', 'payments_and_fees', 'taken_from_site', 'fees_charged', 'collected', 'not_collected'] : ['payments', 'fees_on_payments', 'payments_and_fees', 'collected', 'not_collected']
      box.rows.forEach((row, index) => result.cell(screen, `fees box: ${rowName(row)}`, row.cells[1], fees && keys[index] ? fees[keys[index]] : null))
    }
  }
  await moneyList('in', 'money_in')
  await moneyList('out', 'money_out')

  // -- transfers --
  {
    const screen = 'tr'
    for (const table of tablesOf(screens[screen])) {
      if (column(table, /not yet moved/i) >= 0) {
        for (const row of table.rows) {
          const account = accountNamed(rowName(row))
          result.cell(screen, `fees waiting: ${rowName(row)}`, row.cells[1], (await feesOfProject(account?.project_id))?.outstanding)
        }
        continue
      }
      const [dateAt, accountAt, amountAt] = [column(table, /^date$/i), column(table, /^account$/i), column(table, /^amount$/i)]
      const pool = []
      for (const kind of ['transfer', 'fee_from_site', 'fee_move']) {
        const page = await api(`/api/books/entries/page?kind=${kind}&${range}&live_only=1&limit=500`)
        for (const entry of page.entries) for (const line of entry.lines.filter((row) => row.account_kind === 'money')) pool.push({ date: entry.entry_date, account: line.account_name, side: Number(line.debit) > 0 ? 'into' : 'out of', cents: booksCents(Number(line.debit) > 0 ? line.debit : line.credit), used: false })
      }
      const take = (date, account, side, cents) => {
        const line = pool.find((candidate) => !candidate.used && candidate.date === date && candidate.account === account && candidate.side === side && candidate.cents === cents)
        if (line) line.used = true
        return Boolean(line)
      }
      for (const row of table.rows.filter((line) => !line.total)) {
        const [date, text, amount] = [row.cells[dateAt].text, row.cells[accountAt].text, centsOf(row.cells[amountAt].text)]
        const both = /^(.+) → (.+)$/.exec(text)
        const one = /^(Out of|Into) (.+)$/i.exec(text)
        const found = both ? [take(date, both[1], 'out of', amount), take(date, both[2], 'into', amount)].every(Boolean) : one ? take(date, one[2], /^out/i.test(one[1]) ? 'out of' : 'into', amount) : false
        result.cell(screen, `${date}, ${text}: amount`, row.cells[amountAt], found ? amount / 100 : null, 'Books has no transfer with this date, account and amount')
      }
      for (const line of pool.filter((candidate) => !candidate.used)) result.add(screen, `${line.date}, ${line.side} ${line.account}: a line only Books lists`, 'nothing', shown(line.cents), false, 'the demo does not list this line')
    }
  }

  // -- projects --
  {
    const screen = 'proj'
    const report = await api(`/api/books/reports/projects?${yearRange}`)
    for (const table of tablesOf(screens[screen])) {
      if (column(table, /fee %/i) >= 0) {
        for (const row of table.rows) {
          const fees = await feesOfProject(accountNamed(rowName(row))?.project_id)
          result.cell(screen, `fee rate: ${rowName(row)}`, row.cells[column(table, /fee %/i)], fees?.fee_percent)
          result.cell(screen, `fees waiting: ${rowName(row)}`, row.cells[column(table, /waiting/i)], fees?.outstanding)
        }
        continue
      }
      const columns = [
        ['received', column(table, /^received/i), (row) => row.imported.received],
        ['design fees', column(table, /design/i), (row) => row.imported.design_fees],
        ['contracting fees', column(table, /contracting/i), (row) => row.imported.contracting_fees],
        ['project management fees', column(table, /^pm$|management/i), (row) => row.imported.other_fees],
        ['paid back', column(table, /paid back/i), (row) => row.imported.paid_back],
        ['new entries', column(table, /new entries/i), (row) => row.since_import],
        ['project account today', column(table, /account today/i), (row) => row.project_account ?? null],
      ]
      for (const row of table.rows) {
        const project = row.total ? { ...report.totals, project_account: null } : report.projects.find((candidate) => candidate.project_name === rowName(row))
        for (const [name, at, value] of columns) if (at >= 0) result.cell(screen, `${rowName(row)}: ${name}`, row.cells[at], project ? value(project) : null)
      }
    }
    candidates[screen] = typedMoney
  }

  // -- customers --
  {
    const screen = 'cus'
    const customers = await api('/api/books/customers')
    for (const table of tablesOf(screens[screen])) {
      const [codeAt, invoicedAt, paidAt, openAt] = [column(table, /^code$/i), column(table, /^invoiced/i), column(table, /^paid/i), column(table, /still to pay/i)]
      for (const row of table.rows.filter((line) => !line.span)) {
        const customer = customers.find((candidate) => candidate.code === row.cells[codeAt].text)
        const where = `${row.cells[codeAt].text} ${row.cells[codeAt + 1]?.text ?? ''}`
        result.cell(screen, `${where}: invoiced`, row.cells[invoicedAt], customer?.invoiced)
        result.cell(screen, `${where}: paid`, row.cells[paidAt], customer?.paid)
        result.cell(screen, `${where}: still to pay`, row.cells[openAt], customer?.to_pay)
      }
    }
  }

  // -- suppliers --
  const suppliers = await api(`/api/books/suppliers?${yearRange}`)
  {
    const screen = 'sup'
    for (const table of tablesOf(screens[screen])) {
      const [codeAt, paidAt] = [column(table, /^code$/i), column(table, /^paid/i)]
      for (const row of table.rows.filter((line) => !line.span)) {
        if (row.total) {
          const counted = /\((\d+) suppliers?\)/.exec(labelOf(row))
          if (counted) result.figure(screen, 'total: number of suppliers', counted[1], suppliers.suppliers.length)
          result.cell(screen, 'total paid', row.cells[paidAt], suppliers.total_paid)
          continue
        }
        const supplier = suppliers.suppliers.find((candidate) => candidate.code === row.cells[codeAt].text)
        result.cell(screen, `${row.cells[codeAt].text} ${row.cells[codeAt + 1]?.text ?? ''}: paid`, row.cells[paidAt], supplier?.paid)
      }
    }
  }

  // -- employees and monthly service providers --
  {
    const screen = 'emp'
    const employees = (await api(`/api/books/employees?month=${today.slice(0, 7)}`)).employees
    const providers = suppliers.suppliers.filter((supplier) => supplier.is_monthly_provider)
    const lastPaid = (where, cell, value) => {
      if (!cell) return
      if (cell.text === '') result.blank(screen, where, value ? 1 : null)
      else result.text(screen, where, cell.text, value)
    }
    for (const table of tablesOf(screens[screen])) {
      const isProviders = column(table, /^service$/i) >= 0
      const [monthlyAt, paidAt, lastAt] = [column(table, /^monthly/i), column(table, /^paid in/i), column(table, /last paid/i)]
      const people = isProviders ? providers.map((row) => ({ name: row.name, monthly: row.monthly_amount, paid: row.paid, last: row.last_paid })) : employees.map((row) => ({ name: row.full_name, monthly: row.monthly_salary, paid: row.paid_in_year, last: row.last_paid }))
      for (const row of table.rows.filter((line) => !line.span)) {
        const name = rowName(row) || labelOf(row)
        const person = row.total ? { monthly: sum(people.map((one) => booksCents(one.monthly) ?? 0)) / 100, paid: sum(people.map((one) => booksCents(one.paid) ?? 0)) / 100, last: null } : people.find((one) => one.name === name)
        result.cell(screen, `${name}: monthly`, row.cells[monthlyAt], person?.monthly)
        result.cell(screen, `${name}: paid in the year`, row.cells[paidAt], person?.paid)
        if (!row.total) lastPaid(`${name}: last paid`, row.cells[lastAt], person?.last ?? null)
      }
    }
    const staffCosts = (await api(`/api/books/reports/profit-and-loss?${yearRange}`)).costs.find((group) => group.key === 'staff')
    candidates[screen] = [{ name: 'staff costs of the year', cents: booksCents(staffCosts?.total) }]
  }

  // -- partners --
  {
    const screen = 'par'
    const partners = await api(`/api/books/partners?${yearRange}`)
    const statement = await api(`/api/books/documents/partners?${yearRange}`)
    for (const table of tablesOf(screens[screen])) {
      const [codeAt, takenAt, putInAt, netAt] = [column(table, /^code$/i), column(table, /^taken/i), column(table, /^put in/i), column(table, /^net/i)]
      for (const row of table.rows.filter((line) => !line.span)) {
        const partner = row.total ? { ...partners.totals, code: null } : partners.partners.find((candidate) => candidate.code === row.cells[codeAt].text)
        const where = row.total ? 'total' : `${row.cells[codeAt].text}`
        result.cell(screen, `${where}: taken`, row.cells[takenAt], partner?.paid)
        result.cell(screen, `${where}: put in`, row.cells[putInAt], partner?.put_in)
        result.cell(screen, `${where}: net taken`, row.cells[netAt], partner ? -Number(partner.balance) : null)
        const counted = /^(\d+) lines?$/.exec(row.cells[codeAt + 1]?.note ?? '')
        if (counted && partner) {
          const section = statement.sections.find((part) => String(part.heading ?? '').startsWith(`${partner.code} `))
          // the statement opens with one row for the opening balance
          result.figure(screen, `${where}: number of lines`, counted[1], section ? section.rows.length - 1 : null)
          result.handled.add(row.cells[codeAt + 1])
        }
      }
    }
    // what the partners were paid straight out of a project's own account: the imported history, and with the lines
    // entered since (the page's wording names the first)
    const projectAccount = new Map(accounts.filter((account) => account.kind === 'money' && account.project_id).map((account) => [String(account.id), account.name]))
    const paid = new Map()
    for (let offset = 0; ; offset += 500) {
      const page = await api(`/api/books/entries/page?kind=money_out&${yearRange}&limit=500&offset=${offset}`)
      for (const entry of page.entries) {
        const from = entry.lines.find((line) => Number(line.credit) > 0 && projectAccount.has(String(line.account_id)))
        if (!from || !(entry.partner_id !== null || /partner/i.test(`${entry.category_name ?? ''} ${entry.source_label ?? ''}`))) continue
        const sums = paid.get(from.account_name) ?? { history: 0, all: 0 }
        sums.all += booksCents(entry.amount)
        if (entry.source_part === 'history') sums.history += booksCents(entry.amount)
        paid.set(from.account_name, sums)
      }
      if (page.entries.length === 0 || offset + page.entries.length >= page.count) break
    }
    candidates[screen] = [...paid].flatMap(([name, sums]) => [
      { name: `paid to the partners straight from ${name}, in the imported history${sums.all === sums.history ? '' : `; ${shown(sums.all)} with the lines entered since`}`, cents: sums.history },
      { name: `paid to the partners straight from ${name}, the lines entered since included`, cents: sums.all },
    ])
  }

  // -- accounts --
  {
    const screen = 'acc'
    const statementOf = async (account, period) => (account ? api(`/api/books/reports/account-statement?account_id=${account.id}&${period}&live_only=1`) : null)
    const compareLines = (where, rows, columns, statement) => {
      const lines = statement ? statement.lines : []
      rows.forEach((row, index) => {
        const line = lines[index] ?? null
        const at = `${where}: line ${index + 1} (${row.cells[0].text})`
        result.cell(screen, `${at}, in`, row.cells[columns.in], line?.money_in, 'the line in this place is not the same in Books')
        result.cell(screen, `${at}, out`, row.cells[columns.out], line?.money_out, 'the line in this place is not the same in Books')
        result.cell(screen, `${at}, balance`, row.cells[columns.balance], line?.balance, 'the balance after this line is not the same in Books')
      })
      if (lines.length > rows.length) result.add(screen, `${where}: lines only Books lists`, 'nothing', `${lines.length - rows.length} more line(s)`, false, 'the demo does not list these lines')
    }
    let selected = null
    for (const table of tablesOf(screens[screen])) {
      const columns = { in: column(table, /^in$/i), out: column(table, /^out$/i), balance: column(table, /^balance$/i) }
      if (column(table, /^opening/i) >= 0) {
        // every account, from the start of the open books to today
        const [openingAt, closingAt] = [column(table, /^opening/i), column(table, /^closing/i)]
        const companySums = { opening: 0, in: 0, out: 0, closing: 0 }
        let totals = 0
        for (const row of table.rows) {
          const account = accountNamed(rowName(row))
          const where = `all accounts: ${labelOf(row)}`
          if (account) {
            const statement = await statementOf(account, range)
            if (account.project_id === null) for (const [key, value] of [['opening', statement.opening_balance], ['in', statement.total_in], ['out', statement.total_out], ['closing', statement.closing_balance]]) companySums[key] += booksCents(value)
            result.cell(screen, `${where}, opening`, row.cells[openingAt], statement.opening_balance)
            result.cell(screen, `${where}, in`, row.cells[columns.in], statement.total_in)
            result.cell(screen, `${where}, out`, row.cells[columns.out], statement.total_out)
            result.cell(screen, `${where}, closing`, row.cells[closingAt], statement.closing_balance)
          } else if (row.total && row.cells.filter((cell) => cell.numeric && cell.text !== '').length > 1) {
            totals++
            result.cell(screen, `${where}, opening`, row.cells[openingAt], companySums.opening / 100)
            result.cell(screen, `${where}, in`, row.cells[columns.in], companySums.in / 100)
            result.cell(screen, `${where}, out`, row.cells[columns.out], companySums.out / 100)
            result.cell(screen, `${where}, closing`, row.cells[closingAt], companySums.closing / 100)
          } else {
            const amount = row.cells.find((cell) => cell.numeric && cell.text !== '')
            if (amount) result.cell(screen, where, amount, row.total ? bridge.own_now : -Number(bridge.clients_money))
          }
        }
        if (totals === 0) result.add(screen, 'all accounts: total of the company accounts', 'nothing', shown(companySums.closing), true)
      } else if (table.inside === 'details' && columns.balance >= 0) {
        // the full statement of the year of the selected account, as far as the demo's locked sheet goes
        const lines = table.rows.filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.cells[0].text))
        const last = lines.length > 0 ? lines[lines.length - 1].cells[0].text : today
        const statement = await statementOf(selected, `from=${year}-01-01&to=${last}`)
        context.yearStatement = statement
        for (const row of table.rows.filter((line) => !lines.includes(line))) result.cell(screen, `statement of the year: ${labelOf(row)}`, row.cells[columns.balance], statement?.opening_balance)
        compareLines('statement of the year', lines, columns, statement)
      } else if (table.inside === 'details') {
        const statement = context.yearStatement
        for (const row of table.rows) {
          const numbers = row.cells.filter((cell) => cell.numeric)
          result.cell(screen, 'statement of the year: total in', numbers[0], statement?.total_in)
          result.cell(screen, 'statement of the year: total out', numbers[1], statement?.total_out)
          result.cell(screen, 'statement of the year: closing balance', numbers[2], statement?.closing_balance)
        }
      } else if (columns.balance >= 0) {
        // the statement of the selected account: its code ends the heading
        const code = /(\d{6,})\s*$/.exec(table.section)
        selected = code ? (moneyAccounts.find((account) => account.code === code[1]) ?? null) : null
        const statement = await statementOf(selected, range)
        const lines = table.rows.filter((row) => !row.total)
        for (const row of table.rows.filter((line) => line.total)) {
          if (/closing/i.test(row.cells[1]?.text ?? '')) {
            result.cell(screen, 'statement: total in', row.cells[columns.in], statement?.total_in)
            result.cell(screen, 'statement: total out', row.cells[columns.out], statement?.total_out)
            result.cell(screen, 'statement: closing balance', row.cells[columns.balance], statement?.closing_balance)
          } else result.cell(screen, 'statement: opening balance', row.cells[columns.balance], statement?.opening_balance)
        }
        compareLines('statement', lines, columns, statement)
      }
    }
    candidates[screen] = typedMoney
  }

  // -- reports: the trial balance --
  {
    const screen = 'rep'
    const trial = await api('/api/books/reports/trial-balance')
    for (const table of tablesOf(screens[screen])) {
      const [debitAt, creditAt] = [column(table, /^debit$/i), column(table, /^credit$/i)]
      if (debitAt < 0) continue
      const seen = new Set()
      for (const row of table.rows.filter((line) => !line.span)) {
        const account = row.total ? { debit: trial.total_debit, credit: trial.total_credit } : trial.accounts.find((candidate) => candidate.code === rowName(row))
        if (!row.total) seen.add(rowName(row))
        const where = row.total ? 'trial balance: total' : `trial balance: ${rowName(row)} ${row.cells[1]?.text ?? ''}`
        result.cell(screen, `${where}, debit`, row.cells[debitAt], account?.debit)
        result.cell(screen, `${where}, credit`, row.cells[creditAt], account?.credit)
      }
      for (const account of trial.accounts.filter((candidate) => !seen.has(candidate.code))) result.add(screen, `trial balance: ${account.code} ${account.name}, an account only Books lists`, 'nothing', `debit ${account.debit}, credit ${account.credit}`, false, 'the demo has no line for this account')
    }
  }

  // -- reports: the five other reports, row by row --
  // The page draws one report at a time, so the rows are asked from the page's own report functions, over the
  // dates it opens on (the start of the year to today). A row of the demo is paired with Books' row of the same
  // wording; when the wording differs, with a row that starts the same and has the same amounts.
  {
    const screen = 'rep'
    const from = String(demo.ask('REPS.from'))
    const ledgerAccount = accounts.find((account) => account.code === String(demo.ask('REPS.acc')))
    const REPORTS = [
      ['pl', 'profit-and-loss', `from=${from}&to=${today}`],
      ['bs', 'balance-sheet', `as_of=${today}`],
      ['cf', 'cash-flow', `from=${from}&to=${today}`],
      ['ab', 'account-balances', `from=${from}&to=${today}`],
      ['gl', 'general-ledger', `from=${from}&to=${today}${ledgerAccount ? `&account_id=${ledgerAccount.id}` : ''}`],
      // the general ledger of more accounts, each asked from the page with its account picked (after a line is
      // typed into both: the accounts that line posts to)
      ...(context.ledgers ?? []).filter((code) => code !== ledgerAccount?.code).map((code) => ['gl', 'general-ledger', `from=${from}&to=${today}&account_id=${accounts.find((account) => account.code === code)?.id ?? 0}`, code]),
    ]
    // "$1,234.50" or "($1,234.50)" -> whole cents
    const amountOf = (text) => {
      const inBrackets = /^\((.*)\)$/.exec(String(text).trim())
      const cents = centsOf(inBrackets ? inBrackets[1] : text)
      return cents === null ? null : inBrackets ? -cents : cents
    }
    for (const [key, report, query, code] of REPORTS) {
      const name = code ? `${report} of ${code}` : report
      const shownByDemo = JSON.parse(demo.ask(`(function(){const before=REPS.r,account=REPS.acc;REPS.r=${JSON.stringify(key)};${code ? `REPS.acc=${JSON.stringify(code)};` : ''}const R=REPF[REPS.r][1]();REPS.r=before;REPS.acc=account;return JSON.stringify(R?{cols:R.cols,num:R.num,rows:R.rows.map(function(r){return r.c})}:null)})()`))
      if (!shownByDemo) continue
      const document = code && !accounts.some((account) => account.code === code) ? { sections: [] } : await api(`/api/books/documents/${report}?${query}`)
      const numeric = new Set(shownByDemo.num)
      const wording = (row) => row.filter((_, index) => !numeric.has(index)).map((cell) => String(cell).trim()).join(' | ')
      const amounts = (row) => row.filter((_, index) => numeric.has(index)).map(amountOf).join(' ')
      const left = (document.sections[0]?.rows ?? []).map((row) => ({ row, used: false }))
      for (const row of shownByDemo.rows) {
        const mine = left.find((candidate) => !candidate.used && wording(candidate.row) === wording(row)) ?? left.find((candidate) => !candidate.used && String(candidate.row[0]).trim() === String(row[0]).trim() && amounts(candidate.row) !== '' && amounts(candidate.row) === amounts(row))
        if (mine) mine.used = true
        row.forEach((text, index) => {
          if (!numeric.has(index)) return
          const where = `${name}: ${wording(row)}, column "${shownByDemo.cols[index] || index + 1}"`
          const books = mine ? amountOf(mine.row[index]) : null
          if (String(text).trim() === '') result.blank(screen, where, books === null ? null : books / 100)
          else result.add(screen, where, text, books === null ? 'nothing' : shown(books), books !== null && books === amountOf(text), mine ? '' : 'Books has no row with this wording')
        })
      }
      for (const { row, used } of left) if (!used && amounts(row).trim() !== '') result.add(screen, `${name}: ${wording(row)}, a row only Books has`, 'nothing', row.filter((_, index) => numeric.has(index)).join(' '), false, 'the demo has no row with this wording')
    }
  }

  // -- settings: what each account held at the end of the imported books --
  {
    const screen = 'set'
    const list = await api(`/api/books/reports/money-accounts?${yearRange}`)
    for (const table of tablesOf(screens[screen] ?? [])) {
      const closingAt = column(table, /closing/i)
      if (closingAt < 0) continue
      for (const row of table.rows.filter((line) => !line.span)) {
        const account = list.accounts.find((candidate) => candidate.code === rowName(row))
        result.cell(screen, `${rowName(row)} ${row.cells[1]?.text ?? ''}: closing of the imported books`, row.cells[closingAt], account?.imported_closing, account ? '' : 'Books has no money account with this code')
      }
    }
  }

  // -- month close --
  {
    const screen = 'close'
    const locks = await api('/api/books/locks')
    for (const table of tablesOf(screens[screen])) {
      const [linesAt, inAt, outAt] = [column(table, /^lines$/i), column(table, /money in/i), column(table, /money out/i)]
      if (linesAt < 0) continue
      for (const row of table.rows.filter((line) => !line.span)) {
        const month = rowName(row)
        let books = locks.open_months.find((candidate) => candidate.month === month) ?? null
        if (!books && /^\d{4}-\d{2}$/.test(month) && month > today.slice(0, 7)) {
          // a month that has not come yet: Books dates nothing in the future, and lists the month once it comes
          const page = await api(`/api/books/entries/page?from=${month}-01&to=${month}-31&limit=1`)
          const months = (await api(`/api/books/dashboard?year=${month.slice(0, 4)}`)).months.find((candidate) => candidate.month === month)
          books = { lines: page.lines, money_in: months?.in ?? '0.00', money_out: months?.out ?? '0.00' }
        }
        result.cell(screen, `${month}: lines`, row.cells[linesAt], books?.lines)
        result.cell(screen, `${month}: money in`, row.cells[inAt], books?.money_in)
        result.cell(screen, `${month}: money out`, row.cells[outAt], books?.money_out)
      }
    }
  }

  // -- invoices --
  {
    const screen = 'inv'
    const items = screens[screen]
    const collect = await api('/api/books/to-collect')
    const nextNumber = (await api('/api/invoices/next-number?type=client_funds')).invoice_number ?? null
    for (const tile of items.filter((item) => item.type === 'tile')) {
      const where = `tile "${tile.label}"`
      result.handled.add(tile)
      if (/still to collect/i.test(tile.label)) result.figure(screen, where, tile.text, collect.total_to_collect)
      else if (/site works/i.test(tile.label)) result.figure(screen, where, tile.text, collect.site_works_to_collect)
      else if (/next invoice number/i.test(tile.label)) result.text(screen, where, tile.text, nextNumber, 'the next free number is not the same')
      else result.handled.delete(tile)
    }
    // the fee invoice the demo previews: the project account it is for
    let feeAccount = null
    try {
      feeAccount = accountNamed(demo.ask('feeInv() ? feeInv().a.name : ""'))
    } catch {
      feeAccount = null
    }
    const fees = await feesOfProject(feeAccount?.project_id)
    for (const pair of items.filter((item) => item.type === 'pair')) {
      const where = `fee invoice: ${pair.label}`
      result.handled.add(pair)
      if (/invoice number/i.test(pair.label)) result.text(screen, where, pair.text, nextNumber, 'the next free number is not the same')
      else if (/before this period/i.test(pair.label)) result.figure(screen, where, pair.text, fees?.invoiced_before)
      else if (/this period/i.test(pair.label)) result.figure(screen, where, pair.text, fees?.preview.total)
      else if (/total fees to date/i.test(pair.label)) result.figure(screen, where, pair.text, fees?.charged)
      else if (/already paid/i.test(pair.label)) result.figure(screen, where, pair.text, fees?.collected)
      else if (/amount due/i.test(pair.label)) result.figure(screen, where, pair.text, fees?.outstanding)
      else result.handled.delete(pair)
    }
    for (const table of tablesOf(items)) {
      if (table.inside === 'document') {
        const feeAt = column(table, /^fee$/i)
        const lines = fees ? fees.preview.lines : []
        table.rows.filter((row) => !row.total && !row.span).forEach((row, index) => {
          const line = lines[index] && lines[index].entry_date === row.cells[0].text ? lines[index] : null
          result.cell(screen, `fee invoice: line ${index + 1} (${row.cells[0].text})`, row.cells[feeAt], line?.fee_amount, 'the fee line in this place is not the same in Books')
        })
        continue
      }
      const [totalAt, paidAt, openAt] = [column(table, /^total$/i), column(table, /^paid$/i), column(table, /^remaining$/i)]
      if (openAt < 0) continue
      const used = new Set()
      for (const row of table.rows.filter((line) => !line.span)) {
        if (row.total) {
          result.cell(screen, 'invoices: still to collect', row.cells[openAt], collect.total_to_collect)
          continue
        }
        const number = rowName(row)
        const note = row.cells[0].note ?? ''
        // two invoices of the demo can share a number; Books keeps numbers apart (a second one ends in "(2)", or has a
        // new number and keeps the old one as its previous number)
        const invoice =
          collect.invoices.find((candidate) => !used.has(candidate.id) && candidate.open && candidate.invoice_number === number && !(candidate.previous_number && !note.includes(candidate.previous_number))) ??
          collect.invoices.find((candidate) => !used.has(candidate.id) && candidate.open && candidate.previous_number && note.includes(candidate.previous_number)) ??
          collect.invoices.find((candidate) => !used.has(candidate.id) && candidate.open && candidate.invoice_number.replace(/ \(\d+\)$/, '') === number) ??
          collect.invoices.find((candidate) => !used.has(candidate.id) && candidate.kind === 'retention' && /retention/i.test(number) && candidate.project_name === row.cells[1].text) ??
          null
        if (invoice) used.add(invoice.id)
        if (!/retention/i.test(number)) {
          result.handled.add(row.cells[0])
          result.text(screen, `${number} ${row.cells[1].text}: number`, number, invoice?.invoice_number, 'Books cannot give two invoices the same number')
        }
        result.cell(screen, `${number} ${row.cells[1].text}: total`, row.cells[totalAt], invoice?.total)
        result.cell(screen, `${number} ${row.cells[1].text}: paid`, row.cells[paidAt], invoice?.paid)
        result.cell(screen, `${number} ${row.cells[1].text}: remaining`, row.cells[openAt], invoice?.to_collect)
      }
      for (const invoice of collect.invoices.filter((candidate) => candidate.open && !used.has(candidate.id))) result.add(screen, `${invoice.invoice_number}: an open invoice only Books lists`, 'nothing', invoice.to_collect, false, 'the demo does not list this invoice as open')
    }
    candidates[screen] = [{ name: 'paid on an invoice', cents: null }, ...collect.invoices.flatMap((invoice) => [{ name: `${invoice.invoice_number}: total`, cents: booksCents(invoice.total) }, { name: `${invoice.invoice_number}: paid`, cents: booksCents(invoice.paid) }])]
  }

  // -- estimates --
  {
    const screen = 'est'
    const estimates = await api('/api/estimates')
    const open = estimates.filter((estimate) => /^(draft|sent)$/i.test(estimate.status ?? 'draft'))
    const next = await api('/api/estimates/next-number')
    for (const tile of screens[screen].filter((item) => item.type === 'tile')) {
      const where = `tile "${tile.label}"`
      result.handled.add(tile)
      if (/^open estimates/i.test(tile.label)) result.figure(screen, where, tile.text, open.length)
      else if (/value of open/i.test(tile.label)) result.figure(screen, where, tile.text, sum(open.map((estimate) => booksCents(estimate.total) ?? 0)) / 100)
      else if (/next estimate number/i.test(tile.label)) result.text(screen, where, tile.text, next.estimate_number ?? null, 'the next free number is not the same')
      else result.handled.delete(tile)
    }
  }

  // -- receipts --
  {
    const screen = 'rcp'
    const vouchers = await api('/api/books/vouchers')
    for (const table of tablesOf(screens[screen])) {
      const totalAt = column(table, /^total$/i)
      if (totalAt < 0) continue
      for (const row of table.rows.filter((line) => !line.span && !line.total)) {
        const voucher = vouchers.find((candidate) => candidate.voucher_number === rowName(row) && !candidate.cancelled)
        const skipped = context.receipts.skipped.find((receipt) => receipt.number === rowName(row))
        result.cell(screen, `${rowName(row)}: total`, row.cells[totalAt], voucher?.amount, skipped ? `Books has no such receipt: ${skipped.reason}` : 'Books has no receipt with this number')
      }
    }
  }

  // -- what no screen above looked at: amounts in the wording, and any figure left over --
  for (const [screen, items] of Object.entries(screens)) {
    const known = candidates[screen] ?? []
    for (const item of items) {
      if (item.type === 'sentence') result.amountsIn(screen, 'sentence', item.text, known)
      else if (item.type === 'tile') {
        for (const note of item.notes) result.amountsIn(screen, `tile "${item.label}"`, note, known)
        if (!result.handled.has(item) && centsOf(item.text) !== null) result.figure(screen, `tile "${item.label}"`, item.text, null, 'the check knows no figure of Books for this place')
      } else if ((item.type === 'bar' || item.type === 'pair') && !result.handled.has(item) && centsOf(item.text) !== null && /\$/.test(item.text)) {
        result.figure(screen, `${item.section}: ${item.label}`, item.text, null, 'the check knows no figure of Books for this place')
      } else if (item.type === 'table') {
        for (const row of item.rows) {
          row.cells.forEach((cell, index) => {
            const where = `${item.section || 'table'}: ${labelOf(row)}`
            if (cell.note) result.amountsIn(screen, where, cell.note, known)
            if (index === 0 && !cell.numeric) result.amountsIn(screen, where, cell.text, known)
            if (cell.numeric && cell.text !== '' && !result.handled.has(cell)) result.figure(screen, `${where}, column "${item.head[index] ?? index + 1}"`, cell.text, null, 'the check knows no figure of Books for this place')
          })
        }
      }
    }
  }
}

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

  const report = (title, { figures, blanks }) => {
    const differing = figures.filter((figure) => !figure.ok)
    print('')
    print(title)
    print('screen    figures that agree')
    for (const screen of live.SCREENS) {
      const mine = figures.filter((figure) => figure.screen === screen)
      print(`${screen.padEnd(9)} ${String(mine.filter((figure) => figure.ok).length).padStart(5)} / ${String(mine.length).padEnd(5)}${mine.length === 0 ? ' (no figures on this screen)' : ''}`)
    }
    print(`${'ALL'.padEnd(9)} ${String(figures.length - differing.length).padStart(5)} / ${figures.length}`)
    print(`Cells the demo leaves empty: ${blanks.agree} of ${blanks.total} are empty or zero in Books too.`)
    if (args['--all']) {
      print('\nEvery figure:')
      for (const figure of figures) print(`  ${figure.ok ? 'same  ' : 'DIFFER'} [${figure.screen}] ${figure.where}: demo ${figure.demo}, Books ${figure.books}`)
    }
    if (differing.length > 0) {
      print(`\n${differing.length} figure(s) do not agree:`)
      for (const figure of differing) print(`  [${figure.screen}] ${figure.where}: demo ${figure.demo}, Books ${figure.books}${figure.why ? ` (${figure.why})` : ''}`)
    } else print('\nEvery figure agrees.')
    return differing
  }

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
    const saved = await admin.post('/api/books/money-out', { entry_date: date, money_account_id: place[0].id, category_id: category.id, amount, project_id: place[0].project_id, description, external_ref: null, supplier_id: suppliers[0].id, employee_id: null, counterparty_name: null })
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
