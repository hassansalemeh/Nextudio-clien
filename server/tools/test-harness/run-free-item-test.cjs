// Free item test (FEAT-06): zero production connection.
//
// Boots the real Express server (server/dist/app.js) against an in-memory PGlite database (same
// technique as run-money-modules-test.cjs - see that file for details), then drives the real HTTP API
// directly (no browser) to check that a line item marked "free" behaves correctly end to end:
//
// 1. An estimate with one paid item and one free item totals only the paid item.
// 2. GET on that estimate returns is_free on each item.
// 3. Sending is_free with a non-zero unit_price still saves unit_price as 0.
// 4. A Lump Sum estimate's free item keeps is_free.
// 5. Duplicating an estimate keeps is_free on its items.
// 6. Approving an estimate carries is_free through to the created invoice's item.
// 7. A non-free Itemized item with no unit price is rejected (400).
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-free-item-test.cjs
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
  console.log('[free-item]', ...args)
}

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  log(ok ? 'PASS' : 'FAIL', '-', name, detail ? `(${detail})` : '')
}

function checkFields(name, actual, expected) {
  const mismatches = []
  for (const [key, expectedValue] of Object.entries(expected)) {
    const actualValue = actual ? actual[key] : undefined
    if (actualValue !== expectedValue) {
      mismatches.push(`${key}: expected ${JSON.stringify(expectedValue)}, got ${JSON.stringify(actualValue)}`)
    }
  }
  record(name, mismatches.length === 0, mismatches.join('; '))
}

function printReport() {
  log('')
  log('==== FREE ITEM CHECKS ====')
  for (const r of results) log(r.ok ? 'PASS' : 'FAIL', '-', r.name, r.detail ? `(${r.detail})` : '')
  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    log(`\n${failed.length} check(s) failed.`)
    process.exitCode = 1
  } else {
    log('\nAll checks passed: free items are priced at 0, excluded from totals, and carry is_free through duplicate/approve.')
  }
}

// ---- same scrypt scheme as server/src/modules/auth/auth.service.ts (kept in sync manually) ----
function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, 64)
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

// A tiny cookie-jar HTTP client, logged in as the admin.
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
  return {
    login: (email, password) => raw('POST', '/api/auth/login', { email, password }),
    get: (p) => raw('GET', p),
    post: (p, body) => raw('POST', p, body),
  }
}

function pad(n) {
  return String(n).padStart(2, '0')
}
function yesterdayUtc() {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() - 1)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

async function main() {
  log('building server...')
  execSync('npm run build', { cwd: SERVER_DIR, stdio: 'inherit' })

  // ---- patch the exact `pg` module instance the compiled server will require (same technique as
  // run-money-modules-test.cjs) ----
  const pgEntry = require.resolve('pg', { paths: [SERVER_DIR] })
  const { Pool } = require(pgEntry)
  const { PGlite } = require(require.resolve('@electric-sql/pglite', { paths: [SERVER_DIR] }))
  const { btree_gist } = require(require.resolve('@electric-sql/pglite/contrib/btree_gist', { paths: [SERVER_DIR] }))

  const db = new PGlite({ extensions: { btree_gist, vector: require(require.resolve('@electric-sql/pglite-pgvector', { paths: [SERVER_DIR] })).vector } })
  await db.waitReady
  await db.exec("SET TIME ZONE 'UTC'")

  const PG_BIGINT_OID = 20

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

  const org = await db.query("insert into organizations (name) values ('Free Item Test Co') returning id")
  const orgId = org.rows[0].id

  const ADMIN_EMAIL = 'free-item-admin@nextudio.local'
  const ADMIN_PASSWORD = 'free-item-admin-pw-12345'
  const adminUser = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [
    ADMIN_EMAIL,
    hashPassword(ADMIN_PASSWORD),
    'admin',
  ])
  await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3)', [orgId, adminUser.rows[0].id, 'admin'])
  log('seeded one company with one admin login')

  const { app } = require(path.join(SERVER_DIR, 'dist', 'app.js'))
  const httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(0, () => resolve(s))
    s.on('error', reject)
  })
  const port = httpServer.address().port
  const baseUrl = `http://localhost:${port}`
  log(`server listening on ${baseUrl}`)

  try {
    const admin = makeClient(baseUrl)
    const login = await admin.login(ADMIN_EMAIL, ADMIN_PASSWORD)
    record('admin logs in', login.status === 200, `status=${login.status}`)

    const client = await admin.post('/api/clients', { name: 'Free Item Client', contact_name: null, email: 'client@example.com', phone: null, address: null })
    record('create client', client.status === 201, `status=${client.status}`)
    const clientId = client.json?.id
    const estimateDate = yesterdayUtc()

    // ---- 1 & 2. One paid item and one free item -> total is the paid item only, GET returns is_free ----
    const estimate = await admin.post('/api/estimates', {
      estimate_number: null,
      title: 'Design Services',
      client_id: clientId,
      estimate_date: estimateDate,
      items: [
        { name: 'Concept design', quantity: 2, unit: 'ls', unit_price: 500 },
        { name: 'Site visit', quantity: 1, unit: 'ls', unit_price: 0, is_free: true },
      ],
    })
    record('create estimate with one paid and one free item', estimate.status === 201, `status=${estimate.status}`)
    const estimateId = estimate.json?.id

    const estimateGet = await admin.get(`/api/estimates/${estimateId}`)
    checkFields('total equals the paid item only', estimateGet.json, { subtotal: '1000.00', total: '1000.00' })
    const paidItem = estimateGet.json?.items?.find((i) => i.name === 'Concept design')
    const freeItem = estimateGet.json?.items?.find((i) => i.name === 'Site visit')
    checkFields('GET returns is_free=false on the paid item', paidItem, { is_free: false, unit_price: '500.00' })
    checkFields('GET returns is_free=true on the free item', freeItem, { is_free: true, unit_price: '0.00' })

    // ---- 3. is_free sent with a price -> saved as 0 ----
    const pricedFree = await admin.post('/api/estimates', {
      estimate_number: null,
      title: 'Priced Free Item',
      client_id: clientId,
      estimate_date: estimateDate,
      items: [{ name: 'Free but priced', quantity: 1, unit: 'ls', unit_price: 999, is_free: true }],
    })
    record('create estimate with a free item that still has a price', pricedFree.status === 201, `status=${pricedFree.status}`)
    const pricedFreeGet = await admin.get(`/api/estimates/${pricedFree.json?.id}`)
    checkFields('a free item sent with a price is saved as 0', pricedFreeGet.json?.items?.[0], { is_free: true, unit_price: '0.00' })

    // ---- 4. Lump Sum free item keeps is_free ----
    const lumpSum = await admin.post('/api/estimates', {
      estimate_number: null,
      title: 'Lump Sum Estimate',
      client_id: clientId,
      estimate_date: estimateDate,
      pricing_method: 'lump_sum',
      lump_sum_fee: 2000,
      items: [{ name: 'Free scope item', is_free: true }],
    })
    record('create Lump Sum estimate with a free item', lumpSum.status === 201, `status=${lumpSum.status}`)
    const lumpSumGet = await admin.get(`/api/estimates/${lumpSum.json?.id}`)
    checkFields('Lump Sum free item keeps is_free', lumpSumGet.json?.items?.[0], { is_free: true, unit_price: '0.00' })

    // ---- 5. Duplicate keeps is_free ----
    const duplicate = await admin.post(`/api/estimates/${estimateId}/duplicate`)
    record('duplicate the estimate', duplicate.status === 201, `status=${duplicate.status}`)
    const duplicateFreeItem = duplicate.json?.items?.find((i) => i.name === 'Site visit')
    checkFields('duplicate keeps is_free', duplicateFreeItem, { is_free: true, unit_price: '0.00' })

    // ---- 6. Approving -> the invoice item has is_free true ----
    const approve = await admin.post(`/api/estimates/${estimateId}/approve`)
    record('approve the estimate', approve.status === 201, `status=${approve.status}`)
    const invoiceNumber = approve.json?.invoice_number
    const invoices = await admin.get('/api/invoices')
    const invoiceSummary = invoices.json?.find((i) => i.invoice_number === invoiceNumber)
    const invoiceGet = await admin.get(`/api/invoices/${invoiceSummary?.id}`)
    const invoiceFreeItem = invoiceGet.json?.items?.find((i) => i.name === 'Site visit')
    checkFields('approving carries is_free through to the invoice item', invoiceFreeItem, { is_free: true, unit_price: '0.00' })

    // ---- 7. A non-free Itemized item without a price -> 400 ----
    const missingPrice = await admin.post('/api/estimates', {
      estimate_number: null,
      title: 'Missing Price',
      client_id: clientId,
      estimate_date: estimateDate,
      items: [{ name: 'No price, not free', quantity: 1, unit: 'ls' }],
    })
    record('a non-free Itemized item without a price is rejected (400)', missingPrice.status === 400, `status=${missingPrice.status}`)
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }
}

main()
  .catch((err) => {
    console.error('[free-item] FATAL', err)
    process.exitCode = 1
  })
  .finally(() => {
    printReport()
    process.exit(process.exitCode ?? 0)
  })
