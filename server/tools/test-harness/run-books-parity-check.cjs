// Books (FEAT-08): the parity table. Every button, picker, field, heading and table of every screen of the admin's
// demo, and whether the same Books screen has the same one.
//
// It reads the two pages as a person sees them, in a browser:
//   - each screen as it opens;
//   - each screen again after pressing one button that only opens something (a form to edit a line, a statement,
//     a preview, the buttons of a saved paper...). Nothing is saved: every press starts from a freshly loaded page.
// A control the demo page has but hides in its viewer (it needs a host that can download files) is read too, and
// marked "hidden in the viewer".
//
// Nothing here connects to a database or reads server/.env. Both pages must already be running:
//   - the admin's demo viewer (outside the repository: books-import/demo-live/serve-demo.cjs, port 4200);
//   - Books on the in-memory server loaded from the same data (run-books-demo.cjs --port 4100) with a client in
//     front of it (in client/: BOOKS_API=http://localhost:4100 npx vite --port 5180 --strictPort).
//
// The table holds the wording of the admin's own screens, so it is printed and written only where --out says, and
// never inside the repository.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-parity-check.cjs --out <file.md outside the repo>
//        [--demo-url http://localhost:4200] [--books-url http://localhost:5180] [--only <screen,screen>]
// Exit code: 0 when Books has every control of the demo, 1 when one is missing.

const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const BROWSERS = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']
const LOGIN = { email: 'books-admin-1@example.test', password: 'books-test-password-1' }

// [the demo's own key of the screen, the screen's name, its Books address, the buttons that only open something]
const SCREENS = [
  ['dash', 'Dashboard', 'dashboard', []],
  ['in', 'Money in', 'money-in', ['Edit', 'Make receipt', 'Receipt ✓']],
  ['out', 'Money out', 'money-out', ['Edit', 'Make receipt', 'Receipt ✓']],
  ['tr', 'Transfers', 'transfers', ['Edit', 'Make receipt']],
  ['rcp', 'Receipts', 'vouchers', ['Open', 'Add a line']],
  ['stm', 'Statements', 'statements', []],
  ['proj', 'Projects', 'fees', []],
  ['cus', 'Customers', 'customers', ['Edit', 'Statement']],
  ['est', 'Estimates', 'estimates', ['+ New customer', '⊕ Add an item', '⊕ Add a discount', 'Preview', 'Edit']],
  ['inv', 'Invoices', 'to-collect', ['+ New customer', '⊕ Add an item', '⊕ Add a discount', 'Preview', 'Edit', 'Record payment']],
  ['sup', 'Suppliers', 'suppliers', ['Edit', 'Statement']],
  ['emp', 'Employees', 'employees', ['Edit', 'Pay salary', 'Statement']],
  ['par', 'Partners', 'partners', ['Statement']],
  ['acc', 'Accounts', 'accounts', ['Preview statement', 'Full #### statement (locked)']],
  ['rep', 'Reports', 'reports', ['Profit and loss', 'Balance sheet', 'Cash flow', 'Account balances', 'General ledger']],
  ['close', 'Month close', 'month-close', []],
  ['set', 'Settings', 'settings', []],
]

function readArguments(argv) {
  const values = {}
  for (let index = 0; index < argv.length; index++) {
    if (['--out', '--demo-url', '--books-url', '--only'].includes(argv[index]) && argv[index + 1] !== undefined) values[argv[index]] = argv[++index]
    else return null
  }
  return values
}

// Runs inside the page: every control under the root, as "kind\tlabel" with how many there are
function readControls(selector) {
  const root = document.querySelector(selector)
  if (!root) return null
  const clean = (text) => (text || '').replace(/\s+/g, ' ').trim()
  // on the screen: not hidden, and not inside a closed part of it
  const shown = (el) => (typeof el.checkVisibility === 'function' ? el.checkVisibility() : true) && (el.offsetParent !== null || el.getClientRects().length > 0)
  // the words of an element without those of the pickers, fields and buttons inside it
  const wordsOf = (el) => {
    const copy = el.cloneNode(true)
    copy.querySelectorAll('input,select,textarea,datalist,button').forEach((inner) => inner.remove())
    return clean(copy.textContent)
  }
  // a control the page has but keeps hidden itself (not one inside a closed part of the screen)
  const heldBack = (el) => el.hasAttribute('hidden') && el.parentElement !== null && shown(el.parentElement)
  const labelOf = (el) => {
    const label = el.closest('label')
    if (label) return wordsOf(label)
    // a picker with no words beside it is told by its first choice
    if (el.tagName === 'SELECT') return el.options.length > 0 ? `(no name; first choice: ${clean(el.options[0].textContent)})` : ''
    return clean(el.getAttribute('aria-label') || el.getAttribute('placeholder') || '')
  }
  const found = new Map()
  const add = (kind, label, hidden) => {
    if (!label && kind !== 'field' && kind !== 'picker') return
    const key = `${kind}\t${label}`
    const before = found.get(key) ?? { count: 0, hidden: true }
    found.set(key, { count: before.count + 1, hidden: before.hidden && hidden })
  }
  for (const el of root.querySelectorAll('h1,h2,h3')) if (shown(el)) add('heading', wordsOf(el), false)
  for (const el of root.querySelectorAll('button,a[href],input[type=submit],summary')) {
    if (shown(el)) add('button', clean(el.textContent || el.value), false)
    else if (heldBack(el)) add('button', clean(el.textContent || el.value), true)
  }
  for (const el of root.querySelectorAll('select')) {
    if (!shown(el)) continue
    add('picker', labelOf(el), false)
    // its choices, in their order
    add('choices', `${labelOf(el)}: ${[...el.options].map((option) => clean(option.textContent)).join(' / ')}`, false)
  }
  for (const el of root.querySelectorAll('input:not([type=submit]):not([type=hidden]),textarea')) {
    if (shown(el) || (el.type === 'file' && el.parentElement && shown(el.parentElement))) add('field', `${labelOf(el)} [${el.tagName === 'TEXTAREA' ? 'text box' : el.type}]`, false)
  }
  // a table is told by its first row (a list drawn as a grid is a table too)
  for (const el of root.querySelectorAll('table,[role=table]')) {
    if (!shown(el)) continue
    const first = el.matches('table') ? el.querySelector('tr') : el.querySelector('[role=row]')
    add('table', [...(first?.children ?? [])].map((cell) => clean(cell.textContent)).join(' | '), false)
  }
  return [...found].map(([key, value]) => ({ key, ...value }))
}

// Runs inside the page: presses the first button with exactly this label (a # in the label stands for any digit);
// false when there is none
function pressFirst({ selector, label }) {
  const root = document.querySelector(selector)
  const clean = (text) => (text || '').replace(/\s+/g, ' ').trim()
  const shown = (el) => (typeof el.checkVisibility === 'function' ? el.checkVisibility() : true) && (el.offsetParent !== null || el.getClientRects().length > 0)
  const same = (text) => text === label || text.replace(/\d/g, '#') === label
  const button = root && [...root.querySelectorAll('button,a[href],summary')].find((el) => shown(el) && !el.disabled && same(clean(el.textContent)))
  if (!button) return false
  button.click()
  return true
}

async function openDemo(context, url, key) {
  const page = await context.newPage()
  await page.goto(url)
  await page.waitForSelector(`aside button[data-v="${key}"]`, { timeout: 20000 })
  await page.waitForTimeout(1500)
  await page.click(`aside button[data-v="${key}"]`)
  await page.waitForTimeout(1200)
  return page
}

async function openBooks(context, url, address) {
  const page = await context.newPage()
  await page.goto(`${url}/books/${address}`)
  // either the screen (signed in already) or the sign-in form comes up
  await page.waitForSelector('main h1, input[type="password"]', { timeout: 30000 })
  if (await page.locator('input[type="password"]').count()) {
    await page.fill('input[type="email"]', LOGIN.email)
    await page.fill('input[type="password"]', LOGIN.password)
    await page.click('button[type="submit"]')
    await page.waitForSelector('input[type="password"]', { state: 'detached', timeout: 30000 })
    await page.goto(`${url}/books/${address}`)
    await page.waitForSelector('main h1', { timeout: 30000 })
  }
  await settled(page)
  return page
}

// Waits until the Books screen has what it loads: nothing is being fetched and nothing says "Loading"
async function settled(page) {
  await page.waitForLoadState('networkidle').catch(() => {})
  await page.waitForFunction(() => !/\bLoading\b/.test(document.querySelector('main')?.innerText ?? ''), null, { timeout: 30000 }).catch(() => {})
  await page.waitForTimeout(1500)
}

// The tests that name a control: the files of the in-memory screen tests whose text has its label
function testFiles() {
  const folder = __dirname
  return fs.readdirSync(folder).filter((name) => /^run-books-(ui|screens-[a-z])-test\.cjs$/.test(name)).map((name) => ({ name, text: fs.readFileSync(path.join(folder, name), 'utf8') }))
}

async function main() {
  const args = readArguments(process.argv.slice(2))
  if (!args || !args['--out']) {
    console.error('Usage: node server/tools/test-harness/run-books-parity-check.cjs --out <file.md outside the repo> [--demo-url <url>] [--books-url <url>] [--only <screen,screen>]')
    process.exit(2)
  }
  const out = path.resolve(args['--out'])
  if (out.startsWith(REPO_ROOT + path.sep)) {
    console.error('The table holds the wording of the admin\'s own screens: give --out a file outside the repository.')
    process.exit(2)
  }
  const demoUrl = (args['--demo-url'] || 'http://localhost:4200').replace(/\/$/, '')
  const booksUrl = (args['--books-url'] || 'http://localhost:5180').replace(/\/$/, '')
  const only = args['--only'] ? args['--only'].split(',') : null
  const tests = testFiles()
  const testedBy = (label) => {
    const words = label.replace(/ \[[a-z ]+\]$/, '').replace(/×\d+$/, '').trim()
    const names = words.length < 3 ? [] : tests.filter((test) => test.text.includes(words)).map((test) => test.name)
    return names.length > 0 ? names.join(', ') : 'this check (it is there, and opens the same)'
  }

  const browser = await chromium.launch({ executablePath: BROWSERS.find((file) => fs.existsSync(file)), headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  // sign in to Books once: the next pages of this context are signed in already
  await (await openBooks(context, booksUrl, 'dashboard')).close()

  const rows = []
  const missing = []
  const extra = []
  // Kept on purpose: no two invoices have one number. The demo has two under one number; Books shows the second with
  // "(2)" after it. A control that differs by nothing else is the same control, and the table says so.
  const SECOND = / \(2\)/g
  const RULE = 'yes, with "(2)" after the number of the second of two invoices (kept rule: no two invoices with one number)'
  let ruled = 0
  const compare = (screen, where, demo, books, known) => {
    const has = new Map((books ?? []).map((item) => [item.key, item]))
    const wanted = new Set((demo ?? []).map((item) => item.key))
    const bySecond = new Map((books ?? []).filter((item) => item.key.includes(' (2)') && !wanted.has(item.key)).map((item) => [item.key.replace(SECOND, ''), item]))
    const explained = new Set()
    for (const item of demo ?? []) {
      if (known.demo.has(item.key)) continue
      const [kind, label] = item.key.split('\t')
      const there = has.get(item.key)
      const second = there ? null : bySecond.get(item.key)
      if (second) { explained.add(second.key); ruled += 1 }
      rows.push({ screen, where, kind, label, count: item.count, hidden: item.hidden, books: there ? 'yes' : second ? RULE : 'NO', tested: there || second ? testedBy(label) : '' })
      if (!there && !second) missing.push(`${screen} · ${where} · ${kind}: ${label}`)
    }
    for (const item of books ?? []) {
      if (known.books.has(item.key) || wanted.has(item.key) || explained.has(item.key)) continue
      const [kind, label] = item.key.split('\t')
      extra.push(`${screen} · ${where} · ${kind}: ${label}`)
    }
  }

  for (const [key, name, address, openers] of SCREENS) {
    if (only && !only.includes(key) && !only.includes(address)) continue
    const demoPage = await openDemo(context, demoUrl, key)
    const booksPage = await openBooks(context, booksUrl, address)
    const demo = await demoPage.evaluate(readControls, `#v-${key}`)
    const books = await booksPage.evaluate(readControls, 'main')
    compare(name, 'as it opens', demo, books, { demo: new Set(), books: new Set() })
    await demoPage.close()
    await booksPage.close()
    const known = { demo: new Set((demo ?? []).map((item) => item.key)), books: new Set((books ?? []).map((item) => item.key)) }
    for (const opener of openers) {
      const demoAgain = await openDemo(context, demoUrl, key)
      const pressedDemo = await demoAgain.evaluate(pressFirst, { selector: `#v-${key}`, label: opener })
      if (!pressedDemo) { await demoAgain.close(); continue }
      await demoAgain.waitForTimeout(1500)
      // the demo opens some things on another of its screens (a receipt form, a transfer form): read the one shown
      const shownKey = await demoAgain.evaluate(() => [...document.querySelectorAll('section[id^="v-"]')].find((el) => el.offsetParent !== null)?.id ?? null)
      const demoAfter = await demoAgain.evaluate(readControls, shownKey ? `#${shownKey}` : `#v-${key}`)
      await demoAgain.close()
      const booksAgain = await openBooks(context, booksUrl, address)
      const pressedBooks = await booksAgain.evaluate(pressFirst, { selector: 'main', label: opener })
      if (pressedBooks) { await booksAgain.waitForTimeout(500); await settled(booksAgain) }
      const booksAfter = pressedBooks ? await booksAgain.evaluate(readControls, 'main') : []
      await booksAgain.close()
      const moved = shownKey && shownKey !== `v-${key}`
      compare(name, `after "${opener}"`, demoAfter, booksAfter, moved ? { demo: new Set(), books: new Set() } : known)
    }
    console.log(`[parity] ${name}: read`)
  }
  await browser.close()

  const cell = (text) => String(text).replace(/\|/g, '\\|')
  const lines = ['# Books and the admin\'s demo: every control', '', `Demo ${demoUrl} against Books ${booksUrl}.`, '', `${rows.length} controls of the demo; ${rows.length - missing.length} are in Books (${ruled} of them with the "(2)" of the kept rule), ${missing.length} are not.`, '']
  let screen = ''
  for (const row of rows) {
    if (row.screen !== screen) {
      screen = row.screen
      lines.push('', `## ${screen}`, '', '| Where | Kind | Control in the demo | How many | In Books | Tested by |', '|---|---|---|---|---|---|')
    }
    lines.push(`| ${cell(row.where)} | ${row.kind} | ${cell(row.label)}${row.hidden ? ' (hidden in the viewer)' : ''} | ${row.count} | ${row.books} | ${cell(row.tested)} |`)
  }
  if (extra.length > 0) lines.push('', '## In Books only', '', ...extra.map((line) => `- ${line}`))
  fs.writeFileSync(out, lines.join('\n') + '\n')

  console.log(`[parity] ${rows.length - missing.length} of ${rows.length} controls of the demo are in Books (${ruled} of them with the "(2)" of the kept rule)`)
  for (const line of missing) console.log(`  not in Books: ${line}`)
  console.log(`[parity] ${extra.length} controls are in Books only`)
  for (const line of extra) console.log(`  Books only: ${line}`)
  console.log(`[parity] table written to ${out}`)
  process.exit(missing.length > 0 ? 1 : 0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
