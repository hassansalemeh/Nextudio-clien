// Books (FEAT-08): the admin's demo page, run as it is, as the source of an import. Zero production connection.
//
// The admin's demo is one HTML page that keeps its saved lines in a small database and reads the year's books from
// a sheets file. A copy of the page and of its saved data (pulled by hand) sits in a folder OUTSIDE the repository.
// This file opens that page without a browser (jsdom, installed in that folder, never in the repo), gives it its
// own saved data, and asks the page itself for everything Books needs:
//
//   - the sheets the import reads (the same contract as the demo's export file, see import/workbook.ts), built from
//     the page's own ledger, accounts, invoices, suppliers, employees, partners and settings;
//   - the receipts and payment vouchers saved in the demo;
//   - the figures the demo's dashboard is built from, and every screen as the demo draws it (for the check in
//     run-books-demo-check.cjs).
//
// Nothing here knows a name, a code or an amount: all of it is read from the page while it runs. Nothing is written
// to disk, and nothing here opens a network or a database connection: the page's own "fetch" and its database are
// replaced by the files of the folder.

const fs = require('fs')
const path = require('path')

const SCREENS = ['dash', 'in', 'out', 'tr', 'proj', 'cus', 'sup', 'emp', 'par', 'acc', 'rep', 'close', 'inv', 'est', 'rcp', 'stm', 'set']
const COLLECTIONS = ['entries', 'settings', 'hedits', 'invoices', 'projects', 'employees', 'customers', 'suppliers', 'receipts']

const lines = (file) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line))
    : []

// The files a demo folder must hold: the page, the sheets it fetches and the lines saved in its database
function demoFiles(folder) {
  const page = fs.readdirSync(folder).filter((name) => /\.html$/i.test(name))
  const sheets = fs.readdirSync(folder).filter((name) => /sheets.*\.json$/i.test(name))
  if (page.length !== 1) throw new Error(`Expected one .html page in ${folder}, found ${page.length}`)
  if (sheets.length !== 1) throw new Error(`Expected one "...sheets....json" file in ${folder}, found ${sheets.length}`)
  return { page: path.join(folder, page[0]), sheets: path.join(folder, sheets[0]) }
}

// Opens the page and waits until it has read its books. `ask(code)` runs code inside the page's own script, where
// its functions and its data are in reach.
async function openDemo(folder) {
  let jsdom
  try {
    jsdom = require(require.resolve('jsdom', { paths: [folder] }))
  } catch {
    throw new Error(`jsdom is not installed in ${folder}. Run there (outside the repository): npm i jsdom@24`)
  }
  const files = demoFiles(folder)
  const source = fs.readFileSync(files.page, 'utf8')
  // the page's script is one block: a small door is left open at its end, in memory only
  const scriptEnd = source.lastIndexOf('</script>')
  const blockEnd = source.lastIndexOf('}', scriptEnd)
  if (scriptEnd < 0 || blockEnd < 0) throw new Error('The demo page has no script block to read')
  const html = `${source.slice(0, blockEnd)};window.__ask=(code)=>eval(code);\n${source.slice(blockEnd)}`
  const sheets = fs.readFileSync(files.sheets, 'utf8')
  const saved = Object.fromEntries(COLLECTIONS.map((name) => [name, lines(path.join(folder, `db-${name}.jsonl`))]))

  const errors = []
  const virtualConsole = new jsdom.VirtualConsole()
  virtualConsole.on('jsdomError', (error) => errors.push(error.message))
  const dom = new jsdom.JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'https://demo.invalid/',
    virtualConsole,
    beforeParse(window) {
      window.fetch = async () => ({ ok: true, json: async () => JSON.parse(sheets) })
      const snapshot = (name) => ({ docs: (saved[name] ?? []).map((doc) => ({ id: doc.id, data: () => doc.data })) })
      const one = (name, id) => {
        const doc = (saved[name] ?? []).find((entry) => entry.id === id)
        return { exists: !!doc, data: () => doc && doc.data }
      }
      // What the page saves (a line typed into one of its forms) is kept in memory only, never in the admin's files,
      // and the page is told, as its shared database would tell it
      const listeners = []
      const tell = (name) => setTimeout(() => listeners.filter((listener) => listener.name === name).forEach((listener) => listener.callback(listener.id === undefined ? snapshot(name) : one(name, listener.id))), 0)
      const database = {
        collection: (name) => ({
          onSnapshot: (callback) => {
            listeners.push({ name, callback })
            setTimeout(() => callback(snapshot(name)), 0)
            return () => {}
          },
        }),
        doc: (docPath) => {
          const [name, id] = docPath.split('/')
          return {
            onSnapshot: (callback) => {
              listeners.push({ name, id, callback })
              setTimeout(() => callback(one(name, id)), 0)
              return () => {}
            },
            set: async (data) => {
              saved[name] = (saved[name] ?? []).filter((entry) => entry.id !== id).concat({ id, data })
              tell(name)
            },
            delete: async () => {
              saved[name] = (saved[name] ?? []).filter((entry) => entry.id !== id)
              tell(name)
            },
          }
        },
      }
      window.claude = { use: async (kind) => (kind === 'db' ? database : null) }
      window.HTMLCanvasElement.prototype.getContext = () => null
      window.scrollTo = () => {}
    },
  })
  const { window } = dom
  const ask = (code) => window.__ask(code)
  const ready = () => {
    try {
      return typeof window.__ask === 'function' && ask(`!!hist() && E.length === ${saved.entries.length} && RC.length === ${saved.receipts.length} && PJ.length === ${saved.projects.length}`)
    } catch {
      return false
    }
  }
  for (let waited = 0; !ready(); waited += 100) {
    if (waited > 30000) throw new Error(`The demo page did not finish loading its data${errors.length > 0 ? ` (${errors[0]})` : ''}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  // one more turn, so that what the page draws after its last snapshot is drawn
  await new Promise((resolve) => setTimeout(resolve, 300))
  return { window, ask, saved, close: () => window.close() }
}

// Runs inside the page (its text is handed to `ask`): every name below that is not declared here is the page's own.
/* eslint-disable no-undef */
function pageSheets() {
  const yes = (value) => (value ? 'yes' : 'no')
  // The ledger line by line, as the page posts it (each debit next to its credit, the year's lines before the
  // typed ones), days in order: the page's own list is sorted by account code, which loses the order of a day.
  // Books keeps the order it is given, so its statements list a day's lines as the demo does.
  // While the page posts, each line it posts is noted, so that every posting knows the line it came from.
  const sortOf = Array.prototype.sort
  const counterOf = cpart
  const posted = []
  const linesPosted = []
  try {
    Array.prototype.sort = function () {
      return this
    }
    cpart = function (line, own) {
      linesPosted.push(line)
      return counterOf(line, own)
    }
    GLc = null
    posted.push(...GL())
  } finally {
    Array.prototype.sort = sortOf
    cpart = counterOf
    GLc = null
  }
  const openings = ALLACC.filter((account) => account.open26).length * 2
  if ((posted.length - openings) % 2 !== 0 || posted.length < openings + linesPosted.length * 2) throw new Error('The page posts its ledger otherwise than this reader expects')

  // How the page itself reads one line: its dashboard code is run on that line alone. On a company account that
  // gives the side it counts the line on (money in, money out or neither) and the name it gives it by category;
  // on a project's own account the name it gives it, which its client money table sorts into opening, received,
  // paid out, moved to the company or put back (the same tests as that table's code).
  const PLUG = 'Small book corrections'
  const readLine = (line) => {
    const [savedHistory, savedTyped] = [HIST, E]
    try {
      HIST = line.e ? [] : [line]
      E = line.e ? [line.e] : []
      const company = isNX(line.acc)
      const read = company ? catMonth(line.date.slice(0, 7)) : catProj(line.date.slice(0, 7), 'allp')
      const names = Object.keys(line.amt > 0 ? read.in : read.out).filter((name) => name !== PLUG)
      const label = names[0] || null
      if (company) return { counted: label === null ? 'none' : line.amt > 0 ? 'in' : 'out', label: label || line.type || null }
      if (label === null) return { counted: null, label: line.type || null }
      if (line.amt > 0) return { counted: label === 'Opening balance' ? 'opening' : /^Transfer in/.test(label) ? 'put_back' : 'received', label }
      return { counted: /^Transfer out/.test(label) || /^\S+ (fee taken|design fee)$/.test(label) ? 'moved' : 'paid_out', label }
    } finally {
      HIST = savedHistory
      E = savedTyped
    }
  }
  // after the lines come the fees charged on site costs, in the page's own order: each knows the site cost it is for
  const fees = EA().filter((entry) => entry.kind === 'fee')
  const reads = posted.map((posting, index) => {
    if (index < openings) return { part: null, counted: null, label: null, line: null, feeOf: null }
    const at = (index - openings) >> 1
    const line = linesPosted[at]
    // the page shows the fees with the lines typed after its books were closed
    if (!line) {
      const fee = fees[at - linesPosted.length] || {}
      return { part: String(fee.id || '').startsWith('hf-') ? 'calculated' : 'typed', counted: null, label: posting.type || null, line: fee.id || null, feeOf: String(fee.id || '').startsWith('hf-') ? String(fee.id).slice(3) : fee.parent || fee.src || null }
    }
    return { part: line.e ? 'typed' : 'history', ...readLine(line), line: line.e ? line.e.id : line.key || null, feeOf: null }
  })
  const ledger = posted.map((posting, index) => ({ posting, index, read: reads[index] })).sort((a, b) => a.posting.date.localeCompare(b.posting.date) || a.index - b.index)
  // what the page's own monthly figures hold on top of its lines
  const corrections = catMonths()
    .map((month) => {
      const read = catMonth(month)
      return [month, read.in[PLUG] || 0, read.out[PLUG] || 0]
    })
    .filter((row) => row[1] !== 0 || row[2] !== 0)
    .sort((a, b) => a[0].localeCompare(b[0]))
  const kept = typeof KEPT === 'object' && KEPT ? KEPT : {}
  const history = hist()
  const list = invoices()
  // the customer card the page counts an invoice on (it has its own table of other spellings of a customer's name)
  const cards = new Map(customers().map((card) => [norm(card.name), card.name]))
  const cardOf = (invoice) => cards.get(cuKey(invoice.client)) || cards.get(cuKey(invoice.billto)) || invoice.client || null
  const cardName = (client) => (client ? cards.get(cuKey(client)) || client : null)
  const documents = list.map((invoice) => ({ invoice, doc: ivDoc(invoice) }))
  const partnerLines = PTN.map(([name, code]) => ({ name, code, lines: ptLines(name) }))
  const sum = (values) => r2(values.reduce((total, value) => total + value, 0))
  const months = monthly()
  const monthRows = Array.isArray(months) ? months.map((row) => (Array.isArray(row) ? row : [row.m ?? row.month, row.in ?? row.i, row.out ?? row.o])) : Object.entries(months).map(([month, value]) => [month, value[0], value[1]])
  const start = typeof START === 'string' ? START : ''
  const bankDetails = typeof BANK0 === 'string' ? BANK0 : ''
  return [
    {
      sheet: 'Money accounts',
      data: [['id', 'name', 'code', 'opening', 'closing (locked books)', 'balance today', 'client money kept', 'statement sheet', 'note'], ...NX.map((a) => [a.id, a.name, a.code, a.open26 || 0, a.close, bal(a.id), kept[a.id] ?? null, a.sheet || null, a.note || null])],
    },
    {
      sheet: 'Project accounts',
      data: [['id', 'name', 'code', 'client', 'opening', 'closing (locked books)', 'balance today', 'contracting fee %', 'statement sheet'], ...SAall.map((a) => [a.id, a.name, a.code, a.client || null, a.open26 || 0, a.close, bal(a.id), pctOf(a.id) ? String(pctOf(a.id)) : null, a.sheet || null])],
    },
    { sheet: 'Ledger codes', data: [['key', 'code', 'name'], ...Object.entries(KCODE).map(([key, account]) => [key, account.code, account.name])] },
    { sheet: 'Money-in types', data: [['type', 'account code'], ...INT.map(([type, code]) => [type, code])] },
    { sheet: 'Money-out categories', data: [['category', 'account code'], ...OUTT.map(([category, code]) => [category, code])] },
    {
      sheet: 'Partner accounts',
      data: [
        ['partner', 'code', 'lines', 'taken', 'put in', 'net taken'],
        ...partnerLines.map((partner) => {
          const taken = sum(partner.lines.filter((line) => line.amt < 0).map((line) => -line.amt))
          const putIn = sum(partner.lines.filter((line) => line.amt > 0).map((line) => line.amt))
          return [partner.name, partner.code, partner.lines.length, taken, putIn, r2(taken - putIn)]
        }),
      ],
    },
    {
      sheet: 'Partner lines',
      data: [['partner', 'date', 'account id', 'project', 'type', 'description', 'amount (+ put in / - taken)'], ...partnerLines.flatMap((partner) => partner.lines.map((line) => [partner.name, line.date, line.acc, line.project || null, line.type || null, line.desc || null, line.amt]))],
    },
    // (a project's client is named as the customer card the page lists the project on, like an invoice's client)
    { sheet: 'Projects and clients', data: [['project', 'client'], ...projs().map((name) => [name, cardName(CL0[name] || (PJ.find((project) => project.name === name) || {}).client || null)])] },
    { sheet: 'DB projects', data: [['name', 'type', 'pct', 'client'], ...PJ.map((project) => [project.name, project.type || null, project.pct || null, project.client || null])] },
    {
      sheet: 'Company details',
      data: [
        ['field', 'value'],
        ['name', CO.name],
        ...(CO.lines || []).map((line, index) => [`address line ${index + 1}`, line]),
        ['phone', CO.phone || null],
        ['mobile', CO.mobile || null],
        ['website', CO.web || null],
        ['VAT number', typeof VATNO === 'string' ? VATNO : null],
        ['footer', typeof FOOT0 === 'string' ? FOOT0 : null],
        ['bank details', bankDetails || null],
      ],
    },
    {
      sheet: 'Suppliers 2026',
      data: [['code', 'name', 'service', 'projects', 'paid in 2026 books', 'paid since (demo entries)', 'email', 'phone', 'note'], ...suppliers().map((s) => [s.code || null, s.name, s.service || null, (s.projects || []).join(', ') || null, s.paid || 0, s.since || 0, s.email || null, s.phone || null, s.note || null])],
    },
    {
      sheet: 'Employees 2026',
      data: [
        ['code', 'name', 'paid in 2026', 'salary payments', 'last paid', 'paid since (demo entries)', 'role', 'status', 'monthly salary', 'start date', 'phone', 'NSSF number'],
        ...employees().map((e) => [e.code || null, e.name, e.paid || 0, e.n || 0, e.last || null, e.since || 0, e.role || null, e.status || null, +e.salary || 0, e.start || null, e.phone || null, e.nssf || null]),
      ],
    },
    // what the page says about where its lists came from (it names the number in a sentence of its own)
    { sheet: 'Source facts', data: [['fact', 'value'], ['wave customers', typeof WCU === 'object' && WCU ? WCU.length : null]] },
    { sheet: 'Service providers', data: [['name', 'service', 'category', 'monthly fee'], ...MCT.map((provider) => [provider.name, provider.service || null, provider.cat || null, provider.fee || 0])] },
    {
      sheet: 'General ledger',
      data: [
        ['date', 'account code', 'account name', 'debit', 'credit', 'counter code', 'counter name', 'account id', 'project', 'who', 'type', 'description', 'opening entry', 'part', 'counted', 'label', 'line', 'fee of'],
        ...ledger.map(({ posting: p, read }) => [p.date, p.code, p.name, p.dr, p.cr, p.ctr.code, p.ctr.name, p.acc, p.project || null, p.who || null, p.type || null, p.desc || null, p.op ? 1 : null, read.part, read.counted, read.label, read.line, read.feeOf]),
      ],
    },
    {
      sheet: '2026 book lines',
      data: [['key', 'account id', 'date', 'kind', 'type', 'project', 'who', 'description', 'amount', 'mirror'], ...history.map((h) => [h.key, h.acc, h.date, h.kind, h.type || null, h.project || null, h.who || null, h.desc || null, h.amt, yes(h.mirror)])],
    },
    { sheet: 'DB entries', data: [['id', 'kind', 'date', 'amount', 'account', 'from', 'to', 'type', 'project', 'who', 'desc', 'parent'], ...E.map((e) => [e.id, e.kind, e.date, +e.amount, e.account || null, e.from || null, e.to || null, e.type || null, e.project || null, e.who || null, e.desc || null, e.parent || null])] },
    { sheet: 'DB month locks', data: [[start ? `Books before the open start date ${start} are locked.` : 'No open start date.']] },
    // (an invoice names its client as the customer card the page counts it on)
    {
      sheet: 'Invoices',
      data: [
        ['id', 'no', 'Wave no', 'kind', 'date', 'client', 'project', 'total', 'paid total', 'written off', 'open', 'note', 'client shown'],
        ...list.map((i) => [i.id, i.no, i.wave || null, i.kind, i.date || null, cardOf(i), i.project || null, i.total, i.paid, i.off || 0, Math.max(i.open, 0), i.note || null, i.client || null]),
      ],
    },
    { sheet: 'Open invoices', data: [['no', 'open'], ...list.filter((i) => i.open > 0).map((i) => [i.no, i.open])] },
    {
      sheet: 'Wave invoices',
      data: [
        ['invoice no', 'Wave no', 'date', 'payment due', 'bill to', 'client email', 'summary / subject', 'subtotal', 'discount', 'VAT', 'total', 'notes / terms', 'discount name'],
        ...documents.map(({ invoice, doc }) => [invoice.no, invoice.wave || null, doc.date || null, doc.due || null, doc.client || null, doc.email || null, doc.sub || null, doc.st, doc.da, doc.vat, doc.total, doc.memo || null, (doc.disc && doc.disc.n) || null]),
      ],
    },
    {
      sheet: 'Wave invoice lines',
      data: [
        ['invoice no', 'Wave no', 'line', 'service', 'description', 'qty', 'unit price', 'amount', 'VAT'],
        ...documents.flatMap(({ invoice, doc }) => (doc.items || []).map((item, index) => [invoice.no, invoice.wave || null, index + 1, item.s || null, item.d || null, +item.q || 0, +item.p || 0, r2((+item.q || 0) * (+item.p || 0)), yes(item.vat)])),
      ],
    },
    {
      sheet: 'Customers',
      data: [
        ['code', 'name', 'projects', 'contact', 'email', 'phone', 'address', 'invoiced', 'paid', 'still to pay'],
        ...customers().map((c) => [c.code || null, c.name, (c.projects || []).join(', ') || null, c.contact || null, c.email || null, c.phone || null, c.address || null, c.invoiced || 0, c.paid || 0, c.open || 0]),
      ],
    },
    { sheet: 'Monthly 2026', data: [['month', 'money in', 'money out'], ...monthRows] },
    { sheet: 'Monthly corrections', data: [['month', 'money in', 'money out'], ...corrections] },
    // the statement sheet of each account, as the page keeps it from the admin's workbook (the accounts above name it)
    ...[...NX, ...SAall]
      .map((a) => (a.sheet && typeof XL !== 'undefined' && XL ? XL.find((one) => one[0] === a.sheet) : null))
      .filter(Boolean)
      .map((one) => ({ sheet: one[0], data: one[1].map((row) => row || []) })),
  ]
}

// The receipts and payment vouchers saved in the demo, without their pictures
function pageReceipts() {
  return RC.map((r) => ({ id: r.id, number: r.no, kind: r.kind, date: r.date, account: r.account || null, total: +r.total || 0, party: r.party || '', signedBy: r.sname || '', project: r.project || '', category: r.category || '', service: r.service || '', phone: r.phone || '', signature: r.sig1 || '', companySignature: r.sig2 || '', entry: r.entry || null, transfer: !!r.tr, items: (r.items || []).map((item) => ({ amount: +item.a || 0, description: item.d || '' })) }))
}
/* eslint-enable no-undef */

// The sheets of the import, with the few words the page prints under an account's name on its screens kept as that
// account's note.
function sheetsFromDemo(demo) {
  const sheets = JSON.parse(demo.ask(`JSON.stringify((${pageSheets.toString()})())`))
  const notes = new Map()
  for (const screen of SCREENS) {
    for (const table of readScreen(demo, screen).filter((item) => item.type === 'table')) {
      for (const row of table.rows) {
        const cell = row.cells[0]
        if (!cell || !cell.note || row.total) continue
        const mine = notes.get(cell.text) ?? []
        if (!mine.includes(cell.note)) notes.set(cell.text, [...mine, cell.note])
      }
    }
  }
  for (const sheet of sheets.filter((one) => one.sheet === 'Money accounts' || one.sheet === 'Project accounts')) {
    const nameAt = sheet.data[0].indexOf('name')
    sheet.data[0].push('note')
    for (const row of sheet.data.slice(1)) row.push((notes.get(row[nameAt]) ?? []).join(' · ') || null)
  }
  // Client money of a project that the page says is still in one of the company's accounts: the amount and the
  // account are in the words under the project account's name ("... + $X still in <account>"); the short name the
  // page gives the project is in its dashboard tile ("less <name> $X and <name> $Y still in <account>").
  const amountOf = (text) => Number(String(text).replace(/[$,]/g, ''))
  const shortNames = new Map()
  for (const tile of readScreen(demo, 'dash').filter((item) => item.type === 'tile')) {
    for (const note of tile.notes) {
      const said = /\bless (.+) still in /.exec(note)
      if (!said) continue
      for (const part of said[1].split(/,\s+|\s+and\s+/)) {
        const one = /^(.+?)\s+\$([\d,]+(?:\.\d+)?)$/.exec(part.trim())
        if (one) shortNames.set(amountOf(one[2]), one[1])
      }
    }
  }
  const projectAccounts = sheets.find((one) => one.sheet === 'Project accounts')
  if (projectAccounts) {
    const noteAt = projectAccounts.data[0].indexOf('note')
    projectAccounts.data[0].push('client money kept elsewhere', 'kept in', 'kept label')
    for (const row of projectAccounts.data.slice(1)) {
      const said = /\+ \$([\d,]+(?:\.\d+)?) still in ([^·]+)/.exec(row[noteAt] || '')
      if (said) row.push(amountOf(said[1]), said[2].trim(), shortNames.get(amountOf(said[1])) ?? null)
      else row.push(null, null, null)
    }
  }
  // The admin's own words on the page that Books shows too, kept as notes
  const screenNotes = []
  for (const item of readScreen(demo, 'par')) {
    const said = item.type === 'sentence' ? /at once \((.+?)\) are split equally/.exec(item.text) : null
    if (said) screenNotes.push(['partners shared lines', said[1]])
  }
  // how the page's cash flow report names the company's accounts: the words in brackets at the start of its note
  const cashFlowNote = demo.ask(`(function(){try{const before=REPS.r;REPS.r='cf';const R=REPF.cf[1]();REPS.r=before;return R&&R.note?String(R.note):''}catch(e){return ''}})()`)
  const named = /^[^()]*\(([^()]+)\)/.exec(String(cashFlowNote || ''))
  if (named) screenNotes.push(['cash flow accounts', named[1]])
  sheets.push({ sheet: 'Screen notes', data: [['key', 'text'], ...screenNotes] })
  return sheets
}
const receiptsFromDemo = (demo) => {
  const receipts = JSON.parse(demo.ask(`JSON.stringify((${pageReceipts.toString()})())`))
  // helper A: the e-signature saved in the demo ("Sign for Nextudio with the saved e-signature") travels with its receipts
  receipts.savedSignature = String(demo.ask('typeof MYSIG === "string" ? MYSIG : ""'))
  return receipts
}

// Shows one screen of the page and hands back its element, as the page draws it by default
function showScreen(demo, screen) {
  const button = demo.window.document.querySelector(`aside button[data-v="${screen}"]`)
  if (button) button.click()
  return demo.window.document.getElementById(`v-${screen}`)
}

// ---- what a screen of the demo shows, as plain items (for the check) ----
//
// Every screen is read as the page draws it by default, into a flat list of items:
//   { type: 'tile', section, label, text, notes }           a big figure with its label
//   { type: 'bar', section, label, text }                   one bar of a chart with its amount
//   { type: 'pair', section, label, text }                  a label and its value (a document's summary lines)
//   { type: 'table', section, index, inside, head, rows }   a table: rows of cells { text, note, numeric, input }
//   { type: 'sentence', section, text }                     a sentence that has an amount in it
// `section` is the heading the item sits under. The forms to add a line, an invoice or a receipt are left out:
// they show nothing of the books.

const clean = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()
const AMOUNT_IN_TEXT = /\$\s?\d/

function readCell(cell) {
  const copy = cell.cloneNode(true)
  for (const element of copy.querySelectorAll('.note, .pill, button:not(.lnk), input, select, svg, img')) element.remove()
  const input = cell.querySelector('input[type="number"]')
  return { text: clean(copy.textContent), note: [...cell.querySelectorAll('.note')].map((note) => clean(note.textContent)).join(' · '), numeric: cell.classList.contains('n'), heading: cell.tagName === 'TH', input: input ? input.value : null }
}

function readTable(table) {
  const rows = [...table.rows].map((row) => ({ total: row.classList.contains('tot'), cells: [...row.cells].map(readCell), span: [...row.cells].some((cell) => cell.colSpan > 1) }))
  const headAt = rows.findIndex((row) => row.cells.length > 1 && row.cells.every((cell) => cell.heading))
  return { head: headAt >= 0 ? rows[headAt].cells.map((cell) => cell.text) : [], rows: rows.filter((row, index) => index !== headAt) }
}

function readScreen(demo, screen) {
  const root = showScreen(demo, screen)
  const items = []
  if (!root) return items
  let tables = 0
  const SKIP = new Set(['FORM', 'SCRIPT', 'STYLE', 'SVG', 'CANVAS', 'SELECT', 'BUTTON', 'TEXTAREA', 'DATALIST', 'IMG', 'INPUT', 'LABEL'])
  const ownText = (element) => clean([...element.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent).join(' '))
  const walk = (element, place) => {
    for (const child of element.children) {
      if (SKIP.has(child.tagName.toUpperCase()) || child.hidden || child.id === 'ivcard' || child.classList.contains('tabs')) continue
      const section = () => [place.h2, place.h3].filter(Boolean).join(' / ')
      if (child.tagName === 'H1') continue
      if (child.tagName === 'H2') {
        place.h2 = ownText(child) || clean(child.textContent)
        place.h3 = ''
        continue
      }
      if (child.tagName === 'H3') {
        place.h3 = clean(child.textContent)
        continue
      }
      if (child.tagName === 'SUMMARY') {
        place.h2 = clean(child.textContent)
        continue
      }
      if (child.tagName === 'TABLE') {
        items.push({ type: 'table', section: section(), index: tables++, inside: child.closest('details') ? 'details' : child.closest('.stp') ? 'document' : '', ...readTable(child) })
        continue
      }
      if (child.tagName === 'DL') {
        const terms = [...child.children]
        terms.forEach((term, index) => {
          if (term.tagName === 'DT' && terms[index + 1] && terms[index + 1].tagName === 'DD' && clean(terms[index + 1].textContent) !== '') items.push({ type: 'pair', section: section(), label: clean(term.textContent), text: clean(terms[index + 1].textContent) })
        })
        continue
      }
      if (child.classList.contains('k')) {
        const value = child.querySelector('b')
        const spans = [...child.querySelectorAll('span')].map((span) => clean(span.textContent))
        items.push({ type: 'tile', section: section(), label: spans[0] ?? '', text: value ? clean(value.textContent) : '', notes: spans.slice(1).filter((note) => note !== '') })
        continue
      }
      if (child.classList.contains('bar')) {
        const values = child.querySelectorAll('b')
        const label = child.querySelector('span')
        items.push({ type: 'bar', section: section(), label: label ? clean(label.textContent) : '', text: values.length > 0 ? clean(values[values.length - 1].textContent) : '' })
        continue
      }
      if (['P', 'LI'].includes(child.tagName) || (child.children.length === 0 && child.tagName !== 'DIV') || child.classList.contains('note') || child.classList.contains('ft')) {
        const text = clean(child.textContent)
        if (AMOUNT_IN_TEXT.test(text)) items.push({ type: 'sentence', section: section(), text })
        continue
      }
      // a card starts its own headings; anything else inherits those of where it sits
      walk(child, child.classList.contains('card') || child.tagName === 'DETAILS' ? { h2: child.parentElement === root ? '' : place.h2, h3: '' } : place)
    }
  }
  walk(root, { h2: '', h3: '' })
  return items
}

const screensFromDemo = (demo) => Object.fromEntries(SCREENS.map((screen) => [screen, readScreen(demo, screen)]))

// ---- typing a line into the demo, as the admin would ----

const turn = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// What the page's Money out form offers for a site cost paid from a project's own account: the first project account
// of its "From account" picker, the project of that account, its site-cost category, and the first supplier of its
// "Paid to" picker. Nothing is typed yet.
function siteCostChoice(demo) {
  showScreen(demo, 'out')
  const { document } = demo.window
  const options = (id) => [...(document.getElementById(id)?.options ?? [])].map((option) => ({ value: option.value, text: clean(option.textContent), group: option.parentElement.tagName === 'OPTGROUP' ? option.parentElement.label : '' }))
  const account = options('out-acc').find((option) => demo.ask(`!isNX(${JSON.stringify(option.value)})`))
  const category = options('out-type').find((option) => /^site cost/i.test(option.value))
  const supplier = options('out-who').find((option) => /^suppliers/i.test(option.group))
  if (!account || !category || !supplier) throw new Error('The demo page offers no project account, no site-cost category or no supplier on Money out')
  const projectName = String(demo.ask(`AC[${JSON.stringify(account.value)}].name.replace(" (on hold)", "")`))
  const project = options('out-proj').find((option) => option.value === projectName)
  if (!project) throw new Error(`The demo page does not offer the project of ${account.text} on Money out`)
  return { account: account.value, accountName: account.text, category: category.value, project: project.value, supplier: supplier.value, percent: Number(demo.ask(`pctOf(${JSON.stringify(account.value)})`)) || 0 }
}

// Fills the page's own Money out form and presses "Save money out". The line is kept in memory only. Hands back
// what the page answered under the form.
async function typeMoneyOut(demo, line) {
  showScreen(demo, 'out')
  const { document, Event } = demo.window
  const form = document.getElementById('fout')
  if (!form) throw new Error('The demo page has no Money out form')
  const before = demo.saved.entries.length
  const known = new Set(demo.saved.entries.map((entry) => entry.id))
  const fill = (id, value) => {
    const field = document.getElementById(id)
    if (!field) throw new Error(`The demo's Money out form has no field ${id}`)
    field.value = String(value)
    if (field.value !== String(value)) throw new Error(`The demo's Money out form does not take "${value}" in ${id}`)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
  }
  fill('out-date', line.date)
  fill('out-acc', line.account)
  fill('out-type', line.category)
  fill('out-proj', line.project)
  fill('out-who', line.who)
  fill('out-amt', line.amount)
  fill('out-desc', line.description)
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  for (let waited = 0; demo.saved.entries.length === before && waited < 5000; waited += 50) await turn(50)
  // the fee line follows the line itself, then the page draws again
  await turn(400)
  const message = clean(document.getElementById('out-msg')?.textContent)
  if (demo.saved.entries.length === before) throw new Error(`The demo did not save the line: ${message || 'no answer'}`)
  const line_ = demo.saved.entries.find((entry) => !known.has(entry.id) && entry.data.kind === 'out')
  return { message, added: demo.saved.entries.length - before, id: line_ ? line_.id : null }
}

// Presses "Edit" on a typed line of the page's Money out list, types another amount and presses "Save money out".
async function changeMoneyOutAmount(demo, id, amount) {
  showScreen(demo, 'out')
  const { document, Event } = demo.window
  const amountOf = () => Number(demo.saved.entries.find((entry) => entry.id === id)?.data.amount)
  const button = [...document.querySelectorAll('[data-edit]')].find((one) => one.dataset.edit === id)
  if (!button) throw new Error('The demo page shows no Edit button for the typed line')
  // the page scrolls to its form, which a page without a window to draw in cannot do
  if (typeof demo.window.Element.prototype.scrollIntoView !== 'function') demo.window.Element.prototype.scrollIntoView = () => {}
  button.click()
  await turn(500)
  const field = document.getElementById('out-amt')
  if (!field || Number(field.value) !== amountOf()) throw new Error('The demo page did not open the typed line in its form')
  field.value = String(amount)
  field.dispatchEvent(new Event('input', { bubbles: true }))
  document.getElementById('fout').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  for (let waited = 0; amountOf() !== Number(amount) && waited < 5000; waited += 50) await turn(50)
  await turn(400)
  if (amountOf() !== Number(amount)) throw new Error('The demo did not save the changed amount')
  // The page keeps the ledger it worked out and only works it out again when the NUMBER of its lines changes, so
  // after an edit its reports and its fee tile still show the old amount until the next line is added or deleted
  // (or the page is opened again). The ledger is thrown away here, as opening the page again would do.
  demo.ask('GLc = null')
}

// Presses "Delete" on a typed line of the page's Money out list. Hands back how many lines the page took away.
async function deleteMoneyOut(demo, id) {
  showScreen(demo, 'out')
  const { document } = demo.window
  const before = demo.saved.entries.length
  const button = [...document.querySelectorAll('[data-del]')].find((one) => one.dataset.del === id)
  if (!button) throw new Error('The demo page shows no Delete button for the typed line')
  button.click()
  for (let waited = 0; demo.saved.entries.some((entry) => entry.id === id) && waited < 5000; waited += 50) await turn(50)
  await turn(400)
  if (demo.saved.entries.some((entry) => entry.id === id)) throw new Error('The demo did not delete the line')
  return before - demo.saved.entries.length
}

// ---- shared by run-books-demo.cjs and run-books-demo-check.cjs ----

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(SERVER_DIR, '..')
const UNMAPPED = 'Unmapped'

// server/.env is never read: the module that would load it is replaced by an empty one, before anything else
function refuseRealDatabase() {
  process.env.DOTENV_CONFIG_PATH = path.join(__dirname, 'no-such-file.env')
  for (const name of ['dotenv/config', 'dotenv']) {
    const file = require.resolve(name, { paths: [SERVER_DIR] })
    require.cache[file] = { id: file, filename: file, loaded: true, exports: { config: () => ({ parsed: {} }) }, children: [], paths: [] }
  }
  if (process.env.DATABASE_URL) {
    console.error('DATABASE_URL is set in this terminal. Open a new terminal without it: this must never be near a real database.')
    process.exit(1)
  }
}

const inside = (folder, file) => !path.relative(folder, file).startsWith('..') && !path.isAbsolute(path.relative(folder, file))

// The books are locked as the demo locks them: through the day before its open start date, which the "DB month
// locks" sheet names. Else the day the export's own books were closed, as its "Money accounts" sheet names it;
// else the end of last month.
function lockDate(sheets) {
  const locks = sheets.find((entry) => entry.sheet === 'DB month locks')
  for (const row of locks ? locks.data.slice(0, 5) : []) {
    for (const cell of row ?? []) {
      const found = /open start date\s+(\d{4}-\d{2}-\d{2})/i.exec(String(cell ?? ''))
      if (found && !Number.isNaN(Date.parse(found[1]))) return new Date(Date.parse(`${found[1]}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)
    }
  }
  const sheet = sheets.find((entry) => entry.sheet === 'Money accounts')
  for (const row of sheet ? sheet.data.slice(0, 5) : []) {
    for (const cell of row ?? []) {
      const found = /closing\s+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/.exec(String(cell ?? ''))
      const date = found ? new Date(`${found[1]} UTC`) : null
      if (date && !Number.isNaN(date.getTime())) return date.toISOString().slice(0, 10)
    }
  }
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).toISOString().slice(0, 10)
}

// One demo company with the given sheets loaded by the real import, in memory. `folder` holds the admin's maps and
// decisions (project-map.csv, client-map.csv, invoice-numbers.csv, ledger-decisions.csv, the workbook): each is used
// when it is there. What still waits for the admin is loaded so that it can be looked at, and handed back as
// `pending`; the real import refuses to run with any of it.
async function loadCompany(h, book, folder, options = {}) {
  const dist = (name) => require(path.join(SERVER_DIR, 'dist', 'modules', 'books', 'import', `${name}.js`))
  const { runImport } = dist('run')
  const { readWorkbook, parseExport } = dist('workbook')
  const mapFile = path.resolve(options.projectMapFile ?? path.join(folder, 'project-map.csv'))
  const clientMapFile = path.join(folder, 'client-map.csv')
  const numbersFile = path.join(folder, 'invoice-numbers.csv')
  const decisionsFile = path.join(folder, 'ledger-decisions.csv')
  const workbooks = fs.readdirSync(folder).filter((name) => /\.xlsx$/i.test(name) && !/export/i.test(name) && !name.startsWith('~$'))
  const workbookFile = workbooks.length === 1 ? path.join(folder, workbooks[0]) : null
  for (const file of [folder, mapFile]) if (inside(REPO_ROOT, file)) throw new Error(`${file} is inside the repository: the admin's files must stay outside it`)

  const company = await h.seedCompany('Demo company')
  // the import never adds an employee (on the real system they are added by hand first): here, in memory, they are
  const { data } = parseExport(book)
  // with the role and the salary the demo's own card of the employee says (nothing, for most)
  for (const employee of data.employees ?? []) {
    await h.db.query('insert into employees (full_name, position, monthly_salary, organization_id) values ($1, $2, $3, $4)', [employee.name, employee.role || '', (employee.salary || 0) / 100, company.orgId])
  }
  const read = (file, parse) => (fs.existsSync(file) ? parse(fs.readFileSync(file, 'utf8')) : undefined)
  const hasMap = fs.existsSync(mapFile)
  const projectMap = read(mapFile, dist('projectMap').parseProjectMap) ?? { rows: [], problems: [] }
  const clientMap = read(clientMapFile, dist('clientMap').parseClientMap)
  // options.decisions === false: the books are loaded as their source has them, without the admin's decisions that
  // change a figure or a number (single ledger lines, invoices that share a number)
  const invoiceNumbers = options.decisions === false ? undefined : read(numbersFile, dist('invoices').parseInvoiceNumbers)
  const ledgerDecisions = options.decisions === false ? undefined : read(decisionsFile, dist('ledgerDecisions').parseLedgerDecisions)
  const workbook = workbookFile ? await readWorkbook(workbookFile) : undefined
  const lockedThrough = options.lockedThrough ?? lockDate(book)
  h.log(`loading the books into the in-memory database (locked through ${lockedThrough})...`)
  const result = await runImport(book, { organizationId: company.orgId, lockedThrough, label: 'demo', apply: true, createMissingProjects: true, projectMap, clientMap, invoiceNumbers, ledgerDecisions, workbook, unmappedProject: UNMAPPED, allowPending: true })
  // the next numbers of new invoices and estimates go on where the source's own numbering stands
  if (result.applied && options.nextNumbers) {
    const patterns = Object.fromEntries(['invoice', 'estimate'].map((document) => [document, numberPattern(options.nextNumbers[document])]))
    if (patterns.invoice || patterns.estimate) {
      const saved = await company.admin.put('/api/books/numbering', patterns)
      if (saved.status !== 200) throw new Error(`could not save the numbering (${saved.status}): ${JSON.stringify(saved.json)}`)
    }
  }
  const pending = [...projectMap.problems, ...(clientMap ? clientMap.problems : []), ...(invoiceNumbers ? invoiceNumbers.problems : []), ...result.notes.filter((note) => note.startsWith('PENDING'))]
  return { company, result, pending, lockedThrough, hasMap, mapFile, projectMap, clientMap, clientMapFile, UNMAPPED }
}

// "ABC_INV_26_277" -> { pattern: "ABC_INV_{YY}_{NNN}", next_number: 277 }: the last digits count, and two digits
// that are this year's stand for the year. null when the example has no counter.
function numberPattern(example) {
  const match = /^(.*?)(\d+)$/.exec(String(example ?? '').trim())
  if (!match) return null
  const year = String(new Date().getFullYear() % 100).padStart(2, '0')
  const head = match[1].replace(new RegExp(`(^|\\D)${year}(\\D)`), '$1{YY}$2')
  return { pattern: `${head}{${'N'.repeat(match[2].length)}}`, next_number: Number(match[2]) }
}
// the demo's own next numbers for a new invoice and a new estimate
const nextNumbersFromDemo = (demo) => ({ invoice: String(demo.ask('typeof nextInvNo === "function" ? nextInvNo() : ""')), estimate: String(demo.ask('typeof nextEstNo === "function" ? nextEstNo() : ""')) })

// a 1x1 PNG: the demo's own signatures (pictures) are never read out of the page
const BLANK_SIGNATURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

// The receipts and payment vouchers saved in the demo, saved in Books for the same lines with the numbers they have
// in the demo (as "Make receipt" does: nothing is posted). A receipt whose line is no longer in the demo cannot be
// saved: Books keeps no receipt without a line. Those are handed back in `skipped`.
async function loadReceipts(h, company, receipts) {
  const { prisma } = require(path.join(SERVER_DIR, 'dist', 'db'))
  const { insertVoucher } = require(path.join(SERVER_DIR, 'dist', 'modules', 'books', 'vouchers.repository.js'))
  const signature = Buffer.from(BLANK_SIGNATURE.split(',')[1], 'base64')
  const made = []
  const skipped = []
  for (const receipt of [...receipts].sort((a, b) => String(a.number).localeCompare(String(b.number)))) {
    const wanted = receipt.kind === 'in' ? 'money_in' : 'money_out'
    const lines = receipt.entry
      ? (await h.db.query('select id, entry_date::text as entry_date, description, amount from books_entries where organization_id = $1 and source_line = $2 and kind = $3 and reversed_at is null and reversal_of_id is null and not is_mirror order by id', [company.orgId, receipt.entry, wanted])).rows
      : []
    if (lines.length === 0) {
      skipped.push({ number: receipt.number, total: receipt.total, reason: 'the line it was made for is no longer in the demo' })
      continue
    }
    const party = receipt.party || 'Not named'
    // helper B: the receipt keeps its own service, phone, lines and signatures, as the demo shows and prints them
    const png = (dataUrl) => (/^data:image\/png;base64,/.test(dataUrl || '') ? Buffer.from(dataUrl.split(',')[1], 'base64') : null)
    const own = (receipt.items || []).filter((item) => item.amount > 0).map((item) => ({ description: (item.description || receipt.service || 'Payment').slice(0, 300), amount: item.amount }))
    const cents = (list) => list.reduce((sum, item) => sum + Math.round(Number(item.amount) * 100), 0)
    const ownItems = own.length > 0 && cents(own) === cents(lines) ? own : null
    const project = receipt.project ? (await h.db.query('select id from projects where organization_id = $1 and name = $2 order by id limit 1', [company.orgId, receipt.project])).rows[0] : null
    const lineProject = (await h.db.query('select project_id from books_entries where id = $1', [lines[0].id])).rows[0].project_id
    const id = await prisma.$transaction((tx) =>
      insertVoucher(
        tx,
        String(company.orgId),
        { voucher_type: receipt.kind === 'in' ? 'receipt' : 'payment', voucher_number: receipt.number, entry_id: null, for_entry_ids: lines.map((line) => String(line.id)), party_name: party, party_phone: receipt.phone || null, service: receipt.service || receipt.category || null, project_id: project && String(project.id) !== String(lineProject) ? String(project.id) : null, company_signer_id: null, created_by: String(company.adminUserId) },
        ownItems ?? lines.map((line) => ({ description: `${line.entry_date}  ${line.description}`.slice(0, 300), amount: Number(line.amount) })),
        [
          // "Signed" in the list says whether the other party signed: a receipt the demo holds unsigned stays unsigned
          ...(receipt.signature ? [{ party: 'other_party', signer_name: receipt.signedBy || party, image: png(receipt.signature) ?? signature, mime_type: 'image/png' }] : []),
          ...(receipt.companySignature ? [{ party: 'company', signer_name: 'Nextudio', image: png(receipt.companySignature) ?? signature, mime_type: 'image/png' }] : []),
        ],
      ),
    )
    made.push({ number: receipt.number, id: String(id) })
  }
  // new receipts go on in the series of the loaded ones: the prefix their numbers share
  const prefixOf = (kind) => {
    const numbers = receipts.filter((receipt) => (receipt.kind === 'in') === (kind === 'in')).map((receipt) => /^(.+)-\d+$/.exec(String(receipt.number))).filter(Boolean)
    return numbers.length > 0 && numbers.every((match) => match[1] === numbers[0][1]) && /^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/.test(numbers[0][1]) ? numbers[0][1] : null
  }
  for (const [column, prefix] of [['receipt_voucher_prefix', prefixOf('in')], ['payment_voucher_prefix', prefixOf('out')]]) {
    if (prefix) await h.db.query(`insert into books_settings (organization_id, ${column}) values ($1, $2) on conflict (organization_id) do update set ${column} = excluded.${column}`, [company.orgId, prefix])
  }
  // helper A: the demo's saved e-signature becomes Books' saved signature (in memory only)
  if (/^data:image\/png;base64,/.test(receipts.savedSignature || '')) {
    await h.db.query('insert into books_settings (organization_id, saved_signature) values ($1, $2) on conflict (organization_id) do update set saved_signature = excluded.saved_signature', [company.orgId, Buffer.from(receipts.savedSignature.split(',')[1], 'base64')])
  }
  return { loaded: made.length, made, skipped }
}

module.exports = { SCREENS, UNMAPPED, openDemo, sheetsFromDemo, receiptsFromDemo, showScreen, readScreen, screensFromDemo, siteCostChoice, typeMoneyOut, changeMoneyOutAmount, deleteMoneyOut, refuseRealDatabase, lockDate, loadCompany, loadReceipts, nextNumbersFromDemo, inside, REPO_ROOT, SERVER_DIR }
