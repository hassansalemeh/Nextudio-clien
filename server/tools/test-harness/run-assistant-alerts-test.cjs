// AI assistant proactive-alerts test: zero production connection, zero real AI calls (this phase
// doesn't touch the LLM at all - it's a deterministic detector).
//
// Boots the real Express server against an in-memory PGlite database (same technique as the other
// assistant harnesses), seeds one company with a deliberate mix of findings that SHOULD trigger an
// alert and findings that look similar but SHOULD NOT, then:
//
// 1. Calls detectAlertsForOrganization directly and checks exactly the 4 true positives were created
//    (recall) and none of the near-miss cases were (precision).
// 2. Runs detection again and confirms no duplicates are created for an already-open alert.
// 3. Dismisses one alert, re-runs detection, and confirms a fresh alert for the same finding is free
//    to appear again (dismissing only clears the OPEN one, it doesn't block the finding forever).
// 4. Exercises the HTTP routes: GET lists open alerts sorted by priority, POST .../dismiss removes one,
//    a non-admin is refused, and dismissing an id that isn't an open alert for this company is a 404.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-assistant-alerts-test.cjs

process.env.NODE_ENV = 'test'

const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const crypto = require('crypto')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(SERVER_DIR, '..')
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations')
const DIST_ALERTS = path.join(SERVER_DIR, 'dist', 'modules', 'assistant-alerts')

function log(...args) {
  console.log('[alerts]', ...args)
}

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  log(ok ? 'PASS' : 'FAIL', '-', name, detail ? `(${detail})` : '')
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, 64)
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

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
      /* no body */
    }
    return { status: res.status, json, headers: res.headers }
  }
  async function postFile(pathName, bytes, contentType) {
    const res = await fetch(baseUrl + pathName, {
      method: 'PUT',
      headers: { 'Content-Type': contentType, ...(cookie ? { Cookie: cookie } : {}) },
      body: bytes,
    })
    let json = null
    try {
      json = await res.json()
    } catch {
      /* no body */
    }
    return { status: res.status, json }
  }
  return {
    login: (email, password) => raw('POST', '/api/auth/login', { email, password }),
    get: (p) => raw('GET', p),
    post: (p, body) => raw('POST', p, body),
    putFile: postFile,
  }
}

async function main() {
  log('building server...')
  execSync('npm run build', { cwd: SERVER_DIR, stdio: 'inherit' })

  // ---- patch the exact `pg` module instance the compiled server will require (same technique as the other harnesses) ----
  const pgEntry = require.resolve('pg', { paths: [SERVER_DIR] })
  const { Pool } = require(pgEntry)
  const { PGlite } = require(require.resolve('@electric-sql/pglite', { paths: [SERVER_DIR] }))
  const { btree_gist } = require(require.resolve('@electric-sql/pglite/contrib/btree_gist', { paths: [SERVER_DIR] }))

  const db = new PGlite({ extensions: { btree_gist } })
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
          for (let i = 0; i < copy.length; i++) if (bigintIdx[i] && copy[i] != null) copy[i] = String(copy[i])
          return copy
        })
      } else {
        rows = result.rows.map((row) => {
          const copy = { ...row }
          for (const col of bigintColumns) if (copy[col] != null) copy[col] = String(copy[col])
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
  for (const file of migrationFiles) await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
  log(`applied ${migrationFiles.length} migrations to the in-memory database`)

  async function seedCompanyAdmin(name, tag) {
    const org = await db.query('insert into organizations (name) values ($1) returning id', [name])
    const orgId = String(org.rows[0].id)
    const email = `alerts-${tag}-admin@nextudio.local`
    const password = `alerts-${tag}-admin-pw-12345`
    const user = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [email, hashPassword(password), 'admin'])
    await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3)', [orgId, user.rows[0].id, 'admin'])
    return { orgId, email, password }
  }

  const A = await seedCompanyAdmin('Alerts Test A', 'a')
  const B = await seedCompanyAdmin('Alerts Test B', 'b')

  const EMP_EMAIL = 'alerts-a-employee@nextudio.local'
  const EMP_PASSWORD = 'alerts-a-employee-pw-12345'
  const empRow = await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Non Admin', 'Architect', 1000, $1) returning id", [A.orgId])
  const empUser = await db.query('insert into app_users (email, password_hash, role, employee_id) values ($1, $2, $3, $4) returning id', [EMP_EMAIL, hashPassword(EMP_PASSWORD), 'employee', empRow.rows[0].id])
  const empMember = await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3) returning id', [A.orgId, empUser.rows[0].id, 'employee'])
  await db.query('update employees set organization_member_id = $1 where id = $2', [empMember.rows[0].id, empRow.rows[0].id])
  log('seeded two companies')

  const { app } = require(path.join(SERVER_DIR, 'dist', 'app.js'))
  const httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(0, () => resolve(s))
    s.on('error', reject)
  })
  const baseUrl = `http://localhost:${httpServer.address().port}`
  log(`server listening on ${baseUrl}`)

  const today = new Date().toISOString().slice(0, 10)
  function daysAgo(n) {
    return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
  }
  function daysFromNow(n) {
    return new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
  }

  const MINIMAL_PDF = Buffer.from(
    '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
      '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>endobj\n' +
      '4 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n5 0 obj<</Length 30>>stream\nBT /F1 12 Tf 10 50 Td (Receipt) Tj ET\nendstream\nendobj\n' +
      'xref\n0 6\n0000000000 65535 f \ntrailer<</Size 6/Root 1 0 R>>\nstartxref\n0\n%%EOF',
    'utf8'
  )

  try {
    const a = makeClient(baseUrl)
    record('company A admin logs in', (await a.login(A.email, A.password)).status === 200)

    const clientA = await a.post('/api/clients', { name: 'Alerts Client', contact_name: 'Jo Alerts', email: 'alerts@example.test', phone: '+961-1-222222', address: '1 Alert St' })
    const clientIdA = clientA.json?.id

    // ---- invoices: one true positive (overdue 10 days), two near-misses (3 days overdue, fully paid) ----
    const projForInvoices = await a.post('/api/projects', { client_id: clientIdA, name: 'Invoice Project', status: 'in_progress', fee_status: 'confirmed', total_fee: 20000 })
    const projForInvoicesId = projForInvoices.json?.id

    const invTP1 = await a.post('/api/invoices', {
      invoice_type: 'client_funds', client_id: clientIdA, project_id: projForInvoicesId,
      invoice_date: daysAgo(40), due_date: daysAgo(10),
      items: [{ name: 'Overdue work', quantity: 1, unit: 'ls', unit_price: 5000 }],
    })
    record('seed: TP1 invoice overdue 10 days', invTP1.status === 201, `status=${invTP1.status}`)

    const invTN1 = await a.post('/api/invoices', {
      invoice_type: 'client_funds', client_id: clientIdA, project_id: projForInvoicesId,
      invoice_date: daysAgo(10), due_date: daysAgo(3),
      items: [{ name: 'Barely late work', quantity: 1, unit: 'ls', unit_price: 1000 }],
    })
    record('seed: TN1 invoice overdue only 3 days (under threshold)', invTN1.status === 201, `status=${invTN1.status}`)

    const invTN2 = await a.post('/api/invoices', {
      invoice_type: 'client_funds', client_id: clientIdA, project_id: projForInvoicesId,
      invoice_date: daysAgo(40), due_date: daysAgo(10),
      items: [{ name: 'Fully paid work', quantity: 1, unit: 'ls', unit_price: 2000 }],
    })
    await a.post('/api/payments', { project_id: projForInvoicesId, invoice_id: invTN2.json.id, payment_date: daysAgo(9), amount: 2000, reason: 'Paid in full' })
    record('seed: TN2 invoice overdue but fully paid', invTN2.status === 201, `status=${invTN2.status}`)

    // ---- projects: end-date rules (TP2 in_progress past end date, TN3 future end date, TN4 completed past end date) ----
    const projTP2 = await a.post('/api/projects', { client_id: clientIdA, name: 'Past End Date Project', status: 'in_progress', fee_status: 'confirmed', total_fee: 10000 })
    await db.query('update projects set end_date = $2 where id = $1', [projTP2.json.id, daysAgo(20)])
    const projTN3 = await a.post('/api/projects', { client_id: clientIdA, name: 'Future End Date Project', status: 'in_progress', fee_status: 'confirmed', total_fee: 10000 })
    await db.query('update projects set end_date = $2 where id = $1', [projTN3.json.id, daysFromNow(20)])
    const projTN4 = await a.post('/api/projects', { client_id: clientIdA, name: 'Completed Past End Date Project', status: 'completed', fee_status: 'confirmed', total_fee: 10000 })
    await db.query('update projects set end_date = $2 where id = $1', [projTN4.json.id, daysAgo(20)])
    record(
      'seed: end-date projects created',
      [projTP2, projTN3, projTN4].every((r) => r.status === 201),
      `statuses=${projTP2.status},${projTN3.status},${projTN4.status}`
    )

    // ---- projects: no-recent-hours rules (TP3 old project, never any hours; TN5 old project with recent hours; TN6 too-young project) ----
    const employeeA = await a.post('/api/employees', { full_name: 'Hours Employee', position: 'Architect', monthly_salary: 3000, contact_email: 'hours@example.test' })
    const employeeIdA = employeeA.json?.id

    const projTP3 = await a.post('/api/projects', { client_id: clientIdA, name: 'Stale Project', status: 'in_progress', fee_status: 'confirmed', total_fee: 10000 })
    await db.query('update projects set start_date = $2 where id = $1', [projTP3.json.id, daysAgo(60)])

    const projTN5 = await a.post('/api/projects', { client_id: clientIdA, name: 'Active Old Project', status: 'in_progress', fee_status: 'confirmed', total_fee: 10000 })
    await db.query('update projects set start_date = $2 where id = $1', [projTN5.json.id, daysAgo(60)])
    await a.post(`/api/projects/${projTN5.json.id}/assignments`, { employee_id: employeeIdA })
    await a.post('/api/work-assignments', { project_id: projTN5.json.id, employee_id: employeeIdA, start_date: daysAgo(10), end_date: today, description: 'Recent work' })
    const recentDate = daysAgo(5)
    await a.post('/api/time/manual', {
      employee_id: employeeIdA, project_id: projTN5.json.id, date: recentDate,
      start: `${recentDate}T09:00:00.000Z`, end: `${recentDate}T13:00:00.000Z`,
      day_start: `${recentDate}T00:00:00.000Z`, day_end: `${recentDate}T23:59:59.999Z`, description: 'Recent work',
    })

    const projTN6 = await a.post('/api/projects', { client_id: clientIdA, name: 'Too Young Project', status: 'in_progress', fee_status: 'confirmed', total_fee: 10000 })
    await db.query('update projects set start_date = $2 where id = $1', [projTN6.json.id, daysAgo(10)])
    record(
      'seed: no-recent-hours projects created',
      [projTP3, projTN5, projTN6].every((r) => r.status === 201),
      `statuses=${projTP3.status},${projTN5.status},${projTN6.status}`
    )

    // ---- Site Accounts: enabled, TP4 expense with no receipt, TN7 expense with a receipt filed ----
    await db.query('update organizations set site_accounts_enabled = true where id in ($1, $2)', [A.orgId, B.orgId])
    const divisionA = await db.query('select id from site_divisions where organization_id = $1 order by id limit 1', [A.orgId])
    const divisionIdA = String(divisionA.rows[0].id)
    await a.post('/api/site-accounts/sites', { project_id: projForInvoicesId })
    const supplierA = await a.post('/api/site-accounts/suppliers', { name: 'Alerts Supplier', trade: 'Steel', phone: '70-000111' })
    const supplierIdA = supplierA.json?.id

    const expenseTP4 = await a.post('/api/site-accounts/expenses', {
      project_id: projForInvoicesId, division_id: divisionIdA, supplier_id: supplierIdA,
      payment: 'later', amount: 500, expense_date: daysAgo(15), reference: 'NO-RECEIPT', note: 'No receipt filed',
    })
    record('seed: TP4 expense with no receipt', expenseTP4.status === 201, `status=${expenseTP4.status}`)

    const expenseTN7 = await a.post('/api/site-accounts/expenses', {
      project_id: projForInvoicesId, division_id: divisionIdA, supplier_id: supplierIdA,
      payment: 'later', amount: 600, expense_date: daysAgo(15), reference: 'HAS-RECEIPT', note: 'Receipt filed',
    })
    const fileUpload = await a.putFile(`/api/site-accounts/expenses/${expenseTN7.json.id}/file?name=receipt.pdf`, MINIMAL_PDF, 'application/pdf')
    record('seed: TN7 expense with a receipt filed', expenseTN7.status === 201 && fileUpload.status === 200, `expense=${expenseTN7.status} file=${fileUpload.status}`)

    log('seeding complete\n')

    // ======================================================================
    // 1. Run detection: exactly the 4 true positives, none of the near-misses (recall + precision)
    // ======================================================================
    const { detectAlertsForOrganization, listOpenAlerts } = require(path.join(DIST_ALERTS, 'assistant-alerts.service.js'))

    const firstRunCreated = await detectAlertsForOrganization(A.orgId)
    record('first detection run creates exactly 4 alerts (recall: all 4 true positives found)', firstRunCreated === 4, `created=${firstRunCreated}`)

    const openAfterFirstRun = await listOpenAlerts(A.orgId)
    record('exactly 4 open alerts exist after the first run', openAfterFirstRun.length === 4, `count=${openAfterFirstRun.length}`)

    const kinds = openAfterFirstRun.map((alert) => alert.kind).sort()
    record(
      'all 4 alert kinds are represented (one of each)',
      JSON.stringify(kinds) === JSON.stringify(['invoice_overdue', 'project_no_recent_hours', 'project_past_end_date', 'site_expense_missing_receipt']),
      JSON.stringify(kinds)
    )

    const invoiceAlert = openAfterFirstRun.find((alert) => alert.kind === 'invoice_overdue')
    record('the invoice alert points at the TP1 invoice, not the near-miss ones', invoiceAlert?.record_id === String(invTP1.json.id), JSON.stringify(invoiceAlert))

    const endDateAlert = openAfterFirstRun.find((alert) => alert.kind === 'project_past_end_date')
    record('the end-date alert points at the TP2 project, not the future or completed ones', endDateAlert?.record_id === String(projTP2.json.id), JSON.stringify(endDateAlert))

    const noHoursAlert = openAfterFirstRun.find((alert) => alert.kind === 'project_no_recent_hours')
    record('the no-recent-hours alert points at the TP3 project, not the active or too-young ones', noHoursAlert?.record_id === String(projTP3.json.id), JSON.stringify(noHoursAlert))

    const receiptAlert = openAfterFirstRun.find((alert) => alert.kind === 'site_expense_missing_receipt')
    record('the missing-receipt alert points at the TP4 expense, not the one with a receipt', receiptAlert?.record_id === String(expenseTP4.json.id), JSON.stringify(receiptAlert))

    // ======================================================================
    // 2. Running detection again creates no duplicates
    // ======================================================================
    const secondRunCreated = await detectAlertsForOrganization(A.orgId)
    record('a second detection run creates no new alerts (no duplicates while open)', secondRunCreated === 0, `created=${secondRunCreated}`)
    const openAfterSecondRun = await listOpenAlerts(A.orgId)
    record('still exactly 4 open alerts after the second run', openAfterSecondRun.length === 4, `count=${openAfterSecondRun.length}`)

    // ======================================================================
    // 3. Dismissing an alert frees it up for a fresh one on the next run
    // ======================================================================
    const dismissInvoiceAlert = await a.post(`/api/assistant-alerts/${invoiceAlert.id}/dismiss`, {})
    record('dismissing the invoice alert succeeds', dismissInvoiceAlert.status === 200, `status=${dismissInvoiceAlert.status}`)
    const openAfterDismiss = await listOpenAlerts(A.orgId)
    record('3 open alerts remain right after dismissing one', openAfterDismiss.length === 3, `count=${openAfterDismiss.length}`)

    const thirdRunCreated = await detectAlertsForOrganization(A.orgId)
    record('detection after a dismissal creates exactly 1 fresh alert for the still-overdue invoice', thirdRunCreated === 1, `created=${thirdRunCreated}`)
    const openAfterThirdRun = await listOpenAlerts(A.orgId)
    const freshInvoiceAlert = openAfterThirdRun.find((alert) => alert.kind === 'invoice_overdue')
    record(
      'the fresh invoice alert is a different row than the dismissed one, same invoice',
      openAfterThirdRun.length === 4 && Boolean(freshInvoiceAlert) && freshInvoiceAlert.id !== invoiceAlert.id && freshInvoiceAlert.record_id === String(invTP1.json.id),
      JSON.stringify(freshInvoiceAlert)
    )

    // ======================================================================
    // 4. Company B never sees company A's alerts; cross-tenant detection never crosses either
    // ======================================================================
    const createdForB = await detectAlertsForOrganization(B.orgId)
    record('detection for company B (no matching data) creates nothing', createdForB === 0, `created=${createdForB}`)
    const openForB = await listOpenAlerts(B.orgId)
    record('company B has no open alerts', openForB.length === 0, `count=${openForB.length}`)

    // ======================================================================
    // 5. HTTP routes: role check, sorted-by-priority list, dismiss, 404 on a bad id
    // ======================================================================
    const emp = makeClient(baseUrl)
    await emp.login(EMP_EMAIL, EMP_PASSWORD)
    const empList = await emp.get('/api/assistant-alerts')
    record('a non-admin is refused with 403', empList.status === 403, `status=${empList.status}`)

    const listViaHttp = await a.get('/api/assistant-alerts')
    const priorities = listViaHttp.json.map((alert) => alert.priority)
    const highIndex = priorities.indexOf('high')
    const lowIndex = priorities.lastIndexOf('low')
    record(
      'GET /api/assistant-alerts returns the open list sorted by priority (high before low)',
      listViaHttp.status === 200 && listViaHttp.json.length === 4 && (highIndex === -1 || lowIndex === -1 || highIndex < lowIndex),
      JSON.stringify(priorities)
    )

    const bAdmin = makeClient(baseUrl)
    await bAdmin.login(B.email, B.password)
    const crossDismiss = await bAdmin.post(`/api/assistant-alerts/${freshInvoiceAlert.id}/dismiss`, {})
    record("company B cannot dismiss company A's alert (404)", crossDismiss.status === 404, `status=${crossDismiss.status}`)

    const stillOpenAfterCrossAttempt = await listOpenAlerts(A.orgId)
    record("company A's alert survives company B's dismiss attempt", stillOpenAfterCrossAttempt.some((alert) => alert.id === freshInvoiceAlert.id), '')

    const realDismiss = await a.post(`/api/assistant-alerts/${freshInvoiceAlert.id}/dismiss`, {})
    record('the real owner can dismiss it, and the response is the updated open list', realDismiss.status === 200 && realDismiss.json.length === 3, `status=${realDismiss.status} count=${realDismiss.json?.length}`)

    const dismissAgain = await a.post(`/api/assistant-alerts/${freshInvoiceAlert.id}/dismiss`, {})
    record('dismissing an already-dismissed alert is a 404, not a silent success', dismissAgain.status === 404, `status=${dismissAgain.status}`)
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }
}

main()
  .then(() => {
    const failed = results.filter((r) => !r.ok)
    log('')
    log('==== ASSISTANT ALERTS CHECKS ====')
    for (const r of results) log(r.ok ? 'PASS' : 'FAIL', '-', r.name, r.detail ? `(${r.detail})` : '')
    if (failed.length > 0) {
      log(`\n${failed.length} check(s) failed.`)
      process.exitCode = 1
    } else {
      log('\nAll assistant alerts checks passed.')
    }
  })
  .catch((err) => {
    console.error('[alerts] FATAL', err)
    process.exitCode = 1
  })
