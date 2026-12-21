// AI assistant EVALUATION harness (Phase 3 deliverable): the REAL model (server/ai-test.env), the
// SAME in-memory PGlite "Demo Studio" seed as run-assistant-live-check.cjs, and server/tools/eval/
// benchmark.json (30 questions with reference answers, 5 that must be refused, 3 follow-ups).
//
// Measures: answer accuracy, correct refusal rate, over-refusal rate, tool routing accuracy, and
// latency. Writes a table to docs/assistant-eval-results.md. Never touches server/.env or the real
// database - same safety technique as the other PGlite-based harnesses.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-assistant-eval.cjs
//
// Requires: server/ai-test.env (git-ignored) with AI_PROVIDER/AI_BASE_URL/AI_API_KEY/AI_MODEL set.

const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const { seedDemoData } = require('./lib/demo-data.cjs')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(SERVER_DIR, '..')
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations')
const DIST_ASSISTANT = path.join(SERVER_DIR, 'dist', 'modules', 'assistant')
const BENCHMARK_FILE = path.join(SERVER_DIR, 'tools', 'eval', 'benchmark.json')
const RESULTS_FILE = path.join(REPO_ROOT, 'docs', 'assistant-eval-results.md')

const REFUSAL_PHRASE = "i don't have enough information to answer that"

function normalize(text) {
  return String(text ?? '').toLowerCase().replace(/,/g, '')
}

// A token wrapped as /pattern/flags is a regex (for a number that needs a word boundary, so it
// doesn't collide with a date or another figure that happens to contain the same digits); anything
// else is a plain, comma-insensitive, case-insensitive substring check.
function includesToken(answer, token) {
  const asRegex = /^\/(.*)\/([a-z]*)$/.exec(token)
  if (asRegex) return new RegExp(asRegex[1], asRegex[2]).test(normalize(answer))
  return normalize(answer).includes(normalize(token))
}

async function main() {
  const envPath = path.join(SERVER_DIR, 'ai-test.env')
  if (!fs.existsSync(envPath)) {
    console.error('server/ai-test.env not found - this script only ever uses that file, never server/.env.')
    process.exitCode = 1
    return
  }
  let benchmark = JSON.parse(fs.readFileSync(BENCHMARK_FILE, 'utf8'))
  // For debugging a specific question without spending real calls on the other 29: EVAL_ONLY=1,8,9
  if (process.env.EVAL_ONLY) {
    const ids = new Set(process.env.EVAL_ONLY.split(',').map((s) => Number(s.trim())))
    benchmark = benchmark.filter((c) => ids.has(c.id))
  }

  console.log('building server...')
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

  process.env.DATABASE_URL = 'postgres://pglite-fake-host/pglite' // never actually dialed
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of migrationFiles) await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
  console.log(`applied ${migrationFiles.length} migrations to the in-memory database`)

  // Load the REAL AI settings only now, AFTER DATABASE_URL is already pinned to the fake PGlite address.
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
  const ADMIN_EMAIL = 'eval-admin@nextudio.local'
  const ADMIN_PASSWORD = 'eval-admin-pw-12345'
  const adminUser = await db.query('insert into app_users (email, password_hash, role) values ($1, $2, $3) returning id', [ADMIN_EMAIL, hashPassword(ADMIN_PASSWORD), 'admin'])
  await db.query('insert into organization_members (organization_id, user_id, role) values ($1, $2, $3)', [orgId, adminUser.rows[0].id, 'admin'])

  const { app } = require(path.join(SERVER_DIR, 'dist', 'app.js'))
  const httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(0, () => resolve(s))
    s.on('error', reject)
  })
  const baseUrl = `http://localhost:${httpServer.address().port}`

  const results = []

  try {
    const admin = makeClient(baseUrl)
    await admin.login(ADMIN_EMAIL, ADMIN_PASSWORD)

    // SAME "Demo Studio" seed as run-assistant-live-check.cjs / run-assistant-demo.cjs, so the
    // benchmark's reference answers stay accurate here too (see tools/test-harness/lib/demo-data.cjs).
    const memberLookup = await db.query('select id from organization_members where organization_id = $1 and user_id = $2', [orgId, adminUser.rows[0].id])
    const adminMemberId = String(memberLookup.rows[0].id)
    const seeded = await seedDemoData(admin, db, { orgId, adminMemberId })
    console.log(`seeded "Demo Studio": ${seeded.summary}\n`)

    // ======================================================================
    // Run the benchmark against the REAL model
    // ======================================================================
    const { askAssistant } = require(path.join(DIST_ASSISTANT, 'orchestrator.js'))
    const { createLlmClientFromEnv } = require(path.join(DIST_ASSISTANT, 'llm', 'openAiLlmClient.js'))

    const clientInfo = createLlmClientFromEnv()
    if (!clientInfo) {
      console.error('AI provider is not configured from server/ai-test.env - aborting.')
      process.exitCode = 1
      return
    }
    console.log(`model: ${clientInfo.model}\n`)

    for (const testCase of benchmark) {
      let history = []
      let lastResult = null
      const startedAt = Date.now()
      for (const question of testCase.turns) {
        lastResult = await askAssistant(clientInfo.llm, orgId, question, history)
        history = [...history, { role: 'user', content: question }, { role: 'assistant', content: lastResult.answer }].slice(-10)
      }
      const latencyMs = Date.now() - startedAt
      const answer = lastResult.answer
      const toolNames = lastResult.toolCalls.map((c) => c.name)
      const refused = includesToken(answer, REFUSAL_PHRASE)

      const toolOk = testCase.expected_tool === null || toolNames.includes(testCase.expected_tool)
      let contentOk
      if (testCase.expect_refusal) {
        contentOk = refused
      } else if (testCase.expect_chart) {
        contentOk = lastResult.charts.length > 0
      } else if (testCase.must_include) {
        contentOk = testCase.must_include.every((token) => includesToken(answer, token))
      } else if (testCase.must_include_any) {
        contentOk = testCase.must_include_any.some((token) => includesToken(answer, token))
      } else {
        contentOk = true
      }
      const overRefusal = !testCase.expect_refusal && refused

      results.push({
        id: testCase.id,
        question: testCase.turns[testCase.turns.length - 1],
        expectedTool: testCase.expected_tool,
        toolOk,
        contentOk,
        expectRefusal: testCase.expect_refusal,
        refused,
        overRefusal,
        latencyMs,
        answer,
        toolNames,
      })
      console.log(`Q${testCase.id} [${latencyMs}ms] tool=${toolOk ? 'OK' : 'MISS'} content=${contentOk ? 'OK' : 'MISS'}${overRefusal ? ' OVER-REFUSED' : ''}`)
      if (!toolOk || !contentOk) console.log(`  -> tools called: ${toolNames.join(', ') || '(none)'}\n  -> answer: ${answer}`)
    }
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }

  // ======================================================================
  // Metrics
  // ======================================================================
  const total = results.length
  const refusalCases = results.filter((r) => r.expectRefusal)
  const nonRefusalCases = results.filter((r) => !r.expectRefusal)
  const routedCases = results.filter((r) => r.expectedTool !== null)

  const answerAccuracy = nonRefusalCases.length ? nonRefusalCases.filter((r) => r.contentOk).length / nonRefusalCases.length : 0
  const correctRefusalRate = refusalCases.length ? refusalCases.filter((r) => r.refused).length / refusalCases.length : 0
  const overRefusalRate = nonRefusalCases.length ? nonRefusalCases.filter((r) => r.overRefusal).length / nonRefusalCases.length : 0
  const toolRoutingAccuracy = routedCases.length ? routedCases.filter((r) => r.toolOk).length / routedCases.length : 0
  const avgLatency = Math.round(results.reduce((sum, r) => sum + r.latencyMs, 0) / total)
  const maxLatency = Math.max(...results.map((r) => r.latencyMs))

  const pct = (n) => `${(n * 100).toFixed(0)}%`

  const lines = []
  lines.push('# Assistant evaluation results')
  lines.push('')
  lines.push(`Run against the real model (\`${process.env.AI_MODEL || 'unknown'}\`), on an in-memory PGlite database seeded with the`)
  lines.push('same "Demo Studio" fabricated demo data as `run-assistant-live-check.cjs` - never the real company database.')
  lines.push(`30 questions from \`server/tools/eval/benchmark.json\` (5 must be refused, 3 are follow-ups).`)
  lines.push('')
  lines.push('## Summary')
  lines.push('')
  lines.push('| Metric | Result |')
  lines.push('|---|---|')
  lines.push(`| Answer accuracy (25 non-refusal questions) | ${pct(answerAccuracy)} (${nonRefusalCases.filter((r) => r.contentOk).length}/${nonRefusalCases.length}) |`)
  lines.push(`| Correct refusal rate (5 "not enough information" questions) | ${pct(correctRefusalRate)} (${refusalCases.filter((r) => r.refused).length}/${refusalCases.length}) |`)
  lines.push(`| Over-refusal rate (refused when it shouldn't have) | ${pct(overRefusalRate)} (${nonRefusalCases.filter((r) => r.overRefusal).length}/${nonRefusalCases.length}) |`)
  lines.push(`| Tool routing accuracy (expected tool was called) | ${pct(toolRoutingAccuracy)} (${routedCases.filter((r) => r.toolOk).length}/${routedCases.length}) |`)
  lines.push(`| Average latency | ${avgLatency} ms |`)
  lines.push(`| Max latency | ${maxLatency} ms |`)
  lines.push('')
  lines.push('_Answer accuracy is checked by substring matching against key facts (amounts, counts, words), not by an LLM judge -')
  lines.push('a correct answer phrased in an unexpected way could be marked a miss. This is noted as a limitation, not hidden._')
  lines.push('')
  lines.push('## Per-question detail')
  lines.push('')
  lines.push('| # | Question | Tool routing | Content | Latency |')
  lines.push('|---|---|---|---|---|')
  for (const r of results) {
    const toolCell = r.toolOk ? 'OK' : `MISS (got: ${r.toolNames.join(', ') || 'none'})`
    const contentCell = r.overRefusal ? 'OVER-REFUSED' : r.contentOk ? 'OK' : 'MISS'
    lines.push(`| ${r.id} | ${r.question.replace(/\|/g, '\\|')} | ${toolCell} | ${contentCell} | ${r.latencyMs} ms |`)
  }
  lines.push('')

  if (process.env.EVAL_ONLY) {
    console.log('\nEVAL_ONLY was set - not overwriting the results file with a partial run.')
  } else {
    fs.mkdirSync(path.dirname(RESULTS_FILE), { recursive: true })
    fs.writeFileSync(RESULTS_FILE, lines.join('\n') + '\n')
    console.log(`\nSaved results to ${path.relative(REPO_ROOT, RESULTS_FILE)}`)
  }

  const failed = results.filter((r) => !r.toolOk || !r.contentOk || r.overRefusal)
  console.log(failed.length === 0 ? '\nAll benchmark questions met their expectation.' : `\n${failed.length} of ${total} question(s) missed their expectation (see the results file).`)
}

main().catch((err) => {
  console.error('[assistant-eval] FATAL', err)
  process.exitCode = 1
})
