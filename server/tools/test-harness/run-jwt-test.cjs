// Login token (JWT) test, TECH-09: zero production connection.
//
// Boots the real Express server (server/dist/app.js) against an in-memory PGlite database (same technique
// as run-role-tests.cjs - see that file and README.md), logs in for real, and then sends the server tokens
// it must and must not accept:
//   - the token login gives: a JWT signed with HS256 that carries the user, the company, the role, the
//     session id and the expiry, kept in the same HttpOnly cookie as before and nowhere in the response body
//   - an expired token, a token signed with another secret, a token whose role was changed, a token signed
//     with another algorithm or with none, a token that never expires: all refused
//   - a token whose session is gone (logout, password reset) or never existed: refused at once
//   - roles (allow) and the company of the request (organizationIdOf) behave as before
//   - in production the server refuses to start without JWT_SECRET
//
// Tokens the test forges itself are signed with jsonwebtoken and the test's own JWT_SECRET, set below
// before the server is loaded. Nothing here reads server/.env or opens a real database connection.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-jwt-test.cjs
//
// Requires: server/node_modules (pg, @electric-sql/pglite, jsonwebtoken) already installed, and Node 18+.

const fs = require('fs')
const os = require('os')
const path = require('path')
const { execSync, spawnSync } = require('child_process')
const crypto = require('crypto')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(SERVER_DIR, '..')
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations')

// Made up for this run only
const TEST_SECRET = crypto.randomBytes(48).toString('hex')
const OTHER_SECRET = crypto.randomBytes(48).toString('hex')
const SESSION_SECONDS = 7 * 24 * 60 * 60 // SESSION_DAYS in auth.service.ts

function log(...args) {
  console.log('[jwt]', ...args)
}

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  log(ok ? 'PASS' : 'FAIL', '-', name, detail ? `(${detail})` : '')
}

function printReport() {
  log('')
  log('==== LOGIN TOKEN CHECKS ====')
  for (const r of results) log(r.ok ? 'PASS' : 'FAIL', '-', r.name, r.detail ? `(${r.detail})` : '')
  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0 || results.length === 0) {
    log(`\n${failed.length} check(s) failed.`)
    process.exitCode = 1
  } else {
    log(`\nAll ${results.length} login token checks passed.`)
  }
}

// ---- same scrypt scheme as server/src/modules/auth/auth.service.ts (kept in sync manually) ----
function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, 64)
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function base64url(text) {
  return Buffer.from(text).toString('base64url')
}

function decodePart(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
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
  const jwt = require(require.resolve('jsonwebtoken', { paths: [SERVER_DIR] }))

  const db = new PGlite({ extensions: { btree_gist, vector: require(require.resolve('@electric-sql/pglite-pgvector', { paths: [SERVER_DIR] })).vector } })
  await db.waitReady
  // Supabase's Postgres runs in UTC and the code assumes it; PGlite would default to this machine's zone
  await db.exec("SET TIME ZONE 'UTC'")

  const PG_BIGINT_OID = 20

  // Forwards rowMode (Prisma's adapter asks for arrays) and returns bigint columns as strings, as pg does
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
  process.env.JWT_SECRET = TEST_SECRET
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of migrationFiles) {
    await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
  }
  log(`applied ${migrationFiles.length} migrations to the in-memory database`)

  // ---- seed two companies: the first with one admin and one employee, the second with one admin ----
  async function seedCompany(name) {
    const org = await db.query('insert into organizations (name) values ($1) returning id', [name])
    return String(org.rows[0].id)
  }
  async function seedAdmin(orgId, email, password) {
    const user = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [email, hashPassword(password), 'admin'])
    await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3)', [orgId, user.rows[0].id, 'admin'])
    return String(user.rows[0].id)
  }
  const orgId = await seedCompany('Token Test Co')
  const otherOrgId = await seedCompany('Other Token Test Co')

  const ADMIN_EMAIL = 'jwt-test-admin@nextudio.local'
  const ADMIN_PASSWORD = 'jwt-test-admin-pw-12345'
  const adminUserId = await seedAdmin(orgId, ADMIN_EMAIL, ADMIN_PASSWORD)
  const OTHER_ADMIN_EMAIL = 'jwt-test-other-admin@nextudio.local'
  const OTHER_ADMIN_PASSWORD = 'jwt-test-other-admin-pw-12345'
  await seedAdmin(otherOrgId, OTHER_ADMIN_EMAIL, OTHER_ADMIN_PASSWORD)

  const employee = await db.query(
    "insert into employees (full_name, position, monthly_salary, organization_id) values ('Token Test Employee', 'Architect', 1000, $1) returning id",
    [orgId]
  )
  const employeeId = employee.rows[0].id
  const EMPLOYEE_EMAIL = 'jwt-test-employee@nextudio.local'
  const EMPLOYEE_PASSWORD = 'jwt-test-employee-pw-12345'
  const employeeUser = await db.query('insert into app_users (email, password_hash, role, employee_id) values ($1, $2, $3, $4) returning id', [
    EMPLOYEE_EMAIL,
    hashPassword(EMPLOYEE_PASSWORD),
    'employee',
    employeeId,
  ])
  const employeeUserId = String(employeeUser.rows[0].id)
  const employeeMember = await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3) returning id', [
    orgId,
    employeeUserId,
    'employee',
  ])
  // The session query joins employees to the session through this column (see run-role-tests.cjs)
  await db.query('update employees set organization_member_id = $1 where id = $2', [employeeMember.rows[0].id, employeeId])
  // One client in each company, so "which company does this request work in" has something to show
  await db.query("insert into clients (name, organization_id) values ('Client of Token Test Co', $1)", [orgId])
  await db.query("insert into clients (name, organization_id) values ('Client of Other Token Test Co', $1)", [otherOrgId])
  log('seeded two companies: one with an admin and an employee, one with an admin')

  // ---- boot the real server ----
  const { app } = require(path.join(SERVER_DIR, 'dist', 'app.js'))
  const httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(0, () => resolve(s))
    s.on('error', reject)
  })
  const baseUrl = `http://localhost:${httpServer.address().port}`
  log(`server listening on ${baseUrl}`)

  // ---- HTTP helpers: the token is always handed over explicitly, so each check says what it sends ----
  async function login(email, password) {
    const res = await fetch(baseUrl + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    const setCookie = res.headers.get('set-cookie') ?? ''
    const bodyText = await res.text()
    const match = /^nx_session=([^;]+)/.exec(setCookie)
    return { status: res.status, setCookie, bodyText, token: match ? decodeURIComponent(match[1]) : null }
  }
  async function call(method, pathName, token, { bearer = false } = {}) {
    const headers = { 'Content-Type': 'application/json' }
    if (token !== null && bearer) headers.Authorization = `Bearer ${token}`
    else if (token !== null) headers.Cookie = `nx_session=${encodeURIComponent(token)}`
    const res = await fetch(baseUrl + pathName, { method, headers, body: method === 'GET' ? undefined : '{}' })
    let json = null
    try {
      json = await res.json()
    } catch {
      /* no body */
    }
    return { status: res.status, json, setCookie: res.headers.get('set-cookie') ?? '' }
  }
  const me = (token, options) => call('GET', '/api/auth/me', token, options)
  async function sessionExists(sessionId) {
    const found = await db.query('select 1 from auth_sessions where token_hash = $1', [sha256(sessionId)])
    return found.rows.length === 1
  }
  // A token as the server would sign it, with whatever the check wants to change
  function forge(claims, { secret = TEST_SECRET, algorithm = 'HS256' } = {}) {
    return jwt.sign(claims, secret, { algorithm })
  }
  const nowSeconds = () => Math.floor(Date.now() / 1000)

  try {
    // ================= 1. the token login gives =================
    const adminLogin = await login(ADMIN_EMAIL, ADMIN_PASSWORD)
    record('admin logs in', adminLogin.status === 200 && !!adminLogin.token, `status=${adminLogin.status}`)
    const adminToken = adminLogin.token
    const parts = adminToken.split('.')
    record('the login token is a JWT (three parts)', parts.length === 3)
    const header = decodePart(parts[0])
    const claims = decodePart(parts[1])
    record('it is signed with HS256', header.alg === 'HS256' && header.typ === 'JWT', `alg=${header.alg}`)
    record('it carries the user id (sub)', claims.sub === adminUserId, `sub=${claims.sub}`)
    record('it carries the organization id (org)', claims.org === orgId, `org=${claims.org}`)
    record('it carries the role', claims.role === 'admin', `role=${claims.role}`)
    record('it carries a session id (jti) that auth_sessions knows, stored as a hash', typeof claims.jti === 'string' && claims.jti.length >= 32 && (await sessionExists(claims.jti)))
    const plain = await db.query('select 1 from auth_sessions where token_hash = $1 or token_hash = $2', [claims.jti, adminToken])
    record('auth_sessions keeps neither the session id nor the token in clear', plain.rows.length === 0)
    const lifetime = claims.exp - claims.iat
    record('it expires after SESSION_DAYS (7 days)', lifetime === SESSION_SECONDS && Math.abs(claims.iat - nowSeconds()) < 60, `exp - iat = ${lifetime}s`)
    record('it holds nothing but those claims', Object.keys(claims).sort().join(',') === 'exp,iat,jti,org,role,sub', Object.keys(claims).sort().join(','))
    jwt.verify(adminToken, TEST_SECRET, { algorithms: ['HS256'] })
    record('its signature is made with JWT_SECRET', true)

    const cookie = adminLogin.setCookie
    record('it is set in the same cookie as before: nx_session, HttpOnly, SameSite=Strict, Path=/', /^nx_session=/.test(cookie) && /;\s*HttpOnly/i.test(cookie) && /;\s*SameSite=Strict/i.test(cookie) && /;\s*Path=\//i.test(cookie), cookie.replace(/^nx_session=[^;]+/, 'nx_session=***'))
    record('the cookie lasts as long as the token', new RegExp(`;\\s*Max-Age=${SESSION_SECONDS}(;|$)`, 'i').test(cookie))
    record('the token is not in the login response body (page scripts never see it)', !adminLogin.bodyText.includes(adminToken) && !adminLogin.bodyText.includes(claims.jti))

    // ================= 2. a valid token =================
    const adminMe = await me(adminToken)
    record('valid token: GET /api/auth/me answers 200 with the right user', adminMe.status === 200 && adminMe.json?.user?.email === ADMIN_EMAIL, `status=${adminMe.status}`)
    record('valid token: the user has the same role and company as before', adminMe.json?.user?.role === 'admin' && adminMe.json?.user?.organizationRole === 'admin' && adminMe.json?.user?.organizationId === orgId && adminMe.json?.user?.organizationName === 'Token Test Co')
    record('valid token: the user object does not carry the session id', !JSON.stringify(adminMe.json).includes(claims.jti))
    const bearerMe = await me(adminToken, { bearer: true })
    record('valid token: also accepted as a Bearer header, as before', bearerMe.status === 200, `status=${bearerMe.status}`)
    const noToken = await me(null)
    record('no token: 401', noToken.status === 401, `status=${noToken.status}`)

    const employeeLogin = await login(EMPLOYEE_EMAIL, EMPLOYEE_PASSWORD)
    const employeeToken = employeeLogin.token
    const employeeClaims = decodePart(employeeToken.split('.')[1])
    record('employee logs in, and the token says employee', employeeLogin.status === 200 && employeeClaims.role === 'employee' && employeeClaims.sub === employeeUserId && employeeClaims.org === orgId)

    // roles: allow() as before
    const adminClients = await call('GET', '/api/clients', adminToken)
    record('roles: an admin reaches an admin route (GET /api/clients)', adminClients.status === 200, `status=${adminClients.status}`)
    const employeeClients = await call('GET', '/api/clients', employeeToken)
    record('roles: an employee is refused the same route with 403', employeeClients.status === 403, `status=${employeeClients.status}`)
    const employeeOwn = await call('GET', '/api/time/status', employeeToken)
    record('roles: an employee reaches an employee route (GET /api/time/status)', employeeOwn.status === 200, `status=${employeeOwn.status}`)

    // the company of the request: organizationIdOf as before
    const otherLogin = await login(OTHER_ADMIN_EMAIL, OTHER_ADMIN_PASSWORD)
    const otherToken = otherLogin.token
    const otherClients = await call('GET', '/api/clients', otherToken)
    const names = (res) => (Array.isArray(res.json) ? res.json : res.json?.clients ?? res.json?.rows ?? []).map((c) => c.name)
    record('company: each admin sees the clients of their own company only', names(adminClients).join() === 'Client of Token Test Co' && names(otherClients).join() === 'Client of Other Token Test Co', `first=[${names(adminClients)}] second=[${names(otherClients)}]`)

    // ================= 3. an expired token =================
    // The same claims as the live session, signed with the right secret. First as a control with the expiry
    // still ahead (must be accepted, so the next refusal can only be the expiry), then expired a minute ago.
    const live = { sub: claims.sub, org: claims.org, role: claims.role, jti: claims.jti }
    const control = await me(forge({ ...live, iat: nowSeconds(), exp: nowSeconds() + 600 }))
    record('control: the same claims signed with JWT_SECRET and not expired are accepted', control.status === 200, `status=${control.status}`)
    const expired = await me(forge({ ...live, iat: nowSeconds() - SESSION_SECONDS, exp: nowSeconds() - 60 }))
    record('expired token: 401, although its session still exists', expired.status === 401 && (await sessionExists(claims.jti)), `status=${expired.status}`)
    const expiredOnAdminRoute = await call('GET', '/api/clients', forge({ ...live, iat: nowSeconds() - SESSION_SECONDS, exp: nowSeconds() - 60 }))
    record('expired token: 401 on a data route too', expiredOnAdminRoute.status === 401, `status=${expiredOnAdminRoute.status}`)
    const neverExpires = await me(forge(live))
    record('a token with no expiry at all: 401', neverExpires.status === 401, `status=${neverExpires.status}`)

    // ================= 4. a wrong signature =================
    const otherSecret = await me(forge({ ...live, iat: nowSeconds(), exp: nowSeconds() + 600 }, { secret: OTHER_SECRET }))
    record('wrong signature: the same claims signed with another secret: 401', otherSecret.status === 401, `status=${otherSecret.status}`)
    const swapped = await me(`${parts[0]}.${parts[1]}.${employeeToken.split('.')[2]}`)
    record('wrong signature: a real token with the signature of another real token: 401', swapped.status === 401, `status=${swapped.status}`)
    const cut = await me(`${parts[0]}.${parts[1]}.`)
    record('wrong signature: a real token with its signature removed: 401', cut.status === 401, `status=${cut.status}`)
    const unsigned = await me(`${base64url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${parts[1]}.`)
    record('wrong signature: the same claims with "alg": "none": 401', unsigned.status === 401, `status=${unsigned.status}`)
    const otherAlgorithm = await me(forge({ ...live, iat: nowSeconds(), exp: nowSeconds() + 600 }, { algorithm: 'HS512' }))
    record('wrong algorithm: the same claims signed with JWT_SECRET but HS512: 401', otherAlgorithm.status === 401, `status=${otherAlgorithm.status}`)
    const garbage = await me('not-a-token')
    record('not a token at all: 401', garbage.status === 401, `status=${garbage.status}`)

    // ================= 5. a tampered role =================
    // The employee's own token with "employee" turned into "admin" and the signature left as it was
    const employeeParts = employeeToken.split('.')
    const tamperedToken = `${employeeParts[0]}.${base64url(JSON.stringify({ ...employeeClaims, role: 'admin' }))}.${employeeParts[2]}`
    const tamperedMe = await me(tamperedToken)
    record('tampered role: the employee\'s token changed to say admin: 401', tamperedMe.status === 401, `status=${tamperedMe.status}`)
    const tamperedAdminRoute = await call('GET', '/api/clients', tamperedToken)
    record('tampered role: it opens no admin route (401, never 200)', tamperedAdminRoute.status === 401, `status=${tamperedAdminRoute.status}`)
    const tamperedCompany = `${parts[0]}.${base64url(JSON.stringify({ ...claims, org: otherOrgId }))}.${parts[2]}`
    const tamperedCompanyRes = await call('GET', '/api/clients', tamperedCompany)
    record('tampered company: the admin\'s token changed to name the other company: 401', tamperedCompanyRes.status === 401, `status=${tamperedCompanyRes.status}`)
    const employeeStillFine = await me(employeeToken)
    record('the untouched employee token still works, as an employee', employeeStillFine.status === 200 && employeeStillFine.json?.user?.role === 'employee', `status=${employeeStillFine.status}`)
    // Even a token correctly signed is not believed over the database: the role, the user and the company
    // it states must be the ones of its session.
    const employeeLive = { sub: employeeClaims.sub, org: employeeClaims.org, jti: employeeClaims.jti, iat: nowSeconds(), exp: nowSeconds() + 600 }
    const wrongRole = await call('GET', '/api/clients', forge({ ...employeeLive, role: 'admin' }))
    record('a correctly signed token that says admin for an employee\'s session: 401', wrongRole.status === 401, `status=${wrongRole.status}`)
    const wrongUser = await me(forge({ ...employeeLive, role: 'employee', sub: adminUserId }))
    record('a correctly signed token that names another user than its session: 401', wrongUser.status === 401, `status=${wrongUser.status}`)
    const wrongCompany = await me(forge({ ...employeeLive, role: 'employee', org: otherOrgId }))
    record('a correctly signed token that names another company than its session: 401', wrongCompany.status === 401, `status=${wrongCompany.status}`)
    const unknownRole = await me(forge({ ...employeeLive, role: 'owner' }))
    record('a correctly signed token with a role the app does not have: 401', unknownRole.status === 401, `status=${unknownRole.status}`)

    // ================= 6. a session that is gone =================
    const unknownSession = await me(forge({ ...live, jti: crypto.randomBytes(32).toString('hex'), iat: nowSeconds(), exp: nowSeconds() + 600 }))
    record('a correctly signed token whose session never existed: 401', unknownSession.status === 401, `status=${unknownSession.status}`)

    // logout
    const secondLogin = await login(ADMIN_EMAIL, ADMIN_PASSWORD)
    const secondToken = secondLogin.token
    const secondClaims = decodePart(secondToken.split('.')[1])
    record('a second login of the same user gets its own session', secondLogin.status === 200 && secondClaims.jti !== claims.jti)
    const logout = await call('POST', '/api/auth/logout', secondToken)
    record('logout answers 200 and clears the cookie', logout.status === 200 && /^nx_session=;/.test(logout.setCookie), `status=${logout.status}`)
    record('logout deletes the session', !(await sessionExists(secondClaims.jti)))
    const afterLogout = await me(secondToken)
    record('logged-out session: the token is refused at once (401), days before its expiry', afterLogout.status === 401, `status=${afterLogout.status}`)
    const afterLogoutData = await call('GET', '/api/clients', secondToken)
    record('logged-out session: 401 on a data route too', afterLogoutData.status === 401, `status=${afterLogoutData.status}`)
    const firstStillFine = await me(adminToken)
    record('logout ends that session only: the first login still works', firstStillFine.status === 200, `status=${firstStillFine.status}`)

    // password reset: the statement `npm run reset-password` runs after changing the password
    // (server/src/scripts/reset-password.ts)
    await db.query('DELETE FROM auth_sessions WHERE user_id = $1', [adminUserId])
    const afterReset = await me(adminToken)
    record('password reset: every token of that user is refused at once (401)', afterReset.status === 401, `status=${afterReset.status}`)
    const othersUntouched = await me(otherToken)
    record('password reset: other users stay logged in', othersUntouched.status === 200, `status=${othersUntouched.status}`)

    // a login from before this change: a random token whose hash is in auth_sessions
    const oldToken = crypto.randomBytes(32).toString('hex')
    await db.query("INSERT INTO auth_sessions (token_hash, user_id, organization_id, expires_at) VALUES ($1, $2, $3, now() + interval '7 days')", [sha256(oldToken), adminUserId, orgId])
    const oldLogin = await me(oldToken)
    record('a login from before this change (random token, not a JWT): 401, the user logs in again', oldLogin.status === 401, `status=${oldLogin.status}`)

    // a deactivated employee, as before
    await db.query('update employees set is_active = false where id = $1', [employeeId])
    const deactivated = await me(employeeToken)
    record('a deactivated employee loses access at once (401), as before', deactivated.status === 401, `status=${deactivated.status}`)
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }

  // ================= 7. JWT_SECRET =================
  // Each case runs in its own process, in an empty folder (so no .env file is found), with a database
  // address that is never dialed.
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-jwt-test-'))
  function run(script, env) {
    const childEnv = { ...process.env, DATABASE_URL: 'postgres://pglite-fake-host/pglite', PORT: '0', ...env }
    for (const key of Object.keys(childEnv)) if (childEnv[key] === undefined) delete childEnv[key]
    const child = spawnSync(process.execPath, script, { cwd: emptyDir, env: childEnv, encoding: 'utf8', timeout: 30000 })
    return { code: child.status, output: `${child.stdout}${child.stderr}` }
  }
  const tokenModule = path.join(SERVER_DIR, 'dist', 'modules', 'auth', 'auth.token.js')
  const assertScript = ['-e', `require(${JSON.stringify(tokenModule)}).assertJwtSecret(); console.log('SECRET-OK')`]
  try {
    const entry = run([path.join(SERVER_DIR, 'dist', 'index.js')], { NODE_ENV: 'production', JWT_SECRET: undefined })
    record('production without JWT_SECRET: the server (dist/index.js) refuses to start', entry.code !== 0 && entry.code !== null && entry.output.includes('JWT_SECRET is not set') && !entry.output.includes('Server started'), `exit code ${entry.code}`)
    const shortSecret = run([path.join(SERVER_DIR, 'dist', 'index.js')], { NODE_ENV: 'production', JWT_SECRET: 'too-short' })
    record('production with a JWT_SECRET under 32 characters: the server refuses to start', shortSecret.code !== 0 && shortSecret.code !== null && shortSecret.output.includes('JWT_SECRET is too short') && !shortSecret.output.includes('Server started'), `exit code ${shortSecret.code}`)
    record('the refusal never prints the secret', !shortSecret.output.includes('too-short'))
    const good = run(assertScript, { NODE_ENV: 'production', JWT_SECRET: TEST_SECRET })
    record('production with a long enough JWT_SECRET: the check passes', good.code === 0 && good.output.includes('SECRET-OK'), `exit code ${good.code}`)
    const development = run(assertScript, { NODE_ENV: undefined, JWT_SECRET: undefined })
    record('outside production without JWT_SECRET: starts, and says it uses a random secret for this run', development.code === 0 && development.output.includes('SECRET-OK') && development.output.includes('JWT_SECRET is not set'), `exit code ${development.code}`)
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true })
  }
}

main()
  .catch((err) => {
    console.error('[jwt] FATAL', err)
    record('the test ran to its end', false, err && err.message)
  })
  .finally(() => {
    printReport()
    process.exit(process.exitCode ?? 0)
  })
