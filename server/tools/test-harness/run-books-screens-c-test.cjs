// Books (FEAT-08), the Customers, Suppliers, Employees and Projects screens: zero production connection (see
// books-harness.cjs). Every name and amount here is invented.
//
// Serves the real built client from the in-memory server and drives it with a real headless browser. It presses
// every button and uses every picker and field of the four screens, as the admin's books have them:
//   Suppliers: add (every field, the next free code, a name twice), Edit (rename while nothing is linked, the name
//     kept once there is a payment, Cancel), Delete, Sort by, Project, Search, the statement of account on paper,
//     "Save statement as PDF" (a real PDF file) and Hide, the look of a supplier that came with imported books.
//   Employees: add with every field, a listed name updates that employee, the three statuses, Delete, Sort by,
//     Project, "Pay salary" (Money out opens filled in), the statement and its PDF, the note under the list.
//   Monthly service providers: the service text, "Pay this month" (Money out opens filled in), the statement.
//   Customers: the sentence with the number of imported customers, add (every field, the next code, a name twice),
//     Search, the projects in the order of the customer's card (a project on two cards), "Also a supplier".
//   Projects: "New project / client" (every field, the project account's code given by itself, a name twice),
//     the type pills, the fee rates.
// It also asks the API what the screens cannot: someone with a line in the books is never deleted or renamed.
//
// Usage (from the repo root), after `npm run build` in client/:
//   node server/tools/test-harness/run-books-screens-c-test.cjs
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
    const h = await startBooksHarness('books-screens-c')
    const { db, record } = h
    const { chromium } = require(path.join(SERVER_DIR, 'node_modules', 'playwright-core'))
    const today = h.today
    const year = today.slice(0, 4)
    const thisMonthName = `${MONTH_NAMES[Number(today.slice(5, 7)) - 1]} ${year}`
    const one = async (sql, params) => (await db.query(sql, params)).rows[0]
    const must = (res, status, what) => {
      if (res.status !== status) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.json)}`)
      return res.json
    }

    // ---- an invented company: a chart, two projects (one with its own account), people and a few payments ----
    const A = await h.seedCompany('Example Studio A')
    const { acc, cat } = await h.seedChart(A.admin)
    const villa = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
    const tower = await h.seedProject(A.orgId, 'Example Client Two', 'Example Tower', 0)
    must(await A.admin.post('/api/books/accounts', { code: '1110', name: 'Example Villa account', kind: 'money', money_type: 'cash', project_id: villa.projectId }), 201, 'the project account')
    must(await A.admin.put(`/api/books/projects/${villa.projectId}/fee-settings`, { fee_percent: 10, fees_count_as: 'contracting', project_type: 'contracting' }), 200, 'the type of the villa')
    must(await A.admin.put(`/api/books/projects/${tower.projectId}/fee-settings`, { fee_percent: 0, fees_count_as: 'design', project_type: 'design' }), 200, 'the type of the tower')
    must(await A.admin.post('/api/books/money-in', { entry_date: today, money_account_id: acc.bank, category_id: cat.paidBack, amount: 20000, project_id: null, description: 'Example money to start with', counterparty_name: 'Example Payer' }), 201, 'money in')
    const steel = must(await A.admin.post('/api/books/people/suppliers', { name: 'Example Steel Co', trade: 'Contractor / site works', phone: null, email: null, notes: null }), 201, 'the first supplier')
    // the first supplier of a company has no number to follow: its code is given here, as an import would
    must(await A.admin.put(`/api/books/suppliers/${steel.id}/details`, { code: '6600001', email: null }), 200, 'the code of the first supplier')
    const cleaning = must(await A.admin.post('/api/books/people/suppliers', { name: 'Example Cleaning Co', trade: 'Cleaning, labour and maintenance', phone: null, email: null, notes: null }), 201, 'the second supplier')
    must(await A.admin.put(`/api/books/suppliers/${cleaning.id}/details`, { code: cleaning.code, email: null, is_monthly_provider: true, monthly_amount: 150, category_id: cat.rent, monthly_service: 'Example office cleaning' }), 200, 'the monthly provider')
    const payOut = (body) => A.admin.post('/api/books/money-out', { entry_date: today, money_account_id: acc.bank, project_id: null, ...body })
    must(await payOut({ category_id: cat.clientCosts, amount: 400, project_id: villa.projectId, description: 'Example steel bars', supplier_id: steel.id }), 201, 'a payment to the supplier')
    must(await payOut({ category_id: cat.clientCosts, amount: 250.5, project_id: villa.projectId, description: 'Example steel mesh', supplier_id: steel.id }), 201, 'a second payment to the supplier')
    const architect = await one("insert into employees (full_name, position, monthly_salary, organization_id) values ('Example Architect', 'Architect', 1200, $1) returning id", [A.orgId])
    // employees take the number after the highest one in use, so the first one is given an invented number here
    await db.query("insert into books_employee_details (employee_id, organization_id, code) values ($1, $2, '8800001')", [architect.id, A.orgId])
    must(await payOut({ category_id: cat.salaries, amount: 300, project_id: tower.projectId, description: 'Example site visit pay', employee_id: String(architect.id) }), 201, 'a payment to the employee')

    browser = await chromium.launch({ executablePath, headless: true })
    const errors = []
    // the browser keeps the harness's clock (UTC): just after local midnight the two would not be on the same day
    const context = await browser.newContext({ timezoneId: 'UTC', viewport: { width: 1440, height: 900 }, acceptDownloads: true })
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
    // before the login the app asks "who am I?" and is told 401: expected, and not an error of a Books screen
    for (let i = errors.length - 1; i >= 0; i--) if (errors[i].includes('401 (Unauthorized)')) errors.splice(i, 1)

    // a form field by the exact words of its label (the label's own first text), inside a page or a part of it
    const field = (scope, label) => scope.locator(`xpath=.//label[normalize-space(text()[1])="${label}"]`).first()
    const clean = (text) => text.replace(/\s+/g, ' ').trim()
    const optionsOf = async (select) => (await select.locator('option').allInnerTexts()).map(clean)
    const card = (words) => page.locator('main .card', { hasText: words })
    // the rows of a list (not the rows opened under one of them), as text
    const rowsOf = async (scope) => (await scope.locator('table.data-table > tbody > tr').allInnerTexts()).map(clean)
    const row = (scope, words) => scope.locator('table.data-table > tbody > tr', { hasText: words }).first()
    const status = (scope, words) => scope.locator(`[role="status"]:has-text("${words}")`).first().waitFor({ timeout: 15000 })
    const expect = (ok, message) => {
      if (!ok) throw new Error(message)
    }
    const step = async (name, run) => {
      try {
        await run()
        record(name, true)
      } catch (err) {
        record(name, false, String(err.message).split('\n')[0])
      }
    }
    // presses "Save statement as PDF" and reads the file the browser was given
    const savePdf = async (scope) => {
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), scope.locator('button:has-text("Save statement as PDF")').click()])
      const bytes = fs.readFileSync(await download.path())
      await status(scope, 'PDF saved.')
      return { name: download.suggestedFilename(), bytes }
    }

    // ================= Suppliers =================
    const supplierList = () => card('Sort by')
    await step('Suppliers: the form has the five fields of the books, and a name is asked for', async () => {
      await page.goto(`${h.baseUrl}/books/suppliers`)
      await page.waitForSelector('main h1:has-text("Suppliers")')
      await page.waitForSelector(`main p:has-text("Everyone Nextudio pays. The ${year} totals are locked; new payments are added from Money out and Receipts.")`)
      const add = card('Add a supplier')
      for (const label of ['Name', 'Type of service', 'WhatsApp / phone', 'Email (optional)', 'Notes']) await field(add, label).waitFor()
      const services = await optionsOf(field(add, 'Type of service').locator('select'))
      expect(services.length === 15 && services[0] === 'Office rent' && services[14] === 'Other', `the services are: ${services.join(' / ')}`)
      await add.locator('button:has-text("Save supplier")').click()
      await status(add, 'Enter a name.')
    })

    await step('Suppliers: a new supplier is saved with every field and takes the next free supplier code', async () => {
      const add = card('Add a supplier')
      await field(add, 'Name').locator('input').fill('Example Paper Shop')
      await field(add, 'Type of service').locator('select').selectOption({ label: 'Printing and office supplies' })
      await field(add, 'WhatsApp / phone').locator('input').fill('03 000 111')
      await field(add, 'Email (optional)').locator('input').fill('paper@example.test')
      await field(add, 'Notes').locator('input').fill('Example bank details')
      await add.locator('button:has-text("Save supplier")').click()
      await status(add, 'Saved.')
      expect((await field(add, 'Name').locator('input').inputValue()) === '', 'the form was not emptied')
      const text = clean(await row(supplierList(), 'Example Paper Shop').innerText())
      // the cleaning company took 6600002 when it was added through the API
      expect(text.startsWith('6600003 Example Paper Shop Printing and office supplies 03 000 111 paper@example.test'), `the row reads: ${text}`)
      const saved = await one("select s.trade, s.phone, s.notes, d.code, d.email, d.origin from suppliers s join books_supplier_details d on d.supplier_id = s.id where s.name = 'Example Paper Shop'")
      expect(saved.code === '6600003' && saved.email === 'paper@example.test' && saved.notes === 'Example bank details' && saved.origin === 'books', `saved as ${JSON.stringify(saved)}`)
    })

    await step('Suppliers: the same name again is refused', async () => {
      const add = card('Add a supplier')
      await field(add, 'Name').locator('input').fill('  example paper shop ')
      await add.locator('button:has-text("Save supplier")').click()
      await status(add, 'That supplier is already in the list.')
      await field(add, 'Name').locator('input').fill('')
      const count = await one("select count(*)::int as n from suppliers where lower(name) = 'example paper shop'")
      expect(count.n === 1, `${count.n} suppliers of that name`)
    })

    await step('Suppliers: the buttons of a row are Edit and Statement, and Delete only for a supplier with no payment', async () => {
      const buttons = async (name) => (await row(supplierList(), name).locator('button').allInnerTexts()).map(clean).join(' | ')
      expect((await buttons('Example Paper Shop')) === 'Edit | Statement | Delete', `the new supplier has: ${await buttons('Example Paper Shop')}`)
      expect((await buttons('Example Steel Co')) === 'Edit | Statement', `the paid supplier has: ${await buttons('Example Steel Co')}`)
    })

    await step('Suppliers: Edit changes the name while nothing is linked to it, the service, the phone, the email and the notes', async () => {
      await row(supplierList(), 'Example Paper Shop').locator('button:has-text("Edit")').click()
      const edit = page.locator('main form[data-supplier-edit]')
      for (const label of ['Name', 'Type of service', 'WhatsApp / phone', 'Email', 'Notes']) await field(edit, label).waitFor()
      expect((await edit.locator('label').count()) === 5, 'the edit has other fields than the five of the books')
      const name = field(edit, 'Name').locator('input')
      expect((await name.getAttribute('readonly')) === null, 'the name of an unpaid supplier cannot be typed')
      // another supplier's name is refused
      await name.fill('Example Steel Co')
      await edit.locator('button:has-text("Save changes")').click()
      await status(edit, 'Another supplier already has that name.')
      await name.fill('Example Paper House')
      await field(edit, 'Type of service').locator('select').selectOption({ label: 'Other' })
      await field(edit, 'WhatsApp / phone').locator('input').fill('03 000 222')
      await field(edit, 'Email').locator('input').fill('house@example.test')
      await field(edit, 'Notes').locator('input').fill('Example new note')
      await edit.locator('button:has-text("Save changes")').click()
      await edit.waitFor({ state: 'detached' })
      const text = clean(await row(supplierList(), 'Example Paper House').innerText())
      expect(text.startsWith('6600003 Example Paper House Other 03 000 222 house@example.test'), `the row reads: ${text}`)
      const saved = await one("select s.notes, d.edited_at from suppliers s join books_supplier_details d on d.supplier_id = s.id where s.name = 'Example Paper House'")
      expect(saved.notes === 'Example new note' && saved.edited_at !== null, `saved as ${JSON.stringify(saved)}`)
    })

    await step('Suppliers: Cancel closes the edit without saving, and a paid supplier keeps its name and code', async () => {
      await row(supplierList(), 'Example Steel Co').locator('button:has-text("Edit")').click()
      const edit = page.locator('main form[data-supplier-edit]')
      expect((await field(edit, 'Name').locator('input').getAttribute('readonly')) !== null, 'the name of a paid supplier can be typed')
      await status(edit, "The name stays as it is because payments in the books are linked to it. Code 6600001 doesn't change.")
      await field(edit, 'Notes').locator('input').fill('Example note that is not saved')
      await edit.locator('button:has-text("Cancel")').click()
      await edit.waitFor({ state: 'detached' })
      expect((await one("select notes from suppliers where name = 'Example Steel Co'")).notes === null, 'Cancel saved the note')
      // saving the edit of a paid supplier changes its details but never its name
      await row(supplierList(), 'Example Steel Co').locator('button:has-text("Edit")').click()
      await field(edit, 'WhatsApp / phone').locator('input').fill('03 000 333')
      await edit.locator('button:has-text("Save changes")').click()
      await edit.waitFor({ state: 'detached' })
      const saved = await one("select s.name, s.phone, d.code from suppliers s join books_supplier_details d on d.supplier_id = s.id where s.id = $1", [steel.id])
      expect(saved.name === 'Example Steel Co' && saved.phone === '03 000 333' && saved.code === '6600001', `saved as ${JSON.stringify(saved)}`)
    })

    await step('Suppliers: "Sort by" has the three orders of the books and sorts the list', async () => {
      const bar = supplierList()
      const sort = field(bar, 'Sort by').locator('select')
      expect((await optionsOf(sort)).join(' | ') === 'Name (A to Z) | Code (account number) | Amount paid (highest first)', `the orders are: ${(await optionsOf(sort)).join(' | ')}`)
      expect((await sort.evaluate((el) => el.options[el.selectedIndex].text)) === 'Amount paid (highest first)', 'the list does not open by amount')
      const names = async () => (await rowsOf(bar)).slice(0, -1).map((text) => text.match(/Example \w+ \w+/)[0])
      expect((await names()).join(',') === 'Example Steel Co,Example Cleaning Co,Example Paper House', `by amount: ${await names()}`)
      await sort.selectOption({ label: 'Name (A to Z)' })
      expect((await names()).join(',') === 'Example Cleaning Co,Example Paper House,Example Steel Co', `by name: ${await names()}`)
      await sort.selectOption({ label: 'Code (account number)' })
      expect((await names()).join(',') === 'Example Steel Co,Example Cleaning Co,Example Paper House', `by code: ${await names()}`)
      await sort.selectOption({ label: 'Amount paid (highest first)' })
    })

    await step('Suppliers: "Project" lists only the projects with someone on a line, and keeps the suppliers paid for the one chosen', async () => {
      const bar = supplierList()
      const project = field(bar, 'Project').locator('select')
      expect((await optionsOf(project)).join(' | ') === 'All projects | Example Tower | Example Villa', `the projects are: ${(await optionsOf(project)).join(' | ')}`)
      await project.selectOption({ label: 'Example Villa' })
      const rows = await rowsOf(bar)
      expect(rows.length === 2 && rows[0].startsWith('6600001 Example Steel Co Example Villa Contractor / site works') && rows[0].includes('$650.50') && rows[1] === 'Total (1 suppliers) $650.50', `the rows are: ${rows.join(' // ')}`)
      await project.selectOption({ label: 'Example Tower' })
      expect((await rowsOf(bar)).join('') === 'Total (0 suppliers) $0', `nobody was paid for the tower, but: ${(await rowsOf(bar)).join(' // ')}`)
      await project.selectOption({ label: 'All projects' })
      expect((await rowsOf(bar)).length === 4, 'all projects does not list every supplier')
    })

    await step('Suppliers: Search reads the name and the service', async () => {
      const bar = supplierList()
      const search = field(bar, 'Search').locator('input')
      expect((await search.getAttribute('placeholder')) === 'Name or service', 'the search box does not say what it reads')
      await search.fill('paper')
      expect((await rowsOf(bar)).length === 2 && (await rowsOf(bar))[1].startsWith('Total (1 suppliers)'), `"paper" finds: ${(await rowsOf(bar)).join(' // ')}`)
      await search.fill('SITE WORKS')
      expect((await rowsOf(bar))[0].includes('Example Steel Co'), `the service finds: ${(await rowsOf(bar)).join(' // ')}`)
      await search.fill('')
      const heads = (await bar.locator('table.data-table > thead th').allInnerTexts()).map(clean).join(' | ')
      expect(heads === `Code | Supplier | Service | Phone / email | Paid in ${year} | `, `the columns are: ${heads}`)
    })

    await step('Suppliers: Statement opens the statement of account on paper, with every payment and the running total', async () => {
      await row(supplierList(), 'Example Steel Co').locator('button:has-text("Statement")').click()
      const paper = page.locator('main [data-statement="supplier"]')
      await paper.waitFor()
      const text = clean(await paper.innerText())
      for (const words of ['STATEMENT OF ACCOUNT', 'Supplier · Example Steel Co', 'Example Studio A', 'STATEMENT FOR', 'Supplier · account 6600001', 'Period:', 'Statement Date:', 'Payments: 2', 'Total Paid (USD): $650.50', 'Date Description Project Paid from Amount Total paid', `${today} Example steel bars (Costs paid for a client) Example Villa Example bank $400.00 $400.00`, `${today} Example steel mesh (Costs paid for a client) Example Villa Example bank $250.50 $650.50`, 'Total paid $650.50', 'Thank you for your cooperation']) {
        expect(text.includes(words), `the paper does not say "${words}": ${text}`)
      }
      const day = new Date(`${today}T00:00:00Z`)
      const long = day.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
      const short = day.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
      expect(text.includes(`Period: ${short} to ${short}`) && text.includes(`Statement Date: ${long}`), `the dates of the paper are wrong: ${text}`)
    })

    await step('Suppliers: "Save statement as PDF" saves a real PDF of the paper, and Hide closes it', async () => {
      const opened = supplierList().locator('table.data-table > tbody > tr', { has: page.locator('[data-statement="supplier"]') })
      const pdf = await savePdf(opened)
      expect(pdf.name === 'Statement Example Steel Co.pdf', `the file is called ${pdf.name}`)
      expect(pdf.bytes.subarray(0, 5).toString() === '%PDF-' && pdf.bytes.length > 3000, `the file is not a PDF (${pdf.bytes.length} bytes)`)
      await opened.locator('button:has-text("Hide")').click()
      await page.locator('main [data-statement="supplier"]').waitFor({ state: 'detached' })
    })

    await step('Suppliers: a supplier with no payment says so on its statement', async () => {
      await row(supplierList(), 'Example Paper House').locator('button:has-text("Statement")').click()
      const paper = page.locator('main [data-statement="supplier"]')
      await paper.waitFor()
      const text = clean(await paper.innerText())
      expect(text.includes('No payments yet.') && text.includes('Period: -') && text.includes('Payments: 0') && text.includes('Total Paid (USD): $0.00'), `the empty paper reads: ${text}`)
      // pressing Statement again closes it, as Hide does
      await row(supplierList(), 'Example Paper House').locator('button:has-text("Statement")').click()
      await paper.waitFor({ state: 'detached' })
    })

    await step('Suppliers: Delete removes a supplier with no payment', async () => {
      await row(supplierList(), 'Example Paper House').locator('button:has-text("Delete")').click()
      await row(supplierList(), 'Example Paper House').waitFor({ state: 'detached' })
      const left = await one("select count(*)::int as n from suppliers where name = 'Example Paper House'")
      expect(left.n === 0, 'the supplier is still in the database')
      expect((await rowsOf(supplierList())).at(-1).startsWith('Total (2 suppliers)'), `the total row reads: ${(await rowsOf(supplierList())).at(-1)}`)
    })

    await step('Suppliers: a supplier that came with imported books is shown as locked until it is edited, and is never deleted', async () => {
      await db.query("update books_supplier_details set origin = 'import', edited_at = null where supplier_id = $1", [cleaning.id])
      await page.reload()
      const line = row(supplierList(), 'Example Cleaning Co')
      await line.waitFor()
      expect(/lockedRow/.test((await line.getAttribute('class')) ?? ''), 'the imported supplier is not shown as locked')
      expect((await line.locator('button:has-text("Delete")').count()) === 0, 'an imported supplier can be deleted')
      expect(!/lockedRow/.test((await row(supplierList(), 'Example Steel Co').getAttribute('class')) ?? ''), 'a supplier added here is shown as locked')
      await line.locator('button:has-text("Edit")').click()
      const edit = page.locator('main form[data-supplier-edit]')
      expect((await field(edit, 'Name').locator('input').getAttribute('readonly')) !== null, 'the name of an imported supplier can be typed')
      await field(edit, 'Notes').locator('input').fill('Example note')
      await edit.locator('button:has-text("Save changes")').click()
      await edit.waitFor({ state: 'detached' })
      await page.waitForFunction(() => ![...document.querySelectorAll('main table.data-table > tbody > tr')].some((tr) => tr.textContent.includes('Example Cleaning Co') && /lockedRow/.test(tr.className)))
      // the edit left what makes it a monthly service provider alone
      const kept = await one('select is_monthly_provider, monthly_amount, monthly_service from books_supplier_details where supplier_id = $1', [cleaning.id])
      expect(kept.is_monthly_provider === true && Number(kept.monthly_amount) === 150 && kept.monthly_service === 'Example office cleaning', `the edit changed the monthly provider: ${JSON.stringify(kept)}`)
    })

    await step('the server never deletes or renames someone who has a line in the books, or who came with imported books', async () => {
      expect((await A.admin.del(`/api/books/people/suppliers/${steel.id}`)).status === 409, 'a paid supplier was deleted')
      expect((await A.admin.del(`/api/books/people/suppliers/${cleaning.id}`)).status === 409, 'an imported supplier was deleted')
      const renamed = must(await A.admin.put(`/api/books/people/suppliers/${steel.id}`, { name: 'Example Other Name', trade: 'Contractor / site works', phone: '03 000 333', email: null, notes: null }), 200, 'the edit of a paid supplier')
      expect(renamed.name === 'Example Steel Co', 'a paid supplier was renamed')
      expect((await A.admin.del(`/api/books/people/employees/${architect.id}`)).status === 409, 'a paid employee was deleted')
      expect((await A.admin.get('/api/books/people/statement?kind=supplier&id=999999')).status === 404, 'a statement of nobody was made')
      const other = await h.seedCompany('Example Studio B')
      expect((await other.admin.get(`/api/books/people/statement?kind=supplier&id=${steel.id}`)).status === 404, 'another company read the statement')
      expect((await other.admin.del(`/api/books/people/suppliers/${steel.id}`)).status === 404, 'another company deleted the supplier')
    })

    // ================= Employees =================
    const employeeList = () => card('Sort by')
    const employeeRows = async () => (await rowsOf(employeeList())).map((text) => text.replace(/ Pay salary Statement( Delete)?$/, ''))
    await step('Employees: the form has the seven fields of the books and the three statuses, and a name is asked for', async () => {
      await page.goto(`${h.baseUrl}/books/employees`)
      await page.waitForSelector('main h1:has-text("Employees")')
      const add = card('Add or update an employee')
      for (const label of ['Name', 'Role', 'Monthly salary (USD)', 'Start date', 'WhatsApp / phone', 'NSSF number', 'Status']) await field(add, label).waitFor()
      expect((await optionsOf(field(add, 'Status').locator('select'))).join(' | ') === 'Active | On leave | Left', 'the statuses are not Active, On leave and Left')
      expect((await field(add, 'Start date').locator('input').getAttribute('type')) === 'date', 'the start date is not a date box')
      await add.locator('button:has-text("Save employee")').click()
      await status(add, 'Enter a name.')
      await add.locator('p:has-text("Saving a name that is already listed updates that employee\'s details.")').waitFor()
    })

    await step('Employees: an employee whose role and status were never set shows them empty', async () => {
      const rows = await employeeRows()
      expect(rows[0] === `Example Architect Architect $1,200 $300 ${today}`, `the row reads: ${rows[0]}`)
      await db.query("update employees set position = '' where id = $1", [architect.id])
      await page.reload()
      await row(employeeList(), 'Example Architect').waitFor()
      expect((await employeeRows())[0] === `Example Architect $1,200 $300 ${today}`, `without a role the row reads: ${(await employeeRows())[0]}`)
    })

    await step('Employees: a new employee is saved with every field and takes the first staff code', async () => {
      const add = card('Add or update an employee')
      await field(add, 'Name').locator('input').fill('Example Designer')
      await field(add, 'Role').locator('input').fill('Designer')
      await field(add, 'Monthly salary (USD)').locator('input').fill('900')
      await field(add, 'Start date').locator('input').fill(`${year}-02-01`)
      await field(add, 'WhatsApp / phone').locator('input').fill('03 000 444')
      await field(add, 'NSSF number').locator('input').fill('EX-NSSF-1')
      await field(add, 'Status').locator('select').selectOption({ label: 'On leave' })
      await add.locator('button:has-text("Save employee")').click()
      await status(add, 'Saved.')
      expect(clean(await row(employeeList(), 'Example Designer').innerText()) === 'Example Designer Designer On leave $900 Pay salary Statement Delete', `the row reads: ${clean(await row(employeeList(), 'Example Designer').innerText())}`)
      const saved = await one("select e.position, e.monthly_salary, e.is_active, e.kind, d.code, d.status, to_char(d.start_date, 'YYYY-MM-DD') as start, d.phone, d.nssf_number, d.origin from employees e join books_employee_details d on d.employee_id = e.id where e.full_name = 'Example Designer'")
      expect(saved.code === '8800002' && saved.status === 'On leave' && saved.start === `${year}-02-01` && saved.phone === '03 000 444' && saved.nssf_number === 'EX-NSSF-1' && saved.origin === 'books' && saved.is_active === true && Number(saved.monthly_salary) === 900, `saved as ${JSON.stringify(saved)}`)
    })

    await step('Employees: saving a name that is already listed updates that employee, with everything as typed', async () => {
      const add = card('Add or update an employee')
      await field(add, 'Name').locator('input').fill('  example architect ')
      await field(add, 'Monthly salary (USD)').locator('input').fill('1300')
      await field(add, 'Status').locator('select').selectOption({ label: 'Active' })
      await add.locator('button:has-text("Save employee")').click()
      await status(add, 'Saved.')
      await page.waitForFunction(() => [...document.querySelectorAll('main table.data-table > tbody > tr')].some((tr) => tr.textContent.includes('Example Architect') && tr.textContent.includes('$1,300')))
      expect((await employeeRows())[0] === `Example Architect Active $1,300 $300 ${today}`, `the row reads: ${(await employeeRows())[0]}`)
      const count = await one("select count(*)::int as n from employees where lower(trim(full_name)) = 'example architect'")
      expect(count.n === 1, 'the employee was added a second time')
      const saved = await one('select d.code, d.origin from books_employee_details d where d.employee_id = $1', [architect.id])
      expect(saved.code === '8800001' && saved.origin === null, `the card of the updated employee: ${JSON.stringify(saved)}`)
      // an employee who was not added here, or who was paid, has no Delete
      expect((await row(employeeList(), 'Example Architect').locator('button:has-text("Delete")').count()) === 0, 'a paid employee can be deleted')
    })

    await step('Employees: an employee who left stays listed as Left', async () => {
      const add = card('Add or update an employee')
      await field(add, 'Name').locator('input').fill('Example Designer')
      await field(add, 'Role').locator('input').fill('Designer')
      await field(add, 'Monthly salary (USD)').locator('input').fill('900')
      await field(add, 'Status').locator('select').selectOption({ label: 'Left' })
      await add.locator('button:has-text("Save employee")').click()
      await status(add, 'Saved.')
      await row(employeeList(), 'Example Designer').locator('td:has-text("Left")').waitFor()
      const saved = await one("select e.is_active, d.start_date, d.phone from employees e join books_employee_details d on d.employee_id = e.id where e.full_name = 'Example Designer'")
      expect(saved.is_active === false && saved.start_date === null && saved.phone === null, `saved as ${JSON.stringify(saved)}`)
    })

    await step('Employees: "Sort by" and "Project" work as on Suppliers, and the total follows the books', async () => {
      const bar = employeeList()
      const sort = field(bar, 'Sort by').locator('select')
      expect((await optionsOf(sort)).join(' | ') === 'Name (A to Z) | Code (account number) | Amount paid (highest first)', `the orders are: ${(await optionsOf(sort)).join(' | ')}`)
      expect((await sort.evaluate((el) => el.options[el.selectedIndex].text)) === 'Name (A to Z)', 'the list does not open by name')
      const names = async () => (await employeeRows()).slice(0, -1).map((text) => text.match(/Example \w+/)[0])
      expect((await names()).join(',') === 'Example Architect,Example Designer', `by name: ${await names()}`)
      await sort.selectOption({ label: 'Code (account number)' })
      expect((await names()).join(',') === 'Example Architect,Example Designer', `by code: ${await names()}`)
      await sort.selectOption({ label: 'Amount paid (highest first)' })
      expect((await names()).join(',') === 'Example Architect,Example Designer', `by amount: ${await names()}`)
      await sort.selectOption({ label: 'Name (A to Z)' })
      expect((await employeeRows()).at(-1) === 'Total $2,200 $300', `the total row reads: ${(await employeeRows()).at(-1)}`)
      const project = field(bar, 'Project').locator('select')
      expect((await optionsOf(project)).join(' | ') === 'All projects | Example Tower | Example Villa', `the projects are: ${(await optionsOf(project)).join(' | ')}`)
      await project.selectOption({ label: 'Example Tower' })
      expect((await employeeRows()).join(' // ') === `Example Architect Active $1,300 $300 ${today} // Total $1,300 $300`, `for the tower: ${(await employeeRows()).join(' // ')}`)
      await project.selectOption({ label: 'Example Villa' })
      expect((await employeeRows()).join(' // ') === 'Total $0 $0', `for the villa: ${(await employeeRows()).join(' // ')}`)
      await project.selectOption({ label: 'All projects' })
      const heads = (await bar.locator('table.data-table > thead th').allInnerTexts()).map(clean).join(' | ')
      expect(heads === `Name | Role | Status | Monthly salary | Paid in ${year} | Last paid | `, `the columns are: ${heads}`)
    })

    await step('Employees: Delete removes an employee added here who was never paid', async () => {
      await row(employeeList(), 'Example Designer').locator('button:has-text("Delete")').click()
      await row(employeeList(), 'Example Designer').waitFor({ state: 'detached' })
      const left = await one("select (select count(*)::int from employees where full_name = 'Example Designer') as people, (select count(*)::int from books_employee_details d join employees e on e.id = d.employee_id where e.full_name = 'Example Designer') as cards")
      expect(left.people === 0 && left.cards === 0, `still in the database: ${JSON.stringify(left)}`)
    })

    // What Money out shows once it opened filled in: who, the type, the amount and the description
    const moneyOutForm = async () => {
      await page.waitForSelector('main h1:has-text("Money out")')
      await page.waitForSelector('main button:has-text("Save money out")')
      // the people to pay are loaded after the form opens
      await page.waitForFunction(() => [...document.querySelectorAll('main form select')].some((select) => /^(employee|supplier):/.test(select.value) && select.selectedIndex >= 0 && select.options[select.selectedIndex].text.trim() !== ''))
      // the day is today's unless the form already has one
      const day = page.locator('main form input[type="date"]').first()
      if ((await day.inputValue()) === '') await day.fill(today)
      return page.evaluate(() => {
        const form = document.querySelector('main form')
        const picked = (select) => select.options[select.selectedIndex]?.text.trim() ?? ''
        return {
          selects: [...form.querySelectorAll('select')].map(picked),
          inputs: [...form.querySelectorAll('input')].map((input) => input.value),
        }
      })
    }

    // the line a form has just saved, once it is in the database
    const savedLine = async (sql, params) => {
      for (let tries = 0; tries < 60; tries++) {
        const found = await one(sql, params)
        if (found) return found
        await page.waitForTimeout(250)
      }
      return null
    }

    await step('Employees: "Pay salary" opens Money out filled in with the employee, the salary type, the salary and the month', async () => {
      await row(employeeList(), 'Example Architect').locator('button:has-text("Pay salary")').click()
      const form = await moneyOutForm()
      expect(new URL(page.url()).pathname === '/books/money-out', `the address is ${page.url()}`)
      expect(form.selects.some((text) => text.startsWith('Example Architect')), `the employee is not picked: ${form.selects.join(' | ')}`)
      expect(form.selects.includes('Staff salaries'), `the type is not the salaries: ${form.selects.join(' | ')}`)
      expect(form.inputs.includes('1300'), `the amount is not the salary: ${form.inputs.join(' | ')}`)
      expect(form.inputs.includes(`Salary ${thisMonthName}`), `the description is not "Salary ${thisMonthName}": ${form.inputs.join(' | ')}`)
      await page.click('main button:has-text("Save money out")')
      const saved = await savedLine("select e.amount, e.employee_id, c.name as category from books_entries e join books_categories c on c.id = e.category_id where e.description = $1", [`Salary ${thisMonthName}`])
      expect(saved && Number(saved.amount) === 1300 && String(saved.employee_id) === String(architect.id) && saved.category === 'Staff salaries', `saved as ${JSON.stringify(saved)}`)
      await page.goto(`${h.baseUrl}/books/employees`)
      await row(employeeList(), 'Example Architect').locator('td:has-text("$1,600")').waitFor()
    })

    await step('Employees: Statement opens the employee\'s statement of account, and "Save statement as PDF" saves it', async () => {
      await row(employeeList(), 'Example Architect').locator('button:has-text("Statement")').click()
      const paper = page.locator('main [data-statement="employee"]')
      await paper.waitFor()
      const text = clean(await paper.innerText())
      for (const words of ['STATEMENT OF ACCOUNT', 'Employee · Example Architect', 'Employee · account 8800001', 'Payments: 2', 'Total Paid (USD): $1,600.00', `${today} Example site visit pay (Staff salaries) Example Tower Example bank $300.00 $300.00`, `Salary ${thisMonthName} (Staff salaries)`, '$1,300.00 $1,600.00', 'Total paid $1,600.00']) {
        expect(text.includes(words), `the paper does not say "${words}": ${text}`)
      }
      const opened = employeeList().locator('table.data-table > tbody > tr', { has: page.locator('[data-statement="employee"]') })
      const pdf = await savePdf(opened)
      expect(pdf.name === 'Employee statement Example Architect.pdf' && pdf.bytes.subarray(0, 5).toString() === '%PDF-', `the file is ${pdf.name}, ${pdf.bytes.length} bytes`)
      await opened.locator('button:has-text("Hide")').click()
      await paper.waitFor({ state: 'detached' })
    })

    await step('Employees: the note under the list names the salary category and what the imported books paid under it', async () => {
      expect((await page.locator('main p:has-text("in the Expenses sheet")').count()) === 0, 'the note is shown although nothing was imported')
      // a line as an import writes it: the same entry, marked with the batch it came in
      const batch = await one("insert into books_import_batches (organization_id, label, checked_totals) values ($1, 'Example import', '{}'::jsonb) returning id", [A.orgId])
      await db.query(
        `with e as (insert into books_entries (organization_id, entry_date, kind, amount, description, category_id, employee_id, import_batch_id, import_source) values ($1, $2, 'money_out', 700, 'Example imported salary', $3, $4, $5, 'Example sheet: row 1') returning id)
         insert into books_entry_lines (organization_id, entry_id, account_id, debit, credit) select $1, e.id, x.account_id, x.debit, x.credit from e, (values ($6::bigint, 700, 0), ($7::bigint, 0, 700)) as x(account_id, debit, credit)`,
        [A.orgId, today, cat.salaries, architect.id, batch.id, acc.salaries, acc.bank]
      )
      await page.reload()
      await page.locator(`main p:has-text('${year} totals match "Staff salaries" in the Expenses sheet ($700).')`).waitFor()
      // the total is what the imported books paid to everyone, and what was paid since to the employees shown
      expect((await employeeRows()).at(-1) === 'Total $1,300 $2,300', `the total row reads: ${(await employeeRows()).at(-1)}`)
      await field(employeeList(), 'Project').locator('select').selectOption({ label: 'Example Villa' })
      expect((await employeeRows()).join(' // ') === 'Total $0 $700', `for the villa: ${(await employeeRows()).join(' // ')}`)
      await field(employeeList(), 'Project').locator('select').selectOption({ label: 'All projects' })
    })

    // ================= Monthly service providers =================
    const providers = () => card('Monthly service providers')
    await step('Monthly service providers: the list shows the service, the category and the monthly amount', async () => {
      const heads = (await providers().locator('table.data-table > thead th').allInnerTexts()).map(clean).join(' | ')
      expect(heads === `Name | Service | Category | Monthly | Paid in ${year} | Last paid | `, `the columns are: ${heads}`)
      const rows = await rowsOf(providers())
      expect(rows.join(' // ') === 'Example Cleaning Co Example office cleaning Rent $150 $0 Pay this month Statement // Total $150 $0', `the rows are: ${rows.join(' // ')}`)
      await providers().locator('p:has-text("Paid every month like staff, but they are not employees")').waitFor()
    })

    await step('Monthly service providers: "Pay this month" opens Money out filled in with the provider, its category, its amount and the month', async () => {
      await row(providers(), 'Example Cleaning Co').locator('button:has-text("Pay this month")').click()
      const form = await moneyOutForm()
      expect(form.selects.some((text) => text.startsWith('Example Cleaning Co')), `the provider is not picked: ${form.selects.join(' | ')}`)
      expect(form.selects.includes('Rent'), `the type is not the provider's category: ${form.selects.join(' | ')}`)
      expect(form.inputs.includes('150') && form.inputs.includes(`Example Cleaning Co ${thisMonthName}`), `the amount or the description is wrong: ${form.inputs.join(' | ')}`)
      await page.click('main button:has-text("Save money out")')
      const saved = await savedLine('select e.amount, e.supplier_id, c.name as category from books_entries e join books_categories c on c.id = e.category_id where e.description = $1', [`Example Cleaning Co ${thisMonthName}`])
      expect(saved && Number(saved.amount) === 150 && String(saved.supplier_id) === String(cleaning.id) && saved.category === 'Rent', `saved as ${JSON.stringify(saved)}`)
      await page.goto(`${h.baseUrl}/books/employees`)
      await page.waitForFunction((day) => [...document.querySelectorAll('main .card')].some((box) => box.textContent.includes('Monthly service providers') && box.textContent.includes(day)), today)
      const rows = await rowsOf(providers())
      expect(rows.join(' // ') === `Example Cleaning Co Example office cleaning Rent $150 $150 ${today} Pay this month Statement // Total $150 $150`, `the rows are: ${rows.join(' // ')}`)
    })

    await step('Monthly service providers: Statement opens the statement as a monthly service provider, without an account number', async () => {
      await row(providers(), 'Example Cleaning Co').locator('button:has-text("Statement")').click()
      const paper = page.locator('main [data-statement="supplier"]')
      await paper.waitFor()
      const text = clean(await paper.innerText())
      expect(text.includes('Monthly service provider · Example Cleaning Co') && text.includes('STATEMENT FOR Example Cleaning Co Monthly service provider Period:') && !text.includes('account 4011'), `the paper reads: ${text}`)
      // "Paid from" is the account the money left, as the books hold it
      const from = await one("select a.name from books_entries e join books_entry_lines l on l.entry_id = e.id and l.credit > 0 join books_accounts a on a.id = l.account_id where e.description = $1", [`Example Cleaning Co ${thisMonthName}`])
      expect(from && text.includes(`Example Cleaning Co ${thisMonthName} (Rent) ${from.name} $150.00 $150.00`), `the payment is not on the paper: ${text}`)
      const opened = providers().locator('table.data-table > tbody > tr', { has: page.locator('[data-statement="supplier"]') })
      const pdf = await savePdf(opened)
      expect(pdf.name === 'Statement Example Cleaning Co.pdf' && pdf.bytes.subarray(0, 5).toString() === '%PDF-', `the file is ${pdf.name}`)
      await opened.locator('button:has-text("Hide")').click()
      await paper.waitFor({ state: 'detached' })
    })

    // ================= Customers =================
    const customerList = () => card('Search')
    await step('Customers: the sentence names how many customers the imported books brought, from the data', async () => {
      await page.goto(`${h.baseUrl}/books/customers`)
      await page.waitForSelector('main p:has-text("Everyone Nextudio bills: your Wave customers plus clients added here. Customer accounts are numbered 411xxxxx.")')
      await db.query('insert into books_settings (organization_id, wave_customers) values ($1, 7) on conflict (organization_id) do update set wave_customers = 7', [A.orgId])
      await page.reload()
      await page.waitForSelector('main p:has-text("Everyone Nextudio bills: your 7 Wave customers plus clients added here.")')
      await page.waitForSelector('main p:has-text("A client who also supplies Nextudio keeps a separate supplier card (401xxxxx) and is marked \\"also a supplier\\".")')
    })

    await step('Customers: a new customer is saved with every field and takes the first customer code, then the next one', async () => {
      const add = card('New customer')
      for (const label of ['Customer', 'Email', 'Phone / WhatsApp', 'Contact first name', 'Contact last name', 'Billing address']) await field(add, label).waitFor()
      await add.locator('button:has-text("Save customer")').click()
      await status(add, 'Enter the customer.')
      await field(add, 'Customer').locator('input').fill('Example Steel Co')
      await field(add, 'Email').locator('input').fill('buyer@example.test')
      await field(add, 'Phone / WhatsApp').locator('input').fill('03 000 555')
      await field(add, 'Contact first name').locator('input').fill('Example')
      await field(add, 'Contact last name').locator('input').fill('Buyer')
      await field(add, 'Billing address').locator('input').fill('1 Example Street')
      await add.locator('button:has-text("Save customer")').click()
      await status(add, 'Customer saved: Example Steel Co')
      const text = clean(await row(customerList(), 'Example Steel Co').innerText())
      // a customer who is also a supplier is marked, and keeps a card of each
      expect(text === '41100001 Example Steel Co Also a supplier (401) 1 Example Street Example Buyer · 03 000 555 · buyer@example.test', `the row reads: ${text}`)
      await field(add, 'Customer').locator('input').fill(' example steel co')
      await add.locator('button:has-text("Save customer")').click()
      await status(add, 'That customer already exists.')
      await field(add, 'Customer').locator('input').fill('Example Second Customer')
      await add.locator('button:has-text("Save customer")').click()
      await status(add, 'Customer saved: Example Second Customer')
      expect(clean(await row(customerList(), 'Example Second Customer').innerText()) === '41100002 Example Second Customer', 'the second customer did not take the next code')
    })

    await step('Customers: the projects of a customer are in the order of its card, and a project can be on two cards', async () => {
      const garage = await h.seedProject(A.orgId, 'Example Client Three', 'Example Garage', 0)
      // the card of client one lists the garage (another client's project) before its own villa; client three keeps it too
      await db.query('insert into books_customer_projects (client_id, project_id, organization_id, position) values ($1, $2, $3, 0), ($1, $4, $3, 1)', [villa.clientId, garage.projectId, A.orgId, villa.projectId])
      await h.seedInvoice(A.orgId, villa.clientId, villa.projectId, 'EX-1', 1200)
      // an invoice for a project of someone else puts that project on the customer's card too, after its own
      await h.seedInvoice(A.orgId, tower.clientId, garage.projectId, 'EX-2', 300)
      await page.reload()
      await row(customerList(), 'Example Client One').waitFor()
      expect(clean(await row(customerList(), 'Example Client One').innerText()) === 'Example Client One Example Garage, Example Villa $1,200 $1,200', `client one reads: ${clean(await row(customerList(), 'Example Client One').innerText())}`)
      expect(clean(await row(customerList(), 'Example Client Three').innerText()) === 'Example Client Three Example Garage', `client three reads: ${clean(await row(customerList(), 'Example Client Three').innerText())}`)
      expect(clean(await row(customerList(), 'Example Client Two').innerText()) === 'Example Client Two Example Tower, Example Garage $300 $300', `client two reads: ${clean(await row(customerList(), 'Example Client Two').innerText())}`)
      const heads = (await customerList().locator('table.data-table > thead th').allInnerTexts()).map(clean).join(' | ')
      expect(heads === 'Code | Customer | Projects | Contact | Invoiced | Paid | Still to pay', `the columns are: ${heads}`)
      // by name
      const names = (await rowsOf(customerList())).map((text) => text.match(/Example (Client \w+|Steel Co|Second Customer)/)[0])
      expect(names.join(',') === 'Example Client One,Example Client Three,Example Client Two,Example Second Customer,Example Steel Co', `the order is: ${names}`)
    })

    await step('Customers: Search reads the customer and its projects when the button is pressed', async () => {
      const bar = customerList()
      const search = field(bar, 'Search').locator('input')
      expect((await search.getAttribute('placeholder')) === 'Customer or project', 'the search box does not say what it reads')
      await search.fill('garage')
      expect((await rowsOf(bar)).length === 5, 'the list changed before Search was pressed')
      await bar.locator('button:has-text("Search")').click()
      expect((await rowsOf(bar)).length === 3, `"garage" finds: ${(await rowsOf(bar)).join(' // ')}`)
      await search.fill('second')
      await search.press('Enter')
      expect((await rowsOf(bar)).join('') === '41100002 Example Second Customer', `"second" finds: ${(await rowsOf(bar)).join(' // ')}`)
      await search.fill('')
      await bar.locator('button:has-text("Search")').click()
      expect((await rowsOf(bar)).length === 5, 'an empty search does not list everyone')
    })

    // ================= Projects =================
    const newProject = () => page.locator('main [data-new-project]')
    await step('Projects: "New project / client" has the fields of the books, and no code to type', async () => {
      await page.goto(`${h.baseUrl}/books/fees`)
      await page.waitForSelector('main h1:has-text("Projects")')
      await page.waitForSelector(`main p:has-text("What Nextudio earned from each project in ${year} (locked), what came in from new entries, and the client money left in each project account.")`)
      const box = newProject()
      for (const label of ['Project name', 'Client', 'Client WhatsApp / phone', 'Type', 'Agreed fee (USD)', 'Nextudio % on site works']) await field(box, label).waitFor()
      expect((await optionsOf(field(box, 'Type').locator('select'))).join(' | ') === 'Design | Contracting | Design & build | Project management', 'the types are not the four of the books')
      await box.locator('label', { hasText: "Open a project account for the client's site money (contracting projects)" }).locator('input[type="checkbox"]').check()
      expect((await box.locator('label').count()) === 7, 'ticking the project account asks for something more')
      await box.locator('button:has-text("Create project")').click()
      await status(box, 'Enter the project and the client.')
      // the clients already listed are offered
      expect((await box.locator('datalist option').count()) >= 3, 'the clients are not offered')
    })

    await step('Projects: a project is created with a new client and its own account, whose code is the next free one', async () => {
      const box = newProject()
      await field(box, 'Project name').locator('input').fill('Example Garden')
      await field(box, 'Client').locator('input').fill('Example Client Nine')
      await field(box, 'Client WhatsApp / phone').locator('input').fill('03 000 666')
      await field(box, 'Type').locator('select').selectOption({ label: 'Contracting' })
      await field(box, 'Agreed fee (USD)').locator('input').fill('2500')
      await field(box, 'Nextudio % on site works').locator('input').fill('8')
      await box.locator('button:has-text("Create project")').click()
      await status(box, 'Project created and linked everywhere.')
      const made = await one("select p.nextudio_share_percent as rate, p.total_fee, c.name as client, c.phone, a.code as account, a.name as account_name from projects p join clients c on c.id = p.client_id left join books_accounts a on a.project_id = p.id and a.kind = 'money' where p.name = 'Example Garden' and p.organization_id = $1", [A.orgId])
      expect(made && made.client === 'Example Client Nine' && made.phone === '03 000 666' && Number(made.rate) === 8 && Number(made.total_fee) === 2500 && made.account === '1111' && made.account_name === 'Example Garden', `saved as ${JSON.stringify(made)}`)
      // the same name again is refused
      await field(box, 'Project name').locator('input').fill(' example garden')
      await field(box, 'Client').locator('input').fill('Example Client Nine')
      await box.locator('button:has-text("Create project")').click()
      await status(box, 'A project with that name already exists.')
      await field(box, 'Project name').locator('input').fill('')
      await field(box, 'Client').locator('input').fill('')
      await box.locator('p:has-text("A new project appears at once in every Project list")').waitFor()
    })

    await step('Projects: a project for a client already listed, without its own account, is created too', async () => {
      const box = newProject()
      await field(box, 'Project name').locator('input').fill('Example Loft')
      await field(box, 'Client').locator('input').fill('example client nine')
      await field(box, 'Type').locator('select').selectOption({ label: 'Design & build' })
      await box.locator('button:has-text("Create project")').click()
      await status(box, 'Project created and linked everywhere.')
      const made = await one("select (select count(*)::int from clients where lower(name) = 'example client nine' and organization_id = $1) as clients, (select count(*)::int from books_accounts a join projects p on p.id = a.project_id where p.name = 'Example Loft') as accounts, (select c.name from projects p join clients c on c.id = p.client_id where p.name = 'Example Loft') as client", [A.orgId])
      expect(made.clients === 1 && made.accounts === 0 && made.client === 'Example Client Nine', `saved as ${JSON.stringify(made)}`)
    })

    const projectList = () => page.locator('main .card', { has: page.locator('button[aria-pressed]') })
    await step('Projects: the list has the columns of the books, and the type pills keep one type and name it in the total', async () => {
      const list = projectList()
      const heads = (await list.locator('table.data-table > thead th').allInnerTexts()).map(clean).join(' | ')
      expect(heads === `Project | Type | Received ${year} | Design fees | Contracting | PM | Paid back | New entries | Project account today`, `the columns are: ${heads}`)
      const pills = (await list.locator('button[aria-pressed]').allInnerTexts()).map(clean).join(' | ')
      expect(pills === 'All | Design | Contracting | Design & build | Project management', `the pills are: ${pills}`)
      const names = async () => (await rowsOf(list)).map((text) => text.match(/^(Example \w+|Total.*?)( |$)/)?.[1] ?? text)
      await row(list, 'Example Garden').locator('td:has-text("Contracting")').waitFor()
      await list.locator('button[aria-pressed]:has-text("Contracting")').click()
      const contracting = await rowsOf(list)
      expect(contracting.length === 3 && contracting.slice(0, 2).every((text) => /^Example (Villa|Garden) Contracting/.test(text)) && contracting[2].startsWith('Total Contracting (2)'), `contracting: ${contracting.join(' // ')}`)
      await list.locator('button[aria-pressed]:has-text("Design & build")').click()
      expect((await rowsOf(list)).join(' // ').startsWith('Example Loft Design & build // Total Design & build (1)'), `design and build: ${(await rowsOf(list)).join(' // ')}`)
      await list.locator('button[aria-pressed]:has-text("Project management")').click()
      expect((await rowsOf(list)).join('').startsWith('Total Project management (0)'), `project management: ${(await rowsOf(list)).join(' // ')}`)
      await list.locator('button[aria-pressed]', { hasText: /^Design$/ }).click()
      expect((await names()).join(',').startsWith('Example Tower,Total'), `design: ${await names()}`)
      await list.locator('button[aria-pressed]:has-text("All")').click()
      expect((await rowsOf(list)).at(-1).startsWith('Total ') && !(await rowsOf(list)).at(-1).startsWith('Total ('), `the total of all: ${(await rowsOf(list)).at(-1)}`)
      expect((await list.locator('button[aria-pressed="true"]').innerText()).trim() === 'All', 'All is not the pill that is pressed')
    })

    await step('Projects: the fee rate of each project account is a box of its own, saved with "Save fee rates"', async () => {
      const fees = card('Nextudio fee % on site costs')
      await fees.locator('p:has-text("Each site cost paid from a project account charges this fee automatically. Leave it empty for no automatic fee.")').waitFor()
      const heads = (await fees.locator('table.data-table > thead th').allInnerTexts()).map(clean).join(' | ')
      expect(heads === 'Project account | Fee % | Fees waiting to move', `the columns are: ${heads}`)
      const rate = page.locator('input[aria-label="Fee percent for Example Garden"]')
      await page.waitForFunction(() => document.querySelector('input[aria-label="Fee percent for Example Garden"]')?.value === '8')
      expect((await page.locator('input[aria-label="Fee percent for Example Villa account"]').inputValue()) === '10', 'the rate of the villa is not shown')
      await fees.locator('button:has-text("Save fee rates")').click()
      await status(fees, 'Nothing to save: no fee rate was changed.')
      await rate.fill('9')
      await fees.locator('button:has-text("Save fee rates")').click()
      await status(fees, 'Fee rates saved.')
      const saved = await one("select nextudio_share_percent as rate from projects where name = 'Example Garden' and organization_id = $1", [A.orgId])
      expect(Number(saved.rate) === 9, `the rate saved is ${saved.rate}`)
      await page.waitForSelector('main p:has-text("Clients, their contact details and what each one still owes are on the Customers page.")')
    })

    await step('Customers: the client of a new project is listed with its project, without a code, as in the books', async () => {
      await page.goto(`${h.baseUrl}/books/customers`)
      await row(customerList(), 'Example Client Nine').waitFor()
      expect(clean(await row(customerList(), 'Example Client Nine').innerText()) === 'Example Client Nine Example Garden, Example Loft 03 000 666', `the row reads: ${clean(await row(customerList(), 'Example Client Nine').innerText())}`)
    })

    record('the browser reported no errors', errors.length === 0, errors.slice(0, 3).join(' | '))
    await browser.close()
    browser = null
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
    await h.checkEveryEntryBalances()
    await h.finish('every button, picker and field of the Customers, Suppliers, Employees and Projects screens works in a real browser.')
  } finally {
    if (browser) await browser.close().catch(() => undefined)
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
