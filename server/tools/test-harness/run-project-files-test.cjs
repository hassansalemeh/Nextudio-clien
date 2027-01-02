// Document upload test (the ingestion pipeline: upload, extract, chunk, vector, save): zero production connection.
//
// Boots the real Express server (server/dist/app.js) against an in-memory PGlite database (same technique
// as run-isolation-tests.cjs), then uploads the invented documents in ./fixtures through the real HTTP API
// and checks what was saved: the document's record, its chunks, and that another company can never reach them.
// The vectors come from the stand-in embedder (EMBEDDING_PROVIDER=fake): no model is downloaded or loaded here.
// Nothing here ever touches DATABASE_URL from server/.env.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-project-files-test.cjs
//
// Requires: server/node_modules already installed, and Node 18+ (for global fetch).

const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const crypto = require('crypto')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(SERVER_DIR, '..')
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations')

function log(...args) {
  console.log('[documents]', ...args)
}

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  log(ok ? 'PASS' : 'FAIL', '-', name, detail ? `(${detail})` : '')
}

function printReport() {
  log('')
  log('==== DOCUMENT UPLOAD CHECKS ====')
  for (const r of results) log(r.ok ? 'PASS' : 'FAIL', '-', r.name, r.detail ? `(${r.detail})` : '')
  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    log(`\n${failed.length} check(s) failed.`)
    process.exitCode = 1
  } else {
    log('\nAll document upload checks passed.')
  }
}

// ---- same scrypt scheme as server/src/modules/auth/auth.service.ts (kept in sync manually) ----
function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, 64)
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

// A tiny cookie-jar HTTP client, logged in as one company's admin.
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
    del: (p) => raw('DELETE', p),
  }
}

async function main() {
  log('building server...')
  execSync('npm run build', { cwd: SERVER_DIR, stdio: 'inherit' })

  // ---- patch the exact `pg` module instance the compiled server will require (same technique as
  // run-ui-verification.cjs) ----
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
  process.env.EMBEDDING_PROVIDER = 'fake' // the stand-in embedder: instant, no model
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of migrationFiles) {
    await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
  }
  log(`applied ${migrationFiles.length} migrations to the in-memory database`)

  // ---- seed two companies, each with its own admin login. "Isolation Test Co A" is a SECOND company
  // alongside the "Nextudio" row migration 20261025 already creates, so this also proves a brand-new
  // organization (not just the one every legacy row defaults to) is fully isolated. ----
  async function createCompanyAdmin(orgName, email, password) {
    const org = await db.query('insert into organizations (name) values ($1) returning id', [orgName])
    const orgId = org.rows[0].id
    const user = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [
      email,
      hashPassword(password),
      'admin',
    ])
    await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3)', [orgId, user.rows[0].id, 'admin'])
    return orgId
  }

  const A_EMAIL = 'documents-a-admin@demo.local'
  const A_PASSWORD = 'documents-a-pw-12345'
  const B_EMAIL = 'documents-b-admin@demo.local'
  const B_PASSWORD = 'documents-b-pw-12345'
  const orgIdA = await createCompanyAdmin('Documents Test Co A', A_EMAIL, A_PASSWORD)
  const orgIdB = await createCompanyAdmin('Documents Test Co B', B_EMAIL, B_PASSWORD)
  log('seeded two companies, each with its own admin login')

  // ---- boot the real server ----
  const { app } = require(path.join(SERVER_DIR, 'dist', 'app.js'))
  const httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(0, () => resolve(s))
    s.on('error', reject)
  })
  const port = httpServer.address().port
  const baseUrl = `http://localhost:${port}`
  log(`server listening on ${baseUrl}`)

  const FIXTURES = path.join(__dirname, 'fixtures')
  const base64Of = (name) => fs.readFileSync(path.join(FIXTURES, name)).toString('base64')
  const count = async (sql, params) => Number((await db.query(sql, params)).rows[0].n)

  try {
    const a = makeClient(baseUrl)
    const b = makeClient(baseUrl)
    const nobody = makeClient(baseUrl)
    await a.login(A_EMAIL, A_PASSWORD)
    await b.login(B_EMAIL, B_PASSWORD)

    // each company gets its own client and project
    async function createProject(client, label) {
      const c = await client.post('/api/clients', { name: `${label} Client`, contact_name: null, email: null, phone: null, address: null })
      const p = await client.post('/api/projects', { client_id: c.json?.id, name: `${label} Project`, status: 'planning', fee_status: 'pending' })
      return p.json?.id
    }
    const projectA = await createProject(a, 'Company A')
    const projectB = await createProject(b, 'Company B')
    record('each company has a project', Boolean(projectA && projectB))

    // ---- the three kinds of document ----
    const word = await a.post(`/api/projects/${projectA}/files`, { file_name: 'demo-brief.docx', file_base64: base64Of('demo-brief.docx') })
    record('a Word document is uploaded', word.status === 201 && word.json?.type === 'docx' && word.json?.chunks >= 2, `status=${word.status} chunks=${word.json?.chunks}`)

    const pdf = await a.post(`/api/projects/${projectA}/files`, { file_name: 'Demo-Brief.PDF', file_base64: base64Of('demo-brief.pdf') })
    record('a PDF document is uploaded (the file kind is read from the name, in any letter case)', pdf.status === 201 && pdf.json?.type === 'pdf' && pdf.json?.chunks >= 2, `status=${pdf.status} chunks=${pdf.json?.chunks}`)

    const excel = await a.post(`/api/projects/${projectA}/files`, { file_name: 'demo-rooms.xlsx', file_base64: 'data:application/octet-stream;base64,' + base64Of('demo-rooms.xlsx') })
    record('an Excel document is uploaded', excel.status === 201 && excel.json?.type === 'xlsx' && excel.json?.chunks >= 1, `status=${excel.status} chunks=${excel.json?.chunks}`)

    // ---- what was saved ----
    const chunks = (await db.query('select organization_id, chunk_number, content, embedding from file_chunks where file_id = $1 order by chunk_number', [word.json?.id])).rows
    record('the chunks are numbered 0, 1, 2... in reading order', chunks.length === word.json?.chunks && chunks.every((c, i) => c.chunk_number === i), `count=${chunks.length}`)
    record('every chunk carries the company of the admin who uploaded it', chunks.every((c) => String(c.organization_id) === String(orgIdA)))
    record('no chunk is longer than 500 characters', chunks.every((c) => c.content.length <= 500), `longest=${Math.max(...chunks.map((c) => c.content.length))}`)
    record('each chunk starts with the end of the one before it (the overlap)', chunks.slice(1).every((c, i) => chunks[i].content.includes(c.content.slice(0, 40))))
    const sizes = (await db.query('select vector_dims(embedding) as size from file_chunks where file_id = $1', [word.json?.id])).rows
    record('every chunk has its vector, 1024 numbers long', sizes.length === chunks.length && sizes.every((r) => Number(r.size) === 1024), `sizes=${[...new Set(sizes.map((r) => r.size))].join(',')}`)
    record('no chunk was saved without a vector', (await count('select count(*) as n from file_chunks where embedding is null')) === 0)

    // a search the way Flow 2 will do it: the question becomes a vector, and the database returns the nearest chunks
    const { fakeEmbedder } = require(path.join(SERVER_DIR, 'dist', 'modules', 'project-files', 'embedder.js'))
    const [questionVector] = await fakeEmbedder.embed(['payment terms on signing and handover'])
    const nearest = (
      await db.query('select content from file_chunks where organization_id = $1 and file_id = $2 order by embedding <=> $3::vector limit 1', [orgIdA, word.json?.id, `[${questionVector.join(',')}]`])
    ).rows[0]
    record('a vector search returns the chunk that holds the answer', Boolean(nearest) && nearest.content.includes('Payment terms'))
    record('the Arabic text is kept', chunks.some((c) => /[\u0600-\u06FF]{3,}/.test(c.content)))

    const rows = (await db.query('select content from file_chunks where file_id = $1 order by chunk_number', [excel.json?.id])).rows
    record('an Excel row is one line that keeps its column titles', rows.some((r) => r.content.includes('Rooms | Floor: 10 | Room: Restaurant | Area m2: 400')))

    const fileRow = (await db.query('select organization_id, project_id, name, type, size_bytes, uploaded_by_user_id from project_files where id = $1', [pdf.json?.id])).rows[0]
    record(
      "the document's record holds the company, the project, the name, the kind, the size and who uploaded it",
      Boolean(fileRow) && String(fileRow.organization_id) === String(orgIdA) && String(fileRow.project_id) === String(projectA) && fileRow.name === 'Demo-Brief.PDF' && fileRow.type === 'pdf' && Number(fileRow.size_bytes) === fs.statSync(path.join(FIXTURES, 'demo-brief.pdf')).size && fileRow.uploaded_by_user_id != null,
    )

    const listA = await a.get(`/api/projects/${projectA}/files`)
    record("the project's documents are listed, each with its number of chunks", listA.status === 200 && listA.json?.length === 3 && listA.json.every((f) => f.chunks >= 1), `status=${listA.status} count=${listA.json?.length}`)

    // ---- what is refused ----
    const savedBefore = await count('select count(*) as n from project_files')
    const chunksBefore = await count('select count(*) as n from file_chunks')

    const text = await a.post(`/api/projects/${projectA}/files`, { file_name: 'notes.txt', file_base64: Buffer.from('hello').toString('base64') })
    record('another kind of file is refused', text.status === 400, `status=${text.status} ${text.json?.error ?? ''}`)

    const fake = await a.post(`/api/projects/${projectA}/files`, { file_name: 'fake.pdf', file_base64: Buffer.from('this is not a pdf').toString('base64') })
    record('a file that is not what its name says is refused', fake.status === 400, `status=${fake.status}`)

    const big = await a.post(`/api/projects/${projectA}/files`, { file_name: 'big.pdf', file_base64: 'A'.repeat(4_200_001) })
    record('a file over 3 MB is refused', big.status === 400, `status=${big.status} ${big.json?.error ?? ''}`)

    const missing = await a.post(`/api/projects/999999/files`, { file_name: 'demo-brief.docx', file_base64: base64Of('demo-brief.docx') })
    record('a project that does not exist gives 404', missing.status === 404, `status=${missing.status}`)

    const anonymous = await nobody.post(`/api/projects/${projectA}/files`, { file_name: 'demo-brief.docx', file_base64: base64Of('demo-brief.docx') })
    record('without a login the upload is refused', anonymous.status === 401, `status=${anonymous.status}`)

    // ---- the other company ----
    const crossUpload = await b.post(`/api/projects/${projectA}/files`, { file_name: 'demo-brief.docx', file_base64: base64Of('demo-brief.docx') })
    record("company B uploading to A's project gets 404", crossUpload.status === 404, `status=${crossUpload.status}`)
    const crossList = await b.get(`/api/projects/${projectA}/files`)
    record("company B listing A's project documents gets 404", crossList.status === 404, `status=${crossList.status}`)

    record(
      'nothing was saved by any refused upload',
      (await count('select count(*) as n from project_files')) === savedBefore && (await count('select count(*) as n from file_chunks')) === chunksBefore,
    )

    const ownB = await b.post(`/api/projects/${projectB}/files`, { file_name: 'demo-brief.docx', file_base64: base64Of('demo-brief.docx') })
    const listB = await b.get(`/api/projects/${projectB}/files`)
    record('company B uploads to its own project and sees only its own document', ownB.status === 201 && listB.json?.length === 1, `status=${ownB.status} count=${listB.json?.length}`)
    record(
      "company B's chunks carry company B, never company A",
      (await count('select count(*) as n from file_chunks where file_id = $1 and organization_id <> $2', [ownB.json?.id, orgIdB])) === 0,
    )

    const seenByB = (
      await db.query('select organization_id from file_chunks where organization_id = $1 order by embedding <=> $2::vector limit 50', [orgIdB, `[${questionVector.join(',')}]`])
    ).rows
    record("a vector search filtered on company B returns only company B's chunks", seenByB.length === ownB.json?.chunks && seenByB.every((r) => String(r.organization_id) === String(orgIdB)))

    // the database itself refuses a chunk that names another company's document
    let refused = false
    try {
      await db.query("insert into file_chunks (organization_id, file_id, chunk_number, content) values ($1, $2, 999, 'x')", [orgIdB, word.json?.id])
    } catch {
      refused = true
    }
    record("the database refuses a chunk of company B on company A's document", refused)

    // ---- deleting a project takes its documents with it ----
    const removed = await a.del(`/api/projects/${projectA}`)
    const leftFiles = await count('select count(*) as n from project_files where project_id = $1', [projectA])
    const leftChunks = await count('select count(*) as n from file_chunks where organization_id = $1', [orgIdA])
    record('deleting a project removes its documents and their chunks', removed.status < 300 && leftFiles === 0 && leftChunks === 0, `status=${removed.status} files=${leftFiles} chunks=${leftChunks}`)
    record("company B's document is untouched", (await count('select count(*) as n from file_chunks where organization_id = $1', [orgIdB])) === ownB.json?.chunks)
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }
}

main()
  .catch((err) => {
    console.error('[documents] FATAL', err)
    process.exitCode = 1
  })
  .finally(() => {
    printReport()
    process.exit(process.exitCode ?? 0)
  })
