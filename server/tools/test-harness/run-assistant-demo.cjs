// AI assistant DEMO server: boots the REAL server (same build as production) on port 4000, backed by an
// in-memory PGlite database seeded with the same fabricated "Demo Studio" data as
// run-assistant-live-check.cjs / run-assistant-eval.cjs (see tools/test-harness/lib/demo-data.cjs) -
// never server/.env, never a real Supabase/Postgres connection. Uses server/ai-test.env for the AI, so
// the assistant chat actually answers with the real model. Enables the assistant and Site Accounts for
// the demo company, prints a demo admin login, and keeps running until you press Ctrl+C.
//
// This script only ever starts the SERVER. Open a second terminal for the client:
//   cd client && npm run dev
// then open http://localhost:5173 and log in with the printed credentials.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-assistant-demo.cjs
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
const PORT = 4000

const ADMIN_EMAIL = 'demo-admin@nextudio.local'
const ADMIN_PASSWORD = 'demo-admin-pw-12345'

async function main() {
  const envPath = path.join(SERVER_DIR, 'ai-test.env')
  if (!fs.existsSync(envPath)) {
    console.error('server/ai-test.env not found - this script only ever uses that file, never server/.env.')
    process.exitCode = 1
    return
  }

  console.log('building server...')
  execSync('npm run build', { cwd: SERVER_DIR, stdio: 'inherit' })

  // ---- patch the exact `pg` module instance the compiled server will require (same technique as
  // run-assistant-live-check.cjs / run-assistant-eval.cjs / run-ui-verification.cjs) ----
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
  console.log(`applied ${migrationFiles.length} migrations to the in-memory database`)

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

  // Both the assistant and Site Accounts are off by default per company - the demo turns both on directly.
  const org = await db.query("insert into organizations (name, site_accounts_enabled, assistant_enabled) values ('Demo Studio', true, true) returning id")
  const orgId = String(org.rows[0].id)
  const adminUser = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [ADMIN_EMAIL, hashPassword(ADMIN_PASSWORD), 'admin'])
  const adminMember = await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3) returning id', [orgId, adminUser.rows[0].id, 'admin'])
  const adminMemberId = String(adminMember.rows[0].id)

  const { app } = require(path.join(SERVER_DIR, 'dist', 'app.js'))
  const httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(PORT, () => resolve(s))
    s.on('error', reject)
  })
  const baseUrl = `http://localhost:${PORT}`

  const admin = makeClient(baseUrl)
  await admin.login(ADMIN_EMAIL, ADMIN_PASSWORD)
  const seeded = await seedDemoData(admin, db, { orgId, adminMemberId })
  console.log(`seeded "Demo Studio": ${seeded.summary}`)

  // Run the alert detector once immediately so the Alerts page already has something to show (it would
  // otherwise only run on its own hourly tick) - the Broumana Retreat House project was seeded 5 days
  // past its own end date for exactly this.
  const { runScheduledAlertDetection } = require(path.join(SERVER_DIR, 'dist', 'modules', 'assistant-alerts', 'assistant-alerts.service.js'))
  await runScheduledAlertDetection()

  console.log('')
  console.log('================================================================')
  console.log(`  Demo server running at ${baseUrl}`)
  console.log('')
  console.log(`  Admin login:  ${ADMIN_EMAIL}`)
  console.log(`  Password:     ${ADMIN_PASSWORD}`)
  console.log('')
  console.log('  Now open a second terminal and run:  cd client && npm run dev')
  console.log('  then open http://localhost:5173 and log in with the above.')
  console.log('')
  console.log('  Press Ctrl+C to stop.')
  console.log('================================================================')

  function shutdown() {
    console.log('\nshutting down demo server...')
    httpServer.close(() => process.exit(0))
    // force-exit if close() hangs (e.g. a kept-alive connection) - this is an in-memory DB with nothing to flush
    setTimeout(() => process.exit(0), 2000).unref()
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((err) => {
  console.error('[assistant-demo] FATAL', err)
  process.exitCode = 1
})
