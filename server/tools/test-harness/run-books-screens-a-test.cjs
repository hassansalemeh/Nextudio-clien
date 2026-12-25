// Books (FEAT-08), the Estimates and Invoices screens: zero production connection (see books-harness.cjs).
//
// Serves the real built client from the in-memory server and drives it with a real headless browser, with invented
// data only. Presses every button and uses every picker and field of the two screens: the editor inside Books
// ("+ New customer", "+ New project…", "Add an item", the ✕ of an item, "Add a discount" in $ and %, VAT on an item,
// the terms, the "Acceptance & Signatures" page, "Upload e-signature", the footer, "Save as PDF", Save, Edit, Cancel),
// the row buttons (Preview / Hide, PDF, JPEG, WhatsApp, Edit, Record payment, Turn into invoice, Delete), the status
// picker of an estimate, "Open only" / "All invoices (N)", and the contracting fee invoice card (project account,
// From, To, Discount, "Round down to $5", "Save invoice as PDF", "Make it official", "Pay it"). It also checks the
// rule that no two papers share a number, on the screen and on the server. Fails on any browser error.
//
// Usage (from the repo root), after `npm run build` in client/:
//   node server/tools/test-harness/run-books-screens-a-test.cjs
//
// Needs Edge or Chrome on this machine. Deletes server/public (its temporary copy of the built client) when done.

const fs = require('fs')
const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const CLIENT_DIST_DIR = path.resolve(SERVER_DIR, '..', 'client', 'dist')
const SERVER_PUBLIC_DIR = path.join(SERVER_DIR, 'public')
const BROWSERS = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
// a 2x2 picture to upload as the e-signature
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9QzwAEjDAGNzYAAEMCAv9k2PYAAAAASUVORK5CYII=', 'base64')

const r2 = (value) => Math.round(value * 100) / 100
const usd = (value) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

async function main() {
  if (!fs.existsSync(path.join(CLIENT_DIST_DIR, 'index.html'))) throw new Error('Build the client first: npm run build in client/')
  const executablePath = BROWSERS.find((candidate) => fs.existsSync(candidate))
  if (!executablePath) throw new Error('This test needs Edge or Chrome installed')
  // the server only serves the website if server/public exists when it starts
  fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
  fs.cpSync(CLIENT_DIST_DIR, SERVER_PUBLIC_DIR, { recursive: true })

  let browser = null
  try {
    const h = await startBooksHarness('books-screens-a')
    const { db, record, today } = h
    const { chromium } = require(path.join(SERVER_DIR, 'node_modules', 'playwright-core'))

    const A = await h.seedCompany('Example Studio A')
    const { acc, cat } = await h.seedChart(A.admin)
    const villa = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
    const villaAccount = await A.admin.post('/api/books/accounts', { code: '1110', name: 'Example Villa account', kind: 'money', money_type: 'cash', project_id: villa.projectId })
    if (villaAccount.status !== 201) throw new Error(`the project account was not created: ${villaAccount.status} ${JSON.stringify(villaAccount.json)}`)
    const partner = await A.admin.post('/api/books/partners', { name: 'Example Partner A', code: 'P-1' })
    if (partner.status !== 201) throw new Error(`the partner was not created: ${partner.status} ${JSON.stringify(partner.json)}`)
    const numbering = await A.admin.put('/api/books/numbering', { invoice: { pattern: 'EX-INV-{YY}-{NNN}', next_number: 7 }, estimate: { pattern: 'EX-EST-{YY}-{NNN}', next_number: 12 } })
    if (numbering.status !== 200) throw new Error(`the numbering was not saved: ${numbering.status} ${JSON.stringify(numbering.json)}`)
    // client money on the site, and a site cost of 520 paid from the project account: the fee is 52.00
    const siteMoney = await A.admin.post('/api/books/money-in', { entry_date: today, money_account_id: villaAccount.json.id, category_id: cat.siteMoney, amount: 2000, description: 'Example site money', project_id: villa.projectId })
    if (siteMoney.status !== 201) throw new Error(`the site money was not saved: ${siteMoney.status} ${JSON.stringify(siteMoney.json)}`)
    const siteCost = await A.admin.post('/api/books/money-out', { entry_date: today, money_account_id: villaAccount.json.id, category_id: cat.siteCosts, amount: 520, description: 'Example tiles', project_id: villa.projectId })
    if (siteCost.status !== 201) throw new Error(`the site cost was not saved: ${siteCost.status} ${JSON.stringify(siteCost.json)}`)
    const vatRate = (await A.admin.get('/api/books/papers/defaults?kind=estimate')).json.vat_rate
    const yy = today.slice(2, 4)
    const EST = `EX-EST-${yy}-012`
    const INV = `EX-INV-${yy}-007`

    browser = await chromium.launch({ executablePath, headless: true })
    const errors = []
    // the browser keeps the harness's clock (UTC): just after local midnight the two would not be on the same day
    const context = await browser.newContext({ timezoneId: 'UTC', viewport: { width: 1440, height: 900 }, acceptDownloads: true })
    // the share menu and the clipboard of a real desktop are not there in a headless browser: the picture is saved
    // as a file instead, and the WhatsApp link is kept here in place of opening a real web page
    await context.addInitScript(() => {
      try {
        Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true })
        Object.defineProperty(window, 'ClipboardItem', { value: undefined, configurable: true })
      } catch {
        // the browser has neither: nothing to switch off
      }
      window.__opened = []
      window.open = (url) => {
        window.__opened.push(String(url))
        return null
      }
    })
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

    // a paper the server refuses is told by the browser as a failed request: expected in the steps that try it
    const forgive = (words) => {
      for (let i = errors.length - 1; i >= 0; i--) if (errors[i].includes(words)) errors.splice(i, 1)
    }
    const step = async (name, run) => {
      try {
        await run()
        record(name, true)
      } catch (err) {
        record(name, false, String(err.message).split('\n')[0])
      }
    }
    const editor = (kind) => page.locator(`[data-paper-editor="${kind}"]`)
    const heading = (words) => page.waitForSelector(`main h2:text-is("${words}")`, { timeout: 15000 })
    const said = (scope, attribute, words) => scope.locator(`[${attribute}]`, { hasText: words }).first().waitFor({ timeout: 20000 })
    const total = async (scope, name) => (await scope.locator(`[data-total="${name}"]`).textContent()).trim()
    const expectTotal = async (scope, name, wanted) => {
      // the editor writes money with its sign: "$250.00", and what comes off in brackets: "($25.00)"
      const written = wanted.startsWith('(') ? '($' + wanted.slice(1) : '$' + wanted
      const shown = await total(scope, name)
      if (shown !== written) throw new Error(`${name} shows ${shown}, expected ${written}`)
    }
    // a saved file: its name and its bytes
    const download = async (press) => {
      const [file] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), press()])
      const bytes = fs.readFileSync(await file.path())
      return { name: file.suggestedFilename(), bytes }
    }
    const isPdf = (file, words) => /\.pdf$/.test(file.name) && file.bytes.subarray(0, 5).toString() === '%PDF-' && file.bytes.length > 3000 && file.name.includes(words)
    const isJpeg = (file, words) => /\.jpg$/.test(file.name) && file.bytes[0] === 0xff && file.bytes[1] === 0xd8 && file.bytes.length > 5000 && file.name.includes(words)
    const one = async (sql, params = []) => (await db.query(sql, params)).rows[0]

    // ---------------------------------------------------------------- Estimates

    await step('Estimates opens with the editor inside Books: the next number, the partner as the example name, and an empty list', async () => {
      await page.goto(`${h.baseUrl}/books/estimates`)
      await page.waitForSelector('main h1:text-is("Estimates")')
      await heading('New estimate')
      const form = editor('estimate')
      await form.waitFor()
      if ((await form.locator('dl input').first().inputValue()) !== EST) throw new Error(`the number is ${await form.locator('dl input').first().inputValue()}`)
      if ((await form.locator('label:has-text("Nextudio representative") input').getAttribute('placeholder')) !== 'e.g. Example Partner A') throw new Error('the example name is not the partner of the books')
      await page.waitForSelector('text=No estimates yet. Fill in the form above to make the first one.')
      if ((await page.locator('a[href*="/estimates/"]').count()) !== 0) throw new Error("a link to Control's estimate editor is still there")
      await form.locator('text=No e-signature saved yet.').waitFor()
    })

    await step('"+ New customer" saves a customer and picks it; "+ New project…" saves a project and picks it', async () => {
      const form = editor('estimate')
      await form.locator('button:text-is("+ New customer")').click()
      const panel = form.locator('[data-new-customer]')
      await panel.locator('input[placeholder="Customer (business or person)"]').fill('Example Client Two')
      await panel.locator('input[placeholder="Email"]').fill('client-two@example.test')
      await panel.locator('input[placeholder="Phone / WhatsApp"]').fill('03 123456')
      await panel.locator('button:text-is("Save customer")').click()
      await said(form, 'data-editor-message', 'Customer saved and picked: Example Client Two.')
      if ((await form.locator('input[placeholder="Pick or type a customer"]').inputValue()) !== 'Example Client Two') throw new Error('the new customer is not picked')
      if ((await form.locator('input[placeholder="Email (optional)"]').inputValue()) !== 'client-two@example.test') throw new Error('the email of the new customer is not filled in')

      const picker = form.locator('label:has-text("Project (for the books)") select')
      await picker.selectOption({ label: '+ New project…' })
      const project = form.locator('[data-new-project]')
      await project.locator('input[placeholder="Project name (e.g. Hamra Villa)"]').fill('Example Tower')
      await project.locator('button:text-is("Cancel")').click()
      if ((await form.locator('[data-new-project]').count()) !== 0) throw new Error('Cancel did not close the new project panel')
      await picker.selectOption({ label: '+ New project…' })
      await project.locator('input[placeholder="Project name (e.g. Hamra Villa)"]').fill('Example Tower')
      await project.locator('input[placeholder="Contracting fee % (optional)"]').fill('8')
      await project.locator('button:text-is("Save project")').click()
      await said(form, 'data-editor-message', 'Project saved and picked: Example Tower.')
      const chosen = await picker.evaluate((el) => el.options[el.selectedIndex]?.text ?? '')
      if (chosen !== 'Example Tower') throw new Error(`the project picked is ${chosen}`)
      const saved = await one("select c.name as client from projects p join clients c on c.id = p.client_id where p.name = 'Example Tower'")
      if (saved?.client !== 'Example Client Two') throw new Error('the new project is not of the customer on the paper')
    })

    const vatOf = (taxable, subtotal, off) => r2((taxable * (subtotal ? 1 - off / subtotal : 1) * vatRate) / 100)
    await step('items are added and removed, VAT is per item, and a discount in % or $ changes the totals as typed', async () => {
      const form = editor('estimate')
      await form.locator('input[placeholder="Summary (e.g. project name, description of invoice)"]').fill('Example Tower, concept')
      const item = (index) => form.locator(`tr[data-item="${index}"]`)
      await item(0).locator('input[placeholder="Service (e.g. Contracting fees)"]').fill('Concept design')
      await item(0).locator('textarea').fill('Plans\nSections')
      await item(0).locator('input[type="number"]').nth(0).fill('2')
      await item(0).locator('input[type="number"]').nth(1).fill('100')
      if ((await item(0).locator('button').count()) !== 0) throw new Error('a single item can be removed')
      await form.locator('button:text-is("⊕ Add an item")').click()
      await item(1).locator('input[placeholder="Service (e.g. Contracting fees)"]').fill('Survey')
      await item(1).locator('input[type="number"]').nth(1).fill('50')
      await item(1).locator('input[type="checkbox"]').check()
      await form.locator('button:text-is("⊕ Add an item")').click()
      await item(2).locator('input[placeholder="Service (e.g. Contracting fees)"]').fill('Not wanted')
      await item(2).locator('input[type="number"]').nth(1).fill('999')
      await item(2).locator('button[aria-label="Remove item"]').click()
      if ((await form.locator('tr[data-item]').count()) !== 2) throw new Error('the ✕ did not remove the item')
      await expectTotal(form, 'subtotal', usd(250))
      await expectTotal(form, 'vat', usd(vatOf(50, 250, 0)))

      await form.locator('button:text-is("⊕ Add a discount")').click()
      await form.locator('input[placeholder="Discount name"]').fill('Example discount')
      await form.locator('input[placeholder="0"]').fill('10')
      await form.locator('select[aria-label="Discount in dollars or percent"]').selectOption('%')
      await expectTotal(form, 'discount', `(${usd(25)})`)
      await expectTotal(form, 'vat', usd(vatOf(50, 250, 25)))
      await expectTotal(form, 'total', usd(r2(250 - 25 + vatOf(50, 250, 25))))
      await form.locator('button[aria-label="Remove discount"]').click()
      await form.locator('button:text-is("⊕ Add a discount")').waitFor()
      await expectTotal(form, 'total', usd(r2(250 + vatOf(50, 250, 0))))
      await form.locator('button:text-is("⊕ Add a discount")').click()
      await form.locator('input[placeholder="Discount name"]').fill('Example discount')
      await form.locator('input[placeholder="0"]').fill('20')
      await expectTotal(form, 'discount', `(${usd(20)})`)
      await expectTotal(form, 'total', usd(r2(250 - 20 + vatOf(50, 250, 20))))
    })
    const estimateTotal = r2(250 - 20 + vatOf(50, 250, 20))

    await step('"Upload e-signature" saves the picture once and ticks "Sign for Nextudio with the saved e-signature"', async () => {
      const form = editor('estimate')
      await form.locator('label:has-text("Upload e-signature") input[type="file"]').setInputFiles({ name: 'signature.png', mimeType: 'image/png', buffer: PICTURE })
      await form.locator('img[alt="Saved e-signature"]').waitFor({ timeout: 15000 })
      if (!(await form.locator('label:has-text("Sign for Nextudio with the saved e-signature") input').isChecked())) throw new Error('the tick is not on after the upload')
      const saved = await one('select saved_signature is not null as there from books_settings where organization_id = $1', [A.orgId])
      if (!saved?.there) throw new Error('the picture is not saved as the signature of the books')
    })

    await step('the terms, the "Acceptance & Signatures" page and the footer are typed, and "Save as PDF" saves the draft', async () => {
      const form = editor('estimate')
      await form.locator('dl input').nth(1).fill('PO-77')
      await form.locator('dl input[type="date"]').nth(1).fill(today)
      await form.locator('textarea[placeholder="e.g. NEXTUDIO has been appointed to…"]').fill('Example introduction')
      await form.locator('textarea[placeholder="e.g. 40% down payment upon acceptance…"]').fill('Example payment terms')
      await form.locator('textarea[placeholder="e.g. Site inspections: 4–6 working days…"]').fill('Example timeline')
      await form.locator('textarea[placeholder="e.g. Additional visits will be charged separately…"]').fill('Example notes')
      await form.locator('textarea[placeholder="e.g. Laboratory fees and test reports…"]').fill('Example exclusions')
      await form.locator('xpath=.//span[starts-with(normalize-space(.), "Notes / Terms")]/following-sibling::textarea').fill('Example bank details')
      await form.locator('label:has-text("Acceptance & Signatures") input').check()
      await form.locator('label:has-text("Client representative") input').fill('Example Signer')
      await form.locator('label:has-text("Client title / position") input').fill('Owner')
      await form.locator('label:has-text("Nextudio representative") input').fill('Example Partner A')
      await form.locator('label:has-text("Nextudio title / position") input').fill('Managing Partner')
      await form.locator('xpath=.//span[normalize-space(.)="Footer"]/following-sibling::input').fill('Example footer')
      const file = await download(() => form.locator('button:text-is("Save as PDF")').click())
      if (!isPdf(file, EST)) throw new Error(`the draft was saved as ${file.name} (${file.bytes.length} bytes)`)
      await said(form, 'data-editor-message', `PDF saved: ${EST}`)
    })

    await step('"Save estimate" saves it in Books, lists it as a draft, and offers the next number', async () => {
      const form = editor('estimate')
      await form.locator('button:has-text("Save estimate")').click()
      await page.locator(`tr[data-estimate="${EST}"]`).waitFor({ timeout: 20000 })
      await said(page, 'data-editor-message', `Saved: ${EST}`)
      const saved = await one('select e.total::text as total, e.status, e.summary, e.discount::text as discount, e.introduction, d.accept, d.po_number, d.footer, d.memo, d.signature_image is not null as signed, d.discount_name from estimates e join books_paper_details d on d.estimate_id = e.id where e.estimate_number = $1', [EST])
      if (!saved || Number(saved.total) !== estimateTotal || saved.status !== 'draft' || saved.summary !== 'Example Tower, concept' || Number(saved.discount) !== 20) throw new Error(`saved as ${JSON.stringify(saved)}`)
      if (!saved.accept || saved.po_number !== 'PO-77' || saved.footer !== 'Example footer' || saved.memo !== 'Example bank details' || !saved.signed || saved.discount_name !== 'Example discount' || saved.introduction !== 'Example introduction') throw new Error(`the details are ${JSON.stringify(saved)}`)
      const row = page.locator(`tr[data-estimate="${EST}"]`)
      if (!(await row.textContent()).includes(`$${usd(estimateTotal)}`)) throw new Error('the list does not show the total')
      if ((await editor('estimate').locator('dl input').first().inputValue()) !== `EX-EST-${yy}-013`) throw new Error('the editor does not offer the next number')
    })

    await step('an empty paper is refused with the words of the demo, and a number already used is refused', async () => {
      const form = editor('estimate')
      await form.locator('button:has-text("Save estimate")').click()
      await said(form, 'data-editor-message', 'Add at least one item with a price.')
      await form.locator('dl input').first().fill(EST)
      await form.locator('tr[data-item="0"] input[type="number"]').nth(1).fill('10')
      await form.locator('button:has-text("Save estimate")').click()
      await said(form, 'data-editor-message', `${EST} is already used.`)
      forgive('400 (Bad Request)')
      const count = await one('select count(*)::int as n from estimates where organization_id = $1', [A.orgId])
      if (count.n !== 1) throw new Error(`${count.n} estimates are saved`)
    })

    const row = (attribute, number) => page.locator(`tr[${attribute}="${number}"]`)
    const press = (attribute, number, label) => row(attribute, number).locator(`button:text-is("${label}")`).click()
    await step('Preview shows the paper with the acceptance page and the signature; Hide closes it', async () => {
      await page.goto(`${h.baseUrl}/books/estimates`)
      await row('data-estimate', EST).waitFor()
      await press('data-estimate', EST, 'Preview')
      const sheet = page.locator(`[data-paper="${EST}"]`)
      await sheet.waitFor({ timeout: 15000 })
      const words = await sheet.textContent()
      for (const wanted of ['ESTIMATE', 'Example Tower, concept', 'Example Client Two', 'PO-77', 'Concept design', 'Survey', 'Example discount', `$${usd(estimateTotal)}`, 'Example introduction', 'Payment Terms', 'Example payment terms', 'Timeline', 'Exclusions', 'Example bank details', 'Acceptance & Signatures', 'Example Signer', 'Managing Partner', 'Example footer']) {
        if (!words.includes(wanted)) throw new Error(`the paper does not show "${wanted}"`)
      }
      if ((await sheet.locator('img[alt*="ignature"]').count()) === 0) throw new Error('the saved e-signature is not on the paper')
      await press('data-estimate', EST, 'Hide')
      await sheet.waitFor({ state: 'detached' })
    })

    await step('the row buttons PDF and JPEG save the estimate as a file', async () => {
      const pdf = await download(() => press('data-estimate', EST, 'PDF'))
      if (!isPdf(pdf, EST)) throw new Error(`the PDF was saved as ${pdf.name} (${pdf.bytes.length} bytes)`)
      await said(page, 'data-list-message', `PDF saved: ${EST}`)
      const jpeg = await download(() => press('data-estimate', EST, 'JPEG'))
      if (!isJpeg(jpeg, EST)) throw new Error(`the JPEG was saved as ${jpeg.name} (${jpeg.bytes.length} bytes)`)
      await said(page, 'data-list-message', `JPEG saved: ${EST}`)
    })

    await step('WhatsApp makes the picture and opens the chat of the customer by the phone on their card', async () => {
      const jpeg = await download(() => press('data-estimate', EST, 'WhatsApp'))
      if (!isJpeg(jpeg, EST)) throw new Error(`the picture was saved as ${jpeg.name}`)
      const link = page.locator('[data-list-message] a:text-is("Open WhatsApp")')
      await link.waitFor({ timeout: 15000 })
      const href = await link.getAttribute('href')
      if (!href.startsWith('https://wa.me/9613123456?text=') || !decodeURIComponent(href).includes(EST)) throw new Error(`the link is ${href}`)
      // (the chat is opened by itself only when the picture could be copied; here it was saved, so the link waits)
      const opened = await page.evaluate(() => window.__opened)
      if (opened.some((url) => url !== href)) throw new Error(`opened ${JSON.stringify(opened)}`)
      await page.locator('[data-list-message]', { hasText: 'In the WhatsApp chat, attach it, then send.' }).waitFor()
    })

    await step('the status picker saves Draft, Sent, Accepted and Declined', async () => {
      const picker = row('data-estimate', EST).locator('select')
      const labels = await picker.evaluate((el) => [...el.options].map((option) => option.text).join(' / '))
      if (labels !== 'Draft / Sent / Accepted / Declined / Invoiced') throw new Error(`the choices are ${labels}`)
      for (const [label, stored] of [['Sent', 'pending'], ['Declined', 'rejected'], ['Accepted', 'accepted']]) {
        await picker.selectOption({ label })
        await page.waitForFunction(async ([number, wanted]) => (await (await fetch('/api/books/papers/estimates', { credentials: 'include' })).json()).estimates.find((e) => e.number === number)?.status === wanted, [EST, stored], { timeout: 15000 })
      }
      const saved = await one('select status from estimates where estimate_number = $1', [EST])
      if (saved.status !== 'accepted') throw new Error(`the status saved is ${saved.status}`)
    })

    await step('Edit loads the estimate back into the editor, Cancel leaves it, and "Save changes" saves what was changed', async () => {
      await press('data-estimate', EST, 'Edit')
      await heading(`Edit estimate ${EST}`)
      const form = editor('estimate')
      if ((await form.locator('tr[data-item]').count()) !== 2) throw new Error('the two items are not loaded back')
      if ((await form.locator('input[placeholder="Discount name"]').inputValue()) !== 'Example discount') throw new Error('the discount is not loaded back')
      if (!(await form.locator('label:has-text("Acceptance & Signatures") input').isChecked())) throw new Error('the acceptance page is not ticked')
      if ((await form.locator('textarea[placeholder="e.g. Site inspections: 4–6 working days…"]').inputValue()) !== 'Example timeline') throw new Error('the timeline is not loaded back')
      await form.locator('button:text-is("Cancel")').click()
      await heading('New estimate')
      await press('data-estimate', EST, 'Edit')
      await heading(`Edit estimate ${EST}`)
      await editor('estimate').locator('tr[data-item="0"] input[type="number"]').nth(0).fill('3')
      await editor('estimate').locator('button:has-text("Save changes")').click()
      await said(page, 'data-editor-message', `Changes saved: ${EST}`)
      await heading('New estimate')
      const wanted = r2(350 - 20 + vatOf(50, 350, 20))
      const saved = await one('select total::text as total, status from estimates where estimate_number = $1', [EST])
      if (Number(saved.total) !== wanted || saved.status !== 'accepted') throw new Error(`saved as ${JSON.stringify(saved)}, expected ${wanted}`)
    })
    const editedTotal = r2(350 - 20 + vatOf(50, 350, 20))

    await step('Delete removes an estimate at once, as in the demo', async () => {
      const second = await A.admin.post('/api/books/papers/estimates', { number: 'EX-EST-EXTRA', date: today, due: '', client: 'Example Client One', email: '', po: '', summary: '', project_id: villa.projectId, items: [{ service: 'Extra', description: '', quantity: 1, unit_price: 40, vat: false }], discount: null, memo: '', footer: '', intro: '', pterms: '', tline: '', notes: '', excl: '', accept: false, crep: '', ctitle: '', nrep: '', ntitle: '', sign: false })
      if (second.status !== 201) throw new Error(`a second estimate was not saved: ${second.status} ${JSON.stringify(second.json)}`)
      await page.goto(`${h.baseUrl}/books/estimates`)
      await row('data-estimate', 'EX-EST-EXTRA').waitFor()
      await press('data-estimate', 'EX-EST-EXTRA', 'Delete')
      await row('data-estimate', 'EX-EST-EXTRA').waitFor({ state: 'detached', timeout: 15000 })
      const left = await one("select count(*)::int as n from estimates where estimate_number = 'EX-EST-EXTRA'")
      if (left.n !== 0) throw new Error('the estimate is still in the database')
    })

    await step('"Turn into invoice" makes the invoice with the next number, opens it on Invoices, and marks the estimate Invoiced', async () => {
      await press('data-estimate', EST, 'Turn into invoice')
      await page.waitForURL('**/books/to-collect', { timeout: 20000 })
      await page.locator(`[data-paper="${INV}"]`).waitFor({ timeout: 20000 })
      await row('data-invoice', INV).waitFor()
      const invoice = await one('select i.total::text as total, i.client_name, p.name as project, d.accept from invoices i left join projects p on p.id = i.project_id join books_paper_details d on d.invoice_id = i.id where i.invoice_number = $1', [INV])
      if (!invoice || Number(invoice.total) !== editedTotal || invoice.client_name !== 'Example Client Two' || invoice.project !== 'Example Tower' || !invoice.accept) throw new Error(`the invoice is ${JSON.stringify(invoice)}`)
      const words = await page.locator('[data-list-message]').textContent()
      if (!words.includes(INV)) throw new Error(`the message is "${words}"`)
      await page.goto(`${h.baseUrl}/books/estimates`)
      await row('data-estimate', EST).locator(`text=Became invoice ${INV}`).waitFor()
      if ((await row('data-estimate', EST).locator('select').inputValue()) !== 'approved') throw new Error('the estimate is not marked Invoiced')
      if ((await row('data-estimate', EST).locator('button:text-is("Turn into invoice")').count()) !== 0) throw new Error('it can be turned into an invoice twice')
    })

    // ---------------------------------------------------------------- Invoices

    const INV2 = `EX-INV-${yy}-008`
    await step('Invoices opens with its tiles and the editor; a new invoice is saved inside Books and counted in "Still to collect"', async () => {
      await page.goto(`${h.baseUrl}/books/to-collect`)
      await page.waitForSelector('main h1:text-is("Invoices")')
      await heading('New invoice')
      if ((await page.locator('a[href*="/invoices/"]').count()) !== 0) throw new Error("a link to Control's invoice editor is still there")
      const form = editor('invoice')
      if ((await form.locator('dl input').first().inputValue()) !== INV2) throw new Error(`the number offered is ${await form.locator('dl input').first().inputValue()}`)
      if (!(await form.locator('label:has-text("Sign for Nextudio with the saved e-signature") input').isChecked())) throw new Error('a new paper is not signed with the saved e-signature')
      await form.locator('input[placeholder="Pick or type a customer"]').fill('Example Client One')
      await form.locator('label:has-text("Project (for the books)") select').selectOption({ label: 'Example Villa' })
      await form.locator('tr[data-item="0"] input[placeholder="Service (e.g. Contracting fees)"]').fill('Design fees')
      await form.locator('tr[data-item="0"] input[type="number"]').nth(1).fill('300')
      await expectTotal(form, 'due', usd(300))
      await form.locator('button:has-text("Save invoice")').click()
      await row('data-invoice', INV2).waitFor({ timeout: 20000 })
      await said(page, 'data-editor-message', `Saved: ${INV2}`)
      const tile = page.locator('dl.dashboard-metrics div', { hasText: 'Still to collect' }).first().locator('dd')
      const figure = await tile.evaluate((el) => (el.childNodes[0]?.textContent ?? '').trim())
      if (figure !== `$${usd(r2(editedTotal + 300))}`) throw new Error(`still to collect shows ${figure}`)
    })

    await step('no two invoices have the same number: the screen says "… is already used." and the server refuses it too', async () => {
      const form = editor('invoice')
      await form.locator('dl input').first().fill(INV2)
      await form.locator('input[placeholder="Pick or type a customer"]').fill('Example Client One')
      await form.locator('tr[data-item="0"] input[type="number"]').nth(1).fill('10')
      await form.locator('button:has-text("Save invoice")').click()
      await said(form, 'data-editor-message', `${INV2} is already used.`)
      forgive('400 (Bad Request)')
      const body = { number: INV2.toLowerCase(), date: today, due: '', client: 'Example Client One', email: '', po: '', summary: '', project_id: villa.projectId, items: [{ service: 'Again', description: '', quantity: 1, unit_price: 10, vat: false }], discount: null, memo: '', footer: '', intro: '', pterms: '', tline: '', notes: '', excl: '', accept: false, crep: '', ctitle: '', nrep: '', ntitle: '', sign: false }
      const again = await A.admin.post('/api/books/papers/invoices', body)
      if (again.status !== 400 || !/already used/.test(again.json.error)) throw new Error(`the server answered ${again.status} ${JSON.stringify(again.json)}`)
      const asEstimate = await A.admin.post('/api/books/papers/estimates', { ...body, number: INV2 })
      if (asEstimate.status !== 400) throw new Error(`an estimate took the number of an invoice: ${asEstimate.status}`)
      await page.goto(`${h.baseUrl}/books/to-collect`)
      await row('data-invoice', INV2).waitFor()
    })

    await step('the row buttons of an invoice: Preview and Hide, PDF, JPEG and WhatsApp', async () => {
      await press('data-invoice', INV2, 'Preview')
      const sheet = page.locator(`[data-paper="${INV2}"]`)
      await sheet.waitFor({ timeout: 15000 })
      const words = await sheet.textContent()
      for (const wanted of ['INVOICE', 'Example Client One', 'Design fees', 'Amount Due (USD):', `$${usd(300)}`]) if (!words.includes(wanted)) throw new Error(`the paper does not show "${wanted}"`)
      await press('data-invoice', INV2, 'Hide')
      await sheet.waitFor({ state: 'detached' })
      const pdf = await download(() => press('data-invoice', INV2, 'PDF'))
      if (!isPdf(pdf, INV2)) throw new Error(`the PDF was saved as ${pdf.name} (${pdf.bytes.length} bytes)`)
      const jpeg = await download(() => press('data-invoice', INV2, 'JPEG'))
      if (!isJpeg(jpeg, INV2)) throw new Error(`the JPEG was saved as ${jpeg.name} (${jpeg.bytes.length} bytes)`)
      const sent = await download(() => press('data-invoice', INV2, 'WhatsApp'))
      if (!isJpeg(sent, INV2)) throw new Error(`the picture was saved as ${sent.name}`)
      await page.locator('[data-list-message] a:text-is("Open WhatsApp")').waitFor({ timeout: 15000 })
    })

    await step('Edit loads the invoice back, and "Save changes" moves the total of the books by what the paper changed', async () => {
      await press('data-invoice', INV2, 'Edit')
      await heading(`Edit invoice ${INV2}`)
      const form = editor('invoice')
      await expectTotal(form, 'paid', `(${usd(0)})`)
      await form.locator('input[placeholder="Summary (e.g. project name, description of invoice)"]').fill('Example Villa, stage one')
      await form.locator('tr[data-item="0"] input[type="number"]').nth(1).fill('400')
      await form.locator('button:has-text("Save changes")').click()
      await said(page, 'data-editor-message', `Changes saved: ${INV2}`)
      const saved = await one('select total::text as total, summary from invoices where invoice_number = $1', [INV2])
      if (Number(saved.total) !== 400 || saved.summary !== 'Example Villa, stage one') throw new Error(`saved as ${JSON.stringify(saved)}`)
    })

    await step('"Record payment" opens Money in with the invoice picked; once paid the invoice shows only under "All invoices"', async () => {
      await page.goto(`${h.baseUrl}/books/to-collect`)
      await row('data-invoice', INV2).waitFor()
      await press('data-invoice', INV2, 'Record payment')
      await page.waitForURL('**/books/money-in?invoice=*', { timeout: 15000 })
      const picker = page.locator('xpath=.//label[starts-with(normalize-space(text()[1]), "Pays invoice")]//select').first()
      await picker.waitFor()
      const chosen = await picker.evaluate((el) => el.options[el.selectedIndex]?.text ?? '')
      if (!chosen.startsWith(INV2)) throw new Error(`Money in has "${chosen}" picked`)
      const invoice = await one('select id::text as id from invoices where invoice_number = $1', [INV2])
      const paid = await A.admin.post('/api/books/money-in', { entry_date: today, money_account_id: acc.safe, category_id: cat.designFee, amount: 400, description: 'Example payment', project_id: villa.projectId, invoice_id: invoice.id })
      if (paid.status !== 201) throw new Error(`the payment was not saved: ${paid.status} ${JSON.stringify(paid.json)}`)
      await page.goto(`${h.baseUrl}/books/to-collect`)
      await row('data-invoice', INV).waitFor()
      if ((await row('data-invoice', INV2).count()) !== 0) throw new Error('a paid invoice is still listed under "Open only"')
      await page.locator('button:text-is("All invoices (2)")').click()
      await row('data-invoice', INV2).waitFor()
      if (!(await row('data-invoice', INV2).textContent()).includes('Paid')) throw new Error('the paid invoice does not say Paid')
      if ((await row('data-invoice', INV2).locator('button:text-is("Delete")').count()) !== 0 || (await row('data-invoice', INV2).locator('button:text-is("Record payment")').count()) !== 0) throw new Error('a paid invoice can be deleted or paid again')
      const refused = await A.admin.del(`/api/books/papers/invoices/${invoice.id}`)
      if (refused.status !== 400) throw new Error(`the server deleted an invoice with money on it: ${refused.status}`)
      await page.locator('button:text-is("Open only")').click()
      await row('data-invoice', INV2).waitFor({ state: 'detached' })
    })

    await step('Delete removes an invoice nothing was paid on', async () => {
      await press('data-invoice', INV, 'Delete')
      await row('data-invoice', INV).waitFor({ state: 'detached', timeout: 15000 })
      const left = await one('select count(*)::int as n from invoices where invoice_number = $1', [INV])
      if (left.n !== 0) throw new Error('the invoice is still in the database')
      // the estimate it was made from still names it, as in the demo
      await page.goto(`${h.baseUrl}/books/estimates`)
      await row('data-estimate', EST).locator(`text=Became invoice ${INV}`).waitFor()
      if ((await row('data-estimate', EST).locator('button:text-is("Turn into invoice")').count()) !== 0) throw new Error('the estimate can be turned into an invoice twice')
      await page.goto(`${h.baseUrl}/books/to-collect`)
    })

    // ---------------------------------------------------------------- the contracting fee invoice

    const card = page.locator('[data-fee-invoice]')
    const FEE = `EX-INV-${yy}-009`
    await step('the fee invoice card previews the fees of the project account, and "Round down to $5" takes the cents off', async () => {
      await page.goto(`${h.baseUrl}/books/to-collect`)
      await card.waitFor()
      const picker = card.locator('label:has-text("Project account") select')
      if ((await picker.evaluate((el) => el.options[el.selectedIndex]?.text ?? '')) !== 'Example Villa account (10%)') throw new Error('the project account is not picked')
      await card.locator('text=10% on site cost').first().waitFor({ timeout: 15000 })
      const words = async () => (await card.textContent()).replace(/\s+/g, ' ')
      if (!(await words()).includes(`$${usd(52)}`)) throw new Error('the preview does not show the fee of 52.00')
      await card.locator('label:has-text("From") input').fill(today)
      await card.locator('label:has-text("To") input').fill(today)
      if (!(await words()).includes(`$${usd(52)}`)) throw new Error('the fee is not in the dates picked')
      await card.locator('button:text-is("Round down to $5")').click()
      if ((await card.locator('label:has-text("Discount (USD)") input').inputValue()) !== '2') throw new Error(`the discount is ${await card.locator('label:has-text("Discount (USD)") input').inputValue()}`)
      await card.locator(`button:text-is("Pay it: move $${usd(50)} from Example Villa account to Nextudio")`).waitFor()
      const pdf = await download(() => card.locator('button:text-is("Save invoice as PDF")').click())
      if (!isPdf(pdf, 'Example Villa')) throw new Error(`the fee invoice was saved as ${pdf.name} (${pdf.bytes.length} bytes)`)
    })

    await step('"Make it official" saves the fee invoice under the next invoice number and lists it among the invoices', async () => {
      await card.locator(`button:text-is("Make it official (save ${FEE})")`).click()
      await card.locator('[data-official]', { hasText: `Official invoice ${FEE} saved · $${usd(50)}` }).waitFor({ timeout: 20000 })
      await row('data-invoice', FEE).waitFor({ timeout: 15000 })
      const saved = await one('select i.total::text as total, f.invoice_number, f.cancelled_at from invoices i join books_paper_details d on d.invoice_id = i.id join books_fee_invoices f on f.id = d.fee_invoice_id where i.invoice_number = $1', [FEE])
      if (!saved || Number(saved.total) !== 50 || saved.invoice_number !== FEE || saved.cancelled_at !== null) throw new Error(`saved as ${JSON.stringify(saved)}`)
      if ((await row('data-invoice', FEE).locator('button:text-is("Record payment")').count()) !== 0) throw new Error('a fee invoice offers "Record payment": it is paid by moving the fees')
      const again = await A.admin.post(`/api/books/papers/fee-card/${villa.projectId}/official`, { from: today, to: today, discount: 0 })
      if (again.status !== 400) throw new Error(`the same fees were made official twice: ${again.status}`)
    })

    await step('"Pay it" opens Transfers filled in to move the earned fees from the project account to Nextudio', async () => {
      await card.locator(`button:text-is("Pay it: move $${usd(50)} from Example Villa account to Nextudio")`).click()
      await page.waitForURL('**/books/transfers**', { timeout: 15000 })
      await page.waitForSelector('main h1:text-is("Transfers")')
      await page.waitForFunction((number) => [...document.querySelectorAll('main input, main textarea')].some((el) => el.value.includes(number)), FEE, { timeout: 15000 })
      const amounts = await page.locator('main input[type="number"]').evaluateAll((list) => list.map((el) => el.value))
      if (!amounts.some((value) => Number(value) === 50)) throw new Error(`the amount is not filled in: ${JSON.stringify(amounts)}`)
      const moved = await one("select count(*)::int as n from books_entries where kind = 'fee_move'")
      if (moved.n !== 0) throw new Error('money moved by itself')
    })

    await step('Delete on the invoice of a fee invoice cancels it: its fees go back to the preview and its number is free again', async () => {
      await page.goto(`${h.baseUrl}/books/to-collect`)
      await row('data-invoice', FEE).waitFor()
      await press('data-invoice', FEE, 'Delete')
      await row('data-invoice', FEE).waitFor({ state: 'detached', timeout: 15000 })
      await card.locator(`button:text-is("Make it official (save ${FEE})")`).waitFor({ timeout: 15000 })
      const left = await one('select count(*)::int as n from books_fee_invoices where organization_id = $1 and cancelled_at is null', [A.orgId])
      if (left.n !== 0) throw new Error('the fee invoice is still official')
    })

    record('the browser reported no errors', errors.length === 0, errors.slice(0, 3).join(' | '))
    await browser.close()
    browser = null
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
    await h.checkEveryEntryBalances()
    await h.finish('every button, picker and field of the Estimates and Invoices screens works in a real browser.')
  } finally {
    if (browser) await browser.close().catch(() => undefined)
    fs.rmSync(SERVER_PUBLIC_DIR, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
