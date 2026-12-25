// Books (FEAT-08), the screens: zero production connection (see books-harness.cjs).
//
// Serves the real built client from the in-memory server and drives it with a real headless browser: logs in as an
// invented admin, opens every Books section under its own title, records money in and money out (a site cost paid
// from a project account is charged its fee by itself), edits a line, moves money with the Transfers form, makes the
// fee invoice official and pays it, saves a receipt signed on the two pads, uploads a statement, pays a salary and a
// monthly provider, adds a project with its own account, reads the reports, and locks and reopens a month. Fails on
// any browser error. A company with Books switched off must not see the Books button. Books is a full-screen space
// of its own (like Site Accounts): it opens from a button in the sidebar footer, is drawn without the app's sidebar,
// has its own sidebar (the logo, the 17 sections with one address each, the way back at the bottom), its own look
// (colours light and dark, two typefaces served by the app itself), and goes back to Control, whose look it leaves
// alone.
//
// What the screens no longer offer is set up through the API instead: the project account, the partner, the number
// pattern of estimates and the start date of the open books.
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
    await h.seedChart(A.admin)
    const villa = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
    // the screens no longer add an account or a partner: the project's own account and one partner come from the API
    const villaAccount = await A.admin.post('/api/books/accounts', { code: '1110', name: 'Example Villa account', kind: 'money', money_type: 'cash', project_id: villa.projectId })
    if (villaAccount.status !== 201) throw new Error(`the project account was not created: ${villaAccount.status} ${JSON.stringify(villaAccount.json)}`)
    const partner = await A.admin.post('/api/books/partners', { name: 'Example Partner A', code: 'P-1' })
    if (partner.status !== 201) throw new Error(`the partner was not created: ${partner.status} ${JSON.stringify(partner.json)}`)
    await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 1200, $1)", [A.orgId])

    browser = await chromium.launch({ executablePath, headless: true })
    const errors = []
    // The in-memory database hands the bytes of a saved signature back as a plain list of numbers, where a real
    // database hands back a Buffer, so the server writes the picture's address as "base64,137,80,78,71..." (the
    // first bytes of every PNG, as numbers) and the browser cannot read it. That one message, on the Receipts page
    // once the company signature is saved, is the harness's doing and not an error of a Books screen.
    const HARNESS_PICTURE = 'data:image/png;base64,137,80,78,71,'
    const openPage = async () => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
      const page = await context.newPage()
      page.on('pageerror', (err) => errors.push(`page error: ${err.message}`))
      page.on('console', (message) => {
        if (message.type() === 'error' && message.text().includes('ERR_INVALID_URL') && message.location().url.startsWith(HARNESS_PICTURE)) return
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
    const toast = (page, text) => page.waitForSelector(`.toast-success:has-text("${text}")`, { timeout: 15000 })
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
      ['Statements', 'statements', 'Bank and Whish statements', 'Statement file (.xlsx or .csv)'],
      ['Projects', 'fees', 'Projects', 'Nextudio fee % on site costs'],
      ['Customers', 'customers', 'Customers', 'New customer'],
      ['Estimates', 'estimates', 'Estimates', 'Estimates are written in Control'],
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

    const pick = async (select, text) => select.selectOption(await select.locator('option', { hasText: text }).first().getAttribute('value'))
    const postingOf = async (description) =>
      (await db.query('select a.code, l.debit, l.credit from books_entry_lines l join books_entries e on e.id = l.entry_id join books_accounts a on a.id = l.account_id where e.description = $1 order by l.debit desc', [description])).rows.map((line) => `${line.code} ${Number(line.debit)}/${Number(line.credit)}`).join(', ')

    await step('money in: the form says what it will post before saving, then saves it', async () => {
      await page.goto(`${h.baseUrl}/books/money-in`)
      await field(page, 'Into account').locator('select').selectOption({ label: 'Example bank' })
      await field(page, 'Type').locator('select').selectOption({ label: 'From partners' })
      await field(page, 'Received from').locator('input').fill('Example Partner A')
      await field(page, 'Amount (USD)').locator('input').fill('500')
      await field(page, 'Description').locator('input').fill('Partners put money in')
      await page.locator('main form p', { hasText: 'Will post: Debit 1010 Example bank, credit 3000 Partners · $500' }).waitFor()
      await page.click('button:has-text("Save money in")')
      await toast(page, 'Money in saved.')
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
      await page.goto(`${h.baseUrl}/books/transfers`)
      await field(page, 'Kind').waitFor()
      const kinds = (await field(page, 'Kind').locator('option').allTextContents()).join('|')
      if (kinds !== 'Move earned fees to Nextudio|Nextudio fee taken from site money|Move between Nextudio accounts|Move between any accounts') throw new Error(`the kinds are ${kinds}`)
      await field(page, 'Kind').locator('select').selectOption({ label: 'Move between Nextudio accounts' })
      await field(page, 'From').locator('select').selectOption({ label: 'Example bank' })
      await field(page, 'To').locator('select').selectOption({ label: 'Example wallet' })
      await field(page, 'Amount (USD)').locator('input').fill('20')
      await field(page, 'Description').locator('input').fill('Top up the wallet')
      await page.locator('main form p', { hasText: 'Will post: Debit 1020 Example wallet, credit 1010 Example bank · $20' }).waitFor()
      await page.click('button:has-text("Save transfer")')
      await toast(page, 'Transfer saved.')
      const row = (await page.locator('tr', { hasText: 'Top up the wallet' }).innerText()).replace(/\s+/g, ' ')
      if (!row.includes('Example bank → Example wallet') || !row.includes('Move between Nextudio accounts') || !row.includes('$20')) throw new Error(`the transfer reads: ${row}`)
    })

    await step('a site cost paid from a project account is charged the project fee by itself: income when charged, the cash not moved yet', async () => {
      await page.goto(`${h.baseUrl}/books/money-in`)
      // picking the project's own account fills the type and the project
      await field(page, 'Into account').locator('select').selectOption({ label: 'Example Villa account' })
      const filled = [await chosen(field(page, 'Type').locator('select')), await chosen(field(page, 'Project').locator('select'))].join(' / ')
      if (filled !== 'Client site money / Example Villa') throw new Error(`the project account filled the form with ${filled}`)
      await field(page, 'Received from').locator('input').fill('Example Client One')
      await field(page, 'Amount (USD)').locator('input').fill('1000')
      await field(page, 'Description').locator('input').fill('Client money for the site')
      await page.click('button:has-text("Save money in")')
      await toast(page, 'Money in saved.')
      await page.goto(`${h.baseUrl}/books/money-out`)
      await field(page, 'From account').locator('select').selectOption({ label: 'Example Villa account' })
      await field(page, 'Category').locator('select').selectOption({ label: 'Site costs' })
      if ((await chosen(field(page, 'Project').locator('select'))) !== 'Example Villa') throw new Error('the project account did not fill the project')
      await field(page, 'Amount (USD)').locator('input').fill('400')
      await field(page, 'Description').locator('input').fill('Tiles for the site')
      await page.locator('main form p', { hasText: 'plus Nextudio fee 10% = $40, charged automatically' }).waitFor()
      await page.click('button:has-text("Save money out")')
      await toast(page, 'Nextudio fee charged to the project: $40 (10%)')
      const taken = Number((await db.query("select count(*)::int as n from books_entries where kind = 'fee_from_site'")).rows[0].n)
      if (taken !== 0) throw new Error('a fee was collected when it should only be charged')
    })

    await step('a line is edited from the list and shows as Edited', async () => {
      await page.locator('tr', { hasText: 'Tiles for the site' }).locator('button:has-text("Edit")').click()
      await page.waitForSelector('.modal h2:has-text("Edit this line")')
      await field(page.locator('.modal'), 'Amount (USD)').locator('input').fill('500')
      await page.click('.modal button[type="submit"]:has-text("Save")')
      await toast(page, 'Line saved. It shows as Edited.')
      await page.locator('tr', { hasText: 'Tiles for the site' }).locator('span:has-text("Edited")').waitFor()
      const rows = await page.locator('tr', { hasText: 'Tiles for the site' }).count()
      if (rows !== 1) throw new Error(`the edited line shows ${rows} times`)
      // the fee follows the new amount, and the fees of the list are added up under it
      const cells = (await page.locator('tr', { hasText: 'Tiles for the site' }).locator('td').allInnerTexts()).map((text) => text.trim())
      if (cells[5] !== '$500' || cells[6] !== '$50') throw new Error(`the edited line reads: ${cells.join(' | ')}`)
      await page.locator('[data-fee-summary] tr', { hasText: 'Charged, not collected yet' }).locator('td', { hasText: /^\$50$/ }).waitFor()
      await page.goto(`${h.baseUrl}/books/month-close`)
      await page.locator('.card', { hasText: 'Changes to' }).locator('button:has-text("Undo")').waitFor()
    })

    await step('the fee waits in the project account: Transfers lists it, and "Move to the safe" fills the form', async () => {
      await page.goto(`${h.baseUrl}/books/transfers`)
      const waiting = page.locator('.card', { hasText: 'Nextudio fees waiting in project accounts' }).locator('tr', { hasText: 'Example Villa account' })
      await waiting.locator('td', { hasText: /^\$50$/ }).waitFor()
      // another kind first, to see the button choose the right one
      await field(page, 'Kind').locator('select').selectOption({ label: 'Move between any accounts' })
      await waiting.locator('button:has-text("Move to the safe")').click()
      const form = [await chosen(field(page, 'Kind').locator('select')), await chosen(field(page, 'From').locator('select')), await chosen(field(page, 'To').locator('select')), await field(page, 'Amount (USD)').locator('input').inputValue()].join(' / ')
      if (form !== 'Move earned fees to Nextudio / Example Villa account / Example safe / 50') throw new Error(`the form was filled with ${form}`)
    })

    await step('the fee invoice is previewed, made official and paid by moving the earned fees', async () => {
      await page.goto(`${h.baseUrl}/books/to-collect`)
      const card = page.locator('[data-fee-invoice]')
      await card.waitFor()
      if ((await chosen(field(card, 'Project account').locator('select'))) !== 'Example Villa account (10%)') throw new Error('the fee invoice is not of the project account')
      const due = card.locator('dt', { hasText: /^Amount due \(USD\):$/ })
      await card.locator('dd:has-text("$50.00")').first().waitFor()
      if ((await due.evaluate((dt) => dt.nextElementSibling.textContent)) !== '$50.00') throw new Error('the preview does not show $50.00 due')
      await card.locator('button:has-text("Make it official")').click()
      await toast(page, 'Fee invoice made official')
      await field(card, 'Paid into (Nextudio account)').locator('select').selectOption({ label: 'Example safe' })
      await card.locator('button:has-text("Pay it: move $50.00 from Example Villa account to Nextudio")').click()
      await toast(page, 'paid: $50.00 moved from Example Villa account to Nextudio.')
      const moved = (await db.query("select count(*)::int as n from books_entries where kind = 'fee_move'")).rows[0].n
      if (moved !== 1) throw new Error(`expected one "move earned fees" transfer, found ${moved}`)
      await card.locator('tr', { hasText: 'FEE-0001' }).locator('td', { hasText: /^Paid$/ }).waitFor()
      if ((await due.evaluate((dt) => dt.nextElementSibling.textContent)) !== '$0.00') throw new Error('something is still due after paying')
    })

    await step('a receipt is signed on both pads and saved with its money', async () => {
      await page.goto(`${h.baseUrl}/books/vouchers`)
      if ((await chosen(field(page, 'Kind').locator('select'))) !== 'Money out: payment voucher') throw new Error('the form does not start on a payment voucher')
      await field(page, 'Paid from / into').locator('select').selectOption({ label: 'Example bank' })
      await field(page, 'Books category').locator('select').selectOption({ label: 'Rent' })
      await field(page, 'Paid to (supplier)').locator('input').fill('Example Landlord')
      await field(page, 'WhatsApp number').locator('input').fill('03 000 001')
      await field(page, 'Type of service').locator('select').selectOption({ label: 'Rent and utilities' })
      await page.fill('input[aria-label="Line description"]', 'Office rent')
      await page.fill('input[aria-label="Line amount"]', '300')
      const pads = page.locator('canvas')
      await draw(page, pads.nth(0))
      await draw(page, pads.nth(1))
      // signing on the pad for Nextudio asks who signed
      await field(page, 'Name of the person signing for Nextudio').locator('input').fill('Example Admin')
      await page.locator('main form p', { hasText: 'Total $300 · will post: Debit 5100 Rent, credit 1010 Example bank · $300' }).waitFor()
      // the receipt as it will read, beside the form
      const preview = (await page.locator('[data-receipt-preview]').innerText()).replace(/\s+/g, ' ')
      for (const part of ['PAYMENT VOUCHER', 'Example Landlord', 'Rent and utilities', 'Office rent', '$300.00']) if (!preview.includes(part)) throw new Error(`the preview reads: ${preview.slice(0, 300)}`)
      await page.click('button:has-text("Save receipt")')
      await toast(page, 'PV-0001 saved')
      const saved = page.locator('.card', { hasText: 'Saved receipts' }).locator('tr', { hasText: 'PV-0001' })
      const row = (await saved.innerText()).replace(/\s+/g, ' ')
      for (const part of ['Money out', 'Example Landlord', 'Rent and utilities', '$300', 'Yes']) if (!row.includes(part)) throw new Error(`the saved receipt reads: ${row}`)
      const signatures = Number((await db.query('select count(*)::int as n from books_voucher_signatures where octet_length(image) > 200')).rows[0].n)
      if (signatures !== 2) throw new Error(`expected 2 drawn signatures, found ${signatures}`)
      // "Open" unfolds what can be done with it
      await saved.locator('button:has-text("Open")').click()
      for (const name of ['Open PDF', 'WhatsApp', 'Cancel']) await page.locator('.card', { hasText: 'Saved receipts' }).locator(`button:has-text("${name}")`).waitFor()
    })

    await step('a statement is uploaded, its columns guessed, and the leftovers listed', async () => {
      const month = pastMonth(0).month
      const csv = ['Date,Details,Money out,Money in', `01/${month.slice(5)}/${month.slice(0, 4)},Bank charges,4.50,`].join('\n')
      await page.goto(`${h.baseUrl}/books/statements`)
      await field(page, 'Account').locator('select').selectOption({ label: 'Example bank' })
      await page.setInputFiles('main input[type="file"]', { name: 'example.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
      await page.waitForSelector('text=1 lines read. Check the columns, then press Match.')
      // the pickers already show the column each one was guessed to be
      const columns = page.locator('.card', { hasText: 'Which column is which' })
      const guessed = []
      for (const label of ['Date', 'Description', 'Money in (credit)', 'Money out (debit)', 'Or one amount column (+ in, - out)']) guessed.push(await chosen(field(columns, label).locator('select')))
      if (guessed.join('|') !== 'Date|Details|Money in|Money out|(none)') throw new Error(`the columns were guessed as ${guessed.join(', ')}`)
      await page.click('button:has-text("Match with the books")')
      await toast(page, 'Statement saved: 0 of 1 lines matched.')
      const missing = page.locator('dl.dashboard-metrics > div', { hasText: 'On the statement, not in the books' }).locator('dd')
      if ((await figure(missing)) !== '1') throw new Error(`lines not in the books: ${await figure(missing)}`)
      const line = page.locator('.card', { hasText: 'Statement lines' }).locator('tr', { hasText: 'Bank charges' })
      await line.locator('span:has-text("Missing in books")').waitFor()
      await line.locator('button:has-text("Add to books")').click()
      await page.locator('.modal select').selectOption({ label: 'Bank charges' })
      await page.click('.modal .modal-actions button:has-text("Add")')
      await toast(page, 'Added to the books.')
      await line.locator('span:has-text("Matched")').waitFor()
      if ((await figure(missing)) !== '0') throw new Error(`lines still not in the books: ${await figure(missing)}`)
      await page.locator('.card', { hasText: 'Saved statements' }).locator('tr', { hasText: 'example.csv' }).locator('td:has-text("1 of 1")').waitFor()
    })

    await step('"Pay salary" asks for the account, then records the salary of the month in one click', async () => {
      await page.goto(`${h.baseUrl}/books/employees`)
      const row = page.locator('tr', { hasText: 'Example Architect' })
      await row.locator('button:has-text("Pay salary")').click()
      await pick(field(page, 'Paid from').locator('select'), 'Example bank')
      await page.click(`button:has-text("Record $1,200 for ${thisMonthName}")`)
      await toast(page, 'Example Architect: paid for')
      // paid this year, and the day it was last paid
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

    await step('a supplier becomes a monthly provider, is paid for the month on Employees, and has a statement', async () => {
      await page.goto(`${h.baseUrl}/books/suppliers`)
      const add = page.locator('.card', { hasText: 'Add a supplier' })
      await field(add, 'Name').locator('input').fill('Example Cleaning Co')
      await field(add, 'Type of service').locator('select').selectOption({ label: 'Cleaning, labour and maintenance' })
      await field(add, 'WhatsApp / phone').locator('input').fill('03 000 002')
      await add.locator('button:has-text("Save supplier")').click()
      await add.locator('[role="status"]:has-text("Supplier saved: Example Cleaning Co")').waitFor()
      const row = page.locator('tr', { hasText: 'Example Cleaning Co' }).first()
      await row.locator('button:has-text("Edit")').click()
      // the edit opens under the row
      const edit = page.locator('main table form')
      await edit.locator('label', { hasText: 'Monthly service provider' }).locator('input[type="checkbox"]').check()
      await field(edit, 'Monthly amount (USD)').locator('input').fill('150')
      await field(edit, 'Paid under').locator('select').selectOption({ label: 'Rent' })
      await edit.locator('button:has-text("Save changes")').click()
      await edit.waitFor({ state: 'detached' })
      // the monthly providers are paid on the Employees page
      await page.goto(`${h.baseUrl}/books/employees`)
      const provider = page.locator('.card', { hasText: 'Monthly service providers' }).locator('tr', { hasText: 'Example Cleaning Co' })
      await provider.locator('button:has-text("Pay this month")').click()
      await pick(field(page, 'Paid from').locator('select'), 'Example bank')
      await page.click(`button:has-text("Record $150 for ${thisMonthName}")`)
      await toast(page, 'Example Cleaning Co: paid for')
      await provider.locator('td').nth(4).filter({ hasText: '$150' }).waitFor()
      // the statement opens under the supplier's row
      await page.goto(`${h.baseUrl}/books/suppliers`)
      await row.locator('button:has-text("Statement")').click()
      await page.waitForSelector('[data-document="supplier-statement"] td:has-text("150.00")')
      await page.waitForSelector('button:has-text("Save statement as PDF")')
      await page.click('main table button:has-text("Hide")')
      await page.waitForSelector('[data-document="supplier-statement"]', { state: 'detached' })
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

    await step('company details and the company signature are saved once; a receipt is made for a line already in the books', async () => {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
      await h.db.query('insert into document_signers (organization_id, display_name, mime_type, image) values ($1, $2, $3, $4)', [A.orgId, 'Example Signer', 'image/png', png])
      await page.goto(`${h.baseUrl}/books/settings`)
      const details = page.locator('[data-company-details]')
      await page.waitForSelector('[data-company-details] button:has-text("Save company details"):not([disabled])')
      await field(details, 'Website').locator('input').fill('www.example.test')
      await page.click('button:has-text("Save company details")')
      // said in the card itself, not in a toast
      await details.locator('text=Saved. New documents and PDFs use these details.').waitFor()
      await field(details, "Nextudio's signature on receipts").locator('select').selectOption({ label: 'Example Signer' })
      await details.locator('text=Company signature saved.').waitFor()
      const before = (await h.db.query('select count(*)::int as n from books_entries')).rows[0].n
      await page.goto(`${h.baseUrl}/books/money-in`)
      // a combined receipt needs two ticked lines
      await page.waitForSelector('input[aria-label="Tick for a combined receipt"]')
      await page.click('button:has-text("One combined receipt for the ticked lines")')
      await page.waitForSelector('.toast-error:has-text("Tick 2 or more lines")')
      const line = page.locator('tr', { hasText: 'Partners put money in' })
      await line.locator('button:has-text("Make receipt")').click()
      await field(page.locator('.modal'), 'Received from').locator('input').fill('Example Payer')
      await page.click('.modal button:has-text("Make the receipt")')
      await toast(page, 'made. Nothing was recorded again.')
      const after = (await h.db.query('select count(*)::int as n from books_entries')).rows[0].n
      if (after !== before) throw new Error(`the receipt recorded money again: ${before} -> ${after} entries`)
      // the line now carries its receipt, and can no longer be edited or deleted
      await line.locator('button:has-text("Receipt ✓")').waitFor()
      if ((await line.locator('button:has-text("Edit"), button:has-text("Delete"), button:has-text("Make receipt")').count()) !== 0) throw new Error('a line with a receipt can still be changed')
    })

    await step('the number pattern shows on Estimates, a new project with its client and its account is added on Projects, and an estimate shows VAT', async () => {
      // (the numbering card is gone from Settings: the pattern is saved through the API, and Estimates shows what comes next)
      const numbering = await A.admin.put('/api/books/numbering', { invoice: null, estimate: { pattern: 'EX-{YY}-{NNN}', next_number: 12 } })
      if (numbering.status !== 200) throw new Error(`the numbering was not saved: ${numbering.status} ${JSON.stringify(numbering.json)}`)
      const yy = String(new Date().getFullYear() % 100).padStart(2, '0')
      await page.goto(`${h.baseUrl}/books/estimates`)
      await page.locator('dl.dashboard-metrics > div', { hasText: 'Next estimate number' }).locator(`dd:has-text("EX-${yy}-012")`).waitFor()
      await page.waitForSelector(`text=numbered EX-${yy}-xxx`)

      await page.goto(`${h.baseUrl}/books/fees`)
      const card = page.locator('[data-new-project]')
      await field(card, 'Project name').locator('input').fill('Example Garden')
      await field(card, 'Client').locator('input').fill('Example Client Nine')
      await field(card, 'Client WhatsApp / phone').locator('input').fill('03 000 003')
      await field(card, 'Type').locator('select').selectOption({ label: 'Contracting' })
      await field(card, 'Agreed fee (USD)').locator('input').fill('2500')
      await field(card, 'Nextudio % on site works').locator('input').fill('8')
      await card.locator('label', { hasText: 'Open a project account for the client' }).locator('input[type="checkbox"]').check()
      await field(card, 'Project account code').locator('input').fill('1120')
      await card.locator('button:has-text("Create project")').click()
      await card.locator('[role="status"]:has-text("Project created: Example Garden, with project account 1120.")').waitFor()
      const made = (await h.db.query("select p.nextudio_share_percent as rate, c.name as client, a.code as account from projects p join clients c on c.id = p.client_id left join books_accounts a on a.project_id = p.id and a.kind = 'money' where p.name = 'Example Garden' and p.organization_id = $1", [A.orgId])).rows
      if (made.length !== 1 || made[0].client !== 'Example Client Nine' || Number(made[0].rate) !== 8 || made[0].account !== '1120') throw new Error(`the project was not saved as typed: ${JSON.stringify(made)}`)
      // it is listed at once, and its fee rate is a box of its own
      await page.locator('main table tr', { hasText: 'Example Garden' }).first().locator('td:has-text("Contracting")').waitFor()
      const rate = page.locator('input[aria-label="Fee % of Example Garden"]')
      await page.waitForFunction(() => document.querySelector('input[aria-label="Fee % of Example Garden"]')?.value === '8')
      await rate.fill('9')
      await page.click('button:has-text("Save fee rates")')
      await page.waitForSelector('[role="status"]:has-text("Fee rates saved.")')
      const saved = (await h.db.query("select nextudio_share_percent as rate from projects where name = 'Example Garden' and organization_id = $1", [A.orgId])).rows[0]
      if (Number(saved.rate) !== 9) throw new Error(`the fee rate was saved as ${saved.rate}`)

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
      // the estimate took the pattern's number, and Books lists it
      await page.goto(`${h.baseUrl}/books/estimates`)
      await page.locator('main table tr', { hasText: `EX-${yy}-012` }).locator('td:has-text("Example Client Nine")').waitFor()
    })

    // (the printed invoice is a PDF made from the document data: run-books-decisions-test checks it never has the previous number)
    // (Books has no invoice search any more: there the invoice's row shows the number it had)
    await step('an invoice is found by its previous number on the Invoices list, Books shows the number it had, and its page shows it', async () => {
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
      const inBooks = (await page.locator('main table tr', { hasText: 'EX_INV_30_008' }).innerText()).replace(/\s+/g, ' ')
      if (!inBooks.includes('Was EX-OLD-0007') || !inBooks.includes('Example Client One') || !inBooks.includes('$80')) throw new Error(`the invoice in Books reads: ${inBooks.slice(0, 200)}`)
      if ((await page.locator('main table tr', { hasText: 'EX_INV_30_007' }).innerText()).includes('Was ')) throw new Error('an invoice that was never renumbered shows a previous number')
      // both are open: the total to collect counts them
      const toCollect = await figure(page.locator('dl.dashboard-metrics > div', { hasText: 'Still to collect' }).locator('dd'))
      if (toCollect !== '$200') throw new Error(`still to collect shows ${toCollect}`)
      await page.goto(`${h.baseUrl}/invoices/${renumbered}`)
      await page.waitForSelector('text=Previous number:', { timeout: 15000 })
    })

    await step('the accounts tab shows opening, in, out and closing, and the statement of one account', async () => {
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
      await page.waitForSelector('[data-statement] td:has-text("Closing balance")')
      await page.waitForSelector('[data-statement] td:has-text("Example Landlord")')
      await page.waitForSelector('button:has-text("Save statement as PDF")')
      await page.waitForSelector(`button:has-text("Full ${year} statement")`)
      await page.click('button:has-text("Preview statement")')
      await page.waitForSelector('[data-document="account-statement"] td:has-text("Closing balance")')
      await page.click('button:has-text("Hide preview")')
      await page.waitForSelector('[data-document="account-statement"]', { state: 'detached' })
    })

    // (the date range, the search, the combined statement and the partner form are gone from Partners)
    await step('partners: what each took and put in, and the statement opens under the row', async () => {
      await page.goto(`${h.baseUrl}/books/partners`)
      const row = page.locator('main tr', { hasText: 'Example Partner A' }).first()
      await row.waitFor()
      const titles = (await page.locator('main table').first().locator('thead th').allTextContents()).join('|')
      if (titles !== 'Code|Partner|Taken (salaries, commissions, cash)|Put in|Net taken|') throw new Error(`the columns are ${titles}`)
      const cells = (await row.locator('td').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim())
      if (cells[0] !== 'P-1' || cells[2] !== '$0' || cells[3] !== '$500' || cells[4] !== '-$500') throw new Error(`the partner reads: ${cells.join(' | ')}`)
      if ((await field(page, 'Sort by').locator('select').count()) !== 1 || (await field(page, 'Project').locator('select').count()) !== 1) throw new Error('the Sort by and Project pickers are missing')
      await row.locator('button:has-text("Statement")').click()
      await page.waitForSelector('[data-document="partners"] td:has-text("Partners put money in")')
      await page.waitForSelector('button:has-text("Save statement as PDF")')
      await page.click('main table button:has-text("Hide")')
      await page.waitForSelector('[data-document="partners"]', { state: 'detached' })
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
    await h.finish('every Books section opens and the main jobs (money in and out, transfer, fee invoice, receipt, statement, salary, project, reports, lock) work in a real browser.')
  } finally {
    if (browser) await browser.close().catch(() => undefined)
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
