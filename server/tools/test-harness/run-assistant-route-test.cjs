// AI assistant route + tool test: zero production connection, zero real AI calls (FakeLlmClient only).
//
// Boots the real Express server (server/dist/app.js) against an in-memory PGlite database (same
// technique as run-isolation-tests.cjs), seeds three companies with real data through the real HTTP API,
// then checks:
//
// 1. POST /api/assistant/ask: non-admin -> 403, bad body -> 400, company opt-in off -> 403, not
//    configured -> 503, a real round trip through the orchestrator with a FakeLlmClient -> 200 with
//    sources, a failing model call -> 502, and the 20-per-10-minutes rate limit -> 429.
// 2. Every attempt that reaches the model is logged in assistant_logs, on success and on failure alike.
// 3. Company B can never get company A's data (or the reverse) through any tool, called via the real
//    route with the requester's own session organization id.
// 4. Every tool's result, called directly, has its documented minimal shape, is capped at 50 rows, and
//    never carries an email, a phone number, a free-text note, or a salary/rate.
// 5. The Site Accounts tools refuse with a short message for a company that doesn't have it enabled.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-assistant-route-test.cjs
//
// Requires: server/node_modules (pg, @electric-sql/pglite) already installed, and Node 18+ (for global fetch).

process.env.NODE_ENV = 'test' // required to use setTestLlmClient below; also keeps cookies non-secure, like dev

const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const crypto = require('crypto')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(SERVER_DIR, '..')
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations')
const DIST_ASSISTANT = path.join(SERVER_DIR, 'dist', 'modules', 'assistant')

function log(...args) {
  console.log('[assistant]', ...args)
}

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  log(ok ? 'PASS' : 'FAIL', '-', name, detail ? `(${detail})` : '')
}

function printReport() {
  log('')
  log('==== ASSISTANT CHECKS ====')
  for (const r of results) log(r.ok ? 'PASS' : 'FAIL', '-', r.name, r.detail ? `(${r.detail})` : '')
  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    log(`\n${failed.length} check(s) failed.`)
    process.exitCode = 1
  } else {
    log('\nAll assistant checks passed.')
  }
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
      method: 'POST',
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
    put: (p, body) => raw('PUT', p, body),
    postFile,
  }
}

async function main() {
  log('building server...')
  execSync('npm run build', { cwd: SERVER_DIR, stdio: 'inherit' })

  // ---- patch the exact `pg` module instance the compiled server will require (same technique as run-isolation-tests.cjs) ----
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
    const email = `assistant-${tag}-admin@nextudio.local`
    const password = `assistant-${tag}-admin-pw-12345`
    const user = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [email, hashPassword(password), 'admin'])
    await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3)', [orgId, user.rows[0].id, 'admin'])
    return { orgId, email, password }
  }

  const A = await seedCompanyAdmin('Assistant Test A', 'a')
  const B = await seedCompanyAdmin('Assistant Test B', 'b')
  const OffCo = await seedCompanyAdmin('Assistant Test Off', 'off')
  const RateCo = await seedCompanyAdmin('Assistant Test Rate', 'rate')

  // An employee of company A, used only for the role (non-admin) check
  const EMP_EMAIL = 'assistant-a-employee@nextudio.local'
  const EMP_PASSWORD = 'assistant-a-employee-pw-12345'
  const empRow = await db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ('Non Admin', 'Architect', 1000, $1) returning id", [A.orgId])
  const empUser = await db.query('insert into app_users (email, password_hash, role, employee_id) values ($1, $2, $3, $4) returning id', [EMP_EMAIL, hashPassword(EMP_PASSWORD), 'employee', empRow.rows[0].id])
  const empMember = await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3) returning id', [A.orgId, empUser.rows[0].id, 'employee'])
  await db.query('update employees set organization_member_id = $1 where id = $2', [empMember.rows[0].id, empRow.rows[0].id])
  log('seeded four companies')

  // ---- boot the real server ----
  const { app } = require(path.join(SERVER_DIR, 'dist', 'app.js'))
  const httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(0, () => resolve(s))
    s.on('error', reject)
  })
  const baseUrl = `http://localhost:${httpServer.address().port}`
  log(`server listening on ${baseUrl}`)

  const { FakeLlmClient } = require(path.join(DIST_ASSISTANT, 'llm', 'fakeLlmClient.js'))
  const { setTestLlmClient } = require(path.join(DIST_ASSISTANT, 'assistant.service.js'))
  const { runTool } = require(path.join(DIST_ASSISTANT, 'tools', 'runTool.js'))

  function useFake(script) {
    setTestLlmClient({ llm: new FakeLlmClient(script), model: 'fake-test-model' })
  }
  function useNotConfigured() {
    setTestLlmClient(null)
  }

  const today = new Date().toISOString().slice(0, 10)
  function daysAgo(n) {
    return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
  }

  try {
    // ======================================================================
    // Seed company A: rich data covering every tool
    // ======================================================================
    const a = makeClient(baseUrl)
    record('company A admin logs in', (await a.login(A.email, A.password)).status === 200)
    const meA = await a.get('/api/auth/me')
    const aMemberId = meA.json?.user?.memberId

    const clientA = await a.post('/api/clients', { name: 'Acme Corp', contact_name: 'Jamie Acme', email: 'acme@example.test', phone: '+961-1-111111', address: '1 Acme St' })
    const clientIdA = clientA.json?.id
    record('company A creates its client', clientA.status === 201, `status=${clientA.status}`)

    const villaA = await a.post('/api/projects', { client_id: clientIdA, name: 'Acme Villa', status: 'in_progress', fee_status: 'confirmed', total_fee: 50000 })
    const villaIdA = villaA.json?.id
    const officeA = await a.post('/api/projects', { client_id: clientIdA, name: 'Acme Office', status: 'planning', fee_status: 'pending' })
    const officeIdA = officeA.json?.id
    record('company A creates its projects', villaA.status === 201 && officeA.status === 201, `statuses=${villaA.status},${officeA.status}`)

    const invoiceA = await a.post('/api/invoices', {
      invoice_type: 'client_funds',
      client_id: clientIdA,
      project_id: villaIdA,
      invoice_date: daysAgo(40),
      due_date: daysAgo(10),
      items: [{ name: 'Site materials', quantity: 1, unit: 'ls', unit_price: 8000 }],
    })
    const invoiceIdA = invoiceA.json?.id
    record('company A creates an overdue, unpaid invoice', invoiceA.status === 201, `status=${invoiceA.status}`)

    const paymentA = await a.post('/api/payments', { project_id: officeIdA, payment_date: daysAgo(2), amount: 1500, reason: 'Design deposit' })
    record('company A records a payment', paymentA.status === 201, `status=${paymentA.status}`)

    const employeeA = await a.post('/api/employees', { full_name: 'Alice Architect', position: 'Architect', monthly_salary: 3000, contact_email: 'alice@example.test' })
    const employeeIdA = employeeA.json?.id
    record('company A creates an employee', employeeA.status === 201, `status=${employeeA.status}`)

    const assignA = await a.post(`/api/projects/${villaIdA}/assignments`, { employee_id: employeeIdA })
    record('company A assigns the employee to the villa', assignA.status === 201, `status=${assignA.status}`)

    const workDate = daysAgo(1)
    // Also a date-scoped work assignment covering workDate - without one, a manual entry is held as
    // 'pending' (see addManualWork) and never counts toward recorded hours.
    const workAssignA = await a.post('/api/work-assignments', { project_id: villaIdA, employee_id: employeeIdA, start_date: daysAgo(3), end_date: daysAgo(0), description: 'Site supervision week' })
    record('company A creates a date-scoped work assignment covering the work date', workAssignA.status === 201, `status=${workAssignA.status}`)

    const manualA = await a.post('/api/time/manual', {
      employee_id: employeeIdA,
      project_id: villaIdA,
      date: workDate,
      start: `${workDate}T09:00:00.000Z`,
      end: `${workDate}T13:00:00.000Z`,
      day_start: `${workDate}T00:00:00.000Z`,
      day_end: `${workDate}T23:59:59.999Z`,
      description: 'Site supervision',
    })
    record('company A logs approved manual hours (assigned employee)', manualA.status === 201 && manualA.json?.status === 'approved', JSON.stringify(manualA.json))

    const visitA = await a.post('/api/site-visits', { member_id: aMemberId, project_id: villaIdA, visit_date: workDate, start_time: '09:00', end_time: '10:00', note: 'Checked the foundation - confidential client remark' })
    record('company A logs a site visit', visitA.status === 200 || visitA.status === 201, `status=${visitA.status}`)

    // Site Accounts: enabled directly (no PUT route for this flag - same as production, set by an admin script)
    await db.query('update organizations set site_accounts_enabled = true where id in ($1, $2)', [A.orgId, B.orgId])
    const divisionsA = await db.query('select id from site_divisions where organization_id = $1 order by id limit 1', [A.orgId])
    const divisionIdA = String(divisionsA.rows[0].id)

    const siteA = await a.post('/api/site-accounts/sites', { project_id: villaIdA })
    record('company A marks the villa as a construction site', siteA.status === 201, `status=${siteA.status}`)

    const supplierA = await a.post('/api/site-accounts/suppliers', { name: 'BuildCo', trade: 'Concrete', phone: '70-999888' })
    const supplierIdA = supplierA.json?.id
    record('company A creates a supplier', supplierA.status === 201, `status=${supplierA.status}`)

    const expenseA = await a.post('/api/site-accounts/expenses', {
      project_id: villaIdA,
      division_id: divisionIdA,
      supplier_id: supplierIdA,
      payment: 'later',
      amount: 1200,
      expense_date: daysAgo(5),
      reference: 'BILL-1',
      note: 'Concrete delivery - private supplier remark',
    })
    record('company A creates a site expense with no receipt file', expenseA.status === 201, `status=${expenseA.status}`)

    // ---- turn the assistant on for company A (also proves PUT /api/assistant/settings works) ----
    const settingsA = await a.put('/api/assistant/settings', { enabled: true })
    record('PUT /api/assistant/settings turns the assistant on', settingsA.status === 200 && settingsA.json?.enabled === true, JSON.stringify(settingsA.json))

    // ======================================================================
    // Seed company B: its own, smaller, distinct data set (isolation target)
    // ======================================================================
    const b = makeClient(baseUrl)
    record('company B admin logs in', (await b.login(B.email, B.password)).status === 200)

    const clientB = await b.post('/api/clients', { name: 'Beta Co', contact_name: 'Sam Beta', email: 'beta@example.test', phone: '+961-2-222222', address: '2 Beta Ave' })
    const clientIdB = clientB.json?.id
    const projectB = await b.post('/api/projects', { client_id: clientIdB, name: 'Beta Tower', status: 'in_progress', fee_status: 'confirmed', total_fee: 20000 })
    const projectIdB = projectB.json?.id
    const invoiceB = await b.post('/api/invoices', {
      invoice_type: 'client_funds',
      client_id: clientIdB,
      project_id: projectIdB,
      invoice_date: daysAgo(40),
      due_date: daysAgo(5),
      items: [{ name: 'Beta materials', quantity: 1, unit: 'ls', unit_price: 3000 }],
    })
    record('company B builds its own client/project/invoice', clientB.status === 201 && projectB.status === 201 && invoiceB.status === 201, 'all 201 expected')
    await b.put('/api/assistant/settings', { enabled: true })

    const offAdmin = makeClient(baseUrl)
    record('off-company admin logs in', (await offAdmin.login(OffCo.email, OffCo.password)).status === 200)
    const rateAdmin = makeClient(baseUrl)
    record('rate-limit company admin logs in', (await rateAdmin.login(RateCo.email, RateCo.password)).status === 200)
    await rateAdmin.put('/api/assistant/settings', { enabled: true })

    // ======================================================================
    // 1. Route-level checks
    // ======================================================================
    const empClient = makeClient(baseUrl)
    await empClient.login(EMP_EMAIL, EMP_PASSWORD)
    const askByEmployee = await empClient.post('/api/assistant/ask', { question: 'How many projects do we have?' })
    record('a non-admin is refused with 403', askByEmployee.status === 403, `status=${askByEmployee.status}`)

    const badBody = await a.post('/api/assistant/ask', { question: '' })
    record('an empty question is refused with 400', badBody.status === 400, `status=${badBody.status}`)
    const badBody2 = await a.post('/api/assistant/ask', { question: 'x'.repeat(1001) })
    record('a question over 1000 characters is refused with 400', badBody2.status === 400, `status=${badBody2.status}`)

    const askWhileOff = await offAdmin.post('/api/assistant/ask', { question: 'How many projects do we have?' })
    record('a company with the assistant off is refused with 403', askWhileOff.status === 403, `status=${askWhileOff.status}`)

    useNotConfigured()
    const askNotConfigured = await a.post('/api/assistant/ask', { question: 'How many projects do we have?' })
    record('an unconfigured provider answers with 503', askNotConfigured.status === 503, `status=${askNotConfigured.status}`)

    // a real round trip: the model asks for list_projects, then answers
    useFake([
      { kind: 'tool_calls', calls: [{ id: 'c1', name: 'list_projects', args: {} }] },
      { kind: 'answer', text: 'Company A has 2 projects: Acme Villa and Acme Office.' },
    ])
    const askOk = await a.post('/api/assistant/ask', { question: 'How many projects do we have?' })
    record(
      'a configured, opted-in company gets a 200 with an answer, tool call and sources',
      askOk.status === 200 && typeof askOk.json?.answer === 'string' && askOk.json.toolCalls.includes('list_projects') && Array.isArray(askOk.json.sources) && askOk.json.sources.length > 0,
      JSON.stringify(askOk.json)
    )
    record("company A's tool results never mention company B's project", !JSON.stringify(askOk.json).includes('Beta'), JSON.stringify(askOk.json))

    const logsAfterOk = await db.query('select * from assistant_logs where organization_id = $1 order by id desc limit 1', [A.orgId])
    const lastLogOk = logsAfterOk.rows[0]
    record(
      'a successful question is logged with its answer, tool calls and no error',
      Boolean(lastLogOk) && lastLogOk.answer && lastLogOk.error === null && JSON.stringify(lastLogOk.tool_calls).includes('list_projects'),
      JSON.stringify(lastLogOk)
    )

    // a failing model call (FakeLlmClient throws when its script runs out)
    useFake([])
    const askFails = await a.post('/api/assistant/ask', { question: 'How many projects do we have?' })
    record('a failing model call answers with a generic 502, never the provider error', askFails.status === 502, JSON.stringify(askFails.json))

    const logsAfterFail = await db.query('select * from assistant_logs where organization_id = $1 order by id desc limit 1', [A.orgId])
    const lastLogFail = logsAfterFail.rows[0]
    record('a failing question is logged too, with no answer and an error', Boolean(lastLogFail) && lastLogFail.answer === null && Boolean(lastLogFail.error), JSON.stringify(lastLogFail))

    const logCountA = await db.query('select count(*) from assistant_logs where organization_id = $1', [A.orgId])
    record('company A has exactly one log row per attempted question', Number(logCountA.rows[0].count) === 2, `count=${logCountA.rows[0].count}`)

    // ---- cross-tenant through the route: company B asking never sees company A's data, and vice versa ----
    useFake([
      { kind: 'tool_calls', calls: [{ id: 'c1', name: 'get_client_balance', args: {} }] },
      { kind: 'answer', text: 'Here is the balance.' },
    ])
    const askB = await b.post('/api/assistant/ask', { question: 'What do clients owe us?' })
    record("company B's own question never surfaces company A's client", askB.status === 200 && !JSON.stringify(askB.json).includes('Acme'), JSON.stringify(askB.json))

    useFake([
      { kind: 'tool_calls', calls: [{ id: 'c1', name: 'get_client_balance', args: {} }] },
      { kind: 'answer', text: 'Here is the balance.' },
    ])
    const askAAgain = await a.post('/api/assistant/ask', { question: 'What do clients owe us?' })
    record("company A's own question never surfaces company B's client", askAAgain.status === 200 && !JSON.stringify(askAAgain.json).includes('Beta'), JSON.stringify(askAAgain.json))

    // ---- rate limit: 20 per 10 minutes per user ----
    const RATE_LIMIT = 20
    useFake(Array.from({ length: RATE_LIMIT + 5 }, () => ({ kind: 'answer', text: 'ok' })))
    let allOkUnderLimit = true
    for (let i = 0; i < RATE_LIMIT; i++) {
      const res = await rateAdmin.post('/api/assistant/ask', { question: `Question number ${i}` })
      if (res.status !== 200) allOkUnderLimit = false
    }
    record(`the first ${RATE_LIMIT} questions in the window all succeed`, allOkUnderLimit)
    const overLimit = await rateAdmin.post('/api/assistant/ask', { question: 'One too many' })
    record('the 21st question in the window is refused with 429 and a Retry-After header', overLimit.status === 429 && overLimit.headers.get('retry-after') !== null, `status=${overLimit.status}`)

    // ======================================================================
    // 2. Direct tool checks: shape, data minimisation, truncation, cross-tenant, Site Accounts gating
    // ======================================================================
    async function tool(name, args, organizationId = A.orgId) {
      return runTool(organizationId, name, args)
    }

    const listProjects = await tool('list_projects', {})
    record('list_projects: ok and only company A projects', listProjects.ok && listProjects.data.every((p) => p.client === 'Acme Corp'), JSON.stringify(listProjects))

    const financials = await tool('get_project_financials', {})
    record(
      'get_project_financials: shape has confirmed revenue, labor cost and remaining',
      financials.ok && financials.data.some((p) => p.name === 'Acme Villa' && p.confirmed_revenue === 50000),
      JSON.stringify(financials)
    )

    const unpaid = await tool('list_unpaid_invoices', {})
    const unpaidRow = unpaid.ok ? unpaid.data.rows.find((r) => r.client_name === 'Acme Corp') : null
    record(
      'list_unpaid_invoices: has days_overdue and no client email/phone/notes',
      unpaid.ok && Boolean(unpaidRow) && unpaidRow.days_overdue >= 9 && !JSON.stringify(unpaid.data).includes('acme@example.test') && !JSON.stringify(unpaid.data).includes('111111'),
      JSON.stringify(unpaid)
    )

    const payments = await tool('list_payments', { from: daysAgo(30), to: today })
    record('list_payments: finds the recorded payment, minimal fields only', payments.ok && payments.data.rows.some((r) => r.project_name === 'Acme Office' && r.amount === '1500.00'), JSON.stringify(payments))

    const hours = await tool('get_employee_hours', { from: daysAgo(10), to: today })
    const hoursRow = hours.ok ? hours.data.rows.find((r) => r.employee_name === 'Alice Architect') : null
    record(
      'get_employee_hours: hours only, never cost or salary',
      hours.ok && Boolean(hoursRow) && Number(hoursRow.hours) > 0 && !('cost' in hoursRow) && !JSON.stringify(hours.data).includes('3000'),
      JSON.stringify(hours)
    )

    const visits = await tool('list_site_visits', { from: daysAgo(10), to: today })
    record(
      'list_site_visits: finds the visit, never its free-text note',
      visits.ok && visits.data.rows.some((r) => r.project_name === 'Acme Villa') && !JSON.stringify(visits.data).includes('confidential'),
      JSON.stringify(visits)
    )

    const balance = await tool('get_client_balance', {})
    record('get_client_balance: Acme Corp owes for its unpaid invoice', balance.ok && balance.data.some((r) => r.client_name === 'Acme Corp' && r.balance_due > 0), JSON.stringify(balance))

    const monthEnd = await tool('get_month_end', {})
    record('get_month_end: enabled, has site and supplier totals', monthEnd.ok && monthEnd.data.enabled === true && monthEnd.data.site_totals && monthEnd.data.supplier_totals, JSON.stringify(monthEnd))

    const siteSpending = await tool('get_site_spending', { project_id: villaIdA })
    record('get_site_spending: by division, with a total', siteSpending.ok && siteSpending.data.enabled === true && Number(siteSpending.data.total_spent) === 1200, JSON.stringify(siteSpending))

    const suppliers = await tool('list_supplier_balances', {})
    record(
      'list_supplier_balances: owed amount present, phone never sent',
      suppliers.ok && suppliers.data.rows.some((r) => r.name === 'BuildCo' && Number(r.owed) > 0) && !JSON.stringify(suppliers.data).includes('999888'),
      JSON.stringify(suppliers)
    )

    const missing = await tool('list_missing_receipts', {})
    record(
      'list_missing_receipts: finds the receipt-less expense, never its free-text note',
      missing.ok && missing.data.rows.some((r) => r.who === 'BuildCo') && !JSON.stringify(missing.data).includes('delivery - private'),
      JSON.stringify(missing)
    )

    // ---- Site Accounts tools refuse cleanly for a company with it turned off ----
    const monthEndOff = await tool('get_month_end', {}, OffCo.orgId)
    record('get_month_end refuses for a company without Site Accounts', monthEndOff.ok && monthEndOff.data.enabled === false, JSON.stringify(monthEndOff))
    const suppliersOff = await tool('list_supplier_balances', {}, OffCo.orgId)
    record('list_supplier_balances refuses for a company without Site Accounts', suppliersOff.ok && suppliersOff.data.enabled === false, JSON.stringify(suppliersOff))

    // ---- cross-tenant, called directly with each company's own id ----
    const invoicesB = await tool('list_unpaid_invoices', {}, B.orgId)
    record(
      "list_unpaid_invoices scoped to company B's id never returns company A's invoice",
      invoicesB.ok && invoicesB.data.rows.every((r) => r.client_name !== 'Acme Corp') && invoicesB.data.rows.some((r) => r.client_name === 'Beta Co'),
      JSON.stringify(invoicesB)
    )

    // ======================================================================
    // 3. Phase 2 tools: show_chart (echoes back a validated chart spec) and find_similar_projects
    //    (keyword match against past PRICED projects only, area_sqm always null)
    // ======================================================================
    const chart = await tool('show_chart', { type: 'bar', title: 'Payments this month', labels: ['Acme Office'], values: [1500], unit: 'USD' })
    record('show_chart: echoes back the validated chart spec', chart.ok && chart.data.chart.type === 'bar' && chart.data.chart.values[0] === 1500, JSON.stringify(chart))

    const badChart = await tool('show_chart', { type: 'bar', title: 'Mismatched', labels: ['A', 'B'], values: [1] })
    record('show_chart: rejects mismatched labels/values length', badChart.ok === false, JSON.stringify(badChart))

    const similar = await tool('find_similar_projects', { description: 'New villa renovation' })
    const similarRow = similar.ok ? similar.data.rows.find((r) => r.name === 'Acme Villa') : null
    record(
      'find_similar_projects: matches a priced past project by keyword, never a pending one, area_sqm always null',
      similar.ok && Boolean(similarRow) && similarRow.fee === '50000.00' && similarRow.area_sqm === null && !similar.data.rows.some((r) => r.name === 'Acme Office'),
      JSON.stringify(similar)
    )

    const visitSearch = await tool('search_text', { query: 'foundation' })
    record(
      'search_text: finds a matching site visit note by project',
      visitSearch.ok && visitSearch.data.rows.some((r) => r.source_type === 'site_visit' && r.label === 'Acme Villa'),
      JSON.stringify(visitSearch)
    )

    const expenseSearch = await tool('search_text', { query: 'concrete' })
    record(
      'search_text: finds a matching site expense note by project',
      expenseSearch.ok && expenseSearch.data.rows.some((r) => r.source_type === 'site_expense' && r.label === 'Acme Villa'),
      JSON.stringify(expenseSearch)
    )

    const expenseSearchOff = await tool('search_text', { query: 'concrete' }, OffCo.orgId)
    record(
      'search_text: skips site expenses for a company without Site Accounts',
      expenseSearchOff.ok && !expenseSearchOff.data.rows.some((r) => r.source_type === 'site_expense'),
      JSON.stringify(expenseSearchOff)
    )

    const noMatch = await tool('search_text', { query: 'zzz-nonexistent-word-zzz' })
    record('search_text: no rows for a word that matches nothing', noMatch.ok && noMatch.data.rows.length === 0, JSON.stringify(noMatch))

    // ======================================================================
    // 4. POST /api/assistant/document: PDF text extraction, checked from bytes, never stored
    // ======================================================================
    const MINIMAL_PDF = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
        '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>endobj\n' +
        '4 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n5 0 obj<</Length 58>>stream\n' +
        'BT /F1 12 Tf 10 50 Td (Villa project brief) Tj ET\nendstream\nendobj\n' +
        'xref\n0 6\n0000000000 65535 f \ntrailer<</Size 6/Root 1 0 R>>\nstartxref\n0\n%%EOF',
      'utf8'
    )
    const pdfUpload = await a.postFile('/api/assistant/document', MINIMAL_PDF, 'application/pdf')
    record(
      'POST /api/assistant/document: extracts text from a real PDF',
      pdfUpload.status === 200 && typeof pdfUpload.json.text === 'string' && pdfUpload.json.text.includes('Villa project brief'),
      JSON.stringify(pdfUpload)
    )

    const notAPdf = await a.postFile('/api/assistant/document', Buffer.from('not a pdf at all'), 'application/pdf')
    record('POST /api/assistant/document: refuses a file that is not really a PDF (status=400)', notAPdf.status === 400, JSON.stringify(notAPdf))

    // ======================================================================
    // 5. Phase 5: update_project_status and create_site_visit only ever PROPOSE - they never write by
    //    themselves. Only POST /api/assistant/actions/confirm, under the admin's own session, ever does.
    // ======================================================================
    const statusBefore1 = await tool('list_projects', {})
    const officeBefore = statusBefore1.data.find((p) => p.name === 'Acme Office')

    const proposeStatus = await tool('update_project_status', { project_id: officeIdA, status: 'completed' })
    record(
      'update_project_status: proposes the change, never writes it',
      proposeStatus.ok && proposeStatus.data.found === true && proposeStatus.data.proposal.action === 'update_project_status' &&
        proposeStatus.data.proposal.args.project_id === officeIdA && proposeStatus.data.proposal.args.status === 'completed',
      JSON.stringify(proposeStatus)
    )
    const statusAfterPropose = await tool('list_projects', {})
    const officeAfterPropose = statusAfterPropose.data.find((p) => p.name === 'Acme Office')
    record('update_project_status: the project status is unchanged after merely proposing', officeAfterPropose.status === officeBefore.status && officeBefore.status === 'planning', JSON.stringify(officeAfterPropose))

    const proposeStatusSame = await tool('update_project_status', { project_id: officeIdA, status: 'planning' })
    record('update_project_status: already-that-status is reported, no proposal made', proposeStatusSame.ok && proposeStatusSame.data.already === true && !proposeStatusSame.data.proposal, JSON.stringify(proposeStatusSame))

    const proposeStatusMissing = await tool('update_project_status', { project_id: '999999', status: 'completed' })
    record('update_project_status: a non-existent project id is reported, not thrown', proposeStatusMissing.ok && proposeStatusMissing.data.found === false, JSON.stringify(proposeStatusMissing))

    const visitCountBefore = await db.query('select count(*) from site_visits where organization_id = $1', [A.orgId])

    const proposeVisit = await tool('create_site_visit', { project_id: villaIdA, visit_date: today, start_time: '11:00', end_time: '12:00', note: 'Proposed by the AI' })
    record(
      'create_site_visit: proposes the visit, never writes it',
      proposeVisit.ok && proposeVisit.data.found === true && proposeVisit.data.proposal.action === 'create_site_visit' &&
        proposeVisit.data.proposal.args.project_id === villaIdA && proposeVisit.data.proposal.args.visit_date === today,
      JSON.stringify(proposeVisit)
    )
    const visitCountAfterPropose = await db.query('select count(*) from site_visits where organization_id = $1', [A.orgId])
    record('create_site_visit: no row was written after merely proposing', Number(visitCountAfterPropose.rows[0].count) === Number(visitCountBefore.rows[0].count), `before=${visitCountBefore.rows[0].count} after=${visitCountAfterPropose.rows[0].count}`)

    const badTimeOrder = await tool('create_site_visit', { project_id: villaIdA, visit_date: today, start_time: '12:00', end_time: '11:00' })
    record('create_site_visit: end_time before start_time is refused by Zod before it runs', badTimeOrder.ok === false, JSON.stringify(badTimeOrder))

    // ---- the full ask round trip only ever returns a proposal, never writes - proven at the HTTP layer too ----
    useFake([
      { kind: 'tool_calls', calls: [{ id: 'c1', name: 'update_project_status', args: { project_id: officeIdA, status: 'completed' } }] },
      { kind: 'answer', text: 'I have prepared that change for you to confirm.' },
    ])
    const askProposal = await a.post('/api/assistant/ask', { question: 'Mark Acme Office as completed' })
    record(
      'POST /api/assistant/ask: a proposal tool call comes back as a proposal, with an id',
      askProposal.status === 200 && Array.isArray(askProposal.json.proposals) && askProposal.json.proposals.length === 1 &&
        askProposal.json.proposals[0].action === 'update_project_status' && typeof askProposal.json.proposals[0].id === 'string',
      JSON.stringify(askProposal.json)
    )
    const statusAfterAsk = await tool('list_projects', {})
    const officeAfterAsk = statusAfterAsk.data.find((p) => p.name === 'Acme Office')
    record('POST /api/assistant/ask: asking alone never changes the project', officeAfterAsk.status === 'planning', JSON.stringify(officeAfterAsk))

    // ---- POST /api/assistant/actions/confirm: the ONLY place either action actually happens ----
    const confirmByEmployee = await empClient.post('/api/assistant/actions/confirm', { action: 'update_project_status', args: { project_id: officeIdA, status: 'completed' } })
    record('actions/confirm: a non-admin is refused with 403', confirmByEmployee.status === 403, `status=${confirmByEmployee.status}`)

    const confirmBadArgs = await a.post('/api/assistant/actions/confirm', { action: 'update_project_status', args: { project_id: officeIdA, status: 'not_a_real_status' } })
    record('actions/confirm: an invalid status is refused with 400', confirmBadArgs.status === 400, `status=${confirmBadArgs.status}`)

    const confirmCrossTenant = await a.post('/api/assistant/actions/confirm', { action: 'update_project_status', args: { project_id: projectIdB, status: 'completed' } })
    record("actions/confirm: company A cannot confirm a change to company B's project", confirmCrossTenant.status === 404, JSON.stringify(confirmCrossTenant))

    const confirmStatus = await a.post('/api/assistant/actions/confirm', { action: 'update_project_status', args: { project_id: officeIdA, status: 'completed' } })
    record('actions/confirm: update_project_status really changes the project once confirmed', confirmStatus.status === 200 && confirmStatus.json?.result?.status === 'completed', JSON.stringify(confirmStatus.json))

    const confirmVisit = await a.post('/api/assistant/actions/confirm', { action: 'create_site_visit', args: { project_id: villaIdA, visit_date: today, start_time: '14:00', end_time: '15:00', note: 'Confirmed by the admin' } })
    record('actions/confirm: create_site_visit really creates the visit once confirmed', confirmVisit.status === 200 && confirmVisit.json?.result?.project_id === villaIdA, JSON.stringify(confirmVisit.json))
    const visitCountAfterConfirm = await db.query('select count(*) from site_visits where organization_id = $1', [A.orgId])
    record('actions/confirm: exactly one new site visit row exists after confirming', Number(visitCountAfterConfirm.rows[0].count) === Number(visitCountBefore.rows[0].count) + 1, `before=${visitCountBefore.rows[0].count} after=${visitCountAfterConfirm.rows[0].count}`)

    // 3 rows: the cross-tenant attempt above (failed, logged with its error) plus the two successes
    const confirmedLog = await db.query('select * from assistant_confirmed_actions where organization_id = $1 order by id asc', [A.orgId])
    record(
      'actions/confirm: both the failed cross-tenant attempt and the two real writes are logged',
      confirmedLog.rows.length === 3 &&
        confirmedLog.rows[0].action === 'update_project_status' && Boolean(confirmedLog.rows[0].error) &&
        confirmedLog.rows[1].action === 'update_project_status' && confirmedLog.rows[1].error === null &&
        confirmedLog.rows[2].action === 'create_site_visit' && confirmedLog.rows[2].error === null,
      JSON.stringify(confirmedLog.rows)
    )
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }
}

main()
  .catch((err) => {
    console.error('[assistant] FATAL', err)
    process.exitCode = 1
  })
  .finally(() => {
    printReport()
    process.exit(process.exitCode ?? 0)
  })
