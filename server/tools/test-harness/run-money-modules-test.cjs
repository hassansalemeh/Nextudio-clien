// Money modules test (payments/invoices/receipts/estimates on Prisma): zero production connection.
//
// Boots the real Express server (server/dist/app.js) against an in-memory PGlite database (same
// technique as run-role-tests.cjs - see that file for details), then drives the real HTTP API directly
// (no browser) to check the two things TECH-06 step 3 (moving payments/invoices/receipts/estimates off
// raw pool SQL onto Prisma) must not have broken:
//
// 1. Every field a seeded payment, estimate, invoice and receipt's GET route returns is still shaped
//    exactly like the hand-written SQL shaped it - ids as strings, money as a fixed-point string
//    ("250.75", never a bare number or extra/missing decimals), dates as plain 'YYYY-MM-DD' strings,
//    nested arrays (estimate/invoice items) with the same per-item shape, and nullable fields that are
//    genuinely null coming back as null (never undefined or a stringified "null").
// 2. Two Client Funds invoices created in the same instant for the same company still get two different
//    auto-generated invoice numbers, never the same one (the per-company advisory lock still works the
//    same way through a Prisma transaction as it did through a raw pool client).
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-money-modules-test.cjs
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
  console.log('[money-modules]', ...args)
}

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  log(ok ? 'PASS' : 'FAIL', '-', name, detail ? `(${detail})` : '')
}

// Asserts every key in `expected` is present in `actual` with exactly that value (strict ===, so a
// number where a string was expected fails). Extra keys in `actual` are ignored - this is a shape-and-
// value check on the fields that matter, not a full deep-equal.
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
  log('==== MONEY MODULES CHECKS ====')
  for (const r of results) log(r.ok ? 'PASS' : 'FAIL', '-', r.name, r.detail ? `(${r.detail})` : '')
  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    log(`\n${failed.length} check(s) failed.`)
    process.exitCode = 1
  } else {
    log(
      "\nAll checks passed: payments/estimates/invoices/receipts return the same id/money/date shapes as before, and two invoices created at once still get different numbers."
    )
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
  // run-role-tests.cjs) ----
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

  const org = await db.query("insert into organizations (name) values ('Money Modules Test Co') returning id")
  const orgId = org.rows[0].id

  const ADMIN_EMAIL = 'money-modules-admin@nextudio.local'
  const ADMIN_PASSWORD = 'money-modules-admin-pw-12345'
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

    const client = await admin.post('/api/clients', { name: 'Money Modules Client', contact_name: null, email: 'client@example.com', phone: null, address: null })
    record('create client', client.status === 201, `status=${client.status}`)
    const clientId = client.json?.id

    const project = await admin.post('/api/projects', { client_id: clientId, name: 'Money Modules Project', status: 'in_progress', fee_status: 'pending' })
    record('create project', project.status === 201, `status=${project.status}`)
    const projectId = project.json?.id

    // ---- 1. Payment ----
    const paymentDate = yesterdayUtc()
    const payment = await admin.post('/api/payments', {
      project_id: projectId,
      invoice_id: null,
      payment_date: paymentDate,
      amount: 250.75,
      reason: 'Deposit',
      method: 'bank_transfer',
      reference: 'REF-001',
    })
    record('create payment', payment.status === 201, `status=${payment.status}`)
    const paymentId = payment.json?.id

    const paymentGet = await admin.get(`/api/payments/${paymentId}`)
    checkFields('GET payment returns the same shape as before', paymentGet.json, {
      id: String(paymentId),
      project_id: String(projectId),
      project_name: 'Money Modules Project',
      client_name: 'Money Modules Client',
      invoice_id: null,
      invoice_number: null,
      invoice_type: null,
      payment_date: paymentDate,
      amount: '250.75',
      reason: 'Deposit',
      method: 'bank_transfer',
      reference: 'REF-001',
      cancelled_at: null,
      cancel_reason: null,
      receipt_id: null,
      receipt_number: null,
      edits: 0,
    })

    // ---- 2. Estimate ----
    const estimate = await admin.post('/api/estimates', {
      estimate_number: null,
      title: 'Design Services',
      client_id: clientId,
      estimate_date: paymentDate,
      items: [{ name: 'Concept design', quantity: 2, unit: 'ls', unit_price: 500 }],
    })
    record('create estimate', estimate.status === 201, `status=${estimate.status}`)
    const estimateId = estimate.json?.id

    const estimateGet = await admin.get(`/api/estimates/${estimateId}`)
    checkFields('GET estimate returns the same shape as before', estimateGet.json, {
      id: String(estimateId),
      client_id: String(clientId),
      client_name: 'Money Modules Client',
      title: 'Design Services',
      currency: 'USD',
      status: 'draft',
      document_language: 'en',
      pricing_method: 'itemized',
      subtotal: '1000.00',
      discount: '0.00',
      total: '1000.00',
      project_id: null,
      invoice_id: null,
      invoice_number: null,
      created_project_id: null,
    })
    const item = estimateGet.json?.items?.[0]
    checkFields('GET estimate item returns the same shape as before', item, {
      position: 0,
      name: 'Concept design',
      quantity: '2.00',
      unit: 'ls',
      unit_price: '500.00',
      amount: '1000.00',
    })

    // ---- 3. Approve the estimate -> creates a professional_services invoice and a project ----
    const approve = await admin.post(`/api/estimates/${estimateId}/approve`)
    record('approve estimate', approve.status === 201, `status=${approve.status}`)
    const invoiceNumber = approve.json?.invoice_number
    const createdProjectId = approve.json?.created_project_id
    record('approving creates an invoice number and a project', !!invoiceNumber && !!createdProjectId, `invoice_number=${invoiceNumber} created_project_id=${createdProjectId}`)

    // ---- 4. Invoice (the one approval just created) ----
    const invoices = await admin.get('/api/invoices')
    const invoiceSummary = invoices.json?.find((i) => i.invoice_number === invoiceNumber)
    const invoiceId = invoiceSummary?.id
    const invoiceGet = await admin.get(`/api/invoices/${invoiceId}`)
    checkFields('GET invoice returns the same shape as before', invoiceGet.json, {
      id: String(invoiceId),
      invoice_number: invoiceNumber,
      invoice_type: 'professional_services',
      client_id: String(clientId),
      client_name: 'Money Modules Client',
      estimate_id: String(estimateId),
      estimate_number: estimateGet.json?.estimate_number,
      project_id: String(createdProjectId),
      currency: 'USD',
      document_language: 'en',
      pricing_method: 'itemized',
      subtotal: '1000.00',
      discount: '0.00',
      total: '1000.00',
      paid: 0,
      amount_due: 1000,
      status: 'unpaid',
    })
    const invoiceItem = invoiceGet.json?.items?.[0]
    checkFields('GET invoice item (copied from the estimate) returns the same shape as before', invoiceItem, {
      name: 'Concept design',
      quantity: '2.00',
      unit: 'ls',
      unit_price: '500.00',
      amount: '1000.00',
    })

    // ---- 5. Receipt (linked to the payment created in step 1) ----
    // POST returns the full, refreshed signer list (not just the one created) - find it by name.
    const signer = await admin.post('/api/document-signers', { display_name: 'Money Modules Signer' })
    record('create signer', signer.status === 201, `status=${signer.status}`)
    const signerId = signer.json?.find((s) => s.display_name === 'Money Modules Signer')?.id

    const receipt = await admin.post('/api/receipts', {
      receipt_number: null,
      receipt_date: paymentDate,
      payment_id: paymentId,
      receiver_name: 'Money Modules Client',
      receiver_email: null,
      amount: 250.75,
      reason: 'Deposit',
      issued_by_signer_id: signerId,
      received_by_signer_id: signerId,
      show_paid_stamp: true,
      show_company_stamp: true,
      document_language: 'en',
    })
    record('create receipt linked to the payment', receipt.status === 201, `status=${receipt.status}`)
    const receiptId = receipt.json?.id

    const receiptGet = await admin.get(`/api/receipts/${receiptId}`)
    checkFields('GET receipt returns the same shape as before', receiptGet.json, {
      id: String(receiptId),
      client_id: String(clientId),
      project_id: String(projectId),
      receiver_name: 'Money Modules Client',
      receiver_email: null,
      amount: '250.75',
      currency: 'USD',
      reason: 'Deposit',
      issued_by_admin: 'Money Modules Signer',
      issued_by_signer_id: String(signerId),
      received_by_admin: 'Money Modules Signer',
      received_by_signer_id: String(signerId),
      show_paid_stamp: true,
      show_company_stamp: true,
      document_language: 'en',
      payment_id: String(paymentId),
      cancelled_at: null,
      cancel_reason: null,
      receipt_date: paymentDate,
    })

    // ---- 6. Two Client Funds invoices created in the same instant still get different numbers ----
    const raceProject = await admin.post('/api/projects', { client_id: clientId, name: 'Race Project', status: 'in_progress', fee_status: 'pending' })
    const raceProjectId = raceProject.json?.id

    const [raceA, raceB] = await Promise.all([
      admin.post('/api/invoices', {
        invoice_type: 'client_funds',
        invoice_number: null,
        client_id: clientId,
        project_id: raceProjectId,
        invoice_date: paymentDate,
        items: [{ name: 'Materials', quantity: 1, unit: 'ls', unit_price: 100 }],
      }),
      admin.post('/api/invoices', {
        invoice_type: 'client_funds',
        invoice_number: null,
        client_id: clientId,
        project_id: raceProjectId,
        invoice_date: paymentDate,
        items: [{ name: 'Materials', quantity: 1, unit: 'ls', unit_price: 100 }],
      }),
    ])
    record(
      'two Client Funds invoices created at the same instant both succeed (201)',
      raceA.status === 201 && raceB.status === 201,
      `statuses=${raceA.status},${raceB.status}`
    )
    record(
      'two Client Funds invoices created at the same instant get two different numbers',
      !!raceA.json?.invoice_number && raceA.json.invoice_number !== raceB.json?.invoice_number,
      `numbers=${raceA.json?.invoice_number},${raceB.json?.invoice_number}`
    )
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }
}

main()
  .catch((err) => {
    console.error('[money-modules] FATAL', err)
    process.exitCode = 1
  })
  .finally(() => {
    printReport()
    process.exit(process.exitCode ?? 0)
  })
