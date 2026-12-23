// Books (FEAT-08), to try by hand: zero production connection (see books-harness.cjs).
//
// Starts the real server on port 4000 against an in-memory database, switches Books on for one demo company, loads
// the admin's export into that in-memory database with the real import, prints an admin login and keeps running
// until Ctrl+C. Everything is gone when it stops: nothing is written to disk, and nothing here reads server/.env or
// opens a real database connection.
//
// What still waits for the admin's answer (a line of the project map or of the client map that says ASK or
// PENDING, two invoices that share a number without a decision, a project on the cards of two customers) is loaded
// here so that it can be looked at, and listed when the script starts. The real import refuses to run with any of
// it.
//
// The admin's files are read from a folder OUTSIDE the repository (by default "books-import" next to the repo
// folder) and are never copied anywhere. The project map (project-map.csv) is used for every name it has settled;
// names it has not settled yet go to one stand-in project called "Unmapped", in memory only. When they are in the
// folder, the client map (client-map.csv), the admin's decisions on shared invoice numbers (invoice-numbers.csv),
// the admin's decisions on single lines of the ledger (ledger-decisions.csv) and the workbook ("...final.xlsx", for
// the project types) are used too.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-demo.cjs [--files <folder>] [--export <file.xlsx>]
//        [--project-map <file.csv>] [--locked-through <YYYY-MM-DD>]
// then, in another terminal: cd client && npm run dev, and open http://localhost:5173

const fs = require('fs')
const path = require('path')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(SERVER_DIR, '..')
const PORT = 4000
const UNMAPPED = 'Unmapped'

// ---- server/.env is never read: the module that would load it is replaced by an empty one, before anything else ----
process.env.DOTENV_CONFIG_PATH = path.join(__dirname, 'no-such-file.env')
for (const name of ['dotenv/config', 'dotenv']) {
  const file = require.resolve(name, { paths: [SERVER_DIR] })
  require.cache[file] = { id: file, filename: file, loaded: true, exports: { config: () => ({ parsed: {} }) }, children: [], paths: [] }
}
if (process.env.DATABASE_URL) {
  console.error('DATABASE_URL is set in this terminal. Open a new terminal without it: this demo must never be near a real database.')
  process.exit(1)
}

const { startBooksHarness } = require('./books-harness.cjs')

function readArguments(argv) {
  const values = {}
  for (let index = 0; index < argv.length; index += 2) {
    if (!['--files', '--export', '--project-map', '--locked-through'].includes(argv[index]) || argv[index + 1] === undefined) return null
    values[argv[index]] = argv[index + 1]
  }
  return values
}

const inside = (folder, file) => !path.relative(folder, file).startsWith('..') && !path.isAbsolute(path.relative(folder, file))

// The books are locked as the demo locks them: through the day before its open start date, which the export's
// "DB month locks" sheet names. Else the day the export's own books were closed, as its "Money accounts" sheet
// names it; else the end of last month.
function lockDate(sheets) {
  const locks = sheets.find((entry) => entry.sheet === 'DB month locks')
  for (const row of locks ? locks.data.slice(0, 5) : []) {
    for (const cell of row ?? []) {
      const found = /open start date\s+(\d{4}-\d{2}-\d{2})/i.exec(String(cell ?? ''))
      if (found && !Number.isNaN(Date.parse(found[1]))) return new Date(Date.parse(`${found[1]}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)
    }
  }
  const sheet = sheets.find((entry) => entry.sheet === 'Money accounts')
  for (const row of sheet ? sheet.data.slice(0, 5) : []) {
    for (const cell of row ?? []) {
      const found = /closing\s+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/.exec(String(cell ?? ''))
      const date = found ? new Date(`${found[1]} UTC`) : null
      if (date && !Number.isNaN(date.getTime())) return date.toISOString().slice(0, 10)
    }
  }
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).toISOString().slice(0, 10)
}

async function main() {
  const args = readArguments(process.argv.slice(2))
  if (!args) throw new Error('Usage: run-books-demo.cjs [--files <folder>] [--export <file.xlsx>] [--project-map <file.csv>] [--locked-through <YYYY-MM-DD>]')
  const folder = path.resolve(args['--files'] ?? path.join(REPO_ROOT, '..', 'books-import'))
  if (!fs.existsSync(folder)) throw new Error(`The folder with the admin's files was not found: ${folder} (give it with --files)`)
  const exports = fs.readdirSync(folder).filter((name) => /export.*\.xlsx$/i.test(name) && !name.startsWith('~$'))
  if (!args['--export'] && exports.length !== 1) throw new Error(`Expected one "...export....xlsx" file in ${folder}, found ${exports.length}: name it with --export`)
  const exportFile = path.resolve(args['--export'] ?? path.join(folder, exports[0]))
  const mapFile = path.resolve(args['--project-map'] ?? path.join(folder, 'project-map.csv'))
  const clientMapFile = path.join(folder, 'client-map.csv')
  const numbersFile = path.join(folder, 'invoice-numbers.csv')
  const decisionsFile = path.join(folder, 'ledger-decisions.csv')
  const workbooks = fs.readdirSync(folder).filter((name) => /\.xlsx$/i.test(name) && !/export/i.test(name) && !name.startsWith('~$'))
  const workbookFile = workbooks.length === 1 ? path.join(folder, workbooks[0]) : null
  for (const file of [folder, exportFile, mapFile]) if (inside(REPO_ROOT, file)) throw new Error(`${file} is inside the repository: the admin's files must stay outside it`)

  const h = await startBooksHarness('books-demo', { port: PORT })
  const { runImport } = require(path.join(SERVER_DIR, 'dist', 'modules', 'books', 'import', 'run.js'))
  const { readWorkbook, parseExport } = require(path.join(SERVER_DIR, 'dist', 'modules', 'books', 'import', 'workbook.js'))
  const { parseProjectMap } = require(path.join(SERVER_DIR, 'dist', 'modules', 'books', 'import', 'projectMap.js'))
  const { parseClientMap } = require(path.join(SERVER_DIR, 'dist', 'modules', 'books', 'import', 'clientMap.js'))
  const { parseInvoiceNumbers } = require(path.join(SERVER_DIR, 'dist', 'modules', 'books', 'import', 'invoices.js'))
  const { parseLedgerDecisions } = require(path.join(SERVER_DIR, 'dist', 'modules', 'books', 'import', 'ledgerDecisions.js'))

  const company = await h.seedCompany('Demo company')
  const book = await readWorkbook(exportFile)
  // the import never adds an employee (on the real system they are added by hand first): here, in memory, they are
  const { data } = parseExport(book)
  for (const employee of data.employees ?? []) {
    await h.db.query("insert into employees (full_name, position, monthly_salary, organization_id) values ($1, 'Employee', 0, $2)", [employee.name, company.orgId])
  }
  const hasMap = fs.existsSync(mapFile)
  const projectMap = hasMap ? parseProjectMap(fs.readFileSync(mapFile, 'utf8')) : { rows: [], problems: [] }
  const clientMap = fs.existsSync(clientMapFile) ? parseClientMap(fs.readFileSync(clientMapFile, 'utf8')) : undefined
  const invoiceNumbers = fs.existsSync(numbersFile) ? parseInvoiceNumbers(fs.readFileSync(numbersFile, 'utf8')) : undefined
  const ledgerDecisions = fs.existsSync(decisionsFile) ? parseLedgerDecisions(fs.readFileSync(decisionsFile, 'utf8')) : undefined
  const workbook = workbookFile ? await readWorkbook(workbookFile) : undefined
  const lockedThrough = args['--locked-through'] ?? lockDate(book)
  h.log(`loading the export into the in-memory database (locked through ${lockedThrough})...`)
  const result = await runImport(book, { organizationId: company.orgId, lockedThrough, label: 'demo', apply: true, createMissingProjects: true, projectMap, clientMap, invoiceNumbers, ledgerDecisions, workbook, unmappedProject: UNMAPPED, allowPending: true })

  for (const check of result.checks) if (!check.ok) h.log(`${check.required ? 'FAIL' : 'look'}: ${check.check}: ${check.workbook} / ${check.books}`)
  if (!result.applied) {
    h.log(`The export was NOT loaded (${result.problems.length} problem(s)):`)
    for (const problem of result.problems.slice(0, 20)) h.log(`  - ${problem}`)
    process.exit(1)
  }
  const unmapped = await h.db.query('select count(*)::int as lines from books_entries e join projects p on p.id = e.project_id where p.organization_id = $1 and p.name = $2', [company.orgId, UNMAPPED])
  const { counts } = result
  console.log('')
  console.log(`Loaded ${counts.entries} entries on ${counts.accounts} accounts, ${counts.invoices ?? 0} invoices, ${counts.customers ?? 0} customers, ${counts.projects_added} projects. Every required check passed.`)
  // what still waits for the admin: loaded here so that it can be looked at, refused by the real import
  const pending = [...projectMap.problems, ...(clientMap ? clientMap.problems : []), ...(invoiceNumbers ? invoiceNumbers.problems : []), ...result.notes.filter((note) => note.startsWith('PENDING'))]
  if (pending.length > 0) {
    console.log(`\nStill waiting for the admin (${pending.length}). The real import refuses to run until these are settled:`)
    for (const item of pending) console.log(`  - ${item}`)
    console.log('')
  }
  for (const note of result.notes.filter((entry) => /admin's decision|project types|without a type|still have no type|salary line|shown on another account/.test(entry))) console.log(`  note: ${note}`)
  if (!clientMap) console.log(`No client map at ${clientMapFile}: clients were matched by exact name only.`)
  if (!hasMap) console.log(`No project map at ${mapFile}: every project name went to "${UNMAPPED}".`)
  else if (projectMap.problems.length > 0) console.log(`The project map still has ${projectMap.problems.length} open line(s): ${unmapped.rows[0].lines} entries are on the stand-in project "${UNMAPPED}" for now.`)
  else if (unmapped.rows[0].lines > 0) console.log(`${unmapped.rows[0].lines} entries name a project the map does not have: they are on the stand-in project "${UNMAPPED}".`)
  else console.log('The project map is complete: every project has its official name.')
  console.log('')
  console.log('Books demo is running on an in-memory database. Nothing is saved; everything is gone on Ctrl+C.')
  console.log(`  server:    http://localhost:${PORT}`)
  console.log('  next:      cd client && npm run dev   (another terminal), then open http://localhost:5173')
  console.log(`  email:     ${company.email}`)
  console.log(`  password:  ${company.password}`)
  console.log('')
  process.on('SIGINT', () => {
    console.log('\nStopped. The in-memory database is gone.')
    process.exit(0)
  })
}

main().catch((error) => {
  console.error(error.message ?? error)
  process.exit(1)
})
