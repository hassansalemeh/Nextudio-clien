// Books (FEAT-08), the five money screens: Money in, Money out, Transfers, Receipts and Statements. Zero production
// connection (see books-harness.cjs); every name and amount here is invented.
//
// Serves the real built client from the in-memory server and drives it with a real headless browser. It presses
// every button and action of the five screens and checks what each one does:
//   - the pickers and what they open with, the quick dates (the "Since ..." one from the day the imported books
//     end) and the sentence about the locked books;
//   - a line of the imported closed books: "Locked" before the first open day; after it Edit (the account stays
//     the same), "Edited", and Delete that asks "Sure? Delete" first;
//   - Make receipt on money in, money out and a transfer, one combined receipt and its three messages, Receipt ✓;
//   - Edit and Delete of a line that has a receipt: the receipt follows the edited line, and is cancelled with a
//     deleted one (no receipt stays without money behind it);
//   - a site cost and its fee: charged by itself, listed on its own under its type, taken off on its own;
//   - the Transfers form: its checks, "Move to the safe", Edit, and the form another screen opens already filled;
//   - the Receipts form: add and remove a line, the signature buttons (use, upload, save), the photo note, the
//     service that picks the Books category, the next number on the preview, and a saved receipt's buttons
//     (Open, Save as PDF, Save as JPEG, Send on WhatsApp, New receipt);
//   - a statement: upload, match, "Add to books", and Delete of a line the statement does not have.
// And, through the API, the safety rules of the server: nothing dated in a locked period changes or is reversed
// (transfers included), a transfer of the imported closed books is never reversed or replaced, and the fee an
// imported site cost carries as an entry of its own follows that site cost when it is corrected or deleted.
//
// Usage (from the repo root), after `npm run build` in client/:
//   node server/tools/test-harness/run-books-screens-b-test.cjs
//
// Needs Edge or Chrome on this machine. Deletes server/public (its temporary copy of the built client) when done.

const fs = require('fs')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const CLIENT_DIST_DIR = path.resolve(SERVER_DIR, '..', 'client', 'dist')
const SERVER_PUBLIC_DIR = path.join(SERVER_DIR, 'public')
const BROWSERS = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// a one-pixel picture: stands for a signature image file and for the photo of a paper receipt
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const FEE_TYPE = 'Contracting fee (charged automatically)'

// "2026-11-06" -> "Nov 6, 2026", as the screens write a day
const dayName = (day) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}, ${day.slice(0, 4)}`
const dayAfter = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)

async function main() {
  if (!fs.existsSync(path.join(CLIENT_DIST_DIR, 'index.html'))) throw new Error('Build the client first: npm run build in client/')
  const executablePath = BROWSERS.find((candidate) => fs.existsSync(candidate))
  if (!executablePath) throw new Error('This test needs Edge or Chrome installed')
  // the server only serves the website if server/public exists when it starts
  fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
  fs.cpSync(CLIENT_DIST_DIR, SERVER_PUBLIC_DIR, { recursive: true })

  let browser = null
  try {
    const h = await startBooksHarness('books-screens-b')
    const { db, record } = h
    const { chromium } = require(path.join(SERVER_DIR, 'node_modules', 'playwright-core'))
    const must = (res, status, what) => {
      if (res.status !== status) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`)
      return res.json
    }

    // ---- the invented company ----
    const A = await h.seedCompany('Example Studio B')
    const { acc, cat } = await h.seedChart(A.admin)
    const office = await h.seedProject(A.orgId, 'Example Studio B', 'Example office', 0)
    const villa = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
    const villaAccount = must(await A.admin.post('/api/books/accounts', { code: '1110', name: 'Villa account', kind: 'money', money_type: 'cash', project_id: villa.projectId }), 201, 'the project account').id
    // the categories two services of the Receipts form go to
    const category = async (body) => must(await A.admin.post('/api/books/categories', body), 201, `the category ${body.name}`).find((c) => c.name === body.name && c.direction === body.direction).id
    await category({ name: 'Design sub-consultants', direction: 'out', account_id: acc.subConsultants })
    await category({ name: 'Office rent', direction: 'out', account_id: acc.rent })
    const steel = must(await A.admin.post('/api/books/people/suppliers', { name: 'Example Steel Co', trade: 'Contractor / site works', phone: '03 123 456', email: null, notes: null }), 201, 'the supplier')
    const steelId = String(steel.id ?? steel.supplier?.id)

    const today = h.today
    const m1 = h.pastMonth(1).month
    const m2 = h.pastMonth(2).month
    const openFrom = `${m1}-01`
    const historyEnd = `${m1}-06`
    const moneyIn = async (body) => must(await A.admin.post('/api/books/money-in', { project_id: villa.projectId, counterparty_name: 'Example Client One', ...body }), 201, `money in "${body.description}"`).id
    const moneyOut = async (body) => must(await A.admin.post('/api/books/money-out', body), 201, `money out "${body.description}"`).id
    const transfer = async (body) => must(await A.admin.post('/api/books/transfers', body), 201, `transfer "${body.description}"`).id

    // the lines of the imported closed books, and two lines of a month that gets locked
    const oldLocked = await moneyIn({ entry_date: `${m2}-10`, money_account_id: acc.safe, category_id: cat.designFee, amount: 900, description: 'Old design fee' })
    const oldOpen = await moneyIn({ entry_date: `${m1}-05`, money_account_id: acc.safe, category_id: cat.designFee, amount: 700, description: 'Imported fee' })
    const oldOut = await moneyOut({ entry_date: `${m1}-05`, money_account_id: acc.bank, category_id: cat.rent, amount: 300, description: 'Imported rent' })
    const oldMove = await transfer({ entry_date: historyEnd, from_account_id: acc.bank, to_account_id: acc.safe, amount: 250, description: 'Imported move' })
    const lockedMove = await transfer({ entry_date: `${m2}-11`, from_account_id: acc.bank, to_account_id: acc.safe, amount: 120, description: 'Locked move' })
    const lockedOut = await moneyOut({ entry_date: `${m2}-12`, money_account_id: acc.safe, category_id: cat.rent, amount: 80, description: 'Locked rent' })
    // An import marks its lines as it posts them, and nothing else can: here the mark is written straight into the
    // in-memory database, with the guard that keeps a posted entry unchanged set aside for that one statement.
    await db.query('alter table books_entries disable trigger books_entries_guard')
    await db.query(`update books_entries set source_part = 'history', source_line = 'H' || id where id in (${[oldLocked, oldOpen, oldOut, oldMove].join(',')})`)
    await db.query('alter table books_entries enable trigger books_entries_guard')
    must(await A.admin.put('/api/books/locked-through', { locked_before: openFrom }), 200, 'the first open day')

    // ---- the server's safety rules ----
    const refused = async (name, call, words) => {
      const res = await call
      record(name, res.status === 409 && (!words || JSON.stringify(res.json).includes(words)), `${res.status} ${JSON.stringify(res.json).slice(0, 160)}`)
    }
    const moveBody = (date, amount) => ({ also_reverse: [], move: { kind: 'transfer', values: { entry_date: date, from_account_id: acc.bank, to_account_id: acc.safe, amount, description: 'Changed move' } } })
    await refused('a line dated in a locked period cannot be reversed', A.admin.post(`/api/books/entries/${lockedOut}/reverse`, { reason: 'Deleted' }), 'locked')
    await refused('a line dated in a locked period cannot be corrected', A.admin.post(`/api/books/entries/${lockedOut}/correct`, { amount: 81 }), 'locked')
    await refused('a transfer dated in a locked period cannot be reversed', A.admin.post(`/api/books/entries/${lockedMove}/reverse`, { reason: 'Deleted' }), 'locked')
    await refused('a transfer dated in a locked period cannot be replaced', A.admin.post(`/api/books/entries/${lockedMove}/replace-move`, moveBody(today, 121)), 'locked')
    await refused('a transfer cannot be moved into a locked period', A.admin.post('/api/books/transfers', { entry_date: `${m2}-13`, from_account_id: acc.bank, to_account_id: acc.safe, amount: 5, description: 'Too late' }), 'locked')
    await refused('a transfer of the imported closed books cannot be reversed, also when its date is open', A.admin.post(`/api/books/entries/${oldMove}/reverse`, { reason: 'Deleted' }), 'locked books')
    await refused('a transfer of the imported closed books cannot be replaced', A.admin.post(`/api/books/entries/${oldMove}/replace-move`, moveBody(historyEnd, 260)), 'locked books')

    // the fee an import brings in as an entry of its own, pointing to its site cost: it follows the site cost
    {
      const cost = await moneyOut({ entry_date: today, money_account_id: villaAccount, category_id: cat.clientCosts, project_id: villa.projectId, supplier_id: steelId, amount: 400, description: 'Imported site cost' })
      await db.transaction(async (tx) => {
        const fee = await tx.query(
          `insert into books_entries (organization_id, entry_date, kind, amount, description, project_id, parent_entry_id, fee_amount, counterparty_name, source_part, source_label)
           values ($1, $2, 'fee_adjust', 40, '10% on site cost $400 paid to Example Steel Co', $3, $4, 40, 'Example Studio B', 'typed', $5) returning id`,
          [A.orgId, today, villa.projectId, cost, FEE_TYPE]
        )
        await tx.query('insert into books_entry_lines (organization_id, entry_id, account_id, debit, credit, project_id) values ($1, $2, $3, 40, 0, $5), ($1, $2, $4, 0, 40, $5)', [A.orgId, fee.rows[0].id, acc.clientMoney, acc.contractingIncome, villa.projectId])
      })
      const liveFees = async (parent) => (await db.query("select amount::text as amount, description, fee_percent::text as rate from books_entries where parent_entry_id = $1 and kind = 'fee_adjust' and reversed_at is null and reversal_of_id is null", [parent])).rows
      const corrected = must(await A.admin.post(`/api/books/entries/${cost}/correct`, { amount: 500 }), 200, 'the correction of the site cost')
      const after = await liveFees(corrected.id)
      record('correcting an imported site cost charges its fee again on the corrected amount, at the same rate', (await liveFees(cost)).length === 0 && after.length === 1 && Number(after[0].amount) === 50 && Number(after[0].rate) === 10 && after[0].description === '10% on site cost $500 paid to Example Steel Co', JSON.stringify(after))
      must(await A.admin.post(`/api/books/entries/${corrected.id}/reverse`, { reason: 'Deleted' }), 200, 'the deletion of the site cost')
      record('deleting an imported site cost takes its fee away with it', (await liveFees(corrected.id)).length === 0)
    }

    // ---- the browser ----
    browser = await chromium.launch({ executablePath, headless: true })
    const errors = []
    // the browser keeps the harness's clock (UTC): just after local midnight the two would not be on the same day
    const context = await browser.newContext({ timezoneId: 'UTC', viewport: { width: 1360, height: 900 }, acceptDownloads: true })
    // "Send on WhatsApp" may open WhatsApp's own address: answered here, so that nothing leaves this machine
    await context.route('https://wa.me/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>ok</p>' }))
    // a computer without a share menu, as the admin's
    await context.addInitScript(() => Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true }))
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
    const field = (scope, label) => scope.locator(`xpath=.//label[normalize-space(text()[1])="${label}"]`).first()
    const chosen = (select) => select.evaluate((el) => el.options[el.selectedIndex]?.text ?? '')
    const optionsOf = (select) => select.evaluate((el) => [...el.options].map((option) => option.text))
    const open = async (address, selector = '[data-entry-form]') => {
      await page.goto(`${h.baseUrl}/books/${address}`)
      await page.waitForSelector(selector)
      await page.waitForTimeout(700)
    }
    const form = () => page.locator('[data-entry-form]')
    const filters = () => page.locator('.card', { has: page.locator('input[type="search"]') })
    const row = (text) => page.locator('main table tbody tr', { hasText: text })
    const says = async (selector, text) => {
      try {
        await page.waitForFunction(([sel, words]) => (document.querySelector(sel)?.textContent ?? '').includes(words), [selector, text], { timeout: 15000 })
      } catch {
        throw new Error(`it reads "${((await page.locator(selector).first().textContent().catch(() => '')) ?? '').trim()}" and not "${text}"`)
      }
    }
    const showFrom = async (day) => {
      await field(filters(), 'From').locator('input').fill(day)
      await page.waitForTimeout(900)
    }
    const draw = async (canvas) => {
      await canvas.scrollIntoViewIfNeeded()
      const box = await canvas.boundingBox()
      await page.mouse.move(box.x + 30, box.y + 40)
      await page.mouse.down()
      await page.mouse.move(box.x + 90, box.y + 90, { steps: 6 })
      await page.mouse.move(box.x + 160, box.y + 50, { steps: 6 })
      await page.mouse.up()
    }
    const receiptForm = () => page.locator('[data-receipt-form]')
    const pads = () => receiptForm().locator('canvas')
    // signs for the other party and saves the receipt; gives the number the saved receipt shows
    const signAndSave = async () => {
      await draw(pads().nth(0))
      await receiptForm().locator('button[type="submit"]').click()
      await page.waitForSelector('[data-receipt-view] button:has-text("Save as PDF")', { timeout: 20000 })
      return (await page.locator('[data-receipt-view] h2').first().innerText()).trim()
    }
    const liveVoucher = async (number) => (await db.query('select v.id, v.cancelled_at, v.service, v.party_phone from books_vouchers v where v.organization_id = $1 and v.voucher_number = $2', [A.orgId, number])).rows[0]
    // the lines a receipt is attached to that are no longer live (there must be none while the receipt is)
    const deadLinesOf = async (number) =>
      (await db.query(
        `select e.id from books_vouchers v
           left join books_voucher_entries ve on ve.voucher_id = v.id
           join books_entries e on e.id = coalesce(ve.entry_id, v.entry_id)
          where v.organization_id = $1 and v.voucher_number = $2 and e.reversed_at is not null`,
        [A.orgId, number]
      )).rows.length

    // ================= Money in =================
    await open('money-in')
    await step('Money in opens on the safe, the first type and the office project', async () => {
      check((await chosen(field(form(), 'Into account').locator('select'))) === 'Example safe', `the account is ${await chosen(field(form(), 'Into account').locator('select'))}`)
      const types = must(await A.admin.get('/api/books/categories'), 200, 'the categories').filter((c) => c.direction === 'in' && c.is_active)
      check((await chosen(field(form(), 'Type').locator('select'))) === types.find((c) => !c.to_project_account).name, `the type is ${await chosen(field(form(), 'Type').locator('select'))}`)
      check((await chosen(field(form(), 'Project').locator('select'))) === 'Example office', `the project is ${await chosen(field(form(), 'Project').locator('select'))}`)
      const groups = await field(form(), 'Into account').locator('optgroup').evaluateAll((list) => list.map((group) => group.label))
      check(groups.join('|') === 'Nextudio accounts|Project accounts (client site money)', `the account groups are ${groups.join('|')}`)
      check((await page.locator('main').innerText()).includes('(for example Villa)'), 'the sentence does not name the first project account')
    })
    await step('the quick dates: this month, from the first open day, since the imported books end, the year; and the sentence about the locked books', async () => {
      const quick = await page.locator('[data-quick-date]').allInnerTexts()
      check(quick.length === 4 && quick[0] === 'This month' && quick[1].endsWith('→ today') && quick[2].startsWith('Since ') && /^All \d{4}$/.test(quick[3]), `the quick dates are ${quick.join(' | ')}`)
      await page.locator('[data-quick-date]').nth(2).click()
      await page.waitForTimeout(600)
      const from = await field(filters(), 'From').locator('input').inputValue()
      check(from === dayAfter(historyEnd), `"Since" starts on ${from}, not on the day after the imported books end`)
      check((await filters().innerText()).includes(`Lines up to ${dayName(historyEnd)} come from the locked ${historyEnd.slice(0, 4)} books.`), 'the sentence about the locked books is not there')
      const accounts = await optionsOf(field(filters(), 'Account').locator('select'))
      check(accounts[1] === 'All 3 Nextudio accounts (cash, Whish, banks, card)', `the second account choice is ${accounts[1]}`)
    })
    await step('a line of the imported books before the first open day only shows "Locked"; one after it can get a receipt, be edited and deleted', async () => {
      await showFrom(`${m2}-01`)
      const locked = row('Old design fee')
      await locked.waitFor()
      check((await locked.locator('button').count()) === 0 && (await locked.innerText()).includes('Locked') && (await locked.locator('input[type="checkbox"]').count()) === 0, 'the locked line has a button or a tick box')
      const openRow = row('Imported fee')
      const buttons = await openRow.locator('button').allInnerTexts()
      check(buttons.join('|') === 'Make receipt|Edit|Delete' && (await openRow.locator('input[type="checkbox"]').count()) === 1, `the open imported line has ${buttons.join('|')}`)
    })
    await step('the form says what is wrong: no amount, a date before the first open day', async () => {
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', 'Enter an amount.')
      await field(form(), 'Amount (USD)').locator('input').fill('10')
      await field(form(), 'Date').locator('input').fill(`${m2}-15`)
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', `Dates before ${dayName(openFrom)} are locked. Pick ${dayName(openFrom)} or later.`)
    })
    await step('picking site money picks the project account and its project; picking a Nextudio account again leaves site money', async () => {
      await open('money-in')
      await field(form(), 'Type').locator('select').selectOption({ label: 'Client site money' })
      check((await chosen(field(form(), 'Into account').locator('select'))) === 'Villa account', 'the project account was not picked')
      check((await chosen(field(form(), 'Project').locator('select'))) === 'Example Villa', 'the project was not picked')
      await field(form(), 'Into account').locator('select').selectOption({ label: 'Example safe' })
      check((await chosen(field(form(), 'Type').locator('select'))) !== 'Client site money', 'site money stayed with a Nextudio account')
    })
    await step('money in is saved and listed with Make receipt, Edit and Delete', async () => {
      await open('money-in')
      await field(form(), 'Type').locator('select').selectOption({ label: 'Design fee' })
      await field(form(), 'Received from').locator('input').fill('Example Client One')
      await field(form(), 'Amount (USD)').locator('input').fill('500')
      await field(form(), 'Description').locator('input').fill('Concept design')
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', 'Saved. Every report has been updated.')
      await row('Concept design').waitFor()
      const buttons = await row('Concept design').locator('button').allInnerTexts()
      check(buttons.join('|') === 'Make receipt|Edit|Delete', `the new line has ${buttons.join('|')}`)
    })
    let receiptIn = ''
    await step('Make receipt on money in opens the Receipts form with the line in it; it cannot be saved unsigned; signed, it is saved and shown', async () => {
      await row('Concept design').locator('button:has-text("Make receipt")').click()
      await page.waitForSelector('[data-receipt-note]')
      check((await page.locator('[data-receipt-note]').innerText()).includes(`Receipt for the money in of $500 on ${today}. It is already in the books, so saving only attaches the signed receipt.`), 'the note about the line is not there')
      const kind = field(receiptForm(), 'Kind').locator('select')
      check((await chosen(kind)) === 'Money in: receipt voucher' && (await kind.isDisabled()), 'the kind is not fixed to money in')
      check((await field(receiptForm(), 'Date').locator('input').isDisabled()) && (await field(receiptForm(), 'Paid from / into').locator('select').isDisabled()) && (await field(receiptForm(), 'Books category').locator('select').isDisabled()), 'the date, account or category can change')
      check((await field(receiptForm(), 'Received from (client)').locator('input').inputValue()) === 'Example Client One', 'who paid is not filled')
      await receiptForm().locator('button[type="submit"]').click()
      await says('[data-receipt-message]', 'The client must sign first.')
      receiptIn = await signAndSave()
      check((await page.locator('[data-receipt-paper]').first().innerText()).includes('RECEIPT'), 'the paper is not a receipt')
      const listed = page.locator('.card', { hasText: 'Saved receipts' }).locator('tbody tr', { hasText: receiptIn })
      const cells = await listed.locator('td').allInnerTexts()
      check(cells[2] === 'Money in' && cells[3] === 'Example Client One' && cells[5] !== '' && cells[7] === 'Yes', `the saved receipt reads ${cells.join(' | ')}`)
    })
    await step('the line now shows "Receipt ✓", which opens the saved receipt', async () => {
      await open('money-in')
      await row('Concept design').locator('button:has-text("Receipt ✓")').click()
      await page.waitForSelector(`[data-receipt-view] h2:has-text("${receiptIn}")`)
      check(page.url().includes('/books/vouchers?show='), `the address is ${page.url()}`)
    })
    await step('Edit on a line with a receipt: the note, Cancel, and the receipt follows the edited line', async () => {
      await open('money-in')
      await row('Concept design').locator('button:has-text("Edit")').click()
      await page.waitForSelector('[data-edit-note]')
      const note = await page.locator('[data-edit-note]').innerText()
      check(note.includes(`Editing the ${today} entry of $500.`) && note.includes('Change what you need and press Save.') && !note.includes('The account stays the same.'), `the note reads ${note}`)
      await page.locator('[data-edit-note] button:has-text("Cancel")').click()
      check((await page.locator('[data-edit-note]').count()) === 0, 'Cancel left the note')
      await row('Concept design').locator('button:has-text("Edit")').click()
      await field(form(), 'Amount (USD)').locator('input').fill('550')
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', 'Changes saved. Saved. Every report has been updated.')
      await row('Concept design').locator('td:has-text("$550")').waitFor()
      check((await row('Concept design').locator('button:has-text("Receipt ✓")').count()) === 1, 'the edited line lost its receipt')
      const voucher = await liveVoucher(receiptIn)
      check(voucher.cancelled_at === null && (await deadLinesOf(receiptIn)) === 0, 'the receipt was cancelled or stayed on the reversed line')
      // the line is a fee, which also recorded a payment: the payment was corrected with it
      const payments = (await db.query("select amount::text as amount from payments where organization_id = $1 and reason = 'Concept design' and cancelled_at is null", [A.orgId])).rows
      check(payments.length === 1 && Number(payments[0].amount) === 550, `the payment of the edited line is ${JSON.stringify(payments)}`)
    })
    await step('Delete on a line with a receipt deletes at once and cancels the receipt with it', async () => {
      await row('Concept design').locator('button:has-text("Delete")').click()
      await row('Concept design').waitFor({ state: 'detached' })
      check((await liveVoucher(receiptIn)).cancelled_at !== null, 'the receipt of the deleted line is still live')
      const livePayments = (await db.query("select count(*)::int as n from payments where organization_id = $1 and reason = 'Concept design' and cancelled_at is null", [A.orgId])).rows[0].n
      check(livePayments === 0, 'the payment the deleted line recorded is still live')
      await open('vouchers', '[data-receipt-form]')
      await page.locator('.card', { hasText: 'Saved receipts' }).locator('tbody tr', { hasText: receiptIn }).locator('text=Cancelled').waitFor()
    })
    await step('an imported line: Delete asks "Sure? Delete" first; Edit keeps the account, shows the line\'s own note and marks it "Edited"', async () => {
      await open('money-in')
      await showFrom(openFrom)
      const line = row('Imported fee')
      await line.locator('button:has-text("Delete")').click()
      await line.locator('button:has-text("Sure? Delete")').waitFor()
      check((await line.count()) === 1, 'the line was deleted at the first press')
      await line.locator('button:has-text("Edit")').click()
      await page.waitForSelector('[data-edit-note]')
      const note = await page.locator('[data-edit-note]').innerText()
      check(note.includes(`Editing the ${m1}-05 line of $700 (Example safe).`) && note.includes('The account stays the same.'), `the note reads ${note}`)
      check(await field(form(), 'Into account').locator('select').isDisabled(), 'the account of an imported line can change')
      await field(form(), 'Amount (USD)').locator('input').fill('710')
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', 'Changes saved. Balances and reports are updated.')
      await showFrom(openFrom)
      await row('Imported fee').locator('td:has-text("$710")').waitFor()
      check((await row('Imported fee').innerText()).includes('Edited'), 'the edited imported line is not marked')
      await row('Imported fee').locator('button:has-text("Delete")').click()
      await row('Imported fee').locator('button:has-text("Sure? Delete")').click()
      await row('Imported fee').waitFor({ state: 'detached' })
    })
    await moneyIn({ entry_date: today, money_account_id: villaAccount, category_id: cat.siteMoney, amount: 1000, description: 'Site money one' })
    await moneyIn({ entry_date: today, money_account_id: villaAccount, category_id: cat.siteMoney, amount: 2000, description: 'Site money two' })
    await moneyIn({ entry_date: today, money_account_id: acc.safe, category_id: cat.designFee, amount: 300, description: 'Other fee' })
    await moneyIn({ entry_date: today, money_account_id: acc.safe, category_id: cat.designFee, project_id: office.projectId, amount: 150, description: 'Office fee' })
    await step('one combined receipt: its three messages, then one receipt for two lines, attached to each', async () => {
      await open('money-in')
      const combine = page.locator('button:has-text("One combined receipt for the ticked lines")')
      const tick = (text) => row(text).locator('input[type="checkbox"]').click()
      await combine.click()
      await says('[data-combine-note]', 'Tick at least two lines.')
      await tick('Site money one')
      await tick('Other fee')
      await combine.click()
      await says('[data-combine-note]', 'All ticked lines must be in the same account.')
      await tick('Site money one')
      await tick('Office fee')
      await combine.click()
      await says('[data-combine-note]', 'All ticked lines must be for the same project.')
      await tick('Other fee')
      await tick('Office fee')
      await tick('Site money one')
      await tick('Site money two')
      await combine.click()
      await page.waitForSelector('[data-receipt-note]')
      check((await page.locator('[data-receipt-note]').innerText()).includes('One receipt for 2 payments in, total $3,000'), 'the note about the two lines is not there')
      const rows = await receiptForm().locator('input[placeholder="Description"]').count()
      check(rows === 2, `the form has ${rows} lines`)
      await signAndSave()
      await open('money-in')
      check((await row('Site money one').locator('button:has-text("Receipt ✓")').count()) === 1 && (await row('Site money two').locator('button:has-text("Receipt ✓")').count()) === 1, 'the two lines do not both show the receipt')
    })

    // ================= Money out =================
    await open('money-out')
    await step('Money out: who was paid is grouped as suppliers, employees, partners and others, with "+ Add a new supplier…" last; the site cost is offered once', async () => {
      const who = field(form(), 'Paid to').locator('select')
      const groups = await who.locator('optgroup').evaluateAll((list) => list.map((group) => group.label))
      check(groups.length === 3 && groups[0].startsWith('Suppliers (') && groups[1].startsWith('Employees (') && groups[2] === 'Partners and others', `the groups are ${groups.join('|')}`)
      const names = await optionsOf(who)
      check(names[0] === 'Pick who was paid…' && names[names.length - 1] === '+ Add a new supplier…' && names.includes('Bank') && names.includes('Municipality') && names.includes('Notary'), `the choices are ${names.join('|')}`)
      const categories = await optionsOf(field(form(), 'Category').locator('select'))
      check(categories.filter((name) => /site cost/i.test(name)).join('|') === 'Paid to supplier / site cost (from a project account)', `the site cost reads ${categories.filter((name) => /site cost/i.test(name)).join('|')}`)
      check((await chosen(field(form(), 'From account').locator('select'))) === 'Example safe' && (await chosen(field(form(), 'Project').locator('select'))) === 'Example office', 'the form does not open on the safe and the office project')
    })
    await step('a site cost paid from a project account is charged its fee by itself, and the fee shows beside it and in the box under the list', async () => {
      await field(form(), 'From account').locator('select').selectOption({ label: 'Villa account' })
      await field(form(), 'Category').locator('select').selectOption({ label: 'Paid to supplier / site cost (from a project account)' })
      await field(form(), 'Project').locator('select').selectOption({ label: 'Example Villa' })
      await field(form(), 'Paid to').locator('select').selectOption(`supplier:${steelId}`)
      await field(form(), 'Amount (USD)').locator('input').fill('400')
      await field(form(), 'Description').locator('input').fill('Steel bars')
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', 'Saved. Nextudio fee of $40 (10%) charged automatically; it waits in the project account until you move it.')
      await row('Steel bars').waitFor()
      const cells = await row('Steel bars').locator('td').allInnerTexts()
      check(cells[5] === '$400' && cells[6] === '$40', `the line reads ${cells.join(' | ')}`)
      const box = await page.locator('[data-fee-summary]').innerText()
      check(box.includes('Nextudio contracting fees on these payments') && box.includes('Charged, not collected yet'), 'the box under the list is not there')
    })
    await step('the fee is a line of its own under its type: listed alone it has only Delete, which takes the fee off and leaves the site cost', async () => {
      const type = field(filters(), 'Type').locator('select')
      check((await optionsOf(type)).includes(FEE_TYPE), 'the type of the fees is not offered')
      await type.selectOption({ label: FEE_TYPE })
      await page.waitForSelector('[data-fee-row]')
      const fee = page.locator('[data-fee-row]')
      check((await fee.count()) === 1, `${await fee.count()} fee lines are listed`)
      const cells = await fee.locator('td').allInnerTexts()
      check(cells[1] === 'Villa account' && cells[2] === FEE_TYPE && cells[4].includes('10% on site cost $400 paid to Example Steel Co') && cells[5] === '' && cells[6] === '$40', `the fee line reads ${cells.join(' | ')}`)
      check((await fee.locator('button').allInnerTexts()).join('|') === 'Delete', 'the fee line has more than Delete')
      await fee.locator('button:has-text("Delete")').click()
      await fee.waitFor({ state: 'detached' })
      await page.locator('button:has-text("Clear filters")').click()
      await row('Steel bars').waitFor()
      const after = await row('Steel bars').locator('td').allInnerTexts()
      check(after[5] === '$400' && after[6] === '', `after the fee was taken off the line reads ${after.join(' | ')}`)
    })
    await moneyOut({ entry_date: today, money_account_id: acc.safe, category_id: cat.rent, counterparty_name: 'Example Landlord', amount: 60, description: 'Rent of the month' })
    let receiptOut = ''
    await step('Make receipt on money out makes a payment voucher for the line', async () => {
      await open('money-out')
      await row('Rent of the month').locator('button:has-text("Make receipt")').click()
      await page.waitForSelector('[data-receipt-note]')
      check((await page.locator('[data-receipt-note]').innerText()).includes(`Receipt for the money out of $60 on ${today}.`), 'the note about the line is not there')
      check((await chosen(field(receiptForm(), 'Kind').locator('select'))) === 'Money out: payment voucher', 'the kind is not money out')
      check((await field(receiptForm(), 'Paid to (supplier)').locator('input').inputValue()) === 'Example Landlord', 'who was paid is not filled')
      await field(receiptForm(), 'WhatsApp number').locator('input').fill('03 555 010')
      receiptOut = await signAndSave()
      check((await page.locator('[data-receipt-paper]').first().innerText()).includes('PAYMENT VOUCHER'), 'the paper is not a payment voucher')
    })
    await step('a saved receipt: Save as PDF, Save as JPEG and Send on WhatsApp (JPEG) each give the document; New receipt empties the form', async () => {
      const view = page.locator('[data-receipt-view]')
      const [pdf] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), view.locator('button:has-text("Save as PDF")').click()])
      check(pdf.suggestedFilename() === `${receiptOut} Example Landlord.pdf`, `the PDF is named ${pdf.suggestedFilename()}`)
      const pdfBytes = fs.readFileSync(await pdf.path())
      check(pdfBytes.subarray(0, 5).toString() === '%PDF-', 'the PDF is not a PDF')
      await says('[data-receipt-send-note]', 'PDF saved.')
      const [jpeg] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), view.locator('button:has-text("Save as JPEG")').click()])
      const jpegBytes = fs.readFileSync(await jpeg.path())
      check(jpeg.suggestedFilename() === `${receiptOut} Example Landlord.jpg` && jpegBytes[0] === 0xff && jpegBytes[1] === 0xd8, 'the JPEG is not a JPEG')
      await says('[data-receipt-send-note]', 'JPEG saved.')
      await view.locator('button:has-text("Send on WhatsApp (JPEG)")').click()
      await page.waitForSelector('[data-receipt-send-note] a:has-text("Open WhatsApp")', { timeout: 60000 })
      const link = await page.locator('[data-receipt-send-note] a').getAttribute('href')
      check(link.startsWith('https://wa.me/9613555010?text=') && decodeURIComponent(link).includes(`payment voucher ${receiptOut}: $60`), `the WhatsApp link is ${link}`)
      const note = await page.locator('[data-receipt-send-note]').innerText()
      check(note.includes('WhatsApp chat'), `the note reads ${note}`)
      await view.locator('button:has-text("New receipt")').click()
      await page.waitForSelector('[data-receipt-view] h2:has-text("Receipt preview")')
      check((await page.locator('[data-receipt-note]').count()) === 0 && !page.url().includes('entries='), 'the form still holds the line')
    })
    await step('an imported money out line asks "Sure? Delete" too', async () => {
      await open('money-out')
      const line = row('Imported rent')
      await line.locator('button:has-text("Delete")').click()
      await line.locator('button:has-text("Sure? Delete")').waitFor()
    })

    // ================= Receipts =================
    await open('vouchers', '[data-receipt-form]')
    const next = must(await A.admin.get('/api/books/receipt-form'), 200, 'the next numbers')
    await step('the Receipts form opens on money out, the office project and the first service with its Books category; the preview shows the next number', async () => {
      check((await chosen(field(receiptForm(), 'Kind').locator('select'))) === 'Money out: payment voucher', 'the kind is not money out')
      check((await chosen(field(receiptForm(), 'Project').locator('select'))) === 'Example office', 'the project is not the office')
      check((await chosen(field(receiptForm(), 'Type of service').locator('select'))) === 'Design sub-consultant' && (await chosen(field(receiptForm(), 'Books category').locator('select'))) === 'Design sub-consultants', 'the first service does not pick its category')
      check((await page.locator('[data-receipt-paper]').first().innerText()).includes(next.next_payment_number), `the preview does not show ${next.next_payment_number}`)
      await field(receiptForm(), 'Type of service').locator('select').selectOption({ label: 'Rent and utilities' })
      check((await chosen(field(receiptForm(), 'Books category').locator('select'))) === 'Office rent', 'the service did not pick its Books category')
      await field(receiptForm(), 'Kind').locator('select').selectOption({ label: 'Money in: receipt voucher' })
      check((await page.locator('[data-receipt-paper]').first().innerText()).includes(next.next_receipt_number), `the preview does not show ${next.next_receipt_number}`)
      await field(receiptForm(), 'Kind').locator('select').selectOption({ label: 'Money out: payment voucher' })
      await field(receiptForm(), 'Type of service').locator('select').selectOption({ label: 'Design sub-consultant' })
    })
    await step('Add a line and Remove; the form says who and what is missing', async () => {
      const lines = receiptForm().locator('input[placeholder="Description"]')
      const before = await lines.count()
      await receiptForm().locator('button:has-text("Add a line")').click()
      check((await lines.count()) === before + 1, 'Add a line added nothing')
      await receiptForm().locator('button:has-text("Remove")').last().click()
      check((await lines.count()) === before, 'Remove removed nothing')
      await receiptForm().locator('button[type="submit"]').click()
      await says('[data-receipt-message]', 'Enter who is paid or who paid.')
      await field(receiptForm(), 'Paid to (supplier)').locator('input').fill('Example Steel Co')
      check((await field(receiptForm(), 'WhatsApp number').locator('input').inputValue()) === '03 123 456', "the supplier's number was not filled in")
      await receiptForm().locator('button[type="submit"]').click()
      await says('[data-receipt-message]', 'Add at least one line with an amount.')
    })
    await step('the signature buttons: nothing saved yet, sign first, Save this as my signature, Clear, Use my saved signature, Upload signature image', async () => {
      const use = receiptForm().locator('button:has-text("Use my saved signature")')
      const keep = receiptForm().locator('button:has-text("Save this as my signature")')
      await use.click()
      await says('[data-signature-note]', 'No saved signature yet: upload one or sign and press Save this as my signature.')
      await keep.click()
      await says('[data-signature-note]', 'Sign in the Nextudio box first.')
      await draw(pads().nth(1))
      await keep.click()
      await says('[data-signature-note]', 'Saved. It will be filled in on every new receipt.')
      check((await db.query('select saved_signature is not null as kept from books_settings where organization_id = $1', [A.orgId])).rows[0].kept === true, 'the signature was not kept')
      await receiptForm().locator('button:has-text("Clear")').nth(1).click()
      await use.click()
      await page.waitForTimeout(500)
      check((await page.locator('[data-signature-note]').innerText()).trim() === '', 'the saved signature was not used')
      await page.setInputFiles('[data-signature-file]', { name: 'signature.png', mimeType: 'image/png', buffer: PNG })
      await says('[data-signature-note]', 'Signature uploaded and saved. It will be filled in on every new receipt.')
    })
    await step('a photo of a paper receipt is attached; with no reader for this company its button stays hidden and the note says to fill the form by hand', async () => {
      await page.setInputFiles('[data-receipt-form] input[type="file"][accept="image/*"]', { name: 'scan.png', mimeType: 'image/png', buffer: PNG })
      await says('[data-photo-note]', "Photo attached: scan.png (reading photos isn't available here, fill the form by hand)")
      check(!(await receiptForm().locator('button:has-text("Read it and fill the form")').isVisible()), 'the reader button shows')
    })
    let receiptNew = ''
    await step('a new receipt is saved with its service, recorded in the books, signed by both, and opens again from "Saved receipts"', async () => {
      await receiptForm().locator('input[placeholder="Description"]').first().fill('Structural drawings')
      await receiptForm().locator('input[placeholder="Amount"]').first().fill('250')
      receiptNew = await signAndSave()
      check(receiptNew === next.next_payment_number, `the receipt is numbered ${receiptNew}, not ${next.next_payment_number}`)
      await says('[data-receipt-message]', 'Saved and recorded in the books.')
      const saved = await liveVoucher(receiptNew)
      check(saved.service === 'Design sub-consultant' && saved.cancelled_at === null, `the service kept is ${saved.service}`)
      const signed = (await db.query('select party from books_voucher_signatures where voucher_id = $1 order by party', [saved.id])).rows.map((r) => r.party)
      check(signed.join('|') === 'company|other_party', `signed by ${signed.join('|')}`)
      const listed = page.locator('.card', { hasText: 'Saved receipts' }).locator('tbody tr', { hasText: receiptNew })
      const cells = await listed.locator('td').allInnerTexts()
      check(cells[2] === 'Money out' && cells[3] === 'Example Steel Co' && cells[4] === 'Example office' && cells[5] === 'Design sub-consultant' && cells[6] === '$250' && cells[7] === 'Yes', `the saved receipt reads ${cells.join(' | ')}`)
      await page.locator('[data-receipt-view] button:has-text("New receipt")').click()
      await page.waitForSelector('[data-receipt-view] h2:has-text("Receipt preview")')
      await listed.locator('button:has-text("Open")').click()
      await page.waitForSelector(`[data-receipt-view] h2:has-text("${receiptNew}")`)
      await open('money-out')
      check((await row('Design sub-consultant').locator('button:has-text("Receipt ✓")').count()) === 1, 'the money out of the receipt is not in the list with its receipt')
    })
    await step('a new receipt form comes with the saved signature already in the Nextudio box', async () => {
      await open('vouchers', '[data-receipt-form]')
      await field(receiptForm(), 'Paid to (supplier)').locator('input').fill('Example Printer')
      await receiptForm().locator('input[placeholder="Description"]').first().fill('Plans printed')
      await receiptForm().locator('input[placeholder="Amount"]').first().fill('15')
      const number = await signAndSave()
      const signed = (await db.query('select s.party from books_voucher_signatures s join books_vouchers v on v.id = s.voucher_id where v.organization_id = $1 and v.voucher_number = $2 order by s.party', [A.orgId, number])).rows.map((r) => r.party)
      check(signed.join('|') === 'company|other_party', `signed by ${signed.join('|')}`)
    })

    // ================= Transfers =================
    await moneyOut({ entry_date: today, money_account_id: villaAccount, category_id: cat.siteCosts, project_id: villa.projectId, supplier_id: steelId, amount: 500, description: 'Concrete' })
    await step('Transfers opens already filled in when another screen asks (the fee invoice\'s "Pay it")', async () => {
      await open(`transfers?kind=move_fees&from=${villaAccount}&amount=12.5&description=${encodeURIComponent('Fees of the fee invoice')}`)
      check((await chosen(field(form(), 'Kind').locator('select'))) === 'Move earned fees to Nextudio', 'the kind is not the fee move')
      check((await chosen(field(form(), 'From').locator('select'))) === 'Villa account' && (await chosen(field(form(), 'To').locator('select'))) === 'Example safe', 'From and To are not the project account and the safe')
      check((await field(form(), 'Amount (USD)').locator('input').inputValue()) === '12.5' && (await field(form(), 'Description').locator('input').inputValue()) === 'Fees of the fee invoice', 'the amount or the description is not filled')
    })
    await step('Transfers opens on the fee move, from the first bank to the safe; the form says what is wrong', async () => {
      await open('transfers')
      check((await optionsOf(field(form(), 'Kind').locator('select'))).join('|') === 'Move earned fees to Nextudio|Nextudio fee taken from site money|Move between Nextudio accounts|Move between any accounts', 'the kinds are not the four')
      check((await chosen(field(form(), 'From').locator('select'))) === 'Example bank' && (await chosen(field(form(), 'To').locator('select'))) === 'Example safe', 'From and To are not the bank and the safe')
      const save = form().locator('button[type="submit"]')
      await save.click()
      await says('[data-entry-message]', 'Enter an amount.')
      await field(form(), 'Amount (USD)').locator('input').fill('20')
      await save.click()
      await says('[data-entry-message]', 'Earned fees are moved from a project account.')
      await field(form(), 'Kind').locator('select').selectOption({ label: 'Nextudio fee taken from site money' })
      await save.click()
      await says('[data-entry-message]', 'A fee taken from site money must come from a project account.')
      await field(form(), 'Kind').locator('select').selectOption({ label: 'Move between Nextudio accounts' })
      await field(form(), 'From').locator('select').selectOption({ label: 'Villa account' })
      await save.click()
      await says('[data-entry-message]', 'Use this kind only between the safe, Whish, bank and card.')
      await field(form(), 'From').locator('select').selectOption({ label: 'Example safe' })
      await save.click()
      await says('[data-entry-message]', 'From and To must be different accounts.')
      await field(form(), 'Kind').locator('select').selectOption({ label: 'Move earned fees to Nextudio' })
      await field(form(), 'From').locator('select').selectOption({ label: 'Villa account' })
      await field(form(), 'To').locator('select').selectOption({ label: 'Villa account' })
      await save.click()
      await says('[data-entry-message]', 'Move them to a Nextudio account.')
    })
    await step('"Move to the safe" fills the form with the fees waiting, no more than them can be moved, and the move is saved', async () => {
      await open('transfers')
      const waiting = page.locator('.card', { hasText: 'Nextudio fees waiting in project accounts' }).locator('tbody tr', { hasText: 'Villa account' })
      check((await waiting.locator('td').nth(1).innerText()) === '$50', `the fees waiting are ${await waiting.locator('td').nth(1).innerText()}`)
      await waiting.locator('button:has-text("Move to the safe")').click()
      check((await chosen(field(form(), 'From').locator('select'))) === 'Villa account' && (await chosen(field(form(), 'To').locator('select'))) === 'Example safe' && (await field(form(), 'Amount (USD)').locator('input').inputValue()) === '50', 'the form was not filled')
      await field(form(), 'Amount (USD)').locator('input').fill('60')
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', 'Only $50 of fees is waiting in Villa account.')
      await field(form(), 'Amount (USD)').locator('input').fill('50')
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', 'Saved. Every report has been updated.')
      await row('Villa account → Example safe').waitFor()
      check((await page.locator('main').innerText()).includes('No fees waiting.'), 'fees are still waiting')
    })
    let receiptMove = ''
    await step('a transfer is saved, edited (the note, then the new amount), gets a transfer voucher that follows a later edit, and is deleted with it', async () => {
      await field(form(), 'Kind').locator('select').selectOption({ label: 'Move between Nextudio accounts' })
      await field(form(), 'Amount (USD)').locator('input').fill('75')
      await field(form(), 'Description').locator('input').fill('Cash for the office')
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', 'Saved. Every report has been updated.')
      const line = row('Cash for the office')
      await line.waitFor()
      check((await line.locator('button').allInnerTexts()).join('|') === 'Make receipt|Edit|Delete', `the transfer has ${(await line.locator('button').allInnerTexts()).join('|')}`)
      await line.locator('button:has-text("Edit")').click()
      await page.waitForSelector('[data-edit-note]')
      check((await page.locator('[data-edit-note]').innerText()).includes(`Editing the ${today} entry of $75.`), 'the note is not there')
      check((await chosen(field(form(), 'Kind').locator('select'))) === 'Move between Nextudio accounts' && (await field(form(), 'Description').locator('input').inputValue()) === 'Cash for the office', 'the form does not hold the transfer')
      await page.locator('[data-edit-note] button:has-text("Cancel")').click()
      check((await page.locator('[data-edit-note]').count()) === 0, 'Cancel left the note')
      await line.locator('button:has-text("Edit")').click()
      await field(form(), 'Amount (USD)').locator('input').fill('80')
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', 'Changes saved. Saved. Every report has been updated.')
      await row('Cash for the office').locator('td:has-text("$80")').waitFor()
      await row('Cash for the office').locator('button:has-text("Make receipt")').click()
      await page.waitForSelector('[data-receipt-note]')
      check((await page.locator('[data-receipt-note]').innerText()).includes(`Receipt for the transfer of $80 on ${today}.`), 'the note about the transfer is not there')
      check((await page.locator('[data-receipt-paper]').first().innerText()).includes('TRANSFER VOUCHER'), 'the paper is not a transfer voucher')
      if (!(await field(receiptForm(), 'Paid to (supplier)').locator('input').inputValue())) await field(receiptForm(), 'Paid to (supplier)').locator('input').fill('Example safe')
      receiptMove = await signAndSave()
      const listed = page.locator('.card', { hasText: 'Saved receipts' }).locator('tbody tr', { hasText: receiptMove })
      check((await listed.locator('td').nth(2).innerText()) === 'Transfer', 'the saved receipt is not listed as a transfer')
      await open('transfers')
      await row('Cash for the office').locator('button:has-text("Receipt ✓")').waitFor()
      await row('Cash for the office').locator('button:has-text("Edit")').click()
      await field(form(), 'Amount (USD)').locator('input').fill('85')
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', 'Changes saved. Saved. Every report has been updated.')
      await row('Cash for the office').locator('td:has-text("$85")').waitFor()
      check((await row('Cash for the office').locator('button:has-text("Receipt ✓")').count()) === 1 && (await liveVoucher(receiptMove)).cancelled_at === null && (await deadLinesOf(receiptMove)) === 0, 'the transfer voucher did not follow the edited transfer')
      await row('Cash for the office').locator('button:has-text("Delete")').click()
      await row('Cash for the office').waitFor({ state: 'detached' })
      check((await liveVoucher(receiptMove)).cancelled_at !== null, 'the voucher of the deleted transfer is still live')
    })
    await step('a transfer of the imported books shows "Locked" and can still get a receipt; a transfer of a locked month shows "Locked"', async () => {
      await showFrom(`${m2}-01`)
      const imported = row('Imported move')
      await imported.waitFor()
      check((await imported.locator('button').allInnerTexts()).join('|') === 'Make receipt' && (await imported.innerText()).includes('Locked'), `the imported transfer has ${(await imported.locator('button').allInnerTexts()).join('|')}`)
      const locked = row('Locked move')
      check((await locked.innerText()).includes('Locked') && (await locked.locator('button:has-text("Edit")').count()) === 0 && (await locked.locator('button:has-text("Delete")').count()) === 0, 'the transfer of the locked month can change')
    })

    // ================= Statements =================
    const dmy = (day) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`
    await moneyOut({ entry_date: today, money_account_id: acc.bank, category_id: cat.bankCharges, counterparty_name: 'Bank', amount: 9.25, description: 'Wire fee' })
    await moneyOut({ entry_date: today, money_account_id: acc.bank, category_id: cat.rent, counterparty_name: 'Example Landlord', amount: 33, description: 'Storage rent' })
    await step('a statement is read, its columns shown, and matched with the books: matched, locked and missing lines, and the lines the statement does not have', async () => {
      await open('statements', 'main input[type="file"]')
      check((await page.locator('main').innerText()).includes(`Lines on or before ${dayName(historyEnd)} are already reconciled and locked.`), 'the sentence about the locked lines is not there')
      await field(page.locator('main'), 'Account').locator('select').selectOption({ label: 'Example bank' })
      const csv = ['Date,Details,Money out,Money in', `${dmy(`${m2}-12`)},Old charge,7.00,`, `${dmy(today)},Wire fee,9.25,`, `${dmy(today)},Card machine,4.50,`].join('\n')
      await page.setInputFiles('main input[type="file"]', { name: 'example.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
      await says('[data-statement-message]', 'lines read. Check the columns, then press Match.')
      await page.locator('h3:has-text("Which column is which")').waitFor()
      await page.locator('button:has-text("Match with the books")').click()
      await page.waitForSelector('[data-statement-result]')
      const lines = page.locator('[data-statement-result] .card', { hasText: 'Statement lines' }).locator('tbody tr')
      const status = async (text) => (await lines.filter({ hasText: text }).locator('td').nth(3).innerText()).trim()
      check((await status('Wire fee')) === 'Matched', `"Wire fee" is ${await status('Wire fee')}`)
      check((await status('Old charge')) === `${m2.slice(0, 4)}, locked` && (await lines.filter({ hasText: 'Old charge' }).locator('button').count()) === 0, `"Old charge" is ${await status('Old charge')}`)
      check((await status('Card machine')) === 'Missing in books' && (await lines.filter({ hasText: 'Card machine' }).locator('button').innerText()) === 'Add to books', `"Card machine" is ${await status('Card machine')}`)
      const tiles = await page.locator('[data-statement-result] dl dt').allInnerTexts()
      check(tiles.join('|') === 'Matched|On the statement, not in the books|In the books, not on the statement|Example bank in the books today', `the tiles are ${tiles.join('|')}`)
      const extra = page.locator('[data-statement-result] .card', { hasText: 'In the books, not on the statement' }).locator('tbody tr')
      check((await extra.filter({ hasText: 'Storage rent' }).locator('button').allInnerTexts()).join('|') === 'Make receipt|Delete', 'the line the statement does not have has no Make receipt and Delete')
      check((await extra.filter({ hasText: 'Imported rent' }).innerText()).includes('Locked') && (await extra.filter({ hasText: 'Imported rent' }).locator('button').count()) === 0, 'the imported line the statement does not have is not locked')
    })
    await step('"Add to books" opens Money out with the statement line in it; once saved the line is matched', async () => {
      await page.locator('[data-statement-result] tbody tr', { hasText: 'Card machine' }).locator('button:has-text("Add to books")').click()
      await page.waitForSelector('[data-entry-form]')
      await page.waitForTimeout(700)
      check(page.url().includes('/books/money-out?'), `the address is ${page.url()}`)
      check((await field(form(), 'Date').locator('input').inputValue()) === today && (await chosen(field(form(), 'From account').locator('select'))) === 'Example bank' && (await field(form(), 'Amount (USD)').locator('input').inputValue()) === '4.5' && (await field(form(), 'Description').locator('input').inputValue()) === 'Card machine', 'the form does not hold the statement line')
      await field(form(), 'Category').locator('select').selectOption({ label: 'Bank charges' })
      await field(form(), 'Paid to').locator('select').selectOption({ label: 'Bank' })
      await form().locator('button[type="submit"]').click()
      await says('[data-entry-message]', 'Saved. Every report has been updated.')
      await open('statements', 'main input[type="file"]')
      await field(page.locator('main'), 'Account').locator('select').selectOption({ label: 'Example bank' })
      await page.waitForSelector('[data-statement-result]')
      const line = page.locator('[data-statement-result] .card', { hasText: 'Statement lines' }).locator('tbody tr', { hasText: 'Card machine' })
      await line.locator('text=Matched').waitFor()
    })
    await step('Delete on a line the statement does not have deletes it', async () => {
      const extra = page.locator('[data-statement-result] .card', { hasText: 'In the books, not on the statement' }).locator('tbody tr', { hasText: 'Storage rent' })
      await extra.locator('button:has-text("Delete")').click()
      await extra.waitFor({ state: 'detached' })
    })

    record('the browser reported no errors', errors.length === 0, errors.slice(0, 3).join(' | '))
    await browser.close()
    browser = null
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
    await h.checkEveryEntryBalances()
    await h.finish('every button and action of Money in, Money out, Transfers, Receipts and Statements works in a real browser, and the server keeps locked periods and imported transfers unchanged.')
  } finally {
    if (browser) await browser.close().catch(() => undefined)
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
