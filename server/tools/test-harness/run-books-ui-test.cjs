// Books (FEAT-08), the screens: zero production connection (see books-harness.cjs).
//
// Serves the real built client from the in-memory server and drives it with a real headless browser: logs in as an
// invented admin, opens every Books section, records money in, confirms a suggested fee, saves a voucher signed on
// the two pads, uploads a statement, pays a salary and reads the reports. Fails on any browser error. A company with
// Books switched off must not see the Books button. Books is a full-screen space of its own (like Site Accounts):
// it opens from a button in the sidebar footer, is drawn without the app's sidebar, has its own sidebar of sections
// (one address each), its own look (colours light and dark, two typefaces served by the app itself), and goes back
// to Control, whose look it leaves alone.
//
// Usage (from the repo root), after `npm run build` in client/:
//   node server/tools/test-harness/run-books-ui-test.cjs
//
// Needs Edge or Chrome on this machine. Deletes server/public (its temporary copy of the built client) when done.

const fs = require('fs')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const CLIENT_DIST_DIR = path.resolve(SERVER_DIR, '..', 'client', 'dist')
const SERVER_PUBLIC_DIR = path.join(SERVER_DIR, 'public')
const BROWSERS = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']

async function main() {
  if (!fs.existsSync(path.join(CLIENT_DIST_DIR, 'index.html'))) throw new Error('Build the client first: npm run build in client/')
  const executablePath = BROWSERS.find((candidate) => fs.existsSync(candidate))
  if (!executablePath) throw new Error('This test needs Edge or Chrome installed')
  // the server only serves the website if server/public exists when it starts
  fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
  fs.cpSync(CLIENT_DIST_DIR, SERVER_PUBLIC_DIR, { recursive: true })

  let browser = null
  try {
    const h = await startBooksHarness('books-ui')
    const { db, record, pastMonth } = h
    const { chromium } = require(path.join(SERVER_DIR, 'node_modules', 'playwright-core'))

    const A = await h.seedCompany('Example Studio A')
    const C = await h.seedCompany('Example Studio C', { books: false })
    await h.seedChart(A.admin)
    await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
    await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 1200, $1)", [A.orgId])

    browser = await chromium.launch({ executablePath, headless: true })
    const errors = []
    const openPage = async () => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
      const page = await context.newPage()
      page.on('pageerror', (err) => errors.push(`page error: ${err.message}`))
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(`console: ${message.text()}`)
      })
      return page
    }
    const login = async (page, company) => {
      await page.goto(h.baseUrl)
      await page.fill('input[type="email"]', company.email)
      await page.fill('input[type="password"]', company.password)
      await page.click('button[type="submit"]')
      await page.waitForSelector('.sidebar-nav')
      // before the login the app asks "who am I?" and is told 401: expected, and not an error of a Books screen
      for (let i = errors.length - 1; i >= 0; i--) if (errors[i].includes('401 (Unauthorized)')) errors.splice(i, 1)
    }
    const field = (page, label) => page.locator('label.form-field', { hasText: label }).first()
    const toast = (page, text) => page.waitForSelector(`.toast-success:has-text("${text}")`, { timeout: 15000 })
    const step = async (name, run) => {
      try {
        await run()
        record(name, true)
      } catch (err) {
        record(name, false, String(err.message).split('\n')[0])
      }
    }
    const draw = async (page, canvas) => {
      await canvas.scrollIntoViewIfNeeded()
      const box = await canvas.boundingBox()
      await page.mouse.move(box.x + 30, box.y + 40)
      await page.mouse.down()
      await page.mouse.move(box.x + 90, box.y + 90, { steps: 6 })
      await page.mouse.move(box.x + 160, box.y + 50, { steps: 6 })
      await page.mouse.up()
    }

    const page = await openPage()
    // every address the browser asks for: the Books typefaces must come from the app itself
    const asked = new Set()
    page.on('request', (request) => asked.add(new URL(request.url()).origin))
    await login(page, A)

    const TABS = 'nav[aria-label="Books sections"]'
    await step('Books opens from its own button in the sidebar footer, as a full-screen space without the sidebar', async () => {
      if ((await page.locator('.nav-link:has-text("Books")').count()) !== 0) throw new Error('Books is still a link of the menu')
      await page.click('.sidebar-footer .sidebar-space-link:has-text("Books")')
      await page.waitForSelector('h2:has-text("The company\'s money")')
      await page.waitForSelector(`${TABS} a[aria-current="page"]:has-text("Dashboard")`)
      if ((await page.locator('.app-sidebar').count()) !== 0) throw new Error('the sidebar is still drawn inside Books')
      if (!page.url().endsWith('/books')) throw new Error(`the address is ${page.url()}`)
    })

    const SECTIONS = ['Dashboard', 'Money in', 'Money out', 'Transfers', 'Receipts', 'Statements', 'Projects', 'Customers', 'Estimates', 'Invoices', 'Suppliers', 'Employees', 'Partners', 'Accounts', 'Reports', 'Month close', 'Settings']
    await step('Books has its own left sidebar: the way back, the name, then the 17 sections in order', async () => {
      const labels = await page.locator(`${TABS} a`).allTextContents()
      if (labels.join('|') !== SECTIONS.join('|')) throw new Error(`the sections are ${labels.join(', ')}`)
      const bar = await page.locator(TABS).evaluate((nav) => {
        const side = nav.parentElement
        const box = side.getBoundingClientRect()
        const style = getComputedStyle(side)
        return { tag: side.tagName, left: box.left, width: box.width, height: box.height, screen: window.innerHeight, position: style.position, line: style.borderRightWidth, first: side.children[0].textContent.trim(), second: side.children[1].textContent.trim() }
      })
      if (bar.tag !== 'ASIDE' || bar.left !== 0 || bar.width !== 230 || bar.height !== bar.screen || bar.position !== 'sticky' || bar.line !== '1px') throw new Error(`the sidebar: ${JSON.stringify(bar)}`)
      if (!bar.first.includes('Back to Control') || bar.second !== 'Books') throw new Error(`the top of the sidebar: ${bar.first} / ${bar.second}`)
      if ((await page.locator('main h1').textContent()) !== 'Dashboard') throw new Error('the page has no title')
    })

    const look = () => page.evaluate(() => {
      const css = (selector, property) => getComputedStyle(document.querySelector(selector))[property]
      return {
        page: css('main', 'backgroundColor'), side: css('aside', 'backgroundColor'), card: css('main .card', 'backgroundColor'), cardBorder: css('main .card', 'borderTopWidth'), cardRadius: css('main .card', 'borderTopLeftRadius'),
        chosen: css('aside a[aria-current="page"]', 'backgroundColor'), chosenText: css('aside a[aria-current="page"]', 'color'), text: css('main', 'fontFamily'), size: css('main', 'fontSize'), title: css('main h1', 'fontFamily'),
        tile: css('main .dashboard-metrics > div', 'backgroundColor'),
      }
    })
    await step('the Books look: its colours, cards without a border, and its two typefaces served by the app itself', async () => {
      await page.evaluate(() => document.fonts.ready)
      const light = await look()
      const want = { page: 'rgb(244, 244, 244)', side: 'rgb(255, 255, 255)', card: 'rgb(255, 255, 255)', cardBorder: '0px', cardRadius: '12px', chosen: 'rgb(17, 17, 17)', chosenText: 'rgb(255, 255, 255)', size: '15px', tile: 'rgb(255, 255, 255)' }
      for (const [key, value] of Object.entries(want)) if (light[key] !== value) throw new Error(`${key} is ${light[key]}, not ${value}`)
      if (!light.text.startsWith('Inter') || !light.title.includes('Space Grotesk')) throw new Error(`the typefaces are ${light.text} / ${light.title}`)
      const loaded = await page.evaluate(() => [document.fonts.check('400 15px Inter'), document.fonts.check('700 30px "Space Grotesk"')])
      if (!loaded.every(Boolean)) throw new Error(`the typefaces did not load: ${loaded}`)
      const outside = [...asked].filter((origin) => origin !== new URL(h.baseUrl).origin)
      if (outside.length > 0) throw new Error(`the page asked ${outside.join(', ')}`)
      // the main tile of the page is inverted
      const main = await page.locator('main .dashboard-metrics > div', { hasText: 'Now' }).first().evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color])
      if (main[0] !== 'rgb(17, 17, 17)' || main[1] !== 'rgb(255, 255, 255)') throw new Error(`the main tile is ${main}`)
    })

    await step('with the computer set to dark, Books is dark', async () => {
      await page.emulateMedia({ colorScheme: 'dark' })
      const dark = await look()
      await page.emulateMedia({ colorScheme: 'light' })
      const want = { page: 'rgb(18, 18, 18)', side: 'rgb(24, 24, 24)', card: 'rgb(28, 28, 28)', chosen: 'rgb(237, 237, 237)', chosenText: 'rgb(18, 18, 18)' }
      for (const [key, value] of Object.entries(want)) if (dark[key] !== value) throw new Error(`${key} is ${dark[key]}, not ${value}`)
    })

    await step('the Dashboard has two views, the year and today, and stays the chosen section on both', async () => {
      await page.click('main a:has-text("Today")')
      await page.waitForSelector("text=The company's own money")
      if (!page.url().endsWith('/books/overview')) throw new Error(`the address is ${page.url()}`)
      await page.waitForSelector(`${TABS} a[aria-current="page"]:has-text("Dashboard")`)
      await page.click('main a:has-text("The year")')
      await page.waitForSelector('h2:has-text("The company\'s money")')
      if (!page.url().endsWith('/books/dashboard')) throw new Error(`the address is ${page.url()}`)
    })

    await step('each tab keeps its address through a refresh and the browser\'s Back, and "Back to Control" closes the space', async () => {
      await page.click(`${TABS} a:has-text("Money out")`)
      await page.waitForSelector('text=Record money out')
      await page.click(`${TABS} a:has-text("Transfers")`)
      await page.waitForSelector('text=Transfer between accounts')
      if (!page.url().endsWith('/books/transfers')) throw new Error(`the address is ${page.url()}`)
      await page.reload()
      await page.waitForSelector(`${TABS} a[aria-current="page"]:has-text("Transfers")`)
      await page.goBack()
      await page.waitForSelector(`${TABS} a[aria-current="page"]:has-text("Money out")`)
      await page.click('button:has-text("Back to Control")')
      await page.waitForSelector('.app-sidebar .sidebar-nav')
      if (!page.url().endsWith('/dashboard')) throw new Error(`Back to Control went to ${page.url()}`)
    })

    await step('Control keeps its own look once Books is closed', async () => {
      const control = await page.evaluate(() => ({ font: getComputedStyle(document.body).fontFamily, accent: getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim(), body: getComputedStyle(document.body).getPropertyValue('--color-accent').trim() }))
      if (control.font.includes('Inter') || control.accent !== '#315f57' || control.body !== '#315f57') throw new Error(`Control now looks like ${JSON.stringify(control)}`)
    })

    await step('money in: the form shows the posting before saving, then records it', async () => {
      await page.goto(`${h.baseUrl}/books/money-in`)
      await field(page, 'Received in').locator('select').selectOption({ label: 'Example bank ($0.00)' })
      await field(page, 'Category').locator('select').selectOption({ label: 'From partners' })
      await field(page, 'Amount').locator('input').fill('500')
      await field(page, 'Description').locator('input').fill('Partners put money in')
      await page.waitForSelector('text=This will post')
      const preview = await page.locator('form >> text=1010 · Example bank').count()
      if (preview === 0) throw new Error('the posting preview does not show the bank account')
      await page.click('button:has-text("Record money in")')
      await toast(page, 'Money in recorded')
      await page.waitForSelector('td:has-text("Partners put money in")')
    })

    await step('an entry shows the double-entry posting it made', async () => {
      await page.locator('tr', { hasText: 'Partners put money in' }).locator('button:has-text("Posting")').click()
      await page.waitForSelector('td:has-text("3000 · Partners")')
    })

    const pick = async (select, text) => select.selectOption(await select.locator('option', { hasText: text }).first().getAttribute('value'))

    await step('a site cost is charged the project fee by itself: income when charged, the cash not moved yet', async () => {
      await field(page, 'Category').locator('select').selectOption({ label: 'Client site money' })
      await field(page, 'Project').locator('select').selectOption({ label: 'Example Villa' })
      await field(page, 'Amount').locator('input').fill('1000')
      await field(page, 'Description').locator('input').fill('Client money for the site')
      await page.click('button:has-text("Record money in")')
      await toast(page, 'Money in recorded')
      await page.goto(`${h.baseUrl}/books/money-out`)
      await pick(field(page, 'Paid from').locator('select'), 'Example bank')
      await field(page, 'Category').locator('select').selectOption({ label: 'Site costs' })
      await field(page, 'Project').locator('select').selectOption({ label: 'Example Villa' })
      await field(page, 'Amount').locator('input').fill('400')
      await field(page, 'Description').locator('input').fill('Tiles for the site')
      await page.click('button:has-text("Record money out")')
      await toast(page, 'Fee charged to the project: $40.00 (10%)')
      const taken = Number((await db.query("select count(*)::int as n from books_entries where kind = 'fee_from_site'")).rows[0].n)
      if (taken !== 0) throw new Error('a fee was collected when it should only be charged')
    })

    await step('a line is corrected from the list and shows as Edited', async () => {
      await page.locator('tr', { hasText: 'Tiles for the site' }).locator('button:has-text("Correct")').click()
      await page.locator('.modal label.form-field', { hasText: 'Amount' }).locator('input').fill('500')
      await page.click('.modal button:has-text("Save the correction")')
      await toast(page, 'Line corrected')
      await page.locator('tr', { hasText: 'Tiles for the site' }).locator('.status-badge:has-text("Edited")').waitFor()
      const rows = await page.locator('tr', { hasText: 'Tiles for the site' }).count()
      if (rows !== 1) throw new Error(`the corrected line shows ${rows} times`)
      await page.goto(`${h.baseUrl}/books/month-close`)
      await page.locator('.card', { hasText: 'Corrections' }).locator('button:has-text("Undo")').waitFor()
    })

    await step('the fee invoice is previewed, made official and paid by moving the earned fees', async () => {
      await page.goto(`${h.baseUrl}/books/fees`)
      await page.locator('label', { hasText: /^\s*Project/ }).first().locator('select').selectOption({ label: 'Example Villa' })
      await page.waitForSelector('h2:has-text("Fee invoice: live preview")')
      await page.waitForSelector('strong:has-text("to invoice: $50.00")')
      await page.click('button:has-text("Make it official")')
      await toast(page, 'Fee invoice made official')
      await field(page, 'Moved from').locator('select').selectOption({ label: 'Example bank' })
      await field(page, 'To (a company account)').locator('select').selectOption({ label: 'Example safe' })
      await page.locator('tr', { hasText: 'FEE-0001' }).locator('button:has-text("Pay it")').click()
      await toast(page, 'Fee invoice FEE-0001 paid')
      const moved = (await db.query("select count(*)::int as n from books_entries where kind = 'fee_move'")).rows[0].n
      if (moved !== 1) throw new Error(`expected one "move earned fees" transfer, found ${moved}`)
      await page.locator('tr', { hasText: 'FEE-0001' }).locator('.status-paid').waitFor()
    })

    await step('a voucher is signed on both pads and saved with its money', async () => {
      await page.goto(`${h.baseUrl}/books/vouchers`)
      await page.click('button:has-text("New voucher")')
      await field(page, 'Paid from').locator('select').selectOption({ label: 'Example bank' })
      await field(page, 'Category').locator('select').selectOption({ label: 'Rent' })
      await field(page, 'Paid to').locator('input').fill('Example Landlord')
      await page.fill('input[aria-label="Item description"]', 'Office rent')
      await page.fill('input[aria-label="Item amount"]', '300')
      const pads = page.locator('canvas')
      await draw(page, pads.nth(0))
      await draw(page, pads.nth(1))
      await field(page, 'Signed by').locator('input').fill('Example Admin')
      await page.waitForSelector('text=Saving this voucher will post')
      await page.click('button:has-text("Save voucher")')
      await toast(page, 'PV-0001 saved')
      await page.waitForSelector('td:has-text("PV-0001")')
      const signatures = Number((await db.query('select count(*)::int as n from books_voucher_signatures where octet_length(image) > 200')).rows[0].n)
      if (signatures !== 2) throw new Error(`expected 2 drawn signatures, found ${signatures}`)
    })

    await step('a statement is uploaded, its columns guessed, and the leftovers listed', async () => {
      const month = pastMonth(0).month
      const csv = ['Date,Details,Money out,Money in', `01/${month.slice(5)}/${month.slice(0, 4)},Bank charges,4.50,`].join('\n')
      await page.goto(`${h.baseUrl}/books/statements`)
      await page.locator('label', { hasText: 'Account' }).first().locator('select').selectOption({ label: 'Example bank' })
      await page.setInputFiles('input[type="file"]', { name: 'example.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
      await page.waitForSelector('text=The columns were guessed from the titles')
      await page.click('button:has-text("Save and match")')
      await page.waitForSelector('h2:has-text("On the statement, not in the books (1)")')
      await page.click('button:has-text("Add to the books")')
      await page.locator('.modal label.form-field select').selectOption({ label: 'Bank charges' })
      await page.click('.modal button:has-text("Add")')
      await toast(page, 'Added to the books')
      await page.waitForSelector('h2:has-text("On the statement, not in the books (0)")')
    })

    await step('"Pay salary" records the salary in one click', async () => {
      await page.goto(`${h.baseUrl}/books/employees`)
      await page.locator('label', { hasText: 'Paid from' }).locator('select').selectOption({ index: 2 })
      await page.click('button:has-text("Pay salary")')
      await toast(page, 'Salary of Example Architect')
      await page.waitForSelector('.status-paid:has-text("Paid")')
    })

    await step('the reports show the figures, and the trial balance balances', async () => {
      await page.goto(`${h.baseUrl}/books/reports`)
      await page.waitForSelector('td:has-text("Result before partners")')
      await page.waitForSelector('td:has-text("4010 · Contracting fees")')
      await page.click('button:has-text("Trial balance")')
      await page.waitForSelector('text=The books balance')
      await page.click('button:has-text("Per project")')
      await page.waitForSelector('td:has-text("Example Villa")')
      await page.click('button:has-text("Account statement")')
      await page.locator('label', { hasText: 'Account' }).locator('select').selectOption({ label: '1010 · Example bank' })
      await page.waitForSelector('td:has-text("Closing balance")')
    })

    await step('the extra reports open and a report prints as a PDF', async () => {
      await page.click('button:has-text("Balance sheet")')
      await page.waitForSelector('[data-document="balance-sheet"] td:has-text("Balanced")')
      await page.click('button:has-text("Cash flow")')
      await page.waitForSelector('[data-document="cash-flow"]')
      await page.click('button:has-text("General ledger")')
      await page.waitForSelector('[data-document="general-ledger"] h3')
      const [pdf] = await Promise.all([page.waitForResponse((r) => r.url().includes('/api/books/documents/general-ledger') && r.url().includes('format=pdf')), page.click('button:has-text("PDF")')])
      if (pdf.status() !== 200 || !String(pdf.headers()['content-type']).includes('application/pdf')) throw new Error('the PDF answered ' + pdf.status())
    })

    await step('the money list filters by search and shows its total', async () => {
      await page.goto(`${h.baseUrl}/books/money-out`)
      await page.waitForSelector('[data-total]')
      await page.locator('label', { hasText: 'Search' }).locator('input').fill('no such line anywhere')
      await page.click('button:has-text("Search")')
      await page.waitForSelector('text=Nothing matches these filters.')
      await page.click('button:has-text("Clear")')
      await page.locator('label', { hasText: 'Account' }).locator('select').last().selectOption({ label: 'All company accounts together' })
      await page.waitForSelector('[data-total]')
      // the quick date buttons fill both dates and the list follows
      await page.click('button:has-text("Clear")')
      await page.click('[data-quick-date]:has-text("This month")')
      const from = await page.locator('label', { hasText: 'From' }).locator('input').inputValue()
      const to = await page.locator('label', { hasText: 'To' }).locator('input').first().inputValue()
      if (!/^\d{4}-\d{2}-01$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new Error(`"This month" set the dates ${from} to ${to}`)
      await page.waitForSelector('[data-total]')
      await page.click(`[data-quick-date]:has-text("All ${from.slice(0, 4)}")`)
      await page.waitForSelector('[data-total]')
    })

    await step('a supplier becomes a monthly provider and is paid for the month', async () => {
      await page.goto(`${h.baseUrl}/books/suppliers`)
      await field(page, 'Name').locator('input').fill('Example Cleaning Co')
      await field(page, 'Code').locator('input').fill('4011')
      await page.click('button:has-text("Add supplier")')
      await toast(page, 'Supplier added')
      await page.locator('tr', { hasText: 'Example Cleaning Co' }).locator('button:has-text("Edit")').click()
      await page.locator('.modal input[type="checkbox"]').check()
      await page.locator('.modal label', { hasText: 'Monthly amount' }).locator('input').fill('150')
      await page.locator('.modal label', { hasText: 'Paid under' }).locator('select').selectOption({ label: 'Rent' })
      await page.click('.modal button:has-text("Save")')
      await toast(page, 'Supplier saved')
      await page.waitForSelector('h2:has-text("Monthly service providers")')
      await page.locator('label', { hasText: 'Paid from' }).locator('select').first().selectOption({ index: 2 })
      await page.click('button:has-text("Pay this month")')
      await toast(page, 'Example Cleaning Co paid')
      await page.locator('tr', { hasText: 'Example Cleaning Co' }).locator('button:has-text("Statement")').click()
      await page.waitForSelector('[data-document="supplier-statement"] td:has-text("150.00")')
    })

    await step('the dashboard shows the year, the months and one month by category', async () => {
      await page.goto(`${h.baseUrl}/books/dashboard`)
      await page.waitForSelector('text=at a glance')
      // fees charged on site costs whose cash is still in the project accounts have their own tile
      await page.waitForSelector('dt:has-text("Fees earned, not yet moved")')
      // the table that takes the company from the opening to today's money, and adds up
      await page.waitForSelector('[data-bridge] td:has-text("In the company\'s accounts now")')
      const bridge = await page.locator('[data-bridge]').innerText()
      if (!bridge.includes('+ Money in') || !bridge.includes("The company's own money on") || !bridge.includes("Clients' money in the company's accounts")) throw new Error(`the dashboard table reads: ${bridge.slice(0, 300)}`)
      // the "Now" tile is the company's own money, the same figure as the table's
      const nowTile = (await page.locator('[data-kpi="now"]').innerText()).split('\n')[0].trim()
      const ownRow = await page.locator('[data-bridge] tr', { hasText: "= The company's own money on" }).innerText()
      if (!nowTile || !ownRow.includes(nowTile)) throw new Error(`the "Now" tile shows ${nowTile}, the table says: ${ownRow}`)
      await page.waitForSelector('td:has-text("January")')
      await page.waitForSelector('h2:has-text("by category")')
      await page.locator('label', { hasText: 'Show' }).locator('select').selectOption('projects')
      await page.waitForSelector('h2:has-text("Client money held for all projects")')
      // client money has its own table, apart from the company's money
      await page.waitForSelector('h2:has-text("How the project accounts get to today")')
      await page.waitForSelector('td:has-text("Moved to the company")')
    })

    await step('company details and the company signature are saved once; a receipt is made for a line already in the books', async () => {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
      await h.db.query('insert into document_signers (organization_id, display_name, mime_type, image) values ($1, $2, $3, $4)', [A.orgId, 'Example Signer', 'image/png', png])
      await page.goto(`${h.baseUrl}/books/settings`)
      await page.waitForSelector('[data-company-details] button:has-text("Save company details"):not([disabled])')
      await page.locator('[data-company-details] label', { hasText: 'Website' }).locator('input').fill('www.example.test')
      await page.click('button:has-text("Save company details")')
      await toast(page, 'Company details saved.')
      await page.locator('[data-company-details] label', { hasText: 'Company signature' }).locator('select').selectOption({ label: 'Example Signer' })
      await toast(page, 'Company signature saved.')
      const before = (await h.db.query('select count(*)::int as n from books_entries')).rows[0].n
      await page.goto(`${h.baseUrl}/books/money-in`)
      await page.locator('button:has-text("Make receipt")').first().click()
      await page.locator('.modal label', { hasText: 'Received from' }).locator('input').fill('Example Payer')
      await page.click('.modal button:has-text("Make the receipt")')
      await toast(page, 'made. Nothing was recorded again.')
      const after = (await h.db.query('select count(*)::int as n from books_entries')).rows[0].n
      if (after !== before) throw new Error(`the receipt recorded money again: ${before} -> ${after} entries`)
    })

    await step('the number pattern is saved, a new project with its client is added, and an estimate shows VAT', async () => {
      await page.goto(`${h.baseUrl}/books/settings`)
      await page.fill('[data-numbering] input[aria-label="Estimates pattern"]', 'EX-{YY}-{NNN}')
      await page.fill('[data-numbering] input[aria-label="Estimates next number"]', '12')
      await page.waitForSelector(`[data-numbering] strong:has-text("EX-${String(new Date().getFullYear() % 100).padStart(2, '0')}-012")`)
      await page.click('button:has-text("Save numbering")')
      await toast(page, 'Numbering saved.')

      await page.click('[data-new-project] button:has-text("Add a project and its client")')
      await page.selectOption('[data-new-project] select[aria-label="Client"]', 'new')
      await page.locator('[data-new-project] label', { hasText: 'New client name' }).locator('input').fill('Example Client Nine')
      await page.locator('[data-new-project] label', { hasText: 'Project name' }).locator('input').fill('Example Garden')
      await page.locator('[data-new-project] label', { hasText: 'Fee rate' }).locator('input').fill('8')
      await page.click('[data-new-project] button:has-text("Add project")')
      await toast(page, 'Project added.')
      const made = (await h.db.query("select p.nextudio_share_percent as rate, c.name as client from projects p join clients c on c.id = p.client_id where p.name = 'Example Garden' and p.organization_id = $1", [A.orgId])).rows
      if (made.length !== 1 || made[0].client !== 'Example Client Nine' || Number(made[0].rate) !== 8) throw new Error(`the project was not saved as typed: ${JSON.stringify(made)}`)

      const client = (await h.db.query("select id from clients where name = 'Example Client Nine' and organization_id = $1", [A.orgId])).rows[0]
      const estimate = await A.admin.post('/api/estimates', { estimate_number: null, title: 'Design Services', client_id: String(client.id), estimate_date: h.today, items: [{ name: 'Concept design', quantity: 1, unit: 'ls', unit_price: 200, vat: true }] })
      if (estimate.status !== 201) throw new Error(`the estimate was not saved: ${estimate.status}`)
      await page.goto(`${h.baseUrl}/estimates/${estimate.json.id}`)
      await page.waitForSelector('input[aria-label="VAT"]:checked', { timeout: 15000 })
      await page.waitForFunction(() => /VAT\s*11%/.test(document.querySelector('.doc-totals')?.textContent ?? ''), null, { timeout: 10000 }).catch(async () => {
        throw new Error(`no VAT row in the totals: ${(await page.locator('.doc-totals').innerText()).replace(/\s+/g, ' ').slice(0, 200)}`)
      })
      const totals = (await page.locator('.doc-totals').innerText()).replace(/\s+/g, ' ')
      // a brand-new estimate offers the VAT tick on each line it gets
      await page.goto(`${h.baseUrl}/estimates/new`)
      await page.click('button:has-text("Add item")')
      await page.fill('input[aria-label="Unit price"]', '200')
      await page.check('input[aria-label="VAT"]')
      await page.waitForFunction(() => /VAT\s*11%\s*\$22\.00/.test(document.querySelector('.doc-totals')?.textContent ?? ''), null, { timeout: 10000 })
      if (!totals.includes('$22.00') || !totals.includes('$222.00')) throw new Error(`the totals do not show the VAT and the total: ${totals.slice(0, 200)}`)
    })

    // (the printed invoice is a PDF made from the document data: run-books-decisions-test checks it never has the previous number)
    await step('an invoice is found by its previous number, on the Invoices list and in Books, and its page shows it', async () => {
      const client = (await h.db.query("select id from clients where name = 'Example Client One' and organization_id = $1", [A.orgId])).rows[0]
      await h.seedInvoice(A.orgId, String(client.id), null, 'EX_INV_30_007', 120)
      const renumbered = await h.seedInvoice(A.orgId, String(client.id), null, 'EX_INV_30_008', 80)
      await h.db.query("update invoices set previous_number = 'EX-OLD-0007' where id = $1", [renumbered])
      await page.goto(`${h.baseUrl}/invoices`)
      await page.waitForSelector('text=EX_INV_30_007', { timeout: 15000 })
      await page.fill('input[aria-label="Search the invoices"]', 'old-0007')
      await page.waitForFunction(() => document.querySelectorAll('table.data-table tbody tr').length === 1, null, { timeout: 10000 })
      const row = (await page.locator('table.data-table tbody tr').innerText()).replace(/\s+/g, ' ')
      if (!row.includes('EX_INV_30_008') || !row.includes('Previous number: EX-OLD-0007')) throw new Error(`the search by previous number found: ${row.slice(0, 160)}`)
      await page.goto(`${h.baseUrl}/books/to-collect`)
      await page.waitForSelector('text=EX_INV_30_007', { timeout: 15000 })
      await page.fill('input[aria-label="Search the invoices"]', 'OLD-0007')
      await page.waitForFunction(() => !document.body.innerText.includes('EX_INV_30_007') && document.body.innerText.includes('Previous number: EX-OLD-0007'), null, { timeout: 10000 })
      await page.goto(`${h.baseUrl}/invoices/${renumbered}`)
      await page.waitForSelector('text=Previous number:', { timeout: 15000 })
    })

    await step('the accounts tab shows opening, in, out and closing, and one statement', async () => {
      await page.goto(`${h.baseUrl}/books/accounts`)
      await page.waitForSelector('[data-document="account-balances"] th:has-text("Closing")')
      await page.click('button:has-text("Full year")')
      await page.locator('label', { hasText: 'Account' }).locator('select').selectOption({ label: '1010 · Example bank' })
      await page.waitForSelector('[data-document="account-statement"]')
    })

    for (const [tab, text] of [['overview', 'Client money held'], ['estimates', 'Estimates are written in Control'], ['money-out', 'Record money out'], ['transfers', 'Transfer between accounts'], ['to-collect', 'Still to collect'], ['customers', 'Only with something still to pay'], ['suppliers', 'Add a supplier'], ['partners', 'Combined statement'], ['settings', 'Chart of accounts'], ['month-close', 'Start date']]) {
      await step(`the ${tab} tab opens`, async () => {
        await page.goto(`${h.baseUrl}/books/${tab}`)
        await page.waitForSelector(`text=${text}`, { timeout: 15000 })
      })
    }

    await step('the month-close tab locks last month', async () => {
      await page.locator('tr', { hasText: pastMonth(1).month }).locator('button:has-text("Lock")').click()
      await toast(page, 'is locked')
    })

    await step('reopening a month asks for a written reason and shows in the lock log', async () => {
      await page.locator('tr', { hasText: pastMonth(1).month }).locator('button:has-text("Reopen")').click()
      await page.locator('.modal textarea, .modal input[type="text"], .modal input:not([type])').first().fill('A line was entered in the wrong month')
      await page.click('.modal button:has-text("Reopen the month")')
      await toast(page, 'is open again')
      await page.waitForSelector('[data-lock-log] td:has-text("A line was entered in the wrong month")')
      await page.waitForSelector(`[data-lock-log] td:has-text("Reopened ${pastMonth(1).month}")`)
    })

    await step('under 800px the sidebar is a wrapping row at the top: nothing hidden, nothing off the screen, every section reached', async () => {
      await page.setViewportSize({ width: 390, height: 780 })
      await page.goto(`${h.baseUrl}/books/settings`)
      const nav = page.locator(TABS)
      await page.waitForSelector(`${TABS} a[aria-current="page"]:has-text("Settings")`)
      await page.waitForSelector('text=Example bank')
      const shape = await nav.evaluate((el) => {
        const side = el.parentElement
        const links = [...el.children].map((a) => a.getBoundingClientRect())
        return {
          count: links.length, rows: new Set(links.map((box) => Math.round(box.top))).size, inside: links.every((box) => box.width > 0 && box.left >= 0 && box.right <= window.innerWidth),
          position: getComputedStyle(side).position, top: side.getBoundingClientRect().top, wide: side.getBoundingClientRect().width === window.innerWidth, sideways: document.querySelector('main').parentElement.scrollWidth > window.innerWidth,
          above: side.getBoundingClientRect().bottom <= document.querySelector('main').getBoundingClientRect().top + 1,
        }
      })
      if (shape.count !== 17 || shape.rows < 2 || !shape.inside || shape.position !== 'static' || shape.top !== 0 || !shape.wide || shape.sideways || !shape.above) throw new Error(`the sidebar on a phone: ${JSON.stringify(shape)}`)
      await page.click(`${TABS} a:has-text("Dashboard")`)
      await page.waitForSelector('h2:has-text("The company\'s money")')
      await page.click(`${TABS} a:has-text("Month close")`)
      await page.waitForSelector(`${TABS} a[aria-current="page"]:has-text("Month close")`)
      await page.waitForSelector('[data-lock-log]')
      if (!(await page.locator('button:has-text("Back to Control")').isVisible())) throw new Error('no way back on a phone')
      // 799px is still the row, 800px is the sidebar again
      await page.setViewportSize({ width: 799, height: 780 })
      if ((await nav.evaluate((el) => getComputedStyle(el.parentElement).position)) !== 'static') throw new Error('at 799px the sidebar is not a row')
      await page.setViewportSize({ width: 800, height: 780 })
      if ((await nav.evaluate((el) => getComputedStyle(el.parentElement).position)) !== 'sticky') throw new Error('at 800px the sidebar is not at the side')
      await page.setViewportSize({ width: 1280, height: 900 })
    })

    // a company with both spaces: Books above Site Accounts, and both open the same way
    const both = await h.seedCompany('Example Studio D', { siteAccounts: true })
    const bothPage = await openPage()
    await login(bothPage, both)
    await step('with both spaces on, the Books button is above Site Accounts, and Site Accounts still opens', async () => {
      const buttons = (await bothPage.locator('.sidebar-footer .sidebar-space-link').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim())
      if (buttons.length !== 2 || !buttons[0].startsWith('Books') || !buttons[1].startsWith('Site Accounts')) throw new Error(`the space buttons are: ${buttons.join(' | ')}`)
      await bothPage.click('.sidebar-footer .sidebar-space-link:has-text("Site Accounts")')
      await bothPage.waitForSelector('text=Construction sites and their expenses')
      if (!bothPage.url().includes('/site-accounts')) throw new Error(`the address is ${bothPage.url()}`)
    })

    const offPage = await openPage()
    await login(offPage, C)
    record('a company with Books off has no Books button and no Books link', (await offPage.locator('.sidebar-space-link:has-text("Books")').count()) === 0 && (await offPage.locator('.nav-link:has-text("Books")').count()) === 0)

    record('the browser reported no errors', errors.length === 0, errors.slice(0, 3).join(' | '))
    await browser.close()
    browser = null
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
    await h.checkEveryEntryBalances()
    await h.finish('every Books tab opens and the main jobs (money in, fee, voucher, statement, salary, reports, lock) work in a real browser.')
  } finally {
    if (browser) await browser.close().catch(() => undefined)
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
