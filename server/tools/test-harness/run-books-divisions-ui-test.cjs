// Books (FEAT-09), construction divisions on the screens: zero production connection (see books-harness.cjs).
// Every name and amount here is invented.
//
// Serves the real built client from the in-memory server and drives it with a real headless browser:
//   Projects: the table "Site costs by division, all projects" (one column per project account, the payments and
//     the total of each division, "Not assigned" last, the total row), and a division that opens on its payments.
//   Accounts: "Cost by division · <account>" on an account that sorts its site costs by division, and on no other.
//   Money out: the picker "Division (site costs)" between "Paid to" and the amount; it fills itself when the
//     account, the category or who is picked (the supplier's service first), is emptied by an account that is not
//     sorted, and a site cost is not saved without one; Edit shows the division of the line and changes it; a line
//     of the imported closed books opens with the division it is shown under, and keeps "None" when that is saved.
//
// Usage (from the repo root), after `npm run build` in client/:
//   node server/tools/test-harness/run-books-divisions-ui-test.cjs
// BOOKS_CLIENT_DIST=<folder> uses another build of the client than client/dist.
//
// Needs Edge or Chrome on this machine. Deletes server/public (its temporary copy of the built client) when done:
// run it on its own, not next to another Books browser test.

const fs = require('fs')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const CLIENT_DIST_DIR = process.env.BOOKS_CLIENT_DIST ? path.resolve(process.env.BOOKS_CLIENT_DIST) : path.resolve(SERVER_DIR, '..', 'client', 'dist')
const SERVER_PUBLIC_DIR = path.join(SERVER_DIR, 'public')
const BROWSERS = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const SITE_COST = 'Paid to supplier / site cost (from a project account)'
const NONE = 'None (not a site cost)'

async function main() {
  if (!fs.existsSync(path.join(CLIENT_DIST_DIR, 'index.html'))) throw new Error('Build the client first: npm run build in client/')
  const executablePath = BROWSERS.find((candidate) => fs.existsSync(candidate))
  if (!executablePath) throw new Error('This test needs Edge or Chrome installed')
  // the server only serves the website if server/public exists when it starts
  fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
  fs.cpSync(CLIENT_DIST_DIR, SERVER_PUBLIC_DIR, { recursive: true })

  let browser = null
  try {
    const h = await startBooksHarness('books-divisions-ui')
    const { db, record, today } = h
    const { chromium } = require(path.join(SERVER_DIR, 'node_modules', 'playwright-core'))
    const dayName = (day) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}, ${day.slice(0, 4)}`
    const must = (res, status, what) => {
      if (res.status !== status) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`)
      return res.json
    }

    // ---- an invented company: three projects with an account each; two of the accounts are sorted by division ----
    const A = await h.seedCompany('Example Studio A')
    const a = A.admin
    const { acc, cat } = await h.seedChart(a)
    const villa = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
    const tower = await h.seedProject(A.orgId, 'Example Client Two', 'Example Tower', 0)
    const shop = await h.seedProject(A.orgId, 'Example Client Three', 'Example Shop', 0)
    const account = async (code, name, project) => must(await a.post('/api/books/accounts', { code, name, kind: 'money', money_type: 'cash', project_id: project.projectId }), 201, name).id
    const villaAccount = await account('1100', 'Example Villa account', villa)
    const towerAccount = await account('1110', 'Example Tower account', tower)
    const shopAccount = await account('1120', 'Example Shop account', shop)
    // the company's two facts, as an import writes them
    for (const id of [villaAccount, towerAccount]) await db.query('update books_accounts set by_division = true where id = $1', [id])
    await db.query("update books_settings set division_unassigned = 'Example Builder' where organization_id = $1", [A.orgId])
    const facts = (await db.query('select division_unassigned from books_settings where organization_id = $1', [A.orgId])).rows
    if (facts.length !== 1 || facts[0].division_unassigned !== 'Example Builder') throw new Error('the name left unassigned was not written')
    const supplier = async (name, trade) => String((await db.query('insert into suppliers (name, trade, organization_id) values ($1, $2, $3) returning id', [name, trade, A.orgId])).rows[0].id)
    const tiler = await supplier('Example Tiler', 'Tilling works')
    const builder = await supplier('Example Builder Co', null)
    for (const [place, project] of [[villaAccount, villa], [towerAccount, tower], [shopAccount, shop]]) must(await a.post('/api/books/money-in', { entry_date: today, money_account_id: place, category_id: cat.siteMoney, amount: 5000, description: 'Site money from the client', project_id: project.projectId, counterparty_name: 'Example Client' }), 201, 'site money')
    const pay = async (place, project, amount, description, more) => must(await a.post('/api/books/money-out', { entry_date: today, money_account_id: place, category_id: cat.siteCosts, amount, description, project_id: project.projectId, external_ref: null, supplier_id: null, employee_id: null, counterparty_name: null, ...more }), 201, description)
    // 500 of concrete (the words: 03), 150 to the builder who is left unassigned, 200 with 26 chosen, and 90 from
    // the account that is not sorted
    await pay(villaAccount, villa, 500, 'Concrete for the slab', { counterparty_name: 'Example Person' })
    await pay(villaAccount, villa, 150, 'Works on site', { supplier_id: builder })
    await pay(towerAccount, tower, 200, 'Works on site', { counterparty_name: 'Example Person', division: '26' })
    await pay(shopAccount, shop, 90, 'Concrete', { counterparty_name: 'Example Person' })
    // a line of the imported closed books, still in an open month: 120 for a stone wall (the words: 04)
    const wall = await pay(towerAccount, tower, 120, 'Stone wall', { counterparty_name: 'Example Mason' })
    // An import marks its lines as it posts them, and nothing else can: here the mark is written straight into the
    // in-memory database, with the guard that keeps a posted entry unchanged set aside for that one statement.
    await db.query('alter table books_entries disable trigger books_entries_guard')
    await db.query(`update books_entries set source_part = 'history', source_line = 'H' || id where id = ${Number(wall.id)}`)
    await db.query('alter table books_entries enable trigger books_entries_guard')

    browser = await chromium.launch({ executablePath, headless: true })
    const errors = []
    // the browser keeps the harness's clock (UTC): just after local midnight the two would not be on the same day
    const context = await browser.newContext({ timezoneId: 'UTC', viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    page.on('pageerror', (err) => errors.push(`page error: ${err.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`console: ${message.text()} (on ${page.url()})`)
    })
    await page.goto(h.baseUrl)
    await page.fill('input[type="email"]', A.email)
    await page.fill('input[type="password"]', A.password)
    await page.click('button[type="submit"]')
    await page.waitForSelector('.sidebar-nav')
    // before the login the app asks "who am I?" and is told 401: expected
    for (let i = errors.length - 1; i >= 0; i--) if (errors[i].includes('401 (Unauthorized)')) errors.splice(i, 1)

    const step = async (name, run) => {
      try {
        await run()
        record(name, true)
      } catch (err) {
        record(name, false, String(err.message).split('\n')[0])
      }
    }
    const check = (ok, what) => {
      if (!ok) throw new Error(what)
    }
    const clean = (text) => text.replace(/\s+/g, ' ').trim()
    const field = (scope, label) => scope.locator(`xpath=.//label[normalize-space(text()[1])="${label}"]`).first()
    const optionsOf = (select) => select.evaluate((el) => [...el.options].map((option) => option.text))
    const form = () => page.locator('[data-entry-form]')
    const divisionPicker = () => form().locator('select[data-division]')
    // the division picker fills itself a moment after a pick: wait until it shows what is expected
    const shows = async (text) => {
      try {
        await page.waitForFunction((words) => {
          const select = document.querySelector('[data-entry-form] select[data-division]')
          return select && select.options[select.selectedIndex]?.text === words
        }, text, { timeout: 8000 })
      } catch {
        throw new Error(`the division shows "${await divisionPicker().evaluate((el) => el.options[el.selectedIndex]?.text ?? '')}" and not "${text}"`)
      }
    }
    const says = async (text) => {
      try {
        await page.waitForFunction((words) => (document.querySelector('[data-entry-message]')?.textContent ?? '').includes(words), text, { timeout: 15000 })
      } catch {
        throw new Error(`it reads "${((await page.locator('[data-entry-message]').first().textContent().catch(() => '')) ?? '').trim()}" and not "${text}"`)
      }
    }
    const open = async (address, selector) => {
      await page.goto(`${h.baseUrl}/books/${address}`)
      await page.waitForSelector(selector)
      await page.waitForTimeout(600)
    }
    const table = () => page.locator('[data-division-table]')
    // the table as text: its headings, then its rows (the payments opened under a division left out)
    const read = async () => {
      const top = table().locator('table').first()
      const heads = (await top.locator(':scope > thead th').allInnerTexts()).map(clean)
      const rows = await top.locator(':scope > tbody > tr:not([data-division-payments])').evaluateAll((list) => list.map((tr) => [...tr.children].map((td) => td.textContent.replace(/\s+/g, ' ').trim())))
      return [heads, ...rows]
    }
    const same = (got, expected) => JSON.stringify(got) === JSON.stringify(expected)
    const report = async (query = '') => must(await a.get(`/api/books/reports/divisions${query}`), 200, 'the divisions')

    // ================= Projects =================
    await step('Projects: "Site costs by division, all projects", one column per account, "Not assigned" last, the totals', async () => {
      await open('fees', '[data-division-table]')
      check(clean(await table().locator('h2').innerText()) === 'Site costs by division, all projects', `the title is "${await table().locator('h2').innerText()}"`)
      const sentence = `Every site cost paid from the project accounts since ${dayName(today)}, by division (whatever dates are picked). Click a division to see its payments.`
      check(clean(await table().locator('p').first().innerText()) === sentence, `the sentence reads "${clean(await table().locator('p').first().innerText())}"`)
      const got = await read()
      check(same(got, [
        ['Division', 'Example Villa account', 'Example Tower account', 'Payments', 'Total paid'],
        ['Div 03 Concrete', '$500', '', '1', '$500'],
        ['Div 04 Masonry', '', '$120', '1', '$120'],
        ['Div 26 Electrical', '', '$200', '1', '$200'],
        ['Not assigned', '$150', '', '1', '$150'],
        ['Total', '$650', '$320', '4', '$970'],
      ]), `the table reads ${JSON.stringify(got)}`)
    })
    await step('a division opens on its payments (date, account, paid to · description, amount) and closes again', async () => {
      await table().locator('button:has-text("Div 03 Concrete")').click()
      const payments = table().locator('[data-division-payments]')
      await payments.waitFor()
      check(same((await payments.locator('th').allInnerTexts()).map(clean), ['Date', 'Account', 'Paid to · description', 'Amount']), 'the headings of the payments differ')
      const rows = (await payments.locator('tbody tr').allInnerTexts()).map(clean)
      check(same(rows, [`${today} Example Villa account Example Person · Concrete for the slab $500`]), `the payments read ${JSON.stringify(rows)}`)
      await table().locator('button:has-text("Not assigned")').click()
      await page.waitForFunction(() => document.querySelectorAll('[data-division-payments]').length === 1 && document.querySelector('[data-division-payments]').textContent.includes('Example Builder Co'))
      check(clean(await payments.locator('tbody tr').first().innerText()) === `${today} Example Villa account Example Builder Co · Works on site $150`, `it reads ${clean(await payments.locator('tbody tr').first().innerText())}`)
      await table().locator('button:has-text("Not assigned")').click()
      await page.waitForFunction(() => document.querySelectorAll('[data-division-payments]').length === 0)
    })

    // ================= Accounts =================
    await step('Accounts: "Cost by division · <account>" above an account that is sorted by division, with its own payments', async () => {
      await open('accounts', 'main h1')
      await page.locator('main button[aria-pressed]', { hasText: 'Example Villa account' }).click()
      await table().waitFor()
      check(clean(await table().locator('h2').innerText()) === 'Cost by division · Example Villa account', `the title is "${await table().locator('h2').innerText()}"`)
      check(clean(await table().locator('p').first().innerText()).startsWith('Every site cost paid from this account since '), 'the sentence is not of one account')
      const got = await read()
      check(same(got, [['Division', 'Payments', 'Total paid'], ['Div 03 Concrete', '1', '$500'], ['Not assigned', '1', '$150'], ['Total', '2', '$650']]), `the table reads ${JSON.stringify(got)}`)
      await page.locator('main button[aria-pressed]', { hasText: 'Example Tower account' }).click()
      await page.waitForFunction(() => (document.querySelector('[data-division-table] h2')?.textContent ?? '').includes('Example Tower account'))
      await page.waitForFunction(() => (document.querySelector('[data-division-table] table')?.textContent ?? '').includes('Div 26 Electrical'))
      const tower = await read()
      check(same(tower, [['Division', 'Payments', 'Total paid'], ['Div 04 Masonry', '1', '$120'], ['Div 26 Electrical', '1', '$200'], ['Total', '2', '$320']]), `the Tower's table reads ${JSON.stringify(tower)}`)
    })
    await step('an account that is not sorted by division, and a company account, have no such table', async () => {
      await page.locator('main button[aria-pressed]', { hasText: 'Example Shop account' }).click()
      await page.waitForFunction(() => document.querySelectorAll('[data-division-table]').length === 0)
      await page.waitForTimeout(700)
      check((await table().count()) === 0, 'the Shop account shows a table')
      await page.locator('main button[aria-pressed]', { hasText: 'Example bank' }).click()
      await page.waitForTimeout(700)
      check((await table().count()) === 0, 'the bank shows a table')
    })

    // ================= Money out =================
    const pick = (label, option) => field(form(), label).locator('select').selectOption(option)
    await step('Money out: "Division (site costs)" stands between "Paid to" and the amount, with None and the 21 divisions', async () => {
      await open('money-out', '[data-entry-form]')
      const labels = await form().locator('label').evaluateAll((list) => list.map((label) => (label.childNodes[0]?.textContent ?? '').replace(/\s+/g, ' ').trim()))
      const at = labels.indexOf('Division (site costs)')
      check(at > 0 && labels[at - 1] === 'Paid to' && labels[at + 1] === 'Amount (USD)', `the fields are ${labels.join(' / ')}`)
      const options = await optionsOf(divisionPicker())
      check(options.length === 22 && options[0] === NONE && options[1] === 'Div 01 General requirements' && options[9] === 'Div 09 Finishes' && options[21] === 'Div 33 External utilities', `the options are ${options.join(' / ')}`)
      await shows(NONE)
    })
    await step('it fills itself: a site cost from a sorted account is 01, the tiler makes it 09 by his service, a name that gives none leaves it', async () => {
      await pick('From account', villaAccount)
      await page.waitForTimeout(500)
      // the category is not a site cost yet: nothing to show
      await shows(NONE)
      await pick('Category', { label: SITE_COST })
      await shows('Div 01 General requirements')
      await pick('Paid to', `supplier:${tiler}`)
      await shows('Div 09 Finishes')
      // the builder is left unassigned: no division comes, and the one shown stays
      await pick('Paid to', `supplier:${builder}`)
      await page.waitForTimeout(700)
      await shows('Div 09 Finishes')
    })
    await step('an account that is not sorted by division empties it; back on a sorted one, picking the category again does not replace a division chosen by hand', async () => {
      await pick('From account', shopAccount)
      await shows(NONE)
      await pick('From account', villaAccount)
      await page.waitForTimeout(700)
      // paid to the builder: nothing comes
      await shows(NONE)
      await divisionPicker().selectOption('22')
      await pick('Category', { label: SITE_COST })
      await page.waitForTimeout(700)
      await shows('Div 22 Plumbing')
    })
    await step('a site cost from a sorted account is not saved without a division', async () => {
      await divisionPicker().selectOption('')
      await field(form(), 'Amount (USD)').locator('input').fill('75')
      await field(form(), 'Description').locator('input').fill('Pipes for the kitchen')
      await form().locator('button[type="submit"]').click()
      await says('Pick the division this payment is for (for example Div 09 Finishes).')
      const list = must(await a.get('/api/books/entries/page?kind=money_out&live_only=1&limit=50'), 200, 'the list')
      check(!list.entries.some((entry) => entry.description === 'Pipes for the kitchen'), 'the line was saved')
    })
    let pipes = null
    await step('with a division picked it is saved, and the line keeps the division', async () => {
      await divisionPicker().selectOption('22')
      await form().locator('button[type="submit"]').click()
      await says('Saved.')
      const list = must(await a.get('/api/books/entries/page?kind=money_out&live_only=1&limit=50'), 200, 'the list')
      pipes = list.entries.find((entry) => entry.description === 'Pipes for the kitchen')
      check(pipes && pipes.division === '22' && pipes.amount === '75.00', `the line is ${JSON.stringify(pipes && [pipes.division, pipes.amount])}`)
      const plumbing = (await report()).rows.find((row) => row.division === '22')
      check(plumbing && plumbing.total === '75.00' && plumbing.payments === 1, `22 is ${JSON.stringify(plumbing)}`)
    })
    const row = (text) => page.locator('main table tbody tr', { hasText: text })
    await step('Edit opens the line with its division, and saves another one', async () => {
      await open('money-out', '[data-entry-form]')
      await row('Pipes for the kitchen').locator('button:has-text("Edit")').click()
      await shows('Div 22 Plumbing')
      await divisionPicker().selectOption('09')
      await form().locator('button[type="submit"]').click()
      await says('Changes saved.')
      const now = await report()
      check(!now.rows.some((line) => line.division === '22') && now.rows.find((line) => line.division === '09')?.total === '75.00', `the table is ${JSON.stringify(now.rows.map((line) => [line.division, line.total]))}`)
    })
    await step('a line of the imported closed books opens with the division it is shown under; "None" saved on it stays', async () => {
      await open('money-out', '[data-entry-form]')
      await row('Stone wall').locator('button:has-text("Edit")').click()
      await shows('Div 04 Masonry')
      check(await field(form(), 'From account').locator('select').isDisabled(), 'the account of a line of the closed books can be changed')
      await divisionPicker().selectOption('')
      await form().locator('button[type="submit"]').click()
      await says('Changes saved.')
      const list = must(await a.get('/api/books/entries/page?kind=money_out&live_only=1&limit=50'), 200, 'the list')
      const kept = list.entries.find((entry) => entry.description === 'Stone wall')
      check(kept && kept.division === '' && kept.source_part === 'history', `the line keeps ${JSON.stringify(kept && [kept.division, kept.source_part])}`)
      const now = await report(`?account_id=${towerAccount}`)
      check(!now.rows.some((line) => line.division === '04') && now.rows.find((line) => line.division === '')?.total === '120.00', `the Tower's table is ${JSON.stringify(now.rows.map((line) => [line.division, line.total]))}`)
      // opened again, it shows None: nothing is worked out for it any more
      await open('money-out', '[data-entry-form]')
      await row('Stone wall').locator('button:has-text("Edit")').click()
      await page.waitForTimeout(900)
      await shows(NONE)
    })
    await step('a payment that is not from a sorted account never shows a division', async () => {
      await open('money-out', '[data-entry-form]')
      await pick('From account', acc.bank)
      await pick('Paid to', `supplier:${tiler}`)
      await page.waitForTimeout(700)
      await shows(NONE)
    })
    await step('Projects after the edits: 09 has the 75, the stone wall is "Not assigned", a deleted payment is gone', async () => {
      await open('money-out', '[data-entry-form]')
      // a line typed in Books is deleted at once
      await row('Pipes for the kitchen').locator('button:has-text("Delete")').click()
      await page.waitForFunction(() => ![...document.querySelectorAll('main table tbody tr')].some((tr) => tr.textContent.includes('Pipes for the kitchen')), null, { timeout: 15000 })
      await open('fees', '[data-division-table]')
      const got = await read()
      check(same(got, [
        ['Division', 'Example Villa account', 'Example Tower account', 'Payments', 'Total paid'],
        ['Div 03 Concrete', '$500', '', '1', '$500'],
        ['Div 26 Electrical', '', '$200', '1', '$200'],
        ['Not assigned', '$150', '$120', '2', '$270'],
        ['Total', '$650', '$320', '4', '$970'],
      ]), `the table reads ${JSON.stringify(got)}`)
    })

    record('the browser reported no errors', errors.length === 0, errors.slice(0, 3).join(' | '))
    await browser.close()
    browser = null
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
    await h.checkEveryEntryBalances()
    await h.finish('the division picker of Money out and the two tables of site costs by division work in a real browser.')
  } finally {
    if (browser) await browser.close().catch(() => undefined)
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
