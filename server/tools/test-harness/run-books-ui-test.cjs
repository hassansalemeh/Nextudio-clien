// Books (FEAT-08), the screens: zero production connection (see books-harness.cjs).
//
// Serves the real built client from the in-memory server and drives it with a real headless browser, as one admin
// going through Books from one end to the other: logs in as an invented admin, opens every Books section under its
// own title, records money in and money out with the form on top of each list (a site cost paid from a project
// account is charged its fee by itself), edits a line in that same form, moves money with the Transfers form, makes
// the fee invoice official under the next invoice number and pays it with the transfer "Pay it" opens filled in,
// saves a receipt signed on the two pads, uploads a statement and adds its missing line with the Money out form,
// pays a salary and a monthly provider with the Money out form those buttons open, attaches a signed receipt to a
// line already in the books, adds a project with its own account, writes an estimate with VAT in the editor of
// Books, reads the reports, the accounts, the partners and the customers, sees an earlier year stay on the screens
// until its December is locked, and locks and reopens a month. Fails on any browser error. A company with Books
// switched off must not see the Books button. Books is a full-screen space of its own (like Site Accounts): it opens
// from a button in the sidebar footer, is drawn without the app's sidebar, has its own sidebar (the logo, the 17
// sections with one address each, the way back at the bottom), its own look (colours light and dark, two typefaces
// served by the app itself), and goes back to Control, whose look it leaves alone.
//
// This test follows one path through the screens, each step using what the steps before it saved. Every button,
// picker and message of each screen is checked on its own by the three screen tests:
//   run-books-screens-a-test.cjs  Estimates, Invoices and the fee invoice card
//   run-books-screens-b-test.cjs  Money in, Money out, Transfers, Receipts and Statements
//   run-books-screens-c-test.cjs  Customers, Suppliers, Employees and Projects
// (All four copy the built client into server/public and delete it when done: run one at a time.)
//
// The screens say what they did under their own button (not in a toast, except Month close), open no dialog to
// edit a line or to make a receipt, and send the admin to the Money out or the Transfers form already filled in
// where a button used to record money by itself.
//
// What the screens do not offer is set up through the API instead: the project account, the partner, the number
// pattern of estimates, a supplier as a monthly service provider, and the start date of the open books.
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
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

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
    const { cat } = await h.seedChart(A.admin)
    const villa = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
    // the screens no longer add an account or a partner: the project's own account and one partner come from the API
    const villaAccount = await A.admin.post('/api/books/accounts', { code: '1110', name: 'Example Villa account', kind: 'money', money_type: 'cash', project_id: villa.projectId })
    if (villaAccount.status !== 201) throw new Error(`the project account was not created: ${villaAccount.status} ${JSON.stringify(villaAccount.json)}`)
    const partner = await A.admin.post('/api/books/partners', { name: 'Example Partner A', code: 'P-1' })
    if (partner.status !== 201) throw new Error(`the partner was not created: ${partner.status} ${JSON.stringify(partner.json)}`)
    await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 1200, $1)", [A.orgId])

    browser = await chromium.launch({ executablePath, headless: true })
    const errors = []
    const openPage = async () => {
      // the browser keeps the harness's clock (UTC): just after local midnight the two would not be on the same day
      const context = await browser.newContext({ timezoneId: 'UTC', viewport: { width: 1280, height: 900 } })
      const page = await context.newPage()
      page.on('pageerror', (err) => errors.push(`page error: ${err.message}`))
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(`console: ${message.text()} (on ${page.url()}${message.location().url ? `, from ${message.location().url.slice(0, 120)}` : ''})`)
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
    // a form field by the exact words of its label (the label's own first text), inside a page or a part of it
    const field = (scope, label) => scope.locator(`xpath=.//label[normalize-space(text()[1])="${label}"]`).first()
    // (only Month close still answers with a toast: the other screens write their message under their own button)
    const toast = (page, text) => page.waitForSelector(`.toast-success:has-text("${text}")`, { timeout: 15000 })
    // waits for the message a screen writes under its button, and says what it reads when it is not the one expected
    const says = async (page, selector, text) => {
      try {
        await page.waitForFunction(([sel, words]) => [...document.querySelectorAll(sel)].some((el) => (el.textContent ?? '').includes(words)), [selector, text], { timeout: 15000 })
      } catch {
        throw new Error(`${selector} reads "${((await page.locator(selector).first().textContent().catch(() => '')) ?? '').trim()}" and not "${text}"`)
      }
    }
    // the words of the option a picker shows
    const chosen = (select) => select.evaluate((el) => el.options[el.selectedIndex]?.text ?? '')
    // the figure of a tile or a cell, without the small words under it
    const figure = (locator) => locator.evaluate((el) => (el.childNodes[0]?.textContent ?? '').trim())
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
    const year = String(new Date().getFullYear())
    const thisMonthName = `${MONTH_NAMES[Number(pastMonth(0).month.slice(5, 7)) - 1]} ${pastMonth(0).month.slice(0, 4)}`
    await step('Books opens from its own button in the sidebar footer, as a full-screen space without the sidebar', async () => {
      if ((await page.locator('.nav-link:has-text("Books")').count()) !== 0) throw new Error('Books is still a link of the menu')
      await page.click('.sidebar-footer .sidebar-space-link:has-text("Books")')
      await page.waitForSelector('main h1:has-text("Nextudio money")')
      await page.waitForSelector(`${TABS} a[aria-current="page"]:has-text("Dashboard")`)
      if ((await page.locator('.app-sidebar').count()) !== 0) throw new Error('the sidebar is still drawn inside Books')
      if (!page.url().endsWith('/books')) throw new Error(`the address is ${page.url()}`)
    })

    // each section, its address, its own title and a few words only that section shows
    const SECTIONS = [
      ['Dashboard', 'dashboard', 'Nextudio money', 'Where the money is'],
      ['Money in', 'money-in', 'Money in', 'Save money in'],
      ['Money out', 'money-out', 'Money out', 'Save money out'],
      ['Transfers', 'transfers', 'Transfers', 'Nextudio fees waiting in project accounts'],
      ['Receipts', 'vouchers', 'Receipts', 'Saved receipts'],
      ['Statements', 'statements', 'Bank and Whish statements', 'Statement file (.xlsx, .xls or .csv)'],
      ['Projects', 'fees', 'Projects', 'Nextudio fee % on site costs'],
      ['Customers', 'customers', 'Customers', 'New customer'],
      ['Estimates', 'estimates', 'Estimates', 'Value of open estimates'],
      ['Invoices', 'to-collect', 'Invoices', 'Still to collect'],
      ['Suppliers', 'suppliers', 'Suppliers', 'Add a supplier'],
      ['Employees', 'employees', 'Employees', 'Monthly service providers'],
      ['Partners', 'partners', 'Partners', 'Net taken'],
      ['Accounts', 'accounts', 'Accounts', 'All accounts'],
      ['Reports', 'reports', 'Reports', 'Save trial balance as PDF'],
      ['Month close', 'month-close', 'Month close', 'Open months'],
      ['Settings', 'settings', 'Settings', 'Where entries are saved'],
    ]
    await step('Books has its own left sidebar: the logo, the 17 sections in order, and the way back at the bottom', async () => {
      const labels = await page.locator(`${TABS} a`).allTextContents()
      if (labels.join('|') !== SECTIONS.map((section) => section[0]).join('|')) throw new Error(`the sections are ${labels.join(', ')}`)
      const addresses = await page.locator(`${TABS} a`).evaluateAll((links) => links.map((a) => a.getAttribute('href')))
      if (addresses.join('|') !== SECTIONS.map((section) => `/books/${section[1]}`).join('|')) throw new Error(`the addresses are ${addresses.join(', ')}`)
      const bar = await page.locator(TABS).evaluate((nav) => {
        const side = nav.parentElement
        const box = side.getBoundingClientRect()
        const style = getComputedStyle(side)
        const parts = [...side.children]
        return {
          tag: side.tagName, left: box.left, width: box.width, height: box.height, screen: window.innerHeight, position: style.position, line: style.borderRightWidth,
          first: `${parts[0].tagName} ${parts[0].getAttribute('alt')}`, logoDrawn: parts[0].naturalWidth > 0, second: parts[1].textContent.trim(), third: parts[2] === nav, last: parts[parts.length - 1].textContent.trim(),
          backUnderNav: parts[parts.length - 1].getBoundingClientRect().top >= nav.getBoundingClientRect().bottom,
        }
      })
      if (bar.tag !== 'ASIDE' || bar.left !== 0 || bar.width !== 230 || bar.height !== bar.screen || bar.position !== 'sticky' || bar.line !== '1px') throw new Error(`the sidebar: ${JSON.stringify(bar)}`)
      if (bar.first !== 'IMG Nextudio' || !bar.logoDrawn || bar.second !== 'Accounting system' || !bar.third) throw new Error(`the top of the sidebar: ${JSON.stringify(bar)}`)
      if (!bar.last.includes('Back to Control') || !bar.backUnderNav) throw new Error(`the bottom of the sidebar: ${JSON.stringify(bar)}`)
      if ((await page.locator('main h1').textContent()) !== 'Nextudio money') throw new Error('the page has no title of its own')
    })

    const look = () => page.evaluate(() => {
      const css = (selector, property) => getComputedStyle(document.querySelector(selector))[property]
      return {
        page: css('main', 'backgroundColor'), side: css('aside', 'backgroundColor'), card: css('main .card', 'backgroundColor'), cardBorder: css('main .card', 'borderTopWidth'), cardRadius: css('main .card', 'borderTopLeftRadius'),
        chosen: css('aside a[aria-current="page"]', 'backgroundColor'), chosenText: css('aside a[aria-current="page"]', 'color'), text: css('main', 'fontFamily'), size: css('main', 'fontSize'), title: css('main h1', 'fontFamily'),
        // the first tile is the inverted one: an ordinary tile is the second
        tile: css('main .dashboard-metrics > div:nth-child(2)', 'backgroundColor'),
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
      const main = await page.locator('main .dashboard-metrics > div', { hasText: "Nextudio's money today" }).first().evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color])
      if (main[0] !== 'rgb(17, 17, 17)' || main[1] !== 'rgb(255, 255, 255)') throw new Error(`the main tile is ${main}`)
    })

    await step('with the computer set to dark, Books is dark', async () => {
      await page.emulateMedia({ colorScheme: 'dark' })
      const dark = await look()
      await page.emulateMedia({ colorScheme: 'light' })
      const want = { page: 'rgb(18, 18, 18)', side: 'rgb(24, 24, 24)', card: 'rgb(28, 28, 28)', chosen: 'rgb(237, 237, 237)', chosenText: 'rgb(18, 18, 18)' }
      for (const [key, value] of Object.entries(want)) if (dark[key] !== value) throw new Error(`${key} is ${dark[key]}, not ${value}`)
    })

    // (the Dashboard used to have two views, "The year" and "Today": it is one page now)
    await step('the Dashboard is one page: its four tiles and its five cards, with no second view to switch to', async () => {
      const tiles = (await page.locator('main > dl.dashboard-metrics > div > dt').allTextContents()).join('|')
      if (tiles !== `Nextudio's money today|Money in · ${thisMonthName}|Money out · ${thisMonthName}|Still to collect`) throw new Error(`the tiles are ${tiles}`)
      // (a title's own words: the last card has two pickers inside its title)
      const cards = (await page.locator('main .card > h2').evaluateAll((titles) => titles.map((h2) => [...h2.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent).join('').trim()))).join('|')
      if (cards !== `Where the money is|Client money held in project accounts|Money in and money out by month|${year} at a glance (live)|Money in and out by category`) throw new Error(`the cards are ${cards}`)
      if ((await page.locator('main a:has-text("Today"), main a:has-text("The year"), main a[href$="/books/overview"]').count()) !== 0) throw new Error('the Dashboard still links to a second view')
      if (!page.url().endsWith('/books')) throw new Error(`the address is ${page.url()}`)
    })

    await step('each tab keeps its address through a refresh and the browser\'s Back, and "Back to Control" closes the space', async () => {
      await page.click(`${TABS} a:has-text("Money out")`)
      await page.waitForSelector('button:has-text("Save money out")')
      await page.click(`${TABS} a:has-text("Transfers")`)
      await page.waitForSelector('button:has-text("Save transfer")')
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

    const postingOf = async (description) =>
      (await db.query('select a.code, l.debit, l.credit from books_entry_lines l join books_entries e on e.id = l.entry_id join books_accounts a on a.id = l.account_id where e.description = $1 order by l.debit desc', [description])).rows.map((line) => `${line.code} ${Number(line.debit)}/${Number(line.credit)}`).join(', ')

    // the form on top of Money in, Money out and Transfers, and the message under its button
    const form = () => page.locator('[data-entry-form]')
    const SAVED = 'Saved. Every report has been updated.'
    const openForm = async (address) => {
      await page.goto(`${h.baseUrl}/books/${address}`)
      await form().waitFor()
    }

    await step('money in: the form says what it will post before saving, then saves it and says so under its button', async () => {
      await openForm('money-in')
      await field(form(), 'Into account').locator('select').selectOption({ label: 'Example bank' })
      await field(form(), 'Type').locator('select').selectOption({ label: 'From partners' })
      await field(form(), 'Received from').locator('input').fill('Example Partner A')
      await field(form(), 'Amount (USD)').locator('input').fill('500')
      await field(form(), 'Description').locator('input').fill('Partners put money in')
      await form().locator('p', { hasText: 'Will post: Debit 1010 Example bank, credit 3000 Partners · $500' }).waitFor()
      await page.click('button:has-text("Save money in")')
      await says(page, '[data-entry-message]', SAVED)
      if ((await page.locator('.modal').count()) !== 0) throw new Error('saving opened a dialog')
      await page.waitForSelector('td:has-text("Partners put money in")')
    })

    // (the "Posting" button of a line is gone: the list shows the line, and the posting is read in the database)
    await step('the saved line is listed with its account, type and amount under a total, and it posted both sides', async () => {
      const row = (await page.locator('tr', { hasText: 'Partners put money in' }).innerText()).replace(/\s+/g, ' ')
      for (const part of ['Example bank', 'From partners', 'Example Partner A · Partners put money in', '$500']) if (!row.includes(part)) throw new Error(`the line reads: ${row}`)
      if (row.includes('$500.00')) throw new Error(`a whole amount still shows its cents: ${row}`)
      const total = (await page.locator('[data-total]').innerText()).replace(/\s+/g, ' ')
      if (!total.includes('1 lines') || !total.includes('$500')) throw new Error(`the total reads: ${total}`)
      const posting = await postingOf('Partners put money in')
      if (posting !== '1010 500/0, 3000 0/500') throw new Error(`the entry posted ${posting}`)
    })

    await step('transfers: one form with its four kinds moves money between two accounts, into one list', async () => {
      await openForm('transfers')
      const kinds = (await field(form(), 'Kind').locator('option').allTextContents()).join('|')
      if (kinds !== 'Move earned fees to Nextudio|Nextudio fee taken from site money|Move between Nextudio accounts|Move between any accounts') throw new Error(`the kinds are ${kinds}`)
      await field(form(), 'Kind').locator('select').selectOption({ label: 'Move between Nextudio accounts' })
      await field(form(), 'From').locator('select').selectOption({ label: 'Example bank' })
      await field(form(), 'To').locator('select').selectOption({ label: 'Example wallet' })
      await field(form(), 'Amount (USD)').locator('input').fill('20')
      await field(form(), 'Description').locator('input').fill('Top up the wallet')
      await form().locator('p', { hasText: 'Will post: Debit 1020 Example wallet, credit 1010 Example bank · $20' }).waitFor()
      await page.click('button:has-text("Save transfer")')
      await says(page, '[data-entry-message]', SAVED)
      const row = (await page.locator('tr', { hasText: 'Top up the wallet' }).innerText()).replace(/\s+/g, ' ')
      if (!row.includes('Example bank → Example wallet') || !row.includes('Move between Nextudio accounts') || !row.includes('$20')) throw new Error(`the transfer reads: ${row}`)
    })

    await step('a site cost paid from a project account is charged the project fee by itself: income when charged, the cash not moved yet', async () => {
      await openForm('money-in')
      // picking the project's own account fills the type and the project
      await field(form(), 'Into account').locator('select').selectOption({ label: 'Example Villa account' })
      const filled = [await chosen(field(form(), 'Type').locator('select')), await chosen(field(form(), 'Project').locator('select'))].join(' / ')
      if (filled !== 'Client site money / Example Villa') throw new Error(`the project account filled the form with ${filled}`)
      await field(form(), 'Received from').locator('input').fill('Example Client One')
      await field(form(), 'Amount (USD)').locator('input').fill('1000')
      await field(form(), 'Description').locator('input').fill('Client money for the site')
      await page.click('button:has-text("Save money in")')
      await says(page, '[data-entry-message]', SAVED)
      await openForm('money-out')
      await field(form(), 'From account').locator('select').selectOption({ label: 'Example Villa account' })
      // (the site cost is offered once, under the words of the books)
      await field(form(), 'Category').locator('select').selectOption({ label: 'Paid to supplier / site cost (from a project account)' })
      if ((await chosen(field(form(), 'Project').locator('select'))) !== 'Example Villa') throw new Error('the project account did not fill the project')
      await field(form(), 'Amount (USD)').locator('input').fill('400')
      await field(form(), 'Description').locator('input').fill('Tiles for the site')
      await form().locator('p', { hasText: 'plus Nextudio fee 10% = $40, charged automatically' }).waitFor()
      await page.click('button:has-text("Save money out")')
      await says(page, '[data-entry-message]', 'Saved. Nextudio fee of $40 (10%) charged automatically; it waits in the project account until you move it.')
      const taken = Number((await db.query("select count(*)::int as n from books_entries where kind = 'fee_from_site'")).rows[0].n)
      if (taken !== 0) throw new Error('a fee was collected when it should only be charged')
    })

    // (the edit dialog is gone, and so is the "Edited" mark of a line typed here: only a line of imported books
    // shows it, which run-books-screens-b-test checks)
    await step('Edit on a line of the list opens it in the form on top; once saved its fee follows the new amount, and Month close can undo the change', async () => {
      const line = page.locator('main table tbody tr', { hasText: 'Tiles for the site' })
      await line.locator('button:has-text("Edit")').click()
      await page.waitForSelector('[data-edit-note]')
      if ((await page.locator('.modal').count()) !== 0) throw new Error('Edit opened a dialog')
      const note = await page.locator('[data-edit-note]').innerText()
      if (!/Editing the \d{4}-\d{2}-\d{2} entry of \$400\./.test(note) || !note.includes('Change what you need and press Save.')) throw new Error(`the note reads: ${note}`)
      if ((await field(form(), 'Description').locator('input').inputValue()) !== 'Tiles for the site') throw new Error('the form does not hold the line')
      await field(form(), 'Amount (USD)').locator('input').fill('500')
      await page.click('button:has-text("Save money out")')
      await says(page, '[data-entry-message]', 'Changes saved. Saved. Nextudio fee of $50 (10%) charged automatically')
      await line.locator('td', { hasText: /^\$500$/ }).waitFor()
      const rows = await line.count()
      if (rows !== 1) throw new Error(`the edited line shows ${rows} times`)
      // the fee follows the new amount, and the fees of the list are added up under it
      const cells = (await line.locator('td').allInnerTexts()).map((text) => text.trim())
      if (cells[5] !== '$500' || cells[6] !== '$50') throw new Error(`the edited line reads: ${cells.join(' | ')}`)
      await page.locator('[data-fee-summary] tr', { hasText: 'Charged, not collected yet' }).locator('td', { hasText: /^\$50$/ }).waitFor()
      await page.goto(`${h.baseUrl}/books/month-close`)
      await page.locator('.card', { hasText: 'Changes to' }).locator('button:has-text("Undo")').waitFor()
    })

    await step('the fee waits in the project account: Transfers lists it, and "Move to the safe" fills the form', async () => {
      await openForm('transfers')
      const waiting = page.locator('.card', { hasText: 'Nextudio fees waiting in project accounts' }).locator('tr', { hasText: 'Example Villa account' })
      await waiting.locator('td', { hasText: /^\$50$/ }).waitFor()
      // another kind first, to see the button choose the right one
      await field(form(), 'Kind').locator('select').selectOption({ label: 'Move between any accounts' })
      await waiting.locator('button:has-text("Move to the safe")').click()
      const filled = [await chosen(field(form(), 'Kind').locator('select')), await chosen(field(form(), 'From').locator('select')), await chosen(field(form(), 'To').locator('select')), await field(form(), 'Amount (USD)').locator('input').inputValue()].join(' / ')
      if (filled !== 'Move earned fees to Nextudio / Example Villa account / Example safe / 50') throw new Error(`the form was filled with ${filled}`)
    })

    // (the fee invoice takes its number from the invoices now, and "Pay it" moves nothing by itself: it opens
    // Transfers filled in. run-books-screens-a-test presses every button of the card.)
    await step('the fee invoice is previewed and made official under the next invoice number; "Pay it" opens Transfers filled in, and saving there moves the earned fees', async () => {
      await page.goto(`${h.baseUrl}/books/to-collect`)
      const card = page.locator('[data-fee-invoice]')
      await card.waitFor()
      if ((await chosen(field(card, 'Project account').locator('select'))) !== 'Example Villa account (10%)') throw new Error('the fee invoice is not of the project account')
      await card.locator('text=10% on site cost $500').first().waitFor()
      const pay = card.locator('button:has-text("Pay it: move $50.00 from Example Villa account to Nextudio")')
      await pay.waitFor()
      const official = card.locator('button:has-text("Make it official")')
      const number = ((await official.innerText()).match(/\(save (.+)\)/) ?? [])[1]
      if (!number) throw new Error(`the button reads: ${await official.innerText()}`)
      await official.click()
      await card.locator('[data-official]', { hasText: `Official invoice ${number} saved · $50.00` }).waitFor()
      // it is an invoice like the others: listed with them, and paid by moving the fees (no "Record payment")
      const listed = page.locator(`tr[data-invoice="${number}"]`)
      await listed.waitFor()
      if ((await listed.locator('button:has-text("Record payment")').count()) !== 0) throw new Error('a fee invoice offers "Record payment"')
      await pay.click()
      await page.waitForURL('**/books/transfers**')
      await form().waitFor()
      await page.waitForFunction(() => [...document.querySelectorAll('[data-entry-form] input')].some((input) => input.value.startsWith('Fee invoice ')))
      const filled = [await chosen(field(form(), 'Kind').locator('select')), await chosen(field(form(), 'From').locator('select')), await chosen(field(form(), 'To').locator('select')), await field(form(), 'Amount (USD)').locator('input').inputValue(), await field(form(), 'Description').locator('input').inputValue()].join(' / ')
      if (filled !== `Move earned fees to Nextudio / Example Villa account / Example safe / 50 / Fee invoice ${number}`) throw new Error(`Transfers opened with ${filled}`)
      const movedOf = async () => (await db.query("select count(*)::int as n from books_entries where kind = 'fee_move'")).rows[0].n
      if ((await movedOf()) !== 0) throw new Error('"Pay it" moved money by itself')
      await page.click('button:has-text("Save transfer")')
      await says(page, '[data-entry-message]', SAVED)
      if ((await movedOf()) !== 1) throw new Error(`expected one "move earned fees" transfer, found ${await movedOf()}`)
      await page.locator('text=No fees waiting.').waitFor()
      // once its fees are moved the invoice is paid: it leaves the open ones
      await page.goto(`${h.baseUrl}/books/to-collect`)
      await page.locator('button:has-text("All invoices (1)")').click()
      await listed.locator('td', { hasText: /^Paid$/ }).waitFor()
    })

    // (nobody is asked who signs for Nextudio any more, and only the other party must sign:
    // run-books-screens-b-test presses every button of the form and of a saved receipt)
    await step('a receipt is refused unsigned, then signed on both pads and saved with its money', async () => {
      await page.goto(`${h.baseUrl}/books/vouchers`)
      const receipt = page.locator('[data-receipt-form]')
      await receipt.waitFor()
      if ((await chosen(field(receipt, 'Kind').locator('select'))) !== 'Money out: payment voucher') throw new Error('the form does not start on a payment voucher')
      await field(receipt, 'Paid to (supplier)').locator('input').fill('Example Landlord')
      await field(receipt, 'WhatsApp number').locator('input').fill('03 000 001')
      await field(receipt, 'Type of service').locator('select').selectOption({ label: 'Rent and utilities' })
      await field(receipt, 'Paid from / into').locator('select').selectOption({ label: 'Example bank' })
      await field(receipt, 'Books category').locator('select').selectOption({ label: 'Rent' })
      await receipt.locator('input[aria-label="Line description"]').fill('Office rent')
      await receipt.locator('input[aria-label="Line amount"]').fill('300')
      await receipt.locator('p', { hasText: 'Total $300 · will post: Debit 5100 Rent, credit 1010 Example bank · $300' }).waitFor()
      // the receipt as it will read, beside the form
      const preview = (await page.locator('[data-receipt-view] [data-receipt-paper]').innerText()).replace(/\s+/g, ' ')
      for (const part of ['PAYMENT VOUCHER', 'Example Landlord', 'Rent and utilities', 'Office rent', '$300.00']) if (!preview.includes(part)) throw new Error(`the preview reads: ${preview.slice(0, 300)}`)
      await receipt.locator('button[type="submit"]').click()
      await says(page, '[data-receipt-message]', 'The supplier must sign first.')
      const pads = receipt.locator('canvas')
      await draw(page, pads.nth(0))
      await draw(page, pads.nth(1))
      await receipt.locator('button[type="submit"]').click()
      await page.waitForSelector('[data-receipt-view] button:has-text("Save as PDF")', { timeout: 20000 })
      await says(page, '[data-receipt-message]', 'Saved and recorded in the books.')
      const number = (await page.locator('[data-receipt-view] h2').first().innerText()).trim()
      const saved = page.locator('.card', { hasText: 'Saved receipts' }).locator('tbody tr', { hasText: number })
      const cells = (await saved.locator('td').allInnerTexts()).map((text) => text.trim())
      if (cells[2] !== 'Money out' || cells[3] !== 'Example Landlord' || cells[5] !== 'Rent and utilities' || cells[6] !== '$300' || cells[7] !== 'Yes') throw new Error(`the saved receipt reads: ${cells.join(' | ')}`)
      const signatures = Number((await db.query('select count(*)::int as n from books_voucher_signatures where octet_length(image) > 200')).rows[0].n)
      if (signatures !== 2) throw new Error(`expected 2 drawn signatures, found ${signatures}`)
      const posting = await postingOf(`Receipt ${number} · Rent and utilities`)
      if (posting !== '5100 300/0, 1010 0/300') throw new Error(`the receipt posted ${posting}`)
      // "New receipt" empties the form, and "Open" in the list shows the saved one again
      await page.locator('[data-receipt-view] button:has-text("New receipt")').click()
      await page.waitForSelector('[data-receipt-view] h2:has-text("Receipt preview")')
      await saved.locator('button:has-text("Open")').click()
      await page.waitForSelector(`[data-receipt-view] h2:has-text("${number}")`)
      for (const name of ['Save as PDF', 'Save as JPEG', 'Send on WhatsApp (JPEG)']) await page.locator(`[data-receipt-view] button:has-text("${name}")`).waitFor()
    })

    // (matching no longer keeps a list of saved statements, and a missing line is added with the Money out form)
    await step('a statement is uploaded, its columns guessed, and the line missing in the books is added with the Money out form', async () => {
      const month = pastMonth(0).month
      const csv = ['Date,Details,Money out,Money in', `01/${month.slice(5)}/${month.slice(0, 4)},Bank charges,4.50,`].join('\n')
      await page.goto(`${h.baseUrl}/books/statements`)
      await page.waitForSelector('main input[type="file"]')
      await field(page.locator('main'), 'Account').locator('select').selectOption({ label: 'Example bank' })
      await page.setInputFiles('main input[type="file"]', { name: 'example.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
      await says(page, '[data-statement-message]', '1 lines read. Check the columns, then press Match.')
      // the pickers already show the column each one was guessed to be
      await page.locator('h3:has-text("Which column is which")').waitFor()
      const columns = page.locator('.card', { hasText: 'Which column is which' })
      const guessed = []
      for (const label of ['Date', 'Description', 'Money in (credit)', 'Money out (debit)', 'Or one amount column (+ in, - out)']) guessed.push(await chosen(field(columns, label).locator('select')))
      if (guessed.join('|') !== 'Date|Details|Money in|Money out|(none)') throw new Error(`the columns were guessed as ${guessed.join(', ')}`)
      await page.click('button:has-text("Match with the books")')
      await page.waitForSelector('[data-statement-result]')
      const missing = page.locator('[data-statement-result] dl.dashboard-metrics > div', { hasText: 'On the statement, not in the books' }).locator('dd')
      if ((await figure(missing)) !== '1') throw new Error(`lines not in the books: ${await figure(missing)}`)
      const line = page.locator('[data-statement-result] .card', { hasText: 'Statement lines' }).locator('tbody tr', { hasText: 'Bank charges' })
      await line.locator('span:has-text("Missing in books")').waitFor()
      // "Add to books" opens Money out with the statement line in it
      await line.locator('button:has-text("Add to books")').click()
      await page.waitForURL('**/books/money-out?**')
      await form().waitFor()
      const filled = [await field(form(), 'Date').locator('input').inputValue(), await chosen(field(form(), 'From account').locator('select')), await field(form(), 'Amount (USD)').locator('input').inputValue(), await field(form(), 'Description').locator('input').inputValue()].join(' / ')
      if (filled !== `${month}-01 / Example bank / 4.5 / Bank charges`) throw new Error(`Money out opened with ${filled}`)
      await field(form(), 'Category').locator('select').selectOption({ label: 'Bank charges' })
      await field(form(), 'Paid to').locator('select').selectOption({ label: 'Bank' })
      await page.click('button:has-text("Save money out")')
      await says(page, '[data-entry-message]', SAVED)
      // back on Statements the same statement is checked again: the line is matched now
      await page.goto(`${h.baseUrl}/books/statements`)
      await page.waitForSelector('[data-statement-result]')
      await line.locator('span:has-text("Matched")').waitFor()
      if ((await figure(missing)) !== '0') throw new Error(`lines still not in the books: ${await figure(missing)}`)
    })

    // Money out, opened by another screen with a person in it: the form as it is once the people have loaded
    const moneyOutFor = async (who) => {
      await page.waitForURL('**/books/money-out?**')
      await form().waitFor()
      await page.waitForFunction((name) => {
        const select = [...document.querySelectorAll('[data-entry-form] select')].find((el) => /^(employee|supplier):/.test(el.value))
        return Boolean(select) && (select.options[select.selectedIndex]?.text ?? '').startsWith(name)
      }, who)
      return [await chosen(field(form(), 'Category').locator('select')), await field(form(), 'Amount (USD)').locator('input').inputValue(), await field(form(), 'Description').locator('input').inputValue()].join(' / ')
    }

    // (no "Paid from" row and no "Record" button any more: run-books-screens-c-test covers Employees in full)
    await step('"Pay salary" opens Money out with the employee, the salary and the month in it; nothing is recorded until it is saved there', async () => {
      await page.goto(`${h.baseUrl}/books/employees`)
      const row = page.locator('tr', { hasText: 'Example Architect' })
      await row.locator('button:has-text("Pay salary")').click()
      const filled = await moneyOutFor('Example Architect')
      if (filled !== `Staff salaries / 1200 / Salary ${thisMonthName}`) throw new Error(`Money out opened with ${filled}`)
      const paid = async () => (await db.query('select count(*)::int as n from books_entries where employee_id is not null')).rows[0].n
      if ((await paid()) !== 0) throw new Error('"Pay salary" recorded the salary by itself')
      await field(form(), 'From account').locator('select').selectOption({ label: 'Example bank' })
      await page.click('button:has-text("Save money out")')
      await says(page, '[data-entry-message]', SAVED)
      if ((await postingOf(`Salary ${thisMonthName}`)) !== '5000 1200/0, 1010 0/1200') throw new Error(`the salary posted ${await postingOf(`Salary ${thisMonthName}`)}`)
      // paid this year, and the day it was last paid
      await page.goto(`${h.baseUrl}/books/employees`)
      await row.locator('td').nth(4).filter({ hasText: '$1,200' }).waitFor()
      if (!/^\d{4}-\d{2}-\d{2}$/.test((await row.locator('td').nth(5).innerText()).trim())) throw new Error('the day the salary was last paid is not shown')
    })

    const paper = (name) => page.locator(`[data-document="${name}"]`)
    const report = async (label, name) => {
      await page.click(`main button[aria-pressed]:has-text("${label}")`)
      await paper(name).waitFor()
      await page.waitForSelector(`button:has-text("Save ${label.toLowerCase()} as PDF")`)
    }
    // (the "Per project" and "Account statement" reports are gone: the account balances report is read instead,
    // and one account is read in the general ledger and on the Accounts page)
    await step('the reports show the figures on one sheet each, and the trial balance balances', async () => {
      await page.goto(`${h.baseUrl}/books/reports`)
      // the trial balance is the one shown first, as at a day
      await page.waitForSelector('main button[aria-pressed="true"]:has-text("Trial balance")')
      const names = (await page.locator('main button[aria-pressed]').allTextContents()).join('|')
      if (names !== 'Trial balance|Profit and loss|Balance sheet|Cash flow|Account balances|General ledger') throw new Error(`the reports are ${names}`)
      await paper('trial-balance').locator('text=Debits equal credits: the books balance.').waitFor()
      await field(page, 'As at').locator('input[type="date"]').waitFor()
      const fees = (await paper('trial-balance').locator('tr', { hasText: 'Contracting fees' }).innerText()).replace(/\s+/g, ' ')
      if (!fees.includes('4010') || !fees.includes('$50.00')) throw new Error(`the fee income reads: ${fees}`)
      await report('Profit and loss', 'profit-and-loss')
      await field(page, 'From').locator('input[type="date"]').waitFor()
      // fees 50, less rent 300, bank charges 4.50 and the salary 1,200: a loss, written in brackets
      const result = (await paper('profit-and-loss').locator('tr', { hasText: 'Profit before partners' }).innerText()).replace(/\s+/g, ' ')
      if (!result.includes('($1,454.50)')) throw new Error(`the result reads: ${result}`)
      await report('Account balances', 'account-balances')
      const bank = (await paper('account-balances').locator('tr', { hasText: 'Example bank' }).innerText()).replace(/\s+/g, ' ')
      if (!bank.includes('1010') || !bank.includes('$500.00')) throw new Error(`the bank account reads: ${bank}`)
      await paper('account-balances').locator('tr', { hasText: 'Example Villa account' }).waitFor()
    })

    await step('the other reports open, the general ledger shows one account or all, and a report prints as a PDF', async () => {
      await report('Balance sheet', 'balance-sheet')
      await paper('balance-sheet').locator('text=Assets equal liabilities plus equity.').waitFor()
      await report('Cash flow', 'cash-flow')
      await paper('cash-flow').locator('td:has-text("Nextudio money at the end")').waitFor()
      await report('General ledger', 'general-ledger')
      // it opens on one account; "All accounts" is the empty choice
      const account = field(page, 'Account').locator('select')
      if ((await chosen(account)) !== '1000 Example safe') throw new Error(`the general ledger opens on ${await chosen(account)}`)
      await account.selectOption({ label: '1010 Example bank' })
      await paper('general-ledger').locator('text=1010 Example bank ·').waitFor()
      await paper('general-ledger').locator('td:has-text("Closing balance")').waitFor()
      await account.selectOption({ label: 'All accounts' })
      await paper('general-ledger').locator('text=All accounts ·').waitFor()
      const [pdf] = await Promise.all([page.waitForResponse((r) => r.url().includes('/api/books/documents/general-ledger') && r.url().includes('format=pdf')), page.click('button:has-text("Save general ledger as PDF")')])
      if (pdf.status() !== 200 || !String(pdf.headers()['content-type']).includes('application/pdf')) throw new Error('the PDF answered ' + pdf.status())
    })

    await step('the money list filters by search as you type and by account, and shows its total', async () => {
      await page.goto(`${h.baseUrl}/books/money-out`)
      const total = async () => (await page.locator('[data-total]').innerText()).replace(/\s+/g, ' ').trim()
      await page.waitForSelector('[data-total]')
      if (!(await total()).includes('4 lines') || !(await total()).includes('$2,004.50')) throw new Error(`the total of the month reads: ${await total()}`)
      await field(page, 'Search').locator('input').fill('no such line anywhere')
      await page.waitForSelector('text=Nothing in these dates.')
      await field(page, 'Search').locator('input').fill('rent')
      await page.waitForFunction(() => document.querySelector('[data-total]')?.textContent.includes('1 lines'))
      await page.click('button:has-text("Clear filters")')
      await page.waitForFunction(() => document.querySelector('[data-total]')?.textContent.includes('4 lines'))
      // Nextudio's own accounts together leave out what was paid from a project account
      await field(page, 'Account').locator('select').selectOption('company')
      await page.waitForFunction(() => document.querySelector('[data-total]')?.textContent.includes('3 lines'))
      if (!(await total()).includes('$1,504.50') || (await page.locator('td:has-text("Tiles for the site")').count()) !== 0) throw new Error(`the total of Nextudio's accounts reads: ${await total()}`)
      // the quick date buttons set the first day and leave "To" empty (today), and the list follows
      await page.click('button:has-text("Clear filters")')
      await page.click('[data-quick-date]:has-text("This month")')
      const from = await field(page, 'From').locator('input').inputValue()
      const to = await field(page, 'To').locator('input').inputValue()
      if (!/^\d{4}-\d{2}-01$/.test(from) || to !== '') throw new Error(`"This month" set the dates ${from} to ${to}`)
      await page.waitForSelector('[data-total]')
      await page.click(`[data-quick-date]:has-text("All ${from.slice(0, 4)}")`)
      if ((await field(page, 'From').locator('input').inputValue()) !== `${from.slice(0, 4)}-01-01`) throw new Error('"All year" did not set the first day of the year')
      await page.waitForSelector('[data-total]')
    })

    // (no screen makes a supplier a monthly service provider any more: that is set through the API here.
    // run-books-screens-c-test covers Suppliers and the monthly providers in full.)
    await step('a supplier is added on Suppliers; made a monthly provider through the API, "Pay this month" on Employees opens Money out filled in, and the payment is on its statement', async () => {
      await page.goto(`${h.baseUrl}/books/suppliers`)
      const add = page.locator('.card', { hasText: 'Add a supplier' })
      await field(add, 'Name').locator('input').fill('Example Cleaning Co')
      await field(add, 'Type of service').locator('select').selectOption({ label: 'Cleaning, labour and maintenance' })
      await field(add, 'WhatsApp / phone').locator('input').fill('03 000 002')
      await add.locator('button:has-text("Save supplier")').click()
      await add.locator('[role="status"]:has-text("Saved.")').waitFor()
      const row = page.locator('main table.data-table > tbody > tr', { hasText: 'Example Cleaning Co' }).first()
      await row.waitFor()
      // the edit of a supplier has the five fields of the books and nothing about a monthly provider
      await row.locator('button:has-text("Edit")').click()
      const edit = page.locator('main form[data-supplier-edit]')
      await field(edit, 'Name').waitFor()
      if ((await edit.locator('label', { hasText: /monthly/i }).count()) !== 0) throw new Error('the edit of a supplier still asks about a monthly provider')
      await edit.locator('button:has-text("Cancel")').click()
      await edit.waitFor({ state: 'detached' })
      const saved = (await db.query("select s.id, d.code from suppliers s left join books_supplier_details d on d.supplier_id = s.id where s.name = 'Example Cleaning Co' and s.organization_id = $1", [A.orgId])).rows
      if (saved.length !== 1) throw new Error(`${saved.length} suppliers were saved`)
      const provider = await A.admin.put(`/api/books/suppliers/${saved[0].id}/details`, { code: saved[0].code ?? null, email: null, is_monthly_provider: true, monthly_amount: 150, category_id: cat.rent, monthly_service: 'Example office cleaning' })
      if (provider.status !== 200) throw new Error(`the monthly provider was not saved: ${provider.status} ${JSON.stringify(provider.json)}`)
      // the monthly providers are paid from the Employees page
      await page.goto(`${h.baseUrl}/books/employees`)
      const listed = page.locator('.card', { hasText: 'Monthly service providers' }).locator('tr', { hasText: 'Example Cleaning Co' })
      await listed.locator('button:has-text("Pay this month")').click()
      const filled = await moneyOutFor('Example Cleaning Co')
      if (filled !== `Rent / 150 / Example Cleaning Co ${thisMonthName}`) throw new Error(`Money out opened with ${filled}`)
      await field(form(), 'From account').locator('select').selectOption({ label: 'Example bank' })
      await page.click('button:has-text("Save money out")')
      await says(page, '[data-entry-message]', SAVED)
      await page.goto(`${h.baseUrl}/books/employees`)
      await listed.locator('td').nth(4).filter({ hasText: '$150' }).waitFor()
      // the statement opens under the supplier's row, as a sheet of paper
      await page.goto(`${h.baseUrl}/books/suppliers`)
      await row.locator('button:has-text("Statement")').click()
      const sheet = page.locator('main [data-statement="supplier"]')
      await sheet.waitFor()
      const words = (await sheet.innerText()).replace(/\s+/g, ' ')
      for (const part of ['STATEMENT OF ACCOUNT', 'Example Cleaning Co', `Example Cleaning Co ${thisMonthName} (Rent)`, 'Example bank $150.00 $150.00', 'Total paid $150.00']) if (!words.includes(part)) throw new Error(`the statement does not say "${part}": ${words.slice(0, 400)}`)
      await page.waitForSelector('button:has-text("Save statement as PDF")')
      await page.click('main table button:has-text("Hide")')
      await sheet.waitFor({ state: 'detached' })
    })

    await step('the dashboard shows where the money is, the months, how the year gets to today, and one month by category', async () => {
      await page.goto(`${h.baseUrl}/books/dashboard`)
      await page.waitForSelector('text=at a glance (live)')
      await page.locator('.card', { hasText: 'Where the money is' }).locator('td:has-text("Total in the accounts")').waitFor()
      // client money has its own card: the project account with what is left in it (1,000 in, 500 paid, 50 of fees moved)
      const held = (await page.locator('.card', { hasText: 'Client money held in project accounts' }).first().locator('tr', { hasText: 'Example Villa account' }).innerText()).replace(/\s+/g, ' ')
      if (!held.includes('$450')) throw new Error(`the project account reads: ${held}`)
      // the table that takes Nextudio from the opening to today's money, and adds up
      await page.waitForSelector('[data-bridge] td:has-text("= Nextudio\'s money today")')
      const bridge = await page.locator('[data-bridge]').innerText()
      if (!bridge.includes("How we get to today's money: Nextudio") || !bridge.includes(`+ Total received ${year}`) || !bridge.includes(`Total money out ${year}`)) throw new Error(`the dashboard table reads: ${bridge.slice(0, 300)}`)
      // the main tile is Nextudio's own money, the same figure as the table's
      const nowTile = await figure(page.locator('[data-kpi="now"]'))
      const ownRow = await page.locator('[data-bridge] tr', { hasText: "= Nextudio's money today" }).innerText()
      if (!nowTile || !ownRow.includes(nowTile)) throw new Error(`the main tile shows ${nowTile}, the table says: ${ownRow}`)
      await page.waitForSelector(`td:has-text("January ${year}")`)
      // one month by category, of Nextudio's accounts or of the project accounts
      const categories = page.locator('.card', { hasText: 'Money in and out by category' })
      await categories.locator('div', { hasText: /^Rent/ }).first().waitFor()
      await categories.locator('select[aria-label="Whose money"]').selectOption('projects')
      await categories.locator("text=This is not Nextudio's income").waitFor()
      await categories.locator('div', { hasText: /^Site costs/ }).first().waitFor()
      // client money has its own table, apart from Nextudio's money
      await page.waitForSelector('th:has-text("project accounts (client money)")')
      await page.waitForSelector('td:has-text("Moved to Nextudio")')
    })

    // (Nextudio's signature on receipts is no longer picked on Settings: it is signed or uploaded on Receipts, which
    // run-books-screens-b-test checks. "Make receipt" opens the Receipts form with the line in it, in place of a dialog.)
    await step('company details are saved once on Settings; "Make receipt" on a line already in the books attaches a signed receipt and records nothing again', async () => {
      await page.goto(`${h.baseUrl}/books/settings`)
      const details = page.locator('[data-company-details]')
      await page.waitForSelector('[data-company-details] button:has-text("Save company details"):not([disabled])')
      if ((await details.locator('label', { hasText: /signature/i }).count()) !== 0) throw new Error('Settings still asks for the signature on receipts')
      await field(details, 'Website').locator('input').fill('www.example.test')
      await page.click('button:has-text("Save company details")')
      // said in the card itself, not in a toast
      await details.locator('text=Saved. New documents use these details.').waitFor()
      const website = (await db.query('select website from books_company_details where organization_id = $1', [A.orgId])).rows[0]?.website
      if (website !== 'www.example.test') throw new Error(`the website was saved as ${website}`)
      const before = (await db.query('select count(*)::int as n from books_entries')).rows[0].n
      await openForm('money-in')
      // a combined receipt needs two ticked lines
      await page.waitForSelector('input[title="Tick for a combined receipt"]')
      await page.click('button:has-text("One combined receipt for the ticked lines")')
      await says(page, '[data-combine-note]', 'Tick at least two lines.')
      const line = page.locator('main table tbody tr', { hasText: 'Partners put money in' })
      await line.locator('button:has-text("Make receipt")').click()
      await page.waitForURL('**/books/vouchers?entries=*')
      const receipt = page.locator('[data-receipt-form]')
      await page.waitForSelector('[data-receipt-note]')
      const note = await page.locator('[data-receipt-note]').innerText()
      if (!note.includes('Receipt for the money in of $500 on') || !note.includes('It is already in the books, so saving only attaches the signed receipt.')) throw new Error(`the note reads: ${note}`)
      if ((await page.locator('.modal').count()) !== 0) throw new Error('"Make receipt" opened a dialog')
      // what the books already hold cannot change here
      if (!(await field(receipt, 'Kind').locator('select').isDisabled()) || !(await field(receipt, 'Paid from / into').locator('select').isDisabled())) throw new Error('the kind or the account of the line can change')
      await field(receipt, 'Received from (client)').locator('input').fill('Example Payer')
      await draw(page, receipt.locator('canvas').nth(0))
      await receipt.locator('button[type="submit"]').click()
      await page.waitForSelector('[data-receipt-view] button:has-text("Save as PDF")', { timeout: 20000 })
      await says(page, '[data-receipt-message]', 'Saved and attached to the entry in the books.')
      const number = (await page.locator('[data-receipt-view] h2').first().innerText()).trim()
      const after = (await db.query('select count(*)::int as n from books_entries')).rows[0].n
      if (after !== before) throw new Error(`the receipt recorded money again: ${before} -> ${after} entries`)
      // the line now carries its receipt, which opens from it
      await openForm('money-in')
      if ((await line.locator('button:has-text("Make receipt")').count()) !== 0) throw new Error('a line with a receipt offers a second one')
      await line.locator('button:has-text("Receipt ✓")').click()
      await page.waitForSelector(`[data-receipt-view] h2:has-text("${number}")`)
      if (!page.url().includes('/books/vouchers?show=')) throw new Error(`the address is ${page.url()}`)
    })

    // (estimates are written inside Books now, with the editor run-books-screens-a-test covers in full; a project
    // account takes the next free code by itself, and its fee box is named after the account)
    await step('the number pattern shows on Estimates, a new project with its client and its account is added on Projects, and an estimate written in Books shows VAT and takes the next number', async () => {
      // (the numbering card is gone from Settings: the pattern is saved through the API, and Estimates shows what comes next)
      const numbering = await A.admin.put('/api/books/numbering', { invoice: null, estimate: { pattern: 'EX-{YY}-{NNN}', next_number: 12 } })
      if (numbering.status !== 200) throw new Error(`the numbering was not saved: ${numbering.status} ${JSON.stringify(numbering.json)}`)
      const yy = String(new Date().getFullYear() % 100).padStart(2, '0')
      await page.goto(`${h.baseUrl}/books/estimates`)
      await page.locator('dl.dashboard-metrics > div', { hasText: 'Next estimate number' }).locator(`dd:has-text("EX-${yy}-012")`).waitFor()
      await page.waitForSelector(`text=numbered EX-${yy}-xxx`)
      if ((await page.locator('a[href*="/estimates/"]').count()) !== 0) throw new Error("a link to Control's estimate editor is still there")

      await page.goto(`${h.baseUrl}/books/fees`)
      const card = page.locator('[data-new-project]')
      await field(card, 'Project name').locator('input').fill('Example Garden')
      await field(card, 'Client').locator('input').fill('Example Client Nine')
      await field(card, 'Client WhatsApp / phone').locator('input').fill('03 000 003')
      await field(card, 'Type').locator('select').selectOption({ label: 'Contracting' })
      await field(card, 'Agreed fee (USD)').locator('input').fill('2500')
      await field(card, 'Nextudio % on site works').locator('input').fill('8')
      await card.locator('label', { hasText: 'Open a project account for the client' }).locator('input[type="checkbox"]').check()
      if ((await field(card, 'Project account code').count()) !== 0) throw new Error('the code of the project account is still asked for')
      await card.locator('button:has-text("Create project")').click()
      await card.locator('[role="status"]:has-text("Project created and linked everywhere.")').waitFor()
      const made = (await db.query("select p.nextudio_share_percent as rate, c.name as client, a.code as account, a.name as account_name from projects p join clients c on c.id = p.client_id left join books_accounts a on a.project_id = p.id and a.kind = 'money' where p.name = 'Example Garden' and p.organization_id = $1", [A.orgId])).rows
      // the account takes the next free code after the villa's 1110
      if (made.length !== 1 || made[0].client !== 'Example Client Nine' || Number(made[0].rate) !== 8 || made[0].account !== '1111') throw new Error(`the project was not saved as typed: ${JSON.stringify(made)}`)
      // it is listed at once, and its fee rate is a box of its own
      await page.locator('main table tr', { hasText: 'Example Garden' }).first().locator('td:has-text("Contracting")').waitFor()
      const box = `input[aria-label="Fee percent for ${made[0].account_name}"]`
      const rate = page.locator(box)
      await page.waitForFunction((selector) => document.querySelector(selector)?.value === '8', box)
      await rate.fill('9')
      await page.click('button:has-text("Save fee rates")')
      await page.waitForSelector('[role="status"]:has-text("Fee rates saved.")')
      const saved = (await db.query("select nextudio_share_percent as rate from projects where name = 'Example Garden' and organization_id = $1", [A.orgId])).rows[0]
      if (Number(saved.rate) !== 9) throw new Error(`the fee rate was saved as ${saved.rate}`)

      // an estimate for the new client, written in the editor of Books: VAT is ticked per item
      const vatRate = Number((await A.admin.get('/api/books/papers/defaults?kind=estimate')).json.vat_rate)
      const usd = (value) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      await page.goto(`${h.baseUrl}/books/estimates`)
      const editor = page.locator('[data-paper-editor="estimate"]')
      await editor.waitFor()
      if ((await editor.locator('dl input').first().inputValue()) !== `EX-${yy}-012`) throw new Error(`the editor offers the number ${await editor.locator('dl input').first().inputValue()}`)
      await editor.locator('input[placeholder="Pick or type a customer"]').fill('Example Client Nine')
      await editor.locator('label:has-text("Project (for the books)") select').selectOption({ label: 'Example Garden' })
      const item = editor.locator('tr[data-item="0"]')
      await item.locator('input[placeholder="Service (e.g. Contracting fees)"]').fill('Concept design')
      await item.locator('input[type="number"]').nth(1).fill('200')
      const totalOf = async (name) => (await editor.locator(`[data-total="${name}"]`).textContent()).trim()
      if ((await totalOf('total')) !== usd(200)) throw new Error(`without VAT the total is ${await totalOf('total')}`)
      await item.locator('input[type="checkbox"]').check()
      const vat = Math.round(200 * vatRate) / 100
      if ((await totalOf('vat')) !== usd(vat) || (await totalOf('total')) !== usd(200 + vat)) throw new Error(`with VAT at ${vatRate}% the totals are ${await totalOf('vat')} and ${await totalOf('total')}`)
      await editor.locator('button:has-text("Save estimate")').click()
      // the estimate took the pattern's number, and is listed with its client and its total
      const listed = page.locator(`tr[data-estimate="EX-${yy}-012"]`)
      await listed.waitFor({ timeout: 20000 })
      const words = (await listed.innerText()).replace(/\s+/g, ' ')
      // (a list writes a whole amount without its cents)
      const listedTotal = Number.isInteger(200 + vat) ? `$${200 + vat}` : usd(200 + vat)
      if (!words.includes('Example Client Nine') || !words.includes(listedTotal)) throw new Error(`the estimate reads: ${words.slice(0, 200)}`)
      await page.locator('dl.dashboard-metrics > div', { hasText: 'Next estimate number' }).locator(`dd:has-text("EX-${yy}-013")`).waitFor()
    })

    // (the printed invoice is a PDF made from the document data: run-books-decisions-test checks it never has the previous number)
    // (Books lists an invoice by the number it has now: the previous number is found on Control's Invoices list and shown on the invoice's page)
    await step("an invoice is found by its previous number on Control's Invoices list and its page shows it; Books lists it by its number and counts it in what is still to collect", async () => {
      const client = (await db.query("select id from clients where name = 'Example Client One' and organization_id = $1", [A.orgId])).rows[0]
      await h.seedInvoice(A.orgId, String(client.id), null, 'EX_INV_30_007', 120)
      const renumbered = await h.seedInvoice(A.orgId, String(client.id), null, 'EX_INV_30_008', 80)
      await db.query("update invoices set previous_number = 'EX-OLD-0007' where id = $1", [renumbered])
      await page.goto(`${h.baseUrl}/invoices`)
      await page.waitForSelector('text=EX_INV_30_007', { timeout: 15000 })
      await page.fill('input[aria-label="Search the invoices"]', 'old-0007')
      await page.waitForFunction(() => document.querySelectorAll('table.data-table tbody tr').length === 1, null, { timeout: 10000 })
      const row = (await page.locator('table.data-table tbody tr').innerText()).replace(/\s+/g, ' ')
      if (!row.includes('EX_INV_30_008') || !row.includes('Previous number: EX-OLD-0007')) throw new Error(`the search by previous number found: ${row.slice(0, 160)}`)
      await page.goto(`${h.baseUrl}/books/to-collect`)
      const inBooks = (await page.locator('tr[data-invoice="EX_INV_30_008"]').innerText()).replace(/\s+/g, ' ')
      if (!inBooks.includes('Example Client One') || !inBooks.includes('$80')) throw new Error(`the invoice in Books reads: ${inBooks.slice(0, 200)}`)
      const buttons = (await page.locator('tr[data-invoice="EX_INV_30_008"] button').allInnerTexts()).map((text) => text.trim()).join('|')
      if (buttons !== 'Preview|PDF|JPEG|WhatsApp|Edit|Record payment|Delete') throw new Error(`the buttons of an open invoice are ${buttons}`)
      await page.locator('tr[data-invoice="EX_INV_30_007"]').waitFor()
      // both are open: the total to collect counts them (the fee invoice is paid, and no longer counted)
      const toCollect = await figure(page.locator('dl.dashboard-metrics > div', { hasText: 'Still to collect' }).locator('dd'))
      if (toCollect !== '$200') throw new Error(`still to collect shows ${toCollect}`)
      await page.goto(`${h.baseUrl}/invoices/${renumbered}`)
      await page.waitForSelector('text=Previous number:', { timeout: 15000 })
    })

    // (the statement of one account previews as a sheet of paper now; the whole-year block of the imported books
    // only shows for an account that has such a sheet)
    await step('the accounts tab shows opening, in, out and closing, and the statement of one account, which previews as a sheet of paper', async () => {
      await page.goto(`${h.baseUrl}/books/accounts`)
      const all = page.locator('.card', { hasText: 'All accounts' })
      await all.locator('tr', { hasText: 'Example bank' }).waitFor()
      const titles = (await all.locator('thead th').allTextContents()).join('|')
      if (!/^Account\|Opening 1 \w+ \d{4}\|In\|Out\|Closing$/.test(titles)) throw new Error(`the columns are ${titles}`)
      await all.locator('th:has-text("Project accounts (client money)")').waitFor()
      await page.click(`main form button:has-text("All ${year}")`)
      await all.locator(`th:has-text("Opening 1 Jan ${year}")`).waitFor()
      // one button per account: the statement of the one pressed
      await page.click('main button[aria-pressed]:has-text("Example bank")')
      await page.waitForSelector('main h2:has-text("Example bank · 1010")')
      await page.waitForSelector('table[data-statement] td:has-text("Closing balance")')
      await page.waitForSelector('table[data-statement] td:has-text("Example Landlord")')
      await page.waitForSelector('button:has-text("Save statement as PDF")')
      await page.waitForSelector(`button:has-text("Full ${year} statement")`)
      if ((await page.locator('main details').count()) !== 0) throw new Error('an account without an imported sheet shows the whole-year block of the imported books')
      await page.click('button:has-text("Preview statement")')
      const sheet = page.locator('main [data-statement="account"]')
      await sheet.waitFor()
      await sheet.locator('[role="table"] [role="cell"]:has-text("Closing balance")').waitFor()
      const words = (await sheet.innerText()).replace(/\s+/g, ' ')
      for (const part of ['STATEMENT OF ACCOUNT', 'Example bank · 1010', 'Opening balance', 'Example Landlord', 'Closing balance (USD):']) if (!words.includes(part)) throw new Error(`the sheet does not say "${part}": ${words.slice(0, 400)}`)
      await page.click('button:has-text("Hide preview")')
      await sheet.waitFor({ state: 'detached' })
    })

    // (the date range, the search, the combined statement and the partner form are gone from Partners)
    await step('partners: what each took and put in, and the statement opens under the row as a sheet of paper', async () => {
      await page.goto(`${h.baseUrl}/books/partners`)
      const row = page.locator('main tr', { hasText: 'Example Partner A' }).first()
      await row.waitFor()
      const titles = (await page.locator('main table').first().locator('thead th').allTextContents()).join('|')
      if (titles !== 'Code|Partner|Taken (salaries, commissions, cash)|Put in|Net taken|') throw new Error(`the columns are ${titles}`)
      const cells = (await row.locator('td').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim())
      if (cells[0] !== 'P-1' || cells[2] !== '$0' || cells[3] !== '$500' || cells[4] !== '-$500') throw new Error(`the partner reads: ${cells.join(' | ')}`)
      if ((await field(page, 'Sort by').locator('select').count()) !== 1 || (await field(page, 'Project').locator('select').count()) !== 1) throw new Error('the Sort by and Project pickers are missing')
      await row.locator('button:has-text("Statement")').click()
      const sheet = page.locator('main [data-statement="partner"]')
      await sheet.waitFor()
      const words = (await sheet.innerText()).replace(/\s+/g, ' ')
      for (const part of ['STATEMENT OF ACCOUNT', 'Partner · Example Partner A', 'Partner · account P-1', 'Partners put money in']) if (!words.includes(part)) throw new Error(`the sheet does not say "${part}": ${words.slice(0, 400)}`)
      await page.waitForSelector('button:has-text("Save statement as PDF")')
      await page.click('main table button:has-text("Hide")')
      await sheet.waitFor({ state: 'detached' })
    })

    await step('customers: the list is searched by customer or project when "Search" is pressed', async () => {
      await page.goto(`${h.baseUrl}/books/customers`)
      const list = page.locator('main table').first()
      await list.locator('tr', { hasText: 'Example Client One' }).waitFor()
      const search = page.locator('.card', { has: page.locator('button:has-text("Search")') }).last()
      await field(search, 'Search').locator('input').fill('garden')
      // nothing moves until the button is pressed
      if ((await list.locator('tr', { hasText: 'Example Client One' }).count()) !== 1) throw new Error('the list was searched before "Search" was pressed')
      await search.locator('button:has-text("Search")').click()
      await list.locator('tr', { hasText: 'Example Client One' }).waitFor({ state: 'detached' })
      await list.locator('tr', { hasText: 'Example Client Nine' }).waitFor()
      await field(search, 'Search').locator('input').fill('no such customer')
      await search.locator('button:has-text("Search")').click()
      await page.waitForSelector('text=No customer matches.')
    })

    for (const [name, address, title, words] of SECTIONS) {
      await step(`the ${name} section opens at /books/${address} under its own title`, async () => {
        await page.goto(`${h.baseUrl}/books/${address}`)
        await page.waitForSelector(`text=${words}`, { timeout: 15000 })
        const shown = await page.locator('main h1').allTextContents()
        if (shown.length !== 1 || shown[0] !== title) throw new Error(`the title is ${shown.join(' / ')}`)
        await page.waitForSelector(`${TABS} a[aria-current="page"]:has-text("${name}")`)
      })
    }

    // There is no year picker. A year that still has an open month stays on the screens after the next one has
    // started: with the books open from December of two years ago, the screens show that year until its December is
    // locked on Month close, and then move on to the year after it.
    await step('an earlier year stays on the Dashboard and on Month close until its December is locked', async () => {
      const early = String(Number(year) - 2)
      const start = await A.admin.put('/api/books/locked-through', { locked_before: `${early}-12-01` })
      if (start.status !== 200) throw new Error(`the start of the open books was not saved: ${start.status} ${JSON.stringify(start.json)}`)
      await page.goto(`${h.baseUrl}/books/dashboard`)
      await page.locator(`h2:has-text("${early} at a glance")`).waitFor()
      await page.goto(`${h.baseUrl}/books/month-close`)
      await page.locator('main h2', { hasText: new RegExp(`^${early}$`) }).waitFor()
      const row = page.locator('.card', { hasText: 'Open months' }).locator('tr', { hasText: `${early}-12` }).first()
      await row.locator('button:has-text("Lock month")').click()
      await toast(page, `${early}-12 is locked.`)
      // the next year has open months of its own, so the screens show it now (and not yet the clock's year)
      await page.locator('main h2', { hasText: new RegExp(`^${Number(early) + 1}$`) }).waitFor()
      await page.goto(`${h.baseUrl}/books/dashboard`)
      await page.locator(`h2:has-text("${Number(early) + 1} at a glance")`).waitFor()
    })

    // (the "Start date" card is gone from Month close. With no start date the page only lists this month and the
    // next three, and a month can only be locked once it is over: so the start of the open books is set through the
    // API, to the first day of last month, and last month is then the first month the page lists)
    const lastMonth = pastMonth(1).month
    await step('the month-close tab locks last month', async () => {
      const start = await A.admin.put('/api/books/locked-through', { locked_before: `${lastMonth}-01` })
      if (start.status !== 200) throw new Error(`the start of the open books was not saved: ${start.status} ${JSON.stringify(start.json)}`)
      await page.goto(`${h.baseUrl}/books/month-close`)
      const row = page.locator('.card', { hasText: 'Open months' }).locator('tr', { hasText: lastMonth }).first()
      await row.locator('span:has-text("Open")').waitFor()
      await row.locator('button:has-text("Lock month")').click()
      await toast(page, `${lastMonth} is locked.`)
      await row.locator('span:has-text("Locked")').waitFor()
      await row.locator('button:has-text("Reopen")').waitFor()
    })

    await step('reopening a month asks for a written reason and shows in the lock log', async () => {
      const card = page.locator('.card', { hasText: 'Open months' })
      await card.locator('tr', { hasText: lastMonth }).first().locator('button:has-text("Reopen")').click()
      // the reason is asked for under the row; without one the month stays locked
      await card.locator(`button:has-text("Reopen ${lastMonth}")`).click()
      await card.locator('text=Write why the month needs to be reopened.').waitFor()
      await card.locator('tr', { hasText: 'need to be reopened' }).locator('input').fill('A line was entered in the wrong month')
      await card.locator(`button:has-text("Reopen ${lastMonth}")`).click()
      await toast(page, `${lastMonth} is open again.`)
      await card.locator('tr', { hasText: lastMonth }).first().locator('button:has-text("Lock month")').waitFor()
      const logged = (await page.locator('[data-lock-log] tr', { hasText: 'A line was entered in the wrong month' }).innerText()).replace(/\s+/g, ' ')
      if (!logged.includes(lastMonth) || !logged.includes('Reopened')) throw new Error(`the lock log reads: ${logged}`)
      await page.locator('[data-lock-log] tr', { hasText: 'Locked' }).filter({ hasText: lastMonth }).first().waitFor()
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
      await page.waitForSelector('main h1:has-text("Nextudio money")')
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
    await h.finish('every Books section opens and the main jobs (money in and out, transfer, fee invoice, receipt, statement, salary, project, estimate, reports, lock) work in a real browser.')
  } finally {
    if (browser) await browser.close().catch(() => undefined)
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
