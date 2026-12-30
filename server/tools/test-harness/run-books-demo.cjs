// Books (FEAT-08), to try by hand: zero production connection (see books-harness.cjs).
//
// Starts the real server (port 4000 unless --port says otherwise) against an in-memory database, switches Books on
// for one demo company, loads the admin's books into that in-memory database with the real import, prints an admin
// login and keeps running until Ctrl+C. Everything is gone when it stops: nothing is written to disk, and nothing
// here reads server/.env or opens a real database connection.
//
// The books come from one of two places, both OUTSIDE the repository (by default the folder "books-import" next to
// the repo folder), and are never copied anywhere:
//   - the admin's demo as it is now: a folder "demo-live" in there, with the demo page and its saved data. The page
//     is run as it is and asked for its own ledger (see books-demo-live.cjs), so Books starts from the very same
//     data the demo shows. Used when the folder is there, unless --export names a file;
//   - else the export file of the demo ("...export....xlsx").
//
// What still waits for the admin's answer (a line of the project map or of the client map that says ASK or
// PENDING, two invoices that share a number without a decision, a project on the cards of two customers) is loaded
// here so that it can be looked at, and listed when the script starts. The real import refuses to run with any of
// it.
//
// The project map (project-map.csv) is used for every name it has settled; names it has not settled yet go to one
// stand-in project called "Unmapped", in memory only. When they are in the folder, the client map
// (client-map.csv), the admin's decisions on shared invoice numbers (invoice-numbers.csv), the admin's decisions on
// single lines of the ledger (ledger-decisions.csv) and the workbook ("...final.xlsx", for the project types) are
// used too.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-demo.cjs [--files <folder>] [--demo <folder>] [--export <file.xlsx>]
//        [--project-map <file.csv>] [--locked-through <YYYY-MM-DD>] [--port <number>] [--decisions <yes|no>]
// --decisions: apply the admin's decisions that change a figure or a number (ledger-decisions.csv,
// invoice-numbers.csv). Unless given: no when the books come from the demo as it is now (the demo wins, so Books
// shows the demo's own figures), yes when they come from the export file.
// then, in another terminal: cd client && npm run dev, and open http://localhost:5173

const fs = require('fs')
const path = require('path')

const live = require('./books-demo-live.cjs')
live.refuseRealDatabase()

const { SERVER_DIR, REPO_ROOT, UNMAPPED, inside } = live
const { startBooksHarness } = require('./books-harness.cjs')

const OPTIONS = ['--files', '--demo', '--export', '--project-map', '--locked-through', '--port', '--decisions']

function readArguments(argv) {
  const values = {}
  for (let index = 0; index < argv.length; index += 2) {
    if (!OPTIONS.includes(argv[index]) || argv[index + 1] === undefined) return null
    values[argv[index]] = argv[index + 1]
  }
  return values
}

async function main() {
  const args = readArguments(process.argv.slice(2))
  if (!args) throw new Error(`Usage: run-books-demo.cjs ${OPTIONS.map((name) => `[${name} <value>]`).join(' ')}`)
  const port = Number(args['--port'] ?? 4000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be a port number')
  const folder = path.resolve(args['--files'] ?? path.join(REPO_ROOT, '..', 'books-import'))
  if (!fs.existsSync(folder)) throw new Error(`The folder with the admin's files was not found: ${folder} (give it with --files)`)
  const demoFolder = path.resolve(args['--demo'] ?? path.join(folder, 'demo-live'))
  const fromDemo = !args['--export'] && fs.existsSync(demoFolder)
  if (args['--demo'] && !fromDemo) throw new Error(args['--export'] ? 'Give --demo or --export, not both' : `The demo folder was not found: ${demoFolder}`)
  let exportFile = null
  if (!fromDemo) {
    const exports = fs.readdirSync(folder).filter((name) => /export.*\.xlsx$/i.test(name) && !name.startsWith('~$'))
    if (!args['--export'] && exports.length !== 1) throw new Error(`Expected one "...export....xlsx" file in ${folder}, found ${exports.length}: name it with --export`)
    exportFile = path.resolve(args['--export'] ?? path.join(folder, exports[0]))
  }
  for (const file of [folder, fromDemo ? demoFolder : exportFile]) if (inside(REPO_ROOT, file)) throw new Error(`${file} is inside the repository: the admin's files must stay outside it`)

  const h = await startBooksHarness('books-demo', { port })
  const { readWorkbook } = require(path.join(SERVER_DIR, 'dist', 'modules', 'books', 'import', 'workbook.js'))
  let book
  let receipts = []
  let nextNumbers = null
  if (fromDemo) {
    h.log(`reading the demo as it is now from ${demoFolder}...`)
    const demo = await live.openDemo(demoFolder)
    book = live.sheetsFromDemo(demo)
    receipts = live.receiptsFromDemo(demo)
    nextNumbers = live.nextNumbersFromDemo(demo)
    demo.close()
  } else {
    book = await readWorkbook(exportFile)
  }
  const decisions = args['--decisions'] ? /^y/i.test(args['--decisions']) : !fromDemo
  const loaded = await live.loadCompany(h, book, folder, { projectMapFile: args['--project-map'], lockedThrough: args['--locked-through'], decisions, nextNumbers })
  const { company, result, pending, hasMap, mapFile, projectMap, clientMap, clientMapFile } = loaded

  for (const check of result.checks) if (!check.ok) h.log(`${check.required ? 'FAIL' : 'look'}: ${check.check}: ${check.workbook} / ${check.books}`)
  if (!result.applied) {
    h.log(`The books were NOT loaded (${result.problems.length} problem(s)):`)
    for (const problem of result.problems.slice(0, 20)) h.log(`  - ${problem}`)
    process.exit(1)
  }
  const vouchers = fromDemo ? await live.loadReceipts(h, company, receipts) : null
  const unmapped = await h.db.query('select count(*)::int as lines from books_entries e join projects p on p.id = e.project_id where p.organization_id = $1 and p.name = $2', [company.orgId, UNMAPPED])
  const { counts } = result
  console.log('')
  console.log(`Loaded ${counts.entries} entries on ${counts.accounts} accounts, ${counts.invoices ?? 0} invoices, ${counts.customers ?? 0} customers, ${counts.projects_added} projects${vouchers ? `, ${vouchers.loaded} receipts and vouchers` : ''}. Every required check passed.`)
  // what still waits for the admin: loaded here so that it can be looked at, refused by the real import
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
  console.log(`  server:    http://localhost:${port}`)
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
