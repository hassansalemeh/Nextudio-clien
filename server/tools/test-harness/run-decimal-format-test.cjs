// Decimal-formatting regression test: zero production connection.
//
// Boots the real Express server (server/dist/app.js) against an in-memory PGlite database (same technique
// as run-role-tests.cjs - see that file for details), then checks that every Decimal value a Prisma-backed
// repository turns into a string keeps its own column's declared scale (Postgres's numeric-to-text cast
// never drops a trailing zero: "1000.00" stays "1000.00"), rather than Prisma.Decimal#toString()'s default
// of dropping them ("1000.00" -> "1000"). See TECH-06's decimal-format fix.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-decimal-format-test.cjs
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
  console.log('[decimal-format]', ...args)
}

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  log(ok ? 'PASS' : 'FAIL', '-', name, detail ? `(${detail})` : '')
}

function printReport() {
  log('')
  log('==== DECIMAL FORMAT CHECKS ====')
  for (const r of results) log(r.ok ? 'PASS' : 'FAIL', '-', r.name, r.detail ? `(${r.detail})` : '')
  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    log(`\n${failed.length} check(s) failed.`)
    process.exitCode = 1
  } else {
    log('\nAll checks passed: every Decimal-backed field keeps its own column\'s scale when read through Prisma.')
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

  // ---- seed one company with one admin ----
  const org = await db.query("insert into organizations (name) values ('Decimal Format Test Co') returning id")
  const orgId = org.rows[0].id

  const ADMIN_EMAIL = 'decimal-format-admin@nextudio.local'
  const ADMIN_PASSWORD = 'decimal-format-admin-pw-12345'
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

  // Reached directly (not through an HTTP route): no current API route returns an employee's
  // monthly_salary/hourly_rate raw, so this is the only way to exercise the exact Prisma-backed
  // function (projects.repository.selectProjectEmployees) that the decimal-scale bug lived in.
  const projectsRepository = require(path.join(SERVER_DIR, 'dist', 'modules', 'projects', 'projects.repository.js'))

  try {
    const admin = makeClient(baseUrl)
    const login = await admin.login(ADMIN_EMAIL, ADMIN_PASSWORD)
    record('admin logs in', login.status === 200, `status=${login.status}`)

    const client = await admin.post('/api/clients', { name: 'Decimal Format Client', contact_name: null, email: null, phone: null, address: null })
    record('create client', client.status === 201, `status=${client.status}`)
    const clientId = client.json?.id

    // total_fee is Decimal(12, 2) - the API (GET /api/projects/:id, Prisma-backed) must return "1000.00", not "1000"
    const project = await admin.post('/api/projects', {
      client_id: clientId,
      name: 'Decimal Format Project',
      status: 'in_progress',
      fee_status: 'confirmed',
      total_fee: 1000,
    })
    record('create project with total_fee 1000', project.status === 201, `status=${project.status}`)
    const projectId = project.json?.id

    const projectDetail = await admin.get(`/api/projects/${projectId}`)
    record(
      'GET /api/projects/:id returns total_fee as "1000.00", not "1000"',
      projectDetail.json?.project?.total_fee === '1000.00',
      `total_fee=${JSON.stringify(projectDetail.json?.project?.total_fee)}`
    )

    // monthly_salary is Decimal(12, 2) -> "2000.00"
    const staff = await admin.post('/api/employees', {
      full_name: 'Decimal Format Staff',
      position: 'Architect',
      kind: 'staff',
      monthly_salary: 2000,
      hourly_rate: null,
      contact_email: null,
    })
    record('create staff employee with monthly_salary 2000', staff.status === 201, `status=${staff.status}`)
    const staffId = staff.json?.id

    // hourly_rate is Decimal(12, 4) -> "12.5000", NOT "12.50" or "12.5"
    const siteWorker = await admin.post('/api/employees', {
      full_name: 'Decimal Format Site Worker',
      position: 'Laborer',
      kind: 'site_worker',
      monthly_salary: 0,
      hourly_rate: 12.5,
      contact_email: null,
    })
    record('create site worker employee with hourly_rate 12.5', siteWorker.status === 201, `status=${siteWorker.status}`)
    const siteWorkerId = siteWorker.json?.id

    const teamStaff = await admin.post(`/api/projects/${projectId}/assignments`, { employee_id: staffId })
    record('add staff member to the project team', teamStaff.status === 201, `status=${teamStaff.status}`)
    const teamSiteWorker = await admin.post(`/api/projects/${projectId}/assignments`, { employee_id: siteWorkerId })
    record('add site worker to the project team', teamSiteWorker.status === 201, `status=${teamSiteWorker.status}`)

    const employeeRows = await projectsRepository.selectProjectEmployees(projectId)
    const staffRow = employeeRows.find((e) => String(e.id) === String(staffId))
    const siteWorkerRow = employeeRows.find((e) => String(e.id) === String(siteWorkerId))

    record(
      'selectProjectEmployees returns the staff member\'s monthly_salary as "2000.00", not "2000"',
      staffRow?.monthly_salary === '2000.00',
      `monthly_salary=${JSON.stringify(staffRow?.monthly_salary)}`
    )
    record(
      'selectProjectEmployees returns the site worker\'s hourly_rate as "12.5000", not "12.5"',
      siteWorkerRow?.hourly_rate === '12.5000',
      `hourly_rate=${JSON.stringify(siteWorkerRow?.hourly_rate)}`
    )
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }
}

main()
  .catch((err) => {
    console.error('[decimal-format] FATAL', err)
    process.exitCode = 1
  })
  .finally(() => {
    printReport()
    process.exit(process.exitCode ?? 0)
  })
