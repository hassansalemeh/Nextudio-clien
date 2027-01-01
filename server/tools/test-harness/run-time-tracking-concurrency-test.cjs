// Time-tracking concurrency test: zero production connection.
//
// Boots the real Express server (server/dist/app.js) against an in-memory PGlite database (same technique
// as run-role-tests.cjs - see that file for details), then drives the real HTTP API directly (no browser)
// to check the two things TECH-06 step 2 (moving time-tracking off raw pool SQL onto Prisma) must not have
// broken: (1) two simultaneous "start work" calls for the same employee can only ever leave one running
// time entry behind - never two, never a 500 - and (2) a manual entry that overlaps an existing one is
// still refused, the same way it always was.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-time-tracking-concurrency-test.cjs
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
  console.log('[time-tracking-concurrency]', ...args)
}

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  log(ok ? 'PASS' : 'FAIL', '-', name, detail ? `(${detail})` : '')
}

function printReport() {
  log('')
  log('==== TIME TRACKING CONCURRENCY CHECKS ====')
  for (const r of results) log(r.ok ? 'PASS' : 'FAIL', '-', r.name, r.detail ? `(${r.detail})` : '')
  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    log(`\n${failed.length} check(s) failed.`)
    process.exitCode = 1
  } else {
    log('\nAll checks passed: two simultaneous "start work" calls for the same employee leave exactly one running entry, and an overlapping manual entry is still refused.')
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
function todayUtc() {
  const d = new Date()
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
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
  const org = await db.query("insert into organizations (name) values ('Time Tracking Concurrency Test Co') returning id")
  const orgId = org.rows[0].id

  const ADMIN_EMAIL = 'time-tracking-concurrency-admin@nextudio.local'
  const ADMIN_PASSWORD = 'time-tracking-concurrency-admin-pw-12345'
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

    const client = await admin.post('/api/clients', { name: 'Concurrency Client', contact_name: null, email: null, phone: null, address: null })
    record('create client', client.status === 201, `status=${client.status}`)
    const clientId = client.json?.id

    // ---- scenario 1: two simultaneous "start work" calls for the same already-clocked-in employee ----
    const project = await admin.post('/api/projects', { client_id: clientId, name: 'Race Project', status: 'in_progress', fee_status: 'pending' })
    record('create race project', project.status === 201, `status=${project.status}`)
    const projectId = project.json?.id

    const employee = await admin.post('/api/employees', {
      full_name: 'Race Employee',
      position: 'Architect',
      kind: 'staff',
      monthly_salary: 1760,
      hourly_rate: null,
      contact_email: null,
    })
    record('create race employee', employee.status === 201, `status=${employee.status}`)
    const employeeId = employee.json?.id

    const team = await admin.post(`/api/projects/${projectId}/assignments`, { employee_id: employeeId })
    record('add employee to the race project team', team.status === 201, `status=${team.status}`)

    const today = todayUtc()
    const assignment = await admin.post('/api/work-assignments', {
      project_id: projectId,
      employee_id: employeeId,
      start_date: today,
      end_date: today,
      description: 'Race work',
    })
    record('assign employee to the race project for today', assignment.status === 201, `status=${assignment.status}`)

    const clockIn = await admin.post('/api/time/clock-in', { employee_id: employeeId })
    record('employee clocks in', clockIn.status === 201, `status=${clockIn.status}`)

    // Two genuinely concurrent requests over the wire (separate sockets, separate connections), not two
    // sequential awaits - this is what actually exercises the transaction/lock, not just the JS event loop.
    const [startA, startB] = await Promise.all([
      admin.post('/api/time/start', { employee_id: employeeId, project_id: projectId, date: today }),
      admin.post('/api/time/start', { employee_id: employeeId, project_id: projectId, date: today }),
    ])
    const statuses = [startA.status, startB.status].sort()
    record(
      'exactly one of the two simultaneous "start work" calls succeeds (201) and the other is cleanly refused (400), never a 500',
      statuses[0] === 201 && statuses[1] === 400,
      `statuses=${JSON.stringify([startA.status, startB.status])} bodies=${JSON.stringify([startA.json, startB.json])}`
    )

    const dayFrom = `${today}T00:00:00.000Z`
    const dayTo = `${today}T23:59:59.999Z`
    const day = await admin.get(`/api/time/day?employee_id=${employeeId}&from=${dayFrom}&to=${dayTo}`)
    record(
      'exactly one running time entry exists for the employee after the race, not two',
      day.status === 200 && Array.isArray(day.json?.entries) && day.json.entries.length === 1,
      `status=${day.status} entries=${JSON.stringify(day.json?.entries)}`
    )
    record(
      'that one entry is still running (never ended)',
      day.json?.entries?.[0]?.ended_at === null,
      `ended_at=${day.json?.entries?.[0]?.ended_at}`
    )

    // ---- scenario 2: a manual entry that overlaps an existing one is still refused ----
    const overlapProject = await admin.post('/api/projects', { client_id: clientId, name: 'Overlap Project', status: 'in_progress', fee_status: 'pending' })
    record('create overlap project', overlapProject.status === 201, `status=${overlapProject.status}`)
    const overlapProjectId = overlapProject.json?.id

    const overlapEmployee = await admin.post('/api/employees', {
      full_name: 'Overlap Employee',
      position: 'Architect',
      kind: 'staff',
      monthly_salary: 1760,
      hourly_rate: null,
      contact_email: null,
    })
    record('create overlap employee', overlapEmployee.status === 201, `status=${overlapEmployee.status}`)
    const overlapEmployeeId = overlapEmployee.json?.id

    const overlapTeam = await admin.post(`/api/projects/${overlapProjectId}/assignments`, { employee_id: overlapEmployeeId })
    record('add employee to the overlap project team', overlapTeam.status === 201, `status=${overlapTeam.status}`)

    const workDate = yesterdayUtc() // safely in the past, so "work cannot be added in the future" never fires
    const overlapAssignment = await admin.post('/api/work-assignments', {
      project_id: overlapProjectId,
      employee_id: overlapEmployeeId,
      start_date: workDate,
      end_date: workDate,
      description: 'Overlap work',
    })
    record('assign overlap employee to the overlap project on the work date', overlapAssignment.status === 201, `status=${overlapAssignment.status}`)

    const dayStart = `${workDate}T00:00:00.000Z`
    const dayEnd = `${workDate}T23:59:59.999Z`

    const firstEntry = await admin.post('/api/time/manual', {
      employee_id: overlapEmployeeId,
      project_id: overlapProjectId,
      date: workDate,
      start: `${workDate}T09:00:00.000Z`,
      end: `${workDate}T11:00:00.000Z`,
      day_start: dayStart,
      day_end: dayEnd,
      description: 'First entry',
    })
    record('first manual entry (09:00-11:00) is accepted', firstEntry.status === 201, `status=${firstEntry.status} body=${JSON.stringify(firstEntry.json)}`)

    const overlappingEntry = await admin.post('/api/time/manual', {
      employee_id: overlapEmployeeId,
      project_id: overlapProjectId,
      date: workDate,
      start: `${workDate}T10:00:00.000Z`,
      end: `${workDate}T12:00:00.000Z`,
      day_start: dayStart,
      day_end: dayEnd,
      description: 'Overlapping entry',
    })
    record(
      'a second manual entry (10:00-12:00) overlapping the first is refused with 400',
      overlappingEntry.status === 400,
      `status=${overlappingEntry.status} body=${JSON.stringify(overlappingEntry.json)}`
    )
    record(
      'the refusal names the overlap, the same message as before',
      overlappingEntry.json?.error === 'This overlaps another work entry of yours',
      `body=${JSON.stringify(overlappingEntry.json)}`
    )

    const overlapDay = await admin.get(`/api/time/day?employee_id=${overlapEmployeeId}&from=${dayStart}&to=${dayEnd}`)
    record(
      'only the first entry was actually saved - the overlapping one never persisted',
      overlapDay.status === 200 && overlapDay.json?.entries?.length === 1,
      `entries=${JSON.stringify(overlapDay.json?.entries)}`
    )
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }
}

main()
  .catch((err) => {
    console.error('[time-tracking-concurrency] FATAL', err)
    process.exitCode = 1
  })
  .finally(() => {
    printReport()
    process.exit(process.exitCode ?? 0)
  })
