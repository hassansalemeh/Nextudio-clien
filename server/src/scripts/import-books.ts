// Loads the reconciled workbook of the books into Books as locked history. Used once per company.
// The workbook, the demo export and the mapping file are kept OUTSIDE the repository; their paths are given here.
//
// Usage (from server/, after `npm run build`):
//   node dist/scripts/import-books.js --org <organization> --workbook <file.xlsx> --map <mapping.json>
//        --locked-through <YYYY-MM-DD> [--export <demo-export.xlsx>] [--demo-rows-entered-by-hand] [--apply]
//   node dist/scripts/import-books.js ... --check      compare the books with the workbook again, reading only
//
// Safe by construction:
// - Without --apply it changes nothing: everything is posted and checked inside a transaction that is rolled back.
// - With --apply it is all or nothing, and kept only if the books equal the workbook's own totals.
// - A second load with the same label (the mapping's "label") is refused.
import fs from 'fs'
import { pool } from '../db'
import type { Mapping } from '../modules/books/import/plan'
import { type ImportResult, runCheck, runImport } from '../modules/books/import/run'
import { readWorkbook } from '../modules/books/import/workbook'

const VALUE_FLAGS = ['--org', '--workbook', '--map', '--locked-through', '--export']
const SWITCHES = ['--apply', '--check', '--demo-rows-entered-by-hand']

function readArguments(argv: string[]) {
  const values: Record<string, string> = {}
  const switches = new Set<string>()
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    if (SWITCHES.includes(flag)) switches.add(flag)
    else if (VALUE_FLAGS.includes(flag) && argv[index + 1] !== undefined) values[flag] = argv[++index]
    else return null
  }
  if (!values['--org'] || !values['--workbook'] || !values['--map'] || !values['--locked-through']) return null
  if (switches.has('--apply') && switches.has('--check')) return null
  return { values, switches }
}

export function printResult(result: ImportResult, mode: 'dry' | 'apply' | 'check') {
  const { counts } = result
  console.log(`\nRead ${counts.sheets} account sheets with ${counts.lines} lines: ${counts.entries} entries on ${counts.accounts} accounts.`)
  for (const note of result.notes) console.log(`  note: ${note}`)
  if (result.checks.length > 0) {
    console.log('\nChecks (workbook / books):')
    for (const check of result.checks) console.log(`  ${check.ok ? 'OK  ' : 'FAIL'}  ${check.check}: ${check.workbook} / ${check.books}`)
  }
  if (result.problems.length > 0) {
    console.log(`\n${result.problems.length} problem(s):`)
    for (const problem of result.problems) console.log(`  - ${problem}`)
  }
  if (mode === 'check') console.log(result.ok ? '\nThe books equal the workbook.' : '\nThe books do NOT equal the workbook.')
  else if (result.applied) console.log(`\nLoaded. ${counts.open_items} open invoice(s), ${counts.suppliers_added} supplier(s) added, ${counts.fee_rates} fee rate(s) set. The history is locked and Site Accounts is archived.`)
  else if (result.ok) console.log('\nEverything checks out. Nothing was changed; run again with --apply to load it.')
  else console.log('\nNothing was changed.')
}

async function main() {
  const args = readArguments(process.argv.slice(2))
  if (!args) {
    console.log('Usage: import-books.js --org <organization> --workbook <file.xlsx> --map <mapping.json> --locked-through <YYYY-MM-DD> [--export <demo-export.xlsx>] [--demo-rows-entered-by-hand] [--apply | --check]')
    process.exit(1)
  }
  const { values, switches } = args
  const org = await pool.query('SELECT id, name FROM organizations WHERE lower(trim(name)) = lower(trim($1))', [values['--org']])
  if (org.rows.length !== 1) {
    console.log(`No single organization named "${values['--org']}".`)
    process.exit(1)
  }
  const mapping = JSON.parse(fs.readFileSync(values['--map'], 'utf8')) as Mapping
  const workbook = await readWorkbook(values['--workbook'])
  const exportBook = values['--export'] ? await readWorkbook(values['--export']) : null
  const options = { organizationId: String(org.rows[0].id), lockedThrough: values['--locked-through'] }
  const mode = switches.has('--check') ? 'check' : switches.has('--apply') ? 'apply' : 'dry'
  console.log(`${mode === 'check' ? 'Checking' : mode === 'apply' ? 'Loading' : 'Trying (nothing will be changed)'}: ${org.rows[0].name}`)
  const result = mode === 'check' ? await runCheck(workbook, exportBook, mapping, options) : await runImport(workbook, exportBook, mapping, { ...options, apply: mode === 'apply', demoRowsEnteredByHand: switches.has('--demo-rows-entered-by-hand') })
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
