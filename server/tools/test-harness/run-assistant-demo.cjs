// AI assistant DEMO server: real server code + in-memory database with invented data.
// Never reads server/.env (LIVE database). AI key only from server/ai-test.env. Erased on Ctrl+C.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { execSync } = require('child_process')
const { seedDemoData } = require('./lib/demo-data.cjs')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const MIGRATIONS_DIR = path.join(SERVER_DIR, '..', 'supabase', 'migrations')
const PORT = 4000
const ADMINS = [
  { email: 'sara@demo-studio.test', password: 'demo-admin-pw-12345', name: 'Sara Haddad' },
  { email: 'karim@demo-studio.test', password: 'demo-admin-pw-12345', name: 'Karim Nassar' },
]

function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  return `${salt.toString('hex')}:${crypto.scryptSync(password, salt, 64).toString('hex')}`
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
    try { json = await res.json() } catch { /* no body */ }
    return { status: res.status, json }
  }
  return { login: (email, password) => raw('POST', '/api/auth/login', { email, password }), post: (p, body) => raw('POST', p, body) }
}

async function main() {
  const envPath = path.join(SERVER_DIR, 'ai-test.env')
  if (!fs.existsSync(envPath)) {
    console.error('server/ai-test.env not found. This demo only ever uses that file, never server/.env.')
    process.exitCode = 1
    return
  }
  console.log('building server...')
  execSync('npm run build', { cwd: SERVER_DIR, stdio: 'inherit' })

  // Every database query goes to an in-memory PGlite database instead of Supabase
  const { Pool } = require(require.resolve('pg', { paths: [SERVER_DIR] }))
  const { PGlite } = require(require.resolve('@electric-sql/pglite', { paths: [SERVER_DIR] }))
  const { btree_gist } = require(require.resolve('@electric-sql/pglite/contrib/btree_gist', { paths: [SERVER_DIR] }))
  const db = new PGlite({ extensions: { btree_gist, vector: require(require.resolve('@electric-sql/pglite-pgvector', { paths: [SERVER_DIR] })).vector } })
  await db.waitReady
  await db.exec("SET TIME ZONE 'UTC'")

  const PG_BIGINT_OID = 20
  const JSON_OIDS = new Set([114, 3802]) // json, jsonb
  async function adapterQuery(text, params) {
    let rowMode
    if (text && typeof text === 'object') { params = text.values; rowMode = text.rowMode; text = text.text }
    const result = await db.query(text, params ?? [], rowMode ? { rowMode } : undefined)
    const fields = result.fields ?? []
    const isBigint = fields.map((f) => f.dataTypeID === PG_BIGINT_OID)
    // Prisma (rowMode 'array') expects json/jsonb as raw TEXT, like the real pg driver gives it; PGlite gives objects
    const isJson = fields.map((f) => rowMode === 'array' && JSON_OIDS.has(f.dataTypeID))
    let rows = result.rows
    if (isBigint.some(Boolean) || isJson.some(Boolean)) {
      if (rowMode === 'array') {
        rows = result.rows.map((row) =>
          row.map((v, i) => (v == null ? v : isBigint[i] ? String(v) : isJson[i] && typeof v !== 'string' ? JSON.stringify(v) : v)),
        )
      } else {
        rows = result.rows.map((row) => {
          const copy = { ...row }
          fields.forEach((f, i) => { if (isBigint[i] && copy[f.name] != null) copy[f.name] = String(copy[f.name]) })
          return copy
        })
      }
    }
    return { rows, rowCount: result.affectedRows ?? rows.length, fields }
  }
  Pool.prototype.query = function (text, params) { return adapterQuery(text, params) }
  Pool.prototype.connect = async function () {
    const client = { query: adapterQuery, release: () => {} }
    client.on = () => client
    client.once = () => client
    client.removeListener = () => client
    return client
  }
  Pool.prototype.end = async function () {}

  process.env.DATABASE_URL = 'postgres://pglite-fake-host/pglite' // never dialed; set before dotenv
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
  console.log(`applied ${files.length} migrations to the in-memory database`)
  require('dotenv').config({ path: envPath })

  const org = await db.query("insert into organizations (name, site_accounts_enabled, assistant_enabled) values ('Demo Studio', true, true) returning id")
  const orgId = String(org.rows[0].id)
  const memberIds = []
  for (const admin of ADMINS) {
    const user = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [admin.email, hashPassword(admin.password), 'admin'])
    const member = await db.query('insert into organization_members (organization_id, user_id, role, display_name) values ($1, $2, $3, $4) returning id', [orgId, user.rows[0].id, 'admin', admin.name])
    memberIds.push(String(member.rows[0].id))
  }

  const { app } = require(path.join(SERVER_DIR, 'dist', 'app.js'))
  const httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(PORT, () => resolve(s))
    s.on('error', reject)
  })
  const firstAdmin = makeClient(`http://localhost:${PORT}`)
  await firstAdmin.login(ADMINS[0].email, ADMINS[0].password)
  const seeded = await seedDemoData(firstAdmin, db, { orgId, adminMemberId: memberIds[0] })
  console.log(`seeded "Demo Studio": ${seeded.summary}`)

  console.log('\n================================================================')
  console.log(`  Demo server running on port ${PORT} (in-memory database)`)
  for (const admin of ADMINS) console.log(`  ${admin.name.padEnd(14)} ${admin.email}   password: ${admin.password}`)
  console.log('  Second terminal (root):  npm --prefix client run dev   ->  http://localhost:5173')
  console.log('  Ctrl+C to stop (everything is erased).')
  console.log('================================================================')

  const shutdown = () => { httpServer.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref() }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((err) => { console.error('[assistant-demo] FATAL', err); process.exitCode = 1 })