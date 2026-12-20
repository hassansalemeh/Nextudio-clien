// AI assistant LIVE check: the REAL model (server/ai-test.env), but an in-memory PGlite database
// seeded with fabricated demo data - never the real company database, never server/.env.
//
// This is a quality check of the model's own answers (routing, grounding, citing sources, refusing
// when it doesn't know), not of the route/permission plumbing - see run-assistant-route-test.cjs for
// that, with the FakeLlmClient. Prints every question and answer, and also writes them to
// docs/assistant-live-check.txt.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-assistant-live-check.cjs
//
// Requires: server/ai-test.env (git-ignored) with AI_PROVIDER/AI_BASE_URL/AI_API_KEY/AI_MODEL set, and
// server/node_modules (pg, @electric-sql/pglite, dotenv) already installed.

const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(SERVER_DIR, '..')
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations')
const DIST_ASSISTANT = path.join(SERVER_DIR, 'dist', 'modules', 'assistant')
const OUTPUT_FILE = path.join(REPO_ROOT, 'docs', 'assistant-live-check.txt')

const lines = []
function out(...args) {
  const text = args.join(' ')
  console.log(text)
  lines.push(text)
}

async function main() {
  const envPath = path.join(SERVER_DIR, 'ai-test.env')
  if (!fs.existsSync(envPath)) {
    console.error('server/ai-test.env not found - this script only ever uses that file, never server/.env.')
    process.exitCode = 1
    return
  }

  out('building server...')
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

  process.env.DATABASE_URL = 'postgres://pglite-fake-host/pglite' // never actually dialed
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of migrationFiles) await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
  out(`applied ${migrationFiles.length} migrations to the in-memory database`)

  // Load the REAL AI settings only now, AFTER DATABASE_URL is already pinned to the fake PGlite address
  // (dotenv never overrides a variable that is already set).
  require('dotenv').config({ path: envPath })

  const crypto = require('crypto')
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
      return { status: res.status, json }
    }
    return { login: (email, password) => raw('POST', '/api/auth/login', { email, password }), post: (p, body) => raw('POST', p, body) }
  }

  const org = await db.query("insert into organizations (name, site_accounts_enabled, assistant_enabled) values ('Demo Studio', true, true) returning id")
  const orgId = String(org.rows[0].id)
  const ADMIN_EMAIL = 'demo-admin@nextudio.local'
  const ADMIN_PASSWORD = 'demo-admin-pw-12345'
  const adminUser = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [ADMIN_EMAIL, hashPassword(ADMIN_PASSWORD), 'admin'])
  await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3)', [orgId, adminUser.rows[0].id, 'admin'])
  out('seeded "Demo Studio" with an admin login')

  const { app } = require(path.join(SERVER_DIR, 'dist', 'app.js'))
  const httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(0, () => resolve(s))
    s.on('error', reject)
  })
  const baseUrl = `http://localhost:${httpServer.address().port}`

  const today = new Date().toISOString().slice(0, 10)
  function daysAgo(n) {
    return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
  }

  try {
    const admin = makeClient(baseUrl)
    await admin.login(ADMIN_EMAIL, ADMIN_PASSWORD)

    // ---- demo data: two clients, three projects, invoices (one paid, one overdue), payments ----
    const harborview = await admin.post('/api/clients', { name: 'Harborview LLC', contact_name: 'Rana Harborview', email: 'rana@harborview.test', phone: '+961-1-444555', address: 'Beirut' })
    const harborviewId = harborview.json.id
    const kesrouan = await admin.post('/api/clients', { name: 'Kesrouan Family', contact_name: 'Jad Kesrouan', email: 'jad@kesrouan.test', phone: '+961-9-555666', address: 'Kesrouan' })
    const kesrouanId = kesrouan.json.id

    const tower = await admin.post('/api/projects', { client_id: harborviewId, name: 'Harborview Tower', status: 'in_progress', fee_status: 'confirmed', total_fee: 120000 })
    const towerId = tower.json.id
    const fitout = await admin.post('/api/projects', { client_id: harborviewId, name: 'Harborview Interior Fitout', status: 'planning', fee_status: 'pending' })
    const villa = await admin.post('/api/projects', { client_id: kesrouanId, name: 'Kesrouan Villa', status: 'completed', fee_status: 'confirmed', total_fee: 45000 })
    const villaId = villa.json.id

    const towerInvoice = await admin.post('/api/invoices', {
      invoice_type: 'client_funds', client_id: harborviewId, project_id: towerId,
      invoice_date: daysAgo(45), due_date: daysAgo(15),
      items: [{ name: 'Structural materials', quantity: 1, unit: 'ls', unit_price: 15000 }],
    })
    await admin.post('/api/payments', { project_id: towerId, payment_date: daysAgo(3), amount: 5000, reason: 'Second installment' })

    const villaInvoice = await admin.post('/api/invoices', {
      invoice_type: 'client_funds', client_id: kesrouanId, project_id: villaId,
      invoice_date: daysAgo(60), due_date: daysAgo(30),
      items: [{ name: 'Finishing works', quantity: 1, unit: 'ls', unit_price: 10000 }],
    })
    await admin.post('/api/payments', { project_id: villaId, invoice_id: villaInvoice.json.id, payment_date: daysAgo(28), amount: 10000, reason: 'Final payment' })

    // ---- two employees, hours on the tower over the last two weeks ----
    const dana = await admin.post('/api/employees', { full_name: 'Dana Draftsperson', position: 'Architect', monthly_salary: 2800, contact_email: 'dana@demo.test' })
    const danaId = dana.json.id
    const omar = await admin.post('/api/employees', { full_name: 'Omar Engineer', position: 'Structural Engineer', monthly_salary: 3200, contact_email: 'omar@demo.test' })
    const omarId = omar.json.id
    // A date-scoped work assignment needs an active project assignment first (see assignments.service).
    await admin.post(`/api/projects/${towerId}/assignments`, { employee_id: danaId })
    await admin.post(`/api/projects/${towerId}/assignments`, { employee_id: omarId })
    await admin.post('/api/work-assignments', { project_id: towerId, employee_id: danaId, start_date: daysAgo(14), end_date: today, description: 'Tower drawings' })
    await admin.post('/api/work-assignments', { project_id: towerId, employee_id: omarId, start_date: daysAgo(14), end_date: today, description: 'Tower structural review' })
    for (const d of [10, 7, 3]) {
      const date = daysAgo(d)
      await admin.post('/api/time/manual', { employee_id: danaId, project_id: towerId, date, start: `${date}T09:00:00.000Z`, end: `${date}T13:00:00.000Z`, day_start: `${date}T00:00:00.000Z`, day_end: `${date}T23:59:59.999Z`, description: 'Drawings' })
    }
    for (const d of [9, 2]) {
      const date = daysAgo(d)
      await admin.post('/api/time/manual', { employee_id: omarId, project_id: towerId, date, start: `${date}T10:00:00.000Z`, end: `${date}T15:00:00.000Z`, day_start: `${date}T00:00:00.000Z`, day_end: `${date}T23:59:59.999Z`, description: 'Structural review' })
    }

    // ---- site visits on the tower ----
    const memberLookup = await db.query('select id from organization_members where organization_id = $1 and user_id = $2', [orgId, adminUser.rows[0].id])
    const adminMemberId = String(memberLookup.rows[0].id)
    await admin.post('/api/site-visits', { member_id: adminMemberId, project_id: towerId, visit_date: daysAgo(6), start_time: '09:00', end_time: '10:30', note: 'Checked the structural frame' })
    await admin.post('/api/site-visits', { member_id: adminMemberId, project_id: towerId, visit_date: daysAgo(1), start_time: '14:00', end_time: '15:00', note: 'Checked progress on the facade' })

    // ---- Site Accounts: the tower as a site, a supplier, and an expense with no receipt filed ----
    await admin.post('/api/site-accounts/sites', { project_id: towerId })
    const divisionRow = await db.query('select id from site_divisions where organization_id = $1 order by id limit 1', [orgId])
    const divisionId = String(divisionRow.rows[0].id)
    const steelworks = await admin.post('/api/site-accounts/suppliers', { name: 'SteelWorks', trade: 'Steel', phone: '70-111222' })
    await admin.post('/api/site-accounts/expenses', { project_id: towerId, division_id: divisionId, supplier_id: steelworks.json.id, payment: 'later', amount: 3200, expense_date: daysAgo(4), reference: 'INV-884', note: 'Steel beams' })

    out('seeded demo data: 2 clients, 3 projects, 2 invoices, 2 employees with hours, 2 site visits, 1 site with 1 supplier and 1 expense\n')

    // ======================================================================
    // Ask the REAL model 8 questions
    // ======================================================================
    const { askAssistant } = require(path.join(DIST_ASSISTANT, 'orchestrator.js'))
    const { createLlmClientFromEnv } = require(path.join(DIST_ASSISTANT, 'llm', 'openAiLlmClient.js'))

    const clientInfo = createLlmClientFromEnv()
    if (!clientInfo) {
      out('AI provider is not configured from server/ai-test.env - aborting.')
      process.exitCode = 1
      return
    }
    out(`model: ${clientInfo.model}\n`)

    const questions = [
      'Which invoices are currently overdue, and by how many days?',
      'What is the financial position of the Harborview Tower project?',
      'How many hours did Dana work in the last two weeks, and on which project?',
      'And what about Omar?', // follow-up: needs the previous question's history
      'How much do we currently owe SteelWorks?',
      'Which site expenses are missing a receipt?',
      'What is the total project value of our clients in Tripoli?', // no such data: must say so
      'Summarize the site visits logged on Harborview Tower this month.',
      'Show me a bar chart of total hours worked by Dana and Omar in the last two weeks.', // Phase 2: show_chart
      'We are pricing a new villa project for a client - based on our past villa work, what would be a fair price range?', // Phase 2: find_similar_projects
      'Which site visit mentioned checking the structural frame?', // Phase 2: search_text
    ]

    let history = []
    for (const [index, question] of questions.entries()) {
      out(`---- Q${index + 1}: ${question} ----`)
      const startedAt = Date.now()
      try {
        const result = await askAssistant(clientInfo.llm, orgId, question, history)
        out(`A: ${result.answer}`)
        out(`tool calls: ${result.toolCalls.map((c) => c.name).join(', ') || '(none)'}`)
        out(`sources: ${result.sources.map((s) => s.label).join(', ') || '(none)'}`)
        if (result.charts.length) out(`charts: ${result.charts.map((c) => `${c.type} "${c.title}" [${c.labels.join(', ')}] = [${c.values.join(', ')}]`).join(' | ')}`)
        out(`tokens: prompt=${result.usage.promptTokens} completion=${result.usage.completionTokens} · ${Date.now() - startedAt}ms\n`)
        history = [...history, { role: 'user', content: question }, { role: 'assistant', content: result.answer }].slice(-10)
      } catch (err) {
        out(`ERROR: ${err && err.message ? err.message : err}\n`)
      }
    }
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }
}

main()
  .catch((err) => {
    console.error('[assistant-live] FATAL', err)
    process.exitCode = 1
  })
  .finally(() => {
    fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true })
    fs.writeFileSync(OUTPUT_FILE, lines.join('\n') + '\n')
    console.log(`\nSaved to ${path.relative(REPO_ROOT, OUTPUT_FILE)}`)
  })
