// Loads the export of the admin's demo into Books: chart of accounts, categories, suppliers, partners, fee rates,
// company details and the ready-made postings of its "General ledger" sheet. Used once per company.
// The export (and the optional map file) are kept OUTSIDE the repository; their paths are given here.
//
// Usage (from server/, after `npm run build`):
//   node dist/scripts/import-books.js --org <organization> --export <export.xlsx> --locked-through <YYYY-MM-DD>
//        --project-map <project-map.csv> --client-map <client-map.csv> [--invoice-numbers <invoice-numbers.csv>]
//        [--workbook <workbook.xlsx>] [--rename-projects] [--map <names.json>] [--label <name>]
//        [--create-missing-projects] [--apply]
//   node dist/scripts/import-books.js ... --check      compare the books with the export again, reading only
//
// Safe by construction:
// - Without --apply it changes nothing: everything is loaded and checked inside a transaction that is rolled back.
// - With --apply it is all or nothing, and kept only if the books equal the export's own totals.
// - A second load with the same label is refused.
// - Every project name goes through the project map (a CSV kept with the admin's files). Missing projects are added
//   with their official name; the app's own projects are renamed only with --rename-projects. A line of the map
//   that still says ASK or PENDING, or has no official name, stops the import before anything is read into the
//   books.
// - Every client name goes through the client map in the same way: a client the app already has under another
//   spelling is never added a second time. An open line of it stops the import, and so does a project that the
//   cards of two customers name.
// - Two invoices that share a number stop it too, unless the invoice numbers file gives the admin's decision: the
//   one that does not keep the number gets the next free number of its series, and keeps its previous number.
// - With --workbook the project types are read from the "Projects overview" sheet of the admin's workbook.
import fs from 'fs'
import { pool } from '../db'
import { parseClientMap } from '../modules/books/import/clientMap'
import { parseInvoiceNumbers } from '../modules/books/import/invoices'
import { parseLedgerDecisions } from '../modules/books/import/ledgerDecisions'
import { parseProjectMap } from '../modules/books/import/projectMap'
import { type ImportResult, type NameMap, runCheck, runImport } from '../modules/books/import/run'
import { readWorkbook } from '../modules/books/import/workbook'

const VALUE_FLAGS = ['--org', '--export', '--map', '--project-map', '--client-map', '--invoice-numbers', '--ledger-decisions', '--workbook', '--locked-through', '--label']
const SWITCHES = ['--apply', '--check', '--create-missing-projects', '--rename-projects']
const USAGE = 'Usage: import-books.js --org <organization> --export <export.xlsx> --locked-through <YYYY-MM-DD> --project-map <project-map.csv> --client-map <client-map.csv> [--invoice-numbers <invoice-numbers.csv>] [--ledger-decisions <ledger-decisions.csv>] [--workbook <workbook.xlsx>] [--rename-projects] [--map <names.json>] [--label <name>] [--create-missing-projects] [--apply | --check]'

function readArguments(argv: string[]) {
  const values: Record<string, string> = {}
  const switches = new Set<string>()
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    if (SWITCHES.includes(flag)) switches.add(flag)
    else if (VALUE_FLAGS.includes(flag) && argv[index + 1] !== undefined) values[flag] = argv[++index]
    else return null
  }
  if (!values['--org'] || !values['--export'] || !values['--locked-through']) return null
  if (switches.has('--apply') && switches.has('--check')) return null
  if (!switches.has('--check') && (!values['--project-map'] || !values['--client-map'])) return null
  return { values, switches }
}

export function printResult(result: ImportResult, mode: 'dry' | 'apply' | 'check') {
  const { counts } = result
  console.log(`\nRead ${counts.postings} postings: ${counts.entries} entries on ${counts.accounts} accounts, ${counts.categories} categories${counts.invoices === undefined ? '' : `, ${counts.invoices} invoice(s) to load`}.`)
  for (const note of result.notes) console.log(`  note: ${note}`)
  if (result.checks.length > 0) {
    console.log('\nChecks (export / books):')
    for (const check of result.checks) console.log(`  ${check.ok ? 'OK  ' : check.required ? 'FAIL' : 'look'}  ${check.check}: ${check.workbook} / ${check.books}`)
  }
  if (result.problems.length > 0) {
    console.log(`\n${result.problems.length} problem(s):`)
    for (const problem of result.problems) console.log(`  - ${problem}`)
  }
  if (mode === 'check') console.log(result.ok ? '\nThe books equal the export.' : '\nThe books do NOT equal the export.')
  else if (result.applied) console.log(`\nLoaded. ${counts.suppliers_added} supplier(s) and ${counts.projects_added} project(s) added, ${counts.projects_renamed ?? 0} renamed, ${counts.fee_rates} fee rate(s) set${counts.project_types === undefined ? '' : `, ${counts.project_types} project type(s) set`}. The history is locked and Site Accounts is archived.`)
  else if (result.ok) console.log('\nEverything checks out. Nothing was changed; run again with --apply to load it.')
  else console.log('\nNothing was changed.')
}

async function main() {
  const args = readArguments(process.argv.slice(2))
  if (!args) {
    console.log(USAGE)
    process.exit(1)
  }
  const { values, switches } = args
  // the project map is read first: an open question in it stops everything, before any database is reached
  const projectMap = values['--project-map'] ? parseProjectMap(fs.readFileSync(values['--project-map'], 'utf8')) : undefined
  const clientMap = values['--client-map'] ? parseClientMap(fs.readFileSync(values['--client-map'], 'utf8')) : undefined
  const invoiceNumbers = values['--invoice-numbers'] ? parseInvoiceNumbers(fs.readFileSync(values['--invoice-numbers'], 'utf8')) : undefined
  const ledgerDecisions = values['--ledger-decisions'] ? parseLedgerDecisions(fs.readFileSync(values['--ledger-decisions'], 'utf8')) : undefined
  const open = [
    ['The project map', projectMap?.problems ?? []],
    ['The client map', clientMap?.problems ?? []],
    ['The invoice numbers file', invoiceNumbers?.problems ?? []],
    ['The ledger decisions file', ledgerDecisions?.problems ?? []],
  ] as const
  if (open.some(([, problems]) => problems.length > 0) && !switches.has('--check')) {
    for (const [file, problems] of open) {
      if (problems.length === 0) continue
      console.log(`${file} is not ready (${problems.length}):`)
      for (const problem of problems) console.log(`  - ${problem}`)
    }
    console.log('\nNothing was read or changed.')
    process.exit(1)
  }
  const org = await pool.query('SELECT id, name FROM organizations WHERE lower(trim(name)) = lower(trim($1))', [values['--org']])
  if (org.rows.length !== 1) {
    console.log(`No single organization named "${values['--org']}".`)
    process.exit(1)
  }
  const names = values['--map'] ? (JSON.parse(fs.readFileSync(values['--map'], 'utf8')) as NameMap) : undefined
  const exportBook = await readWorkbook(values['--export'])
  const workbook = values['--workbook'] ? await readWorkbook(values['--workbook']) : undefined
  const options = { organizationId: String(org.rows[0].id), lockedThrough: values['--locked-through'], label: values['--label'] ?? `ledger through ${values['--locked-through']}` }
  const mode = switches.has('--check') ? 'check' : switches.has('--apply') ? 'apply' : 'dry'
  console.log(`${mode === 'check' ? 'Checking' : mode === 'apply' ? 'Loading' : 'Trying (nothing will be changed)'}: ${org.rows[0].name}`)
  const result = mode === 'check' ? await runCheck(exportBook, { ...options, names, ledgerDecisions }) : await runImport(exportBook, { ...options, apply: mode === 'apply', createMissingProjects: switches.has('--create-missing-projects'), names, projectMap, clientMap, invoiceNumbers, ledgerDecisions, workbook, renameProjects: switches.has('--rename-projects') })
  printResult(result, mode)
  await pool.end()
  process.exit(result.ok ? 0 : 1)
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
