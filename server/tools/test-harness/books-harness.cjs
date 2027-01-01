// Shared by the Books tests (run-books-*.cjs). Zero production connection.
//
// Boots the real Express server (server/dist/app.js) against an in-memory PGlite database with every migration in
// supabase/migrations applied (the same technique as run-payment-receipt-test.cjs - see that file and README.md),
// and hands back helpers to seed companies and logins and to call the real HTTP API. Nothing here reads
// server/.env or opens a real database connection. Every name and amount the tests use is invented.

const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const crypto = require('crypto')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(SERVER_DIR, '..')
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations')

// ---- same scrypt scheme as server/src/modules/auth/auth.service.ts (kept in sync manually) ----
function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, 64)
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

// A tiny cookie-jar HTTP client
function makeClient(baseUrl) {
  let cookie = null
  async function raw(method, pathName, body, contentType) {
    const isRaw = contentType !== undefined
    const res = await fetch(baseUrl + pathName, {
      method,
      headers: { 'Content-Type': isRaw ? contentType : 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : isRaw ? body : JSON.stringify(body),
    })
    const setCookie = res.headers.get('set-cookie')
    if (setCookie) cookie = setCookie.split(';')[0]
    const type = res.headers.get('content-type') ?? ''
    if (!type.includes('application/json')) {
      return { status: res.status, json: null, buffer: Buffer.from(await res.arrayBuffer()), type }
    }
    let json = null
    try {
      json = await res.json()
    } catch {
      /* no body */
    }
    return { status: res.status, json, type }
  }
  return {
    login: (email, password) => raw('POST', '/api/auth/login', { email, password }),
    get: (p) => raw('GET', p),
    post: (p, body) => raw('POST', p, body ?? {}),
    put: (p, body) => raw('PUT', p, body),
    del: (p) => raw('DELETE', p),
    upload: (p, buffer, contentType) => raw('POST', p, buffer, contentType),
  }
}

// `port` is only for run-books-demo.cjs, which the client's dev server looks for on a fixed port.
// `backupFile` (run-books-live-copy-test.cjs only): a backup file made by `npm run backup`, kept OUTSIDE the
// repository. The in-memory database then starts as a copy of the database the backup was taken from: the
// migrations that database had are applied, the backup is restored with the real restore script, and the migrations
// it did not have yet are applied on top, as `npm run migrate` would.
async function startBooksHarness(tag, { build = process.env.BOOKS_TEST_SKIP_BUILD !== '1', port = 0, backupFile = null } = {}) {
  const log = (...args) => console.log(`[${tag}]`, ...args)
  const results = []
  const record = (name, ok, detail) => {
    results.push({ name, ok: !!ok, detail })
    log(ok ? 'PASS' : 'FAIL', '-', name, detail ? `(${detail})` : '')
  }

  if (build) {
    log('building server...')
    execSync('npm run build', { cwd: SERVER_DIR, stdio: 'inherit' })
  }

  // ---- patch the exact `pg` module instance the compiled server will require ----
  const pgEntry = require.resolve('pg', { paths: [SERVER_DIR] })
  const { Pool } = require(pgEntry)
  const { PGlite } = require(require.resolve('@electric-sql/pglite', { paths: [SERVER_DIR] }))
  const { btree_gist } = require(require.resolve('@electric-sql/pglite/contrib/btree_gist', { paths: [SERVER_DIR] }))

  const db = new PGlite({ extensions: { btree_gist, vector: require(require.resolve('@electric-sql/pglite-pgvector', { paths: [SERVER_DIR] })).vector } })
  await db.waitReady
  // the whole codebase assumes a UTC database clock (see run-payment-receipt-test.cjs)
  await db.exec("SET TIME ZONE 'UTC'")

  const PG_BIGINT_OID = 20
  const PG_JSON_OIDS = [114, 3802]
  const PG_BYTEA_OID = 17
  async function adapterQuery(text, params) {
    let rowMode
    if (text && typeof text === 'object') {
      params = text.values
      rowMode = text.rowMode
      text = text.text
    }
    const result = await db.query(text, params ?? [], rowMode ? { rowMode } : undefined)
    const fields = result.fields ?? []
    const bigintColumns = fields.filter((f) => f.dataTypeID === PG_BIGINT_OID).map((f) => f.name)
    let rows = result.rows
    if (rowMode === 'array') {
      // rowMode 'array' is Prisma's adapter. With a real connection its type parsers hand Prisma JSON columns as
      // raw text and bytea as a Buffer; PGlite hands back parsed objects and Uint8Array, so put them back.
      const kinds = fields.map((f) => (f.dataTypeID === PG_BIGINT_OID ? 'bigint' : PG_JSON_OIDS.includes(f.dataTypeID) ? 'json' : f.dataTypeID === PG_BYTEA_OID ? 'bytea' : null))
      if (kinds.some(Boolean)) {
        rows = result.rows.map((row) =>
          row.map((value, i) => {
            if (value === null || value === undefined || kinds[i] === null) return value
            if (kinds[i] === 'bigint') return String(value)
            if (kinds[i] === 'json') return JSON.stringify(value)
            return Buffer.from(value)
          })
        )
      }
    } else if (bigintColumns.length) {
      {
        rows = result.rows.map((row) => {
          const copy = { ...row }
          for (const col of bigintColumns) if (copy[col] !== null && copy[col] !== undefined) copy[col] = String(copy[col])
          return copy
        })
      }
    }
    return { rows, rowCount: result.affectedRows ?? rows.length, fields }
  }
  Pool.prototype.query = function (text, params) {
    return adapterQuery(text, params)
  }
  Pool.prototype.connect = async function () {
    const client = { query: adapterQuery, release: () => {} }
    client.on = () => client
    client.once = () => client
    client.removeListener = () => client
    return client
  }
  Pool.prototype.end = async function () {}

  process.env.DATABASE_URL = 'postgres://pglite-fake-host/pglite' // never actually dialed
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()

  // Runs one of the server's own command-line scripts (dist/scripts) inside this process, on the in-memory database.
  // Such a script ends by closing its connection pool: that is how its end is seen here.
  async function runScript(name, argv) {
    const file = path.join(SERVER_DIR, 'dist', 'scripts', `${name}.js`)
    const before = { argv: process.argv, end: Pool.prototype.end, exitCode: process.exitCode }
    process.exitCode = undefined
    process.argv = [process.argv[0], file, ...argv]
    const ended = new Promise((resolve) => {
      Pool.prototype.end = async function () {
        resolve()
      }
    })
    delete require.cache[require.resolve(file)]
    require(file)
    await ended
    // one more turn: the script sets its exit code before it closes the pool, and prints after
    await new Promise((resolve) => setImmediate(resolve))
    const failed = process.exitCode !== undefined && process.exitCode !== 0
    process.argv = before.argv
    Pool.prototype.end = before.end
    process.exitCode = before.exitCode
    return { ok: !failed }
  }

  // Every table of the database: how many rows it has, and a fingerprint of them (sessions left out). Two of
  // these tell whether anything was changed in between, without reading one value out of the database.
  async function fingerprint() {
    const tables = (await db.query("select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name")).rows.map((row) => row.table_name)
    const state = {}
    for (const table of tables) {
      if (table === 'auth_sessions') continue
      const row = (await db.query(`select count(*)::int as rows, md5(coalesce(string_agg(md5(t::text), '' order by md5(t::text)), '')) as print from "${table}" t`)).rows[0]
      state[table] = { rows: row.rows, print: row.print }
    }
    return state
  }
  const changedTables = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((table) => !before[table] || !after[table] || before[table].rows !== after[table].rows || before[table].print !== after[table].print)

  if (backupFile) {
    if (!path.relative(REPO_ROOT, path.resolve(backupFile)).startsWith('..')) throw new Error(`${backupFile} is inside this repository: a backup holds real data and must stay outside it`)
    const had = new Set(JSON.parse(fs.readFileSync(backupFile, 'utf8')).meta.migrations ?? [])
    const unknown = [...had].filter((name) => !migrationFiles.includes(name))
    if (unknown.length > 0) throw new Error(`The backup names ${unknown.length} migration(s) this repository does not have: ${unknown.join(', ')}`)
    for (const file of migrationFiles.filter((name) => had.has(name))) await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
    log(`applied the ${had.size} migrations the backup's database had`)
    // the migrations seed a few rows of their own (a first company, categories): the backup replaces them
    const restored = await runScript('restore', [backupFile, '--wipe', '--confirm=YES'])
    if (!restored.ok) throw new Error('The backup could not be restored into the in-memory database')
    const later = migrationFiles.filter((name) => !had.has(name))
    for (const file of later) await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
    log(`applied the ${later.length} migration(s) that database did not have yet: ${later.join(', ') || 'none'}`)
  } else {
    for (const file of migrationFiles) await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
    log(`applied ${migrationFiles.length} migrations to the in-memory database`)
  }

  const { app } = require(path.join(SERVER_DIR, 'dist', 'app.js'))
  const httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(port, () => resolve(s))
    s.on('error', reject)
  })
  const baseUrl = `http://localhost:${httpServer.address().port}`
  log(`server listening on ${baseUrl}`)

  let loginCounter = 0

  // One company with one admin login. Books is switched on unless asked otherwise.
  async function seedCompany(name, { books = true, siteAccounts = false } = {}) {
    const org = await db.query('insert into organizations (name, books_enabled, site_accounts_enabled) values ($1, $2, $3) returning id', [name, books, siteAccounts])
    const orgId = String(org.rows[0].id)
    const email = `books-admin-${++loginCounter}@example.test`
    const password = `books-test-password-${loginCounter}`
    const user = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [email, hashPassword(password), 'admin'])
    await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3)', [orgId, user.rows[0].id, 'admin'])
    const admin = makeClient(baseUrl)
    const login = await admin.login(email, password)
    if (login.status !== 200) throw new Error(`could not log in the seeded admin (status ${login.status})`)
    return { orgId, admin, adminUserId: String(user.rows[0].id), email, password }
  }

  // An employee login in an existing company (for the role checks)
  async function seedEmployeeLogin(orgId, fullName = 'Example Employee') {
    const employee = await db.query('insert into employees (full_name, position, monthly_salary, organization_id) values ($1, $2, 1000, $3) returning id', [fullName, 'Architect', orgId])
    const email = `books-employee-${++loginCounter}@example.test`
    const password = `books-test-password-${loginCounter}`
    const user = await db.query('insert into app_users (email, password_hash, role, employee_id) values ($1, $2, $3, $4) returning id', [email, hashPassword(password), 'employee', employee.rows[0].id])
    const member = await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3) returning id', [orgId, user.rows[0].id, 'employee'])
    await db.query('update employees set organization_member_id = $1 where id = $2', [member.rows[0].id, employee.rows[0].id])
    const client = makeClient(baseUrl)
    const login = await client.login(email, password)
    if (login.status !== 200) throw new Error(`could not log in the seeded employee (status ${login.status})`)
    return { client, employeeId: String(employee.rows[0].id) }
  }

  // A client and a project, straight into the database (the Books tests are not about those screens)
  async function seedProject(orgId, clientName, projectName, feePercent = 0) {
    const client = await db.query('insert into clients (name, organization_id) values ($1, $2) returning id', [clientName, orgId])
    const project = await db.query('insert into projects (client_id, name, organization_id, nextudio_share_percent) values ($1, $2, $3, $4) returning id', [
      client.rows[0].id,
      projectName,
      orgId,
      feePercent,
    ])
    return { clientId: String(client.rows[0].id), projectId: String(project.rows[0].id) }
  }

  // An invoice straight into the database, as if it had been made on the Invoices page
  async function seedInvoice(orgId, clientId, projectId, number, total, date = today) {
    const invoice = await db.query(
      `insert into invoices (organization_id, client_id, project_id, invoice_number, title, invoice_date, currency, subtotal, discount_type, discount_value, discount, total)
       values ($1, $2, $3, $4, 'Example invoice', $5, 'USD', $6, 'fixed', 0, 0, $6) returning id`,
      [orgId, clientId, projectId, number, date, total]
    )
    return String(invoice.rows[0].id)
  }

  // A small neutral chart of accounts and categories (example codes only), made through the real API
  async function seedChart(client) {
    const account = async (body) => {
      const res = await client.post('/api/books/accounts', body)
      if (res.status !== 201) throw new Error(`account ${body.code} not created: ${res.status} ${JSON.stringify(res.json)}`)
      return res.json.id
    }
    const category = async (body) => {
      const res = await client.post('/api/books/categories', body)
      if (res.status !== 201) throw new Error(`category ${body.name} not created: ${res.status} ${JSON.stringify(res.json)}`)
      return res.json.find((c) => c.name === body.name && c.direction === body.direction).id
    }
    const acc = {
      safe: await account({ code: '1000', name: 'Example safe', kind: 'money', money_type: 'cash' }),
      bank: await account({ code: '1010', name: 'Example bank', kind: 'money', money_type: 'bank', external_number: 'EX-0001' }),
      wallet: await account({ code: '1020', name: 'Example wallet', kind: 'money', money_type: 'wallet' }),
      designIncome: await account({ code: '4000', name: 'Design fees', kind: 'income', report_group: 'fees' }),
      contractingIncome: await account({ code: '4010', name: 'Contracting fees', kind: 'income', report_group: 'fees' }),
      paidBack: await account({ code: '4100', name: 'Costs paid back', kind: 'income', report_group: 'paid_back' }),
      salaries: await account({ code: '5000', name: 'Salaries', kind: 'expense', report_group: 'staff' }),
      rent: await account({ code: '5100', name: 'Rent', kind: 'expense', report_group: 'office' }),
      bankCharges: await account({ code: '5200', name: 'Bank charges', kind: 'expense', report_group: 'bank' }),
      subConsultants: await account({ code: '5300', name: 'Sub-consultants', kind: 'expense', report_group: 'sub_consultants' }),
      clientCosts: await account({ code: '5400', name: 'Costs paid for clients', kind: 'expense', report_group: 'client_costs' }),
      partners: await account({ code: '3000', name: 'Partners', kind: 'partners' }),
      equity: await account({ code: '3900', name: 'Opening balance equity', kind: 'equity' }),
      clearing: await account({ code: '1900', name: 'Transfers on the way', kind: 'clearing' }),
      // the one control account for client money held (every line on it carries the project)
      clientMoney: await account({ code: '2100', name: 'Client money held', kind: 'project' }),
    }
    const cat = {
      designFee: await category({ name: 'Design fee', direction: 'in', account_id: acc.designIncome, needs_project: true, records_payment: true }),
      contractingFee: await category({ name: 'Contracting fee', direction: 'in', account_id: acc.contractingIncome, needs_project: true, records_payment: true }),
      paidBack: await category({ name: 'Expenses paid back', direction: 'in', account_id: acc.paidBack }),
      fromPartners: await category({ name: 'From partners', direction: 'in', account_id: acc.partners }),
      siteMoney: await category({ name: 'Client site money', direction: 'in', to_project_account: true, needs_project: true }),
      salaries: await category({ name: 'Staff salaries', direction: 'out', account_id: acc.salaries }),
      rent: await category({ name: 'Rent', direction: 'out', account_id: acc.rent }),
      bankCharges: await category({ name: 'Bank charges', direction: 'out', account_id: acc.bankCharges }),
      subConsultants: await category({ name: 'Sub-consultants', direction: 'out', account_id: acc.subConsultants }),
      clientCosts: await category({ name: 'Costs paid for a client', direction: 'out', account_id: acc.clientCosts, needs_project: true }),
      drawings: await category({ name: "Partners' drawings", direction: 'out', account_id: acc.partners }),
      siteCosts: await category({ name: 'Site costs', direction: 'out', to_project_account: true, needs_project: true }),
    }
    // a site cost is charged the project fee, which is income when charged: the fee categories must be chosen
    const settings = await client.put('/api/books/settings', { contracting_fee_category_id: cat.contractingFee, design_fee_category_id: cat.designFee })
    if (settings.status !== 200) throw new Error('fee settings not saved: ' + settings.status + ' ' + JSON.stringify(settings.json))
    return { acc, cat }
  }

  // The rule every test ends on: no entry in the database is out of balance
  async function checkEveryEntryBalances(label = 'every entry in the database balances') {
    const bad = await db.query(`
      select e.id from books_entries e left join books_entry_lines l on l.entry_id = e.id
      group by e.id having count(l.id) < 2 or coalesce(sum(l.debit), 0) <> coalesce(sum(l.credit), 0)`)
    const count = await db.query('select count(*)::int as n from books_entries')
    record(label, bad.rows.length === 0, `${count.rows[0].n} entries, ${bad.rows.length} out of balance`)
  }

  async function finish(summary) {
    await new Promise((resolve) => httpServer.close(resolve))
    await db.close()
    log('')
    log(`==== ${tag.toUpperCase()} CHECKS ====`)
    for (const r of results) log(r.ok ? 'PASS' : 'FAIL', '-', r.name, r.detail ? `(${r.detail})` : '')
    const failed = results.filter((r) => !r.ok)
    if (failed.length > 0) {
      log(`\n${failed.length} of ${results.length} check(s) failed.`)
      process.exitCode = 1
    } else {
      log(`\nAll ${results.length} checks passed: ${summary}`)
    }
    // a test that printed a PDF leaves the browser open, which would keep this process alive
    setImmediate(() => process.exit(process.exitCode ?? 0))
  }

  const isoDay = (date) => date.toISOString().slice(0, 10)
  const today = isoDay(new Date())
  // the 15th of the month `monthsBack` months ago, and that month as YYYY-MM
  function pastMonth(monthsBack) {
    const now = new Date()
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack, 15))
    return { day: isoDay(d), month: isoDay(d).slice(0, 7) }
  }

  return { db, baseUrl, log, record, finish, makeClient, runScript, fingerprint, changedTables, seedCompany, seedEmployeeLogin, seedProject, seedInvoice, seedChart, checkEveryEntryBalances, today, pastMonth, SERVER_DIR, REPO_ROOT }
}

module.exports = { startBooksHarness }
