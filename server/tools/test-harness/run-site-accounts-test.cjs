// Site Accounts test (server/src/modules/site-accounts): zero production connection.
//
// Boots the real Express server (server/dist/app.js) against an in-memory PGlite database (same
// technique as run-role-tests.cjs - see that file for details), then drives the real HTTP API directly
// (no browser) to check:
//
// 1. The space is off for a company until organizations.site_accounts_enabled is set.
// 2. Sites: only projects marked as construction sites appear; a site with receipts cannot be removed.
// 3. Divisions: every company starts with the standard list and can add its own; duplicates refused.
// 4. Receipts: saved under a site and a division, the totals follow, every rule that should refuse a
//    receipt does.
// 5. The receipt file: a photo or PDF is stored and comes back byte for byte; anything else, an empty
//    body or a file over 10 MB is refused; the type is decided from the bytes, not the label.
// 6. Accounts payable: what a supplier is owed = their bills - the payments made to them. Paid now /
//    to pay later, payments in parts, the statement with its running balance, one month of it, cancelling.
// 7. One company can never read or touch another company's sites, divisions, receipts or files, and an
//    Employee is refused everything.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-site-accounts-test.cjs
//
// Requires: server/node_modules (pg, @electric-sql/pglite) already installed, and Node 18+ (for global fetch).

const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const crypto = require('crypto')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(SERVER_DIR, '..')
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations')

function log(...args) {
  console.log('[site-accounts]', ...args)
}

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  log(ok ? 'PASS' : 'FAIL', '-', name, detail ? `(${detail})` : '')
}

function printReport() {
  log('')
  log('==== SITE ACCOUNTS CHECKS ====')
  for (const r of results) log(r.ok ? 'PASS' : 'FAIL', '-', r.name, r.detail ? `(${r.detail})` : '')
  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    log(`\n${failed.length} check(s) failed.`)
    process.exitCode = 1
  } else {
    log('\nAll Site Accounts checks passed.')
  }
}

// ---- same scrypt scheme as server/src/modules/auth/auth.service.ts (kept in sync manually) ----
function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, 64)
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

// A tiny cookie-jar HTTP client, logged in as one user.
function makeClient(baseUrl) {
  let cookie = null
  async function raw(method, pathName, body) {
    const res = await fetch(baseUrl + pathName, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const setCookie = res.headers.get('set-cookie')
    if (setCookie) cookie = setCookie.split(';')[0]
    let json = null
    try {
      json = await res.json()
    } catch {
      /* no body (e.g. 204) */
    }
    return { status: res.status, json }
  }
  // sends a file as the raw request body (how the browser uploads a receipt)
  async function upload(pathName, bytes, contentType) {
    const res = await fetch(baseUrl + pathName, { method: 'PUT', headers: { 'Content-Type': contentType, ...(cookie ? { Cookie: cookie } : {}) }, body: bytes })
    let json = null
    try {
      json = await res.json()
    } catch {
      /* not JSON */
    }
    return { status: res.status, json }
  }
  // fetches a stored file exactly as the browser would
  async function download(pathName) {
    const res = await fetch(baseUrl + pathName, { headers: cookie ? { Cookie: cookie } : {} })
    return { status: res.status, type: res.headers.get('content-type'), disposition: res.headers.get('content-disposition'), bytes: Buffer.from(await res.arrayBuffer()) }
  }
  return {
    login: (email, password) => raw('POST', '/api/auth/login', { email, password }),
    call: (method, p, body) => raw(method, p, body),
    upload,
    download,
  }
}

// Asserts every key in `expected` is present in `actual` with exactly that value (strict ===).
function checkFields(name, actual, expected) {
  const mismatches = []
  for (const [key, expectedValue] of Object.entries(expected)) {
    const actualValue = actual ? actual[key] : undefined
    if (actualValue !== expectedValue) mismatches.push(`${key}: expected ${JSON.stringify(expectedValue)}, got ${JSON.stringify(actualValue)}`)
  }
  record(name, mismatches.length === 0, mismatches.join('; '))
}

async function main() {
  log('building server...')
  execSync('npm run build', { cwd: SERVER_DIR, stdio: 'inherit' })

  // ---- patch the exact `pg` module instance the compiled server will require (same technique as
  // run-isolation-tests.cjs) ----
  const pgEntry = require.resolve('pg', { paths: [SERVER_DIR] })
  const { Pool } = require(pgEntry)
  const { PGlite } = require(require.resolve('@electric-sql/pglite', { paths: [SERVER_DIR] }))
  const { btree_gist } = require(require.resolve('@electric-sql/pglite/contrib/btree_gist', { paths: [SERVER_DIR] }))

  const db = new PGlite({ extensions: { btree_gist } })
  await db.waitReady
  // PGlite defaults its session TimeZone to the host machine's local zone, not UTC. Supabase's real
  // Postgres defaults to UTC (the app never SETs it), and the whole codebase assumes a UTC DB/server
  // clock (see server/src/shared/companyTime.ts) - without this, @prisma/adapter-pg's timezone-naive
  // DateTime parameter formatting would shift every Prisma-bound timestamp by the host's UTC offset.
  await db.exec("SET TIME ZONE 'UTC'")

  const PG_BIGINT_OID = 20

  // 'rowMode'/'array' here is Prisma's @prisma/adapter-pg talking to this Pool - see
  // server/tools/test-harness/README.md and the TECH-06 PR description for why this shim now
  // forwards rowMode to PGlite and gives the fake client EventEmitter no-ops (interactive
  // transactions call conn.on('error', ...)). Plain object-mode queries (the app's own pool.query
  // calls, and everything below that doesn't set rowMode) behave exactly as before.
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
    if (bigintColumns.length) {
      if (rowMode === 'array') {
        const bigintIdx = fields.map((f) => f.dataTypeID === PG_BIGINT_OID)
        rows = result.rows.map((row) => {
          const copy = [...row]
          for (let i = 0; i < copy.length; i++) {
            if (bigintIdx[i] && copy[i] !== null && copy[i] !== undefined) copy[i] = String(copy[i])
          }
          return copy
        })
      } else {
        rows = result.rows.map((row) => {
          const copy = { ...row }
          for (const col of bigintColumns) {
            if (copy[col] !== null && copy[col] !== undefined) copy[col] = String(copy[col])
          }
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

  log('patched pg.Pool to route through in-memory PGlite')

  process.env.DATABASE_URL = 'postgres://pglite-fake-host/pglite' // never actually dialed
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of migrationFiles) {
    await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
  }
  log(`applied ${migrationFiles.length} migrations to the in-memory database`)

  // ---- seed two companies: A (used for everything) and B (must never see A's data) ----
  async function seedCompany(name, tag) {
    const org = await db.query('insert into organizations (name) values ($1) returning id', [name])
    const orgId = org.rows[0].id
    const email = `sites-${tag}-admin@nextudio.local`
    const password = `sites-${tag}-admin-pw-12345`
    const user = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [email, hashPassword(password), 'admin'])
    await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3)', [orgId, user.rows[0].id, 'admin'])
    const client = await db.query('insert into clients (name, organization_id) values ($1, $2) returning id', [`${name} Client`, orgId])
    const villa = await db.query('insert into projects (client_id, name, organization_id) values ($1, $2, $3) returning id', [client.rows[0].id, `${name} Villa`, orgId])
    const office = await db.query('insert into projects (client_id, name, organization_id) values ($1, $2, $3) returning id', [client.rows[0].id, `${name} Office Design`, orgId])
    return { orgId, email, password, villaId: String(villa.rows[0].id), officeId: String(office.rows[0].id) }
  }
  const A = await seedCompany('Sites Test A', 'a')
  const B = await seedCompany('Sites Test B', 'b')

  const EMPLOYEE_EMAIL = 'sites-a-employee@nextudio.local'
  const EMPLOYEE_PASSWORD = 'sites-a-employee-pw-12345'
  const employee = await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Site Employee', 'Architect', 1000, $1) returning id", [A.orgId])
  const employeeUser = await db.query('insert into app_users (email, password_hash, role, employee_id) values ($1, $2, $3, $4) returning id', [EMPLOYEE_EMAIL, hashPassword(EMPLOYEE_PASSWORD), 'employee', employee.rows[0].id])
  const employeeMember = await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3) returning id', [A.orgId, employeeUser.rows[0].id, 'employee'])
  await db.query('update employees set organization_member_id = $1 where id = $2', [employeeMember.rows[0].id, employee.rows[0].id])
  log('seeded two companies')

  // ---- boot the real server ----
  const { app } = require(path.join(SERVER_DIR, 'dist', 'app.js'))
  const httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(0, () => resolve(s))
    s.on('error', reject)
  })
  const baseUrl = `http://localhost:${httpServer.address().port}`
  log(`server listening on ${baseUrl}`)

  const today = new Date().toISOString().slice(0, 10)
  function expectStatus(name, res, status, messagePart) {
    const ok = res.status === status && (!messagePart || String(res.json?.error ?? '').includes(messagePart))
    record(name, ok, `status=${res.status}${res.json?.error ? ` error="${res.json.error}"` : ''}`)
  }

  // tiny but real files: what matters to the server is how each one starts
  const pad = (bytes, size) => Buffer.concat([bytes, Buffer.alloc(Math.max(size - bytes.length, 0), 0x20)])
  const JPEG = pad(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]), 2048)
  const PNG = pad(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 512)
  const PDF = pad(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n'), 4096)
  const HEIC = pad(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic')]), 256)
  const TEXT = Buffer.from('this is not a receipt, just some text pretending to be one')

  try {
    const a = makeClient(baseUrl)
    record('admin A logs in', (await a.login(A.email, A.password)).status === 200)

    // ---- 1. the per-company switch ----
    const meOff = await a.call('GET', '/api/auth/me')
    record('/api/auth/me reports Site Accounts as off by default', meOff.json?.user?.siteAccountsEnabled === false, JSON.stringify(meOff.json?.user?.siteAccountsEnabled))
    expectStatus('the space is refused while the company has it off', await a.call('GET', '/api/site-accounts'), 403, 'not switched on')
    expectStatus('saving a receipt is refused while the company has it off', await a.call('POST', '/api/site-accounts/expenses', {}), 403, 'not switched on')
    expectStatus('uploading a file is refused while the company has it off', await a.upload('/api/site-accounts/expenses/1/file?name=a.jpg', JPEG, 'image/jpeg'), 403, 'not switched on')
    await db.query('update organizations set site_accounts_enabled = true where id in ($1, $2)', [A.orgId, B.orgId])
    record('/api/auth/me reports it as on once switched on', (await a.call('GET', '/api/auth/me')).json?.user?.siteAccountsEnabled === true)

    // ---- 2. sites ----
    let overview = (await a.call('GET', '/api/site-accounts')).json
    record('no project is a site until it is marked', overview.sites.length === 0 && overview.available_projects.length === 2, `sites=${overview.sites.length} available=${overview.available_projects.length}`)
    record('the company starts with the standard 18 divisions', overview.divisions.length === 18 && overview.divisions.some((d) => d.name === 'Concrete Works'), `count=${overview.divisions.length}`)
    record('divisions come back in name order with string ids', overview.divisions[0].name === 'Aluminium Works' && typeof overview.divisions[0].id === 'string')

    const added = await a.call('POST', '/api/site-accounts/sites', { project_id: A.villaId })
    expectStatus('a project is added as a site', added, 201)
    overview = added.json
    checkFields('the new site is listed, empty', overview.sites[0], { id: A.villaId, name: 'Sites Test A Villa', client_name: 'Sites Test A Client', spent: '0.00', receipts: 0 })
    record('it leaves the list of projects that can be added', overview.available_projects.length === 1 && overview.available_projects[0].id === A.officeId)
    expectStatus('adding the same site twice changes nothing', await a.call('POST', '/api/site-accounts/sites', { project_id: A.villaId }), 201)
    expectStatus("another company's project cannot be added as a site", await a.call('POST', '/api/site-accounts/sites', { project_id: B.villaId }), 400, 'Project does not exist')

    // ---- 3. divisions ----
    const concrete = overview.divisions.find((d) => d.name === 'Concrete Works')
    const steel = overview.divisions.find((d) => d.name === 'Steel Supply')
    const newDivision = await a.call('POST', '/api/site-accounts/divisions', { name: 'Landscaping' })
    expectStatus('a division is added', newDivision, 201)
    checkFields('the new division comes back', newDivision.json, { name: 'Landscaping' })
    expectStatus('a duplicate division (different capitals/spaces) is refused', await a.call('POST', '/api/site-accounts/divisions', { name: '  concrete WORKS ' }), 400, 'already exists')
    expectStatus('an empty division name is refused', await a.call('POST', '/api/site-accounts/divisions', { name: '   ' }), 400)

    // ---- 4. receipts ----
    const supplierRes = await a.call('POST', '/api/site-accounts/suppliers', { name: 'Sabeh Beton', trade: 'Ready-mix' })
    expectStatus('a supplier is added', supplierRes, 201)
    const supplier = supplierRes.json
    checkFields('the new supplier comes back', supplier, { name: 'Sabeh Beton', trade: 'Ready-mix' })
    expectStatus('a duplicate supplier (different capitals/spaces) is refused', await a.call('POST', '/api/site-accounts/suppliers', { name: '  sabeh BETON ' }), 400, 'already exists')
    record('the supplier is offered in the receipt form', (await a.call('GET', '/api/site-accounts')).json.suppliers.some((x) => x.id === supplier.id))

    const base = { project_id: A.villaId, division_id: concrete.id, amount: 1250.5, expense_date: today, payment: 'paid' }
    const first = await a.call('POST', '/api/site-accounts/expenses', { ...base, supplier_id: supplier.id, reference: 'INV-2291' })
    expectStatus('a receipt is saved', first, 201)
    checkFields('it comes back in the page shape', first.json, {
      project_id: A.villaId, division_id: concrete.id, supplier_id: supplier.id, amount: '1250.50', expense_date: today, reference: 'INV-2291', cancelled_at: null, has_file: false,
    })
    record('receipt id is a string', typeof first.json?.id === 'string')
    await a.call('POST', '/api/site-accounts/expenses', { ...base, amount: 749.5 })
    await a.call('POST', '/api/site-accounts/expenses', { ...base, division_id: steel.id, amount: 5000 })
    overview = (await a.call('GET', '/api/site-accounts')).json
    checkFields('the site totals follow', overview.sites[0], { spent: '7000.00', receipts: 3 })
    record('the divisions are listed biggest first, each with its own total',
      overview.sites[0].divisions.length === 2 && overview.sites[0].divisions[0].name === 'Steel Supply' && overview.sites[0].divisions[0].spent === '5000.00' &&
      overview.sites[0].divisions[1].name === 'Concrete Works' && overview.sites[0].divisions[1].spent === '2000.00' && overview.sites[0].divisions[1].receipts === 2,
      JSON.stringify(overview.sites[0].divisions))

    const future = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10)
    expectStatus('a receipt for a project that is not a site is refused', await a.call('POST', '/api/site-accounts/expenses', { ...base, project_id: A.officeId }), 400, 'not one of the sites')
    expectStatus('a date in the future is refused', await a.call('POST', '/api/site-accounts/expenses', { ...base, expense_date: future }), 400, 'future')
    expectStatus('a zero amount is refused', await a.call('POST', '/api/site-accounts/expenses', { ...base, amount: 0 }), 400, 'greater than 0')
    expectStatus('a negative amount is refused', await a.call('POST', '/api/site-accounts/expenses', { ...base, amount: -10 }), 400, 'greater than 0')
    expectStatus('an amount sent as text is refused', await a.call('POST', '/api/site-accounts/expenses', { ...base, amount: '1250' }), 400)
    expectStatus('a receipt without a division is refused', await a.call('POST', '/api/site-accounts/expenses', { ...base, division_id: undefined }), 400)
    expectStatus('a receipt that does not say paid now or later is refused', await a.call('POST', '/api/site-accounts/expenses', { ...base, payment: undefined }), 400)
    expectStatus('a badly written date is refused', await a.call('POST', '/api/site-accounts/expenses', { ...base, expense_date: '16/12/2026' }), 400)
    expectStatus('a site with receipts cannot be removed', await a.call('DELETE', `/api/site-accounts/sites/${A.villaId}`), 400, '3 receipts')

    // ---- 5. the receipt file ----
    const fileUrl = `/api/site-accounts/expenses/${first.json.id}/file`
    expectStatus('a receipt has no file until one is uploaded', await a.call('GET', fileUrl), 404, 'no file')
    const uploaded = await a.upload(`${fileUrl}?name=${encodeURIComponent('concrete receipt.jpg')}`, JPEG, 'image/jpeg')
    record('a photo is attached to the receipt', uploaded.status === 200 && uploaded.json?.has_file === true, `status=${uploaded.status} ${JSON.stringify(uploaded.json)}`)
    let file = await a.download(fileUrl)
    record('the photo comes back byte for byte', file.status === 200 && file.bytes.equals(JPEG), `status=${file.status} bytes=${file.bytes.length}`)
    record('it is served as a JPEG, to be shown in the browser', file.type === 'image/jpeg' && String(file.disposition).startsWith('inline') && String(file.disposition).includes('concrete%20receipt.jpg'), `${file.type} | ${file.disposition}`)

    const replaced = await a.upload(`${fileUrl}?name=invoice.pdf`, PDF, 'application/pdf')
    record('uploading again replaces the file (now a PDF)', replaced.status === 200, `status=${replaced.status}`)
    file = await a.download(fileUrl)
    record('the PDF comes back byte for byte, served as a PDF', file.bytes.equals(PDF) && file.type === 'application/pdf', `${file.type} bytes=${file.bytes.length}`)
    const fileRows = await db.query('select count(*)::int as n from site_expense_files where site_expense_id = $1', [first.json.id])
    record('a receipt never holds more than one file', fileRows.rows[0].n === 1, `rows=${fileRows.rows[0].n}`)

    const mislabelled = await a.upload(`${fileUrl}?name=photo.jpg`, PNG, 'image/jpeg')
    file = await a.download(fileUrl)
    record('the type is decided from the bytes, not the label (a PNG sent as JPEG is stored as PNG)', mislabelled.status === 200 && file.type === 'image/png', `status=${mislabelled.status} type=${file.type}`)
    const heic = await a.upload(`${fileUrl}?name=IMG_0042.HEIC`, HEIC, 'application/octet-stream')
    file = await a.download(fileUrl)
    record('an iPhone HEIC photo is accepted even when the browser gives no type', heic.status === 200 && file.type === 'image/heic', `status=${heic.status} type=${file.type}`)
    const pathName = await a.upload(`${fileUrl}?name=${encodeURIComponent('..\\..\\secret/evil".pdf')}`, PDF, 'application/pdf')
    file = await a.download(fileUrl)
    record('folders and quotes are stripped from the file name', pathName.status === 200 && String(file.disposition).includes("''evil.pdf"), String(file.disposition))

    expectStatus('text pretending to be a photo is refused', await a.upload(`${fileUrl}?name=fake.jpg`, TEXT, 'image/jpeg'), 400, 'must be a photo')
    expectStatus('an empty body is refused', await a.upload(`${fileUrl}?name=empty.jpg`, Buffer.alloc(0), 'image/jpeg'), 400, 'Send the photo or PDF')
    expectStatus('a JSON body is refused as a file', await a.call('PUT', `${fileUrl}?name=x.jpg`, { hello: 'world' }), 400, 'Send the photo or PDF')
    expectStatus('a file without a name is refused', await a.upload(fileUrl, JPEG, 'image/jpeg'), 400)
    const tooBig = Buffer.concat([JPEG, Buffer.alloc(10 * 1024 * 1024)])
    expectStatus('a file over 10 MB is refused with a plain message', await a.upload(`${fileUrl}?name=big.jpg`, tooBig, 'image/jpeg'), 400, '10 MB')
    expectStatus('a file for a receipt that does not exist is refused', await a.upload('/api/site-accounts/expenses/999999/file?name=a.jpg', JPEG, 'image/jpeg'), 404, 'Receipt not found')
    file = await a.download(fileUrl)
    record('none of the refused uploads replaced the stored file', file.bytes.equals(PDF), `bytes=${file.bytes.length}`)

    // ---- 6. another company, and an employee ----
    const b = makeClient(baseUrl)
    record('admin B logs in', (await b.login(B.email, B.password)).status === 200)
    const bOverview = (await b.call('GET', '/api/site-accounts')).json
    record("company B sees none of company A's sites", bOverview.sites.length === 0 && !bOverview.available_projects.some((p) => p.id === A.villaId || p.id === A.officeId))
    record('company B has its own 18 divisions, without the one A added', bOverview.divisions.length === 18 && !bOverview.divisions.some((d) => d.name === 'Landscaping') && !bOverview.divisions.some((d) => d.id === concrete.id))
    await b.call('POST', '/api/site-accounts/sites', { project_id: B.villaId })
    const bConcrete = bOverview.divisions.find((d) => d.name === 'Concrete Works')
    expectStatus("company B cannot file a receipt under company A's site", await b.call('POST', '/api/site-accounts/expenses', { ...base, division_id: bConcrete.id }), 400, 'Site does not exist')
    expectStatus("company B cannot file a receipt under company A's division", await b.call('POST', '/api/site-accounts/expenses', { ...base, project_id: B.villaId }), 400, 'Division does not exist')
    const bFile = await b.download(fileUrl)
    record("company B cannot open company A's receipt file", bFile.status === 404, `status=${bFile.status}`)
    expectStatus("company B cannot replace company A's receipt file", await b.upload(`${fileUrl}?name=x.jpg`, JPEG, 'image/jpeg'), 404, 'Receipt not found')
    expectStatus("company B cannot remove company A's site", await b.call('DELETE', `/api/site-accounts/sites/${A.villaId}`), 404)
    expectStatus('two companies can each add a division with the same name', await b.call('POST', '/api/site-accounts/divisions', { name: 'Landscaping' }), 201)
    file = await a.download(fileUrl)
    record("company A's file is untouched after all of that", file.bytes.equals(PDF))

    // an empty site can be removed again, and the project goes back to the list
    await a.call('POST', '/api/site-accounts/sites', { project_id: A.officeId })
    const removed = await a.call('DELETE', `/api/site-accounts/sites/${A.officeId}`)
    record('a site with nothing filed under it can be removed', removed.status === 200 && removed.json.sites.length === 1 && removed.json.available_projects.some((p) => p.id === A.officeId), `status=${removed.status}`)
    expectStatus('removing something that is not a site is refused', await a.call('DELETE', `/api/site-accounts/sites/${A.officeId}`), 404)


    // ---- 6. accounts payable ----
    const statementOf = async (client, id, query = '') => (await client.call('GET', `/api/site-accounts/suppliers/${id}${query}`)).json
    const listed = async () => (await a.call('GET', '/api/site-accounts/suppliers')).json
    let list = await listed()
    checkFields('a receipt paid on the spot leaves nothing owed', list.suppliers.find((x) => x.id === supplier.id), { billed: '1250.50', paid: '1250.50', owed: '0.00' })
    record('nothing is owed in total yet', list.total_owed === '0.00', list.total_owed)

    const bill = await a.call('POST', '/api/site-accounts/expenses', { ...base, division_id: steel.id, supplier_id: supplier.id, amount: 10000, payment: 'later', reference: 'INV-2300' })
    expectStatus('a bill to pay later is saved', bill, 201)
    expectStatus('a bill to pay later needs its supplier', await a.call('POST', '/api/site-accounts/expenses', { ...base, payment: 'later' }), 400, 'Choose the supplier')
    expectStatus("another company's supplier cannot be put on a receipt", await a.call('POST', '/api/site-accounts/expenses', { ...base, supplier_id: '999999' }), 400, 'Supplier does not exist')
    list = await listed()
    checkFields('the bill is now owed to the supplier', list.suppliers.find((x) => x.id === supplier.id), { billed: '11250.50', paid: '1250.50', owed: '10000.00' })
    record('the total owed follows', list.total_owed === '10000.00', list.total_owed)
    overview = (await a.call('GET', '/api/site-accounts')).json
    record('a bill counts in its site and division even before it is paid', overview.sites[0].divisions.find((d) => d.name === 'Steel Supply').spent === '15000.00', JSON.stringify(overview.sites[0].divisions))

    const pay1 = await a.call('POST', `/api/site-accounts/suppliers/${supplier.id}/payments`, { amount: 3000, payment_date: today, note: 'First part' })
    expectStatus('a part payment is recorded', pay1, 201)
    record('it brings down what is owed (10000 - 3000)', pay1.json?.supplier?.owed === '7000.00', pay1.json?.supplier?.owed)
    const pay2 = await a.call('POST', `/api/site-accounts/suppliers/${supplier.id}/payments`, { amount: 2500.25, payment_date: today })
    record('a second part payment brings it down again (7000 - 2500.25)', pay2.json?.supplier?.owed === '4499.75', pay2.json?.supplier?.owed)
    expectStatus('a zero payment is refused', await a.call('POST', `/api/site-accounts/suppliers/${supplier.id}/payments`, { amount: 0, payment_date: today }), 400, 'greater than 0')
    expectStatus('a payment dated in the future is refused', await a.call('POST', `/api/site-accounts/suppliers/${supplier.id}/payments`, { amount: 5, payment_date: future }), 400, 'future')
    expectStatus('a payment to a supplier that does not exist is refused', await a.call('POST', '/api/site-accounts/suppliers/999999/payments', { amount: 5, payment_date: today }), 404)

    let statement = await statementOf(a, supplier.id)
    const shape = statement.entries.map((x) => `${x.kind}:${x.amount}:${x.balance}`).join(' | ')
    record('the statement lists every bill and payment with the balance after each',
      shape === 'bill:1250.50:1250.50 | payment:1250.50:0.00 | bill:10000.00:10000.00 | payment:3000.00:7000.00 | payment:2500.25:4499.75', shape)
    checkFields('the statement header adds up', statement.supplier, { name: 'Sabeh Beton', billed: '11250.50', paid: '6750.75', owed: '4499.75' })
    checkFields('a bill row says where the cost belongs and whether it has a file', statement.entries[0], { project_name: 'Sites Test A Villa', division_name: 'Concrete Works', reference: 'INV-2291', has_file: true, with_bill: false })
    checkFields('a payment row carries its note', statement.entries[3], { kind: 'payment', note: 'First part', with_bill: false, has_file: false })
    record('the payment made with a receipt is marked as such', statement.entries[1].with_bill === true)

    // one month of the statement: move the first receipt and its payment into last month
    const lastMonthDate = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 15)).toISOString().slice(0, 10)
    await db.query('update site_expenses set expense_date = $1 where id = $2', [lastMonthDate, bill.json.id])
    const thisMonth = today.slice(0, 7)
    statement = await statementOf(a, supplier.id, `?month=${thisMonth}`)
    record("this month's statement opens with what was owed from before (the 10000 bill)", statement.opening_balance === '10000.00' && statement.month === thisMonth, `opening=${statement.opening_balance}`)
    record("it lists only this month's entries and closes on today's balance", statement.entries.length === 4 && statement.closing_balance === '4499.75', `entries=${statement.entries.length} closing=${statement.closing_balance}`)
    record('the months that have entries are offered, newest first', statement.months.length === 2 && statement.months[0] === thisMonth && statement.months[1] === lastMonthDate.slice(0, 7), JSON.stringify(statement.months))
    statement = await statementOf(a, supplier.id, `?month=${lastMonthDate.slice(0, 7)}`)
    record("last month's statement opens at zero and closes on the bill", statement.opening_balance === '0.00' && statement.closing_balance === '10000.00' && statement.entries.length === 1, `${statement.opening_balance} -> ${statement.closing_balance}`)
    expectStatus('a badly written month is refused', await a.call('GET', `/api/site-accounts/suppliers/${supplier.id}?month=12-2026`), 400)

    // cancelling
    const pay1Id = (await statementOf(a, supplier.id)).entries.find((x) => x.kind === 'payment' && x.note === 'First part').id
    const linkedPaymentId = (await statementOf(a, supplier.id)).entries.find((x) => x.kind === 'payment' && x.with_bill).id
    expectStatus('cancelling a payment needs a reason', await a.call('POST', `/api/site-accounts/payments/${pay1Id}/cancel`, { reason: ' ' }), 400)
    expectStatus('a payment is cancelled', await a.call('POST', `/api/site-accounts/payments/${pay1Id}/cancel`, { reason: 'Entered twice' }), 200)
    statement = await statementOf(a, supplier.id)
    record('a cancelled payment stops counting (4499.75 + 3000)', statement.supplier.owed === '7499.75', statement.supplier.owed)
    const cancelledRow = statement.entries.find((x) => x.id === pay1Id && x.kind === 'payment')
    record('it stays in the statement, marked with its reason', cancelledRow.cancelled_at !== null && cancelledRow.cancel_reason === 'Entered twice')
    expectStatus('a cancelled payment cannot be cancelled again', await a.call('POST', `/api/site-accounts/payments/${pay1Id}/cancel`, { reason: 'again' }), 400, 'already cancelled')
    expectStatus('a payment made with its receipt is not cancelled alone', await a.call('POST', `/api/site-accounts/payments/${linkedPaymentId}/cancel`, { reason: 'x' }), 400, 'together with its receipt')
    expectStatus('a receipt is cancelled', await a.call('POST', `/api/site-accounts/expenses/${first.json.id}/cancel`, { reason: 'Wrong site' }), 200)
    statement = await statementOf(a, supplier.id)
    checkFields('cancelling a paid receipt cancels its payment with it', statement.supplier, { billed: '10000.00', paid: '2500.25', owed: '7499.75' })
    const who = await db.query('select cancelled_by, cancel_reason from supplier_payments where id = $1', [linkedPaymentId])
    record('who cancelled and why is kept on both', who.rows[0].cancelled_by !== null && who.rows[0].cancel_reason === 'Wrong site')
    expectStatus('a cancelled receipt cannot be cancelled again', await a.call('POST', `/api/site-accounts/expenses/${first.json.id}/cancel`, { reason: 'again' }), 400, 'already cancelled')
    overview = (await a.call('GET', '/api/site-accounts')).json
    const concreteNow = overview.sites[0].divisions.find((d) => d.name === 'Concrete Works')
    record('the cancelled receipt left its division total (2000.00 - 1250.50)', concreteNow.spent === '749.50' && concreteNow.receipts === 1, JSON.stringify(concreteNow))
    expectStatus('a file cannot be attached to a cancelled receipt', await a.upload(`${fileUrl}?name=late.jpg`, JPEG, 'image/jpeg'), 400, 'cancelled')

    // paid in advance: a payment with no bill yet
    const advance = (await a.call('POST', '/api/site-accounts/suppliers', { name: 'Advance Tiler' })).json
    await a.call('POST', `/api/site-accounts/suppliers/${advance.id}/payments`, { amount: 500, payment_date: today })
    list = await listed()
    record('a supplier paid in advance shows a negative balance', list.suppliers.find((x) => x.id === advance.id).owed === '-500.00')
    record('an advance does not reduce what is owed to the others', list.total_owed === '7499.75', list.total_owed)
    record('suppliers are listed with the most owed first', list.suppliers[0].id === supplier.id && list.suppliers[list.suppliers.length - 1].id === advance.id)

    // another company
    const bSuppliers = (await b.call('GET', '/api/site-accounts/suppliers')).json
    record("company B sees none of company A's suppliers", bSuppliers.suppliers.length === 0 && bSuppliers.total_owed === '0.00', JSON.stringify(bSuppliers))
    expectStatus("company B cannot open company A's supplier statement", await b.call('GET', `/api/site-accounts/suppliers/${supplier.id}`), 404)
    expectStatus("company B cannot record a payment to company A's supplier", await b.call('POST', `/api/site-accounts/suppliers/${supplier.id}/payments`, { amount: 1, payment_date: today }), 404)
    expectStatus("company B cannot cancel company A's receipt", await b.call('POST', `/api/site-accounts/expenses/${bill.json.id}/cancel`, { reason: 'x' }), 404)
    const pay2Id = statement.entries.find((x) => x.kind === 'payment' && !x.cancelled_at).id
    expectStatus("company B cannot cancel company A's payment", await b.call('POST', `/api/site-accounts/payments/${pay2Id}/cancel`, { reason: 'x' }), 404)
    expectStatus("company B cannot use company A's supplier on its own receipt", await b.call('POST', '/api/site-accounts/expenses', { project_id: B.villaId, division_id: bConcrete.id, amount: 5, expense_date: today, payment: 'paid', supplier_id: supplier.id }), 400, 'Supplier does not exist')
    expectStatus('two companies can each have a supplier with the same name', await b.call('POST', '/api/site-accounts/suppliers', { name: 'Sabeh Beton' }), 201)
    record("company A's balance is untouched after all of that", (await statementOf(a, supplier.id)).supplier.owed === '7499.75')

    const e = makeClient(baseUrl)
    record('employee logs in', (await e.login(EMPLOYEE_EMAIL, EMPLOYEE_PASSWORD)).status === 200)
    expectStatus('an employee cannot open Site Accounts', await e.call('GET', '/api/site-accounts'), 403)
    expectStatus('an employee cannot see what suppliers are owed', await e.call('GET', '/api/site-accounts/suppliers'), 403)
    expectStatus('an employee cannot record a payment', await e.call('POST', `/api/site-accounts/suppliers/${supplier.id}/payments`, { amount: 1, payment_date: today }), 403)
    expectStatus('an employee cannot save a receipt', await e.call('POST', '/api/site-accounts/expenses', { ...base }), 403)
    expectStatus('an employee cannot upload a file', await e.upload(`${fileUrl}?name=x.jpg`, JPEG, 'image/jpeg'), 403)
    const eFile = await e.download(fileUrl)
    record('an employee cannot open a receipt file', eFile.status === 403, `status=${eFile.status}`)
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }
}

main()
  .catch((err) => {
    console.error('[site-accounts] FATAL', err)
    process.exitCode = 1
  })
  .finally(() => {
    printReport()
    process.exit(process.exitCode ?? 0)
  })
