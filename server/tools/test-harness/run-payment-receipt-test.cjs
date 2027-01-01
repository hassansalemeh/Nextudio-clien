// FEAT-05 (every payment gets a receipt) test: zero production connection.
//
// Boots the real Express server (server/dist/app.js) against an in-memory PGlite database (same technique
// as run-role-tests.cjs - see that file for details), then drives the real HTTP API directly (no browser)
// as one admin and checks: recording a payment on an invoice created from an approved estimate, through
// POST /api/receipts, creates exactly one payment and one receipt linked together and updates the invoice's
// paid/due; a missing/inactive signer is refused with 400 and leaves no payment behind; and an invoice that
// belongs to another project is refused the same way.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-payment-receipt-test.cjs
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
  console.log('[payment-receipt]', ...args)
}

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  log(ok ? 'PASS' : 'FAIL', '-', name, detail ? `(${detail})` : '')
}

function printReport() {
  log('')
  log('==== PAYMENT+RECEIPT CHECKS ====')
  for (const r of results) log(r.ok ? 'PASS' : 'FAIL', '-', r.name, r.detail ? `(${r.detail})` : '')
  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    log(`\n${failed.length} check(s) failed.`)
    process.exitCode = 1
  } else {
    log('\nAll checks passed: every payment recorded through POST /api/receipts gets exactly one linked receipt, a missing signer leaves no payment behind, and an invoice from another project is refused.')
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
    put: (p, body) => raw('PUT', p, body),
  }
}

async function main() {
  log('building server...')
  execSync('npm run build', { cwd: SERVER_DIR, stdio: 'inherit' })

  // ---- patch the exact `pg` module instance the compiled server will require (same technique as
  // run-isolation-tests.cjs / run-role-tests.cjs) ----
  const pgEntry = require.resolve('pg', { paths: [SERVER_DIR] })
  const { Pool } = require(pgEntry)
  const { PGlite } = require(require.resolve('@electric-sql/pglite', { paths: [SERVER_DIR] }))
  const { btree_gist } = require(require.resolve('@electric-sql/pglite/contrib/btree_gist', { paths: [SERVER_DIR] }))

  const db = new PGlite({ extensions: { btree_gist, vector: require(require.resolve('@electric-sql/pglite-pgvector', { paths: [SERVER_DIR] })).vector } })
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

  // ---- seed one company with one admin ----
  const org = await db.query("insert into organizations (name) values ('Payment Receipt Test Co') returning id")
  const orgId = org.rows[0].id

  const ADMIN_EMAIL = 'payment-receipt-test-admin@nextudio.local'
  const ADMIN_PASSWORD = 'payment-receipt-test-admin-pw-12345'
  const adminUser = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [
    ADMIN_EMAIL,
    hashPassword(ADMIN_PASSWORD),
    'admin',
  ])
  await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3)', [orgId, adminUser.rows[0].id, 'admin'])
  log('seeded one company with one admin login')

  // ---- boot the real server ----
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

    const today = new Date().toISOString().slice(0, 10)

    // ---- two active signers to choose as issued-by/received-by ----
    const signersRes = await admin.post('/api/document-signers', { display_name: 'Issuing Signer' })
    record('creates an issuing signer', signersRes.status === 201, `status=${signersRes.status}`)
    const issuedBySignerId = signersRes.json?.find((s) => s.display_name === 'Issuing Signer')?.id

    const signersRes2 = await admin.post('/api/document-signers', { display_name: 'Receiving Signer' })
    record('creates a receiving signer', signersRes2.status === 201, `status=${signersRes2.status}`)
    const receivedBySignerId = signersRes2.json?.find((s) => s.display_name === 'Receiving Signer')?.id

    // ---- a client, an estimate for it, approved -> a professional-services invoice + its own project
    // (projects.source_invoice_id -> invoices.id; invoices.project_id stays null, same as everywhere else
    // an estimate-approval invoice is used in this codebase's tests) ----
    const client1 = await admin.post('/api/clients', { name: 'Payment Receipt Client' })
    record('creates a client', client1.status === 201, `status=${client1.status}`)
    const clientId1 = client1.json?.id

    const estimate1 = await admin.post('/api/estimates', {
      estimate_date: today,
      client_id: clientId1,
      items: [{ name: 'Design work', quantity: 1, unit: 'ls', unit_price: 1000 }],
    })
    record('creates an estimate', estimate1.status === 201, `status=${estimate1.status}`)
    const estimateId1 = estimate1.json?.id

    const approve1 = await admin.post(`/api/estimates/${estimateId1}/approve`, {})
    record('approves the estimate (creates invoice + project)', approve1.status === 201, `status=${approve1.status}`)
    const invoiceId1 = approve1.json?.invoice_id
    const projectId1 = approve1.json?.created_project_id

    const invoicesBefore = (await admin.get('/api/invoices')).json ?? []
    const invoiceBefore = invoicesBefore.find((i) => String(i.id) === String(invoiceId1))
    record('the new invoice starts unpaid', invoiceBefore && Number(invoiceBefore.paid) === 0, `paid=${invoiceBefore?.paid}`)
    const invoiceTotal = Number(invoiceBefore?.total ?? 0)

    // ==== check 1: recording a payment on this invoice through POST /api/receipts creates exactly one
    // payment and one receipt, linked together, and updates the invoice's paid/due ====
    const paymentsBeforeCheck1 = (await admin.get(`/api/payments?project_id=${projectId1}`)).json ?? []
    const receiptsBeforeCheck1 = (await admin.get('/api/receipts')).json ?? []

    const PAYMENT_AMOUNT = 400
    const receiptRes = await admin.post('/api/receipts', {
      receipt_date: today,
      project_id: projectId1,
      invoice_id: invoiceId1,
      receiver_name: 'Payment Receipt Client',
      receiver_email: null,
      amount: PAYMENT_AMOUNT,
      reason: 'Progress payment',
      method: 'bank_transfer',
      reference: 'REF-001',
      issued_by_signer_id: issuedBySignerId,
      received_by_signer_id: receivedBySignerId,
      receipt_number: null,
    })
    record('POST /api/receipts with invoice_id/method/reference creates the receipt (201)', receiptRes.status === 201, `status=${receiptRes.status} body=${JSON.stringify(receiptRes.json)}`)
    const receiptId1 = receiptRes.json?.id
    const createdPaymentId1 = receiptRes.json?.payment_id

    const paymentsAfterCheck1 = (await admin.get(`/api/payments?project_id=${projectId1}`)).json ?? []
    record(
      'exactly one new payment was created',
      paymentsAfterCheck1.length === paymentsBeforeCheck1.length + 1,
      `before=${paymentsBeforeCheck1.length} after=${paymentsAfterCheck1.length}`
    )
    const newPayment = paymentsAfterCheck1.find((p) => String(p.id) === String(createdPaymentId1))
    record(
      'the created payment carries the invoice_id/method/reference/amount from the request',
      Boolean(
        newPayment &&
          String(newPayment.invoice_id) === String(invoiceId1) &&
          newPayment.method === 'bank_transfer' &&
          newPayment.reference === 'REF-001' &&
          Number(newPayment.amount) === PAYMENT_AMOUNT
      ),
      `payment=${JSON.stringify(newPayment)}`
    )
    record(
      "the created payment's receipt_id/receipt_number point at the new receipt",
      Boolean(newPayment && String(newPayment.receipt_id) === String(receiptId1) && newPayment.receipt_number === receiptRes.json?.receipt_number),
      `payment=${JSON.stringify(newPayment)}`
    )

    const receiptsAfterCheck1 = (await admin.get('/api/receipts')).json ?? []
    record(
      'exactly one new receipt was created',
      receiptsAfterCheck1.length === receiptsBeforeCheck1.length + 1,
      `before=${receiptsBeforeCheck1.length} after=${receiptsAfterCheck1.length}`
    )
    const loadedReceipt = await admin.get(`/api/receipts/${receiptId1}`)
    record(
      'the receipt is linked to exactly the payment that was created with it',
      String(loadedReceipt.json?.payment_id) === String(createdPaymentId1),
      `receipt.payment_id=${loadedReceipt.json?.payment_id} payment_id=${createdPaymentId1}`
    )

    const invoicesAfterCheck1 = (await admin.get('/api/invoices')).json ?? []
    const invoiceAfterCheck1 = invoicesAfterCheck1.find((i) => String(i.id) === String(invoiceId1))
    record(
      "the invoice's paid amount reflects the new payment",
      Number(invoiceAfterCheck1?.paid) === PAYMENT_AMOUNT,
      `paid=${invoiceAfterCheck1?.paid}`
    )
    const dueAfterCheck1 = invoiceTotal - Number(invoiceAfterCheck1?.paid ?? 0)
    record(
      "the invoice's due amount (total - paid) reflects the new payment",
      Math.abs(dueAfterCheck1 - (invoiceTotal - PAYMENT_AMOUNT)) < 0.001,
      `due=${dueAfterCheck1} expected=${invoiceTotal - PAYMENT_AMOUNT}`
    )

    // ==== check 2: a missing signer is refused with 400, and leaves no payment behind ====
    const paymentsBeforeCheck2 = (await admin.get(`/api/payments?project_id=${projectId1}`)).json ?? []
    const BOGUS_SIGNER_ID = '999999'
    const missingSignerRes = await admin.post('/api/receipts', {
      receipt_date: today,
      project_id: projectId1,
      invoice_id: invoiceId1,
      receiver_name: 'Payment Receipt Client',
      amount: 50,
      reason: 'Should be refused',
      issued_by_signer_id: BOGUS_SIGNER_ID,
      received_by_signer_id: receivedBySignerId,
      receipt_number: null,
    })
    record('a missing signer is refused with 400', missingSignerRes.status === 400, `status=${missingSignerRes.status} body=${JSON.stringify(missingSignerRes.json)}`)
    const paymentsAfterCheck2 = (await admin.get(`/api/payments?project_id=${projectId1}`)).json ?? []
    record(
      'no payment was saved when the signer was refused',
      paymentsAfterCheck2.length === paymentsBeforeCheck2.length,
      `before=${paymentsBeforeCheck2.length} after=${paymentsAfterCheck2.length}`
    )

    // ==== check 3: an invoice that belongs to another project is refused ====
    const client2 = await admin.post('/api/clients', { name: 'Payment Receipt Client 2' })
    record('creates a second client', client2.status === 201, `status=${client2.status}`)
    const clientId2 = client2.json?.id
    const project2 = await admin.post('/api/projects', { client_id: clientId2, name: 'Unrelated Project', status: 'in_progress', fee_status: 'pending' })
    record('creates a second, unrelated project', project2.status === 201, `status=${project2.status}`)
    const projectId2 = project2.json?.id

    const paymentsBeforeCheck3 = (await admin.get(`/api/payments?project_id=${projectId2}`)).json ?? []
    const wrongProjectRes = await admin.post('/api/receipts', {
      receipt_date: today,
      project_id: projectId2,
      invoice_id: invoiceId1, // belongs to project1, not project2
      receiver_name: 'Payment Receipt Client 2',
      amount: 50,
      reason: 'Should be refused',
      issued_by_signer_id: issuedBySignerId,
      received_by_signer_id: receivedBySignerId,
      receipt_number: null,
    })
    record(
      "an invoice belonging to another project is refused with 400",
      wrongProjectRes.status === 400,
      `status=${wrongProjectRes.status} body=${JSON.stringify(wrongProjectRes.json)}`
    )
    const paymentsAfterCheck3 = (await admin.get(`/api/payments?project_id=${projectId2}`)).json ?? []
    record(
      'no payment was saved when the invoice belonged to another project',
      paymentsAfterCheck3.length === paymentsBeforeCheck3.length,
      `before=${paymentsBeforeCheck3.length} after=${paymentsAfterCheck3.length}`
    )
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }
}

main()
  .catch((err) => {
    console.error('[payment-receipt] FATAL', err)
    process.exitCode = 1
  })
  .finally(() => {
    printReport()
    process.exit(process.exitCode ?? 0)
  })
