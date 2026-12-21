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
const { seedDemoData } = require('./lib/demo-data.cjs')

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

  try {
    const admin = makeClient(baseUrl)
    await admin.login(ADMIN_EMAIL, ADMIN_PASSWORD)

    const memberLookup = await db.query('select id from organization_members where organization_id = $1 and user_id = $2', [orgId, adminUser.rows[0].id])
    const adminMemberId = String(memberLookup.rows[0].id)
    const seeded = await seedDemoData(admin, db, { orgId, adminMemberId })
    out(`seeded "Demo Studio": ${seeded.summary}\n`)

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
      'And what about Rania?', // follow-up: needs the previous question's history
      'How much do we currently owe SteelWorks?',
      'Which site expenses are missing a receipt?',
      'What is the total project value of our clients in Tripoli?', // no such data: must say so
      'Summarize the site visits logged on Harborview Tower this month.',
      'Show me a bar chart of total hours worked by Dana and Rania in the last two weeks.', // Phase 2: show_chart
      'We are pricing a new villa project for a client - based on our past villa work, what would be a fair price range?', // Phase 2: find_similar_projects
      'Which site visit mentioned checking the structural frame?', // Phase 2: search_text
      'How much does Zahle Holdings currently owe us, and in what currency?', // richer data: partly-paid invoice + currency on the tool result
      'Which of our projects are currently on hold?', // richer data: Zahle Boutique Offices
      'How much has been spent on the Zahle Residences site, broken down by division?', // richer data: a second Site Accounts site
      'In total, how much do we currently owe all our suppliers?', // get_month_end / list_supplier_balances across the richer supplier set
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
