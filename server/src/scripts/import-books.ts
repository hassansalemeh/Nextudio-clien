// Loads the admin's books into Books: chart of accounts, categories, suppliers, partners, fee rates, company
// details and the ready-made postings of the "General ledger" sheet. Used once per company.
// The books come from one of two places, both kept OUTSIDE the repository:
//   --export <export.xlsx>   the export file of the admin's demo
//   --demo-live <folder>     the admin's demo itself, as it is now: the page, its sheets file and the lines saved
//                            in its database (the same loader as the in-memory demo, tools/test-harness/
//                            books-demo-live.cjs). This also loads what only the demo holds: its saved receipts,
//                            the series of their numbers, the saved signature, and where the numbers of new
//                            invoices and estimates go on. The folder needs jsdom installed in it (npm i jsdom@24).
//
// Usage (from server/, after `npm run build`):
//   node dist/scripts/import-books.js --org <organization> --demo-live <folder>
//        --project-map <project-map.csv> --client-map <client-map.csv> [--invoice-numbers <invoice-numbers.csv>]
//        [--workbook <workbook.xlsx>] [--rename-projects] [--map <names.json>] [--add-missing-employees]
//        [--cancelled-by <login email>] [--locked-through <YYYY-MM-DD>] [--label <name>] [--apply]
//   node dist/scripts/import-books.js --org <organization> --export <export.xlsx> --locked-through <YYYY-MM-DD> ...
//   node dist/scripts/import-books.js --org <organization> --demo-live <folder> --divisions [--map <names.json>] [--apply]
//        Only for books that are already loaded: writes what the construction divisions need, as the source has
//        it, and nothing else: which project accounts sort their site costs by division, who is left without
//        one, and the service of every supplier whose card in the app says none (a service the app's card already
//        says is never changed; it is listed when the source says another). No line of the books is read or
//        written again. Without --apply it only says what it would write.
//   node dist/scripts/import-books.js ... --check      compare the books with their source again, reading only.
//        With --demo-live it then compares every figure on every screen of the demo with Books' own figure
//        ([--figures-out <file.json>] saves that comparison, outside the repository; [--all-figures] prints all).
//
// Safe by construction:
// - Without --apply it changes nothing: everything is loaded and checked inside a transaction that is rolled back.
// - With --apply it is all or nothing, and kept only if the books equal the source's own totals.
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
// - An invoice of the books that the app already has under another number (the app_invoice column of the invoice
//   numbers file) is loaded once: the app's own invoice becomes the books' version of it. A payment of the app that
//   the books do not have on it is cancelled, never deleted, with the reason "Replaced by the admin's books", by the
//   user --cancelled-by names. Every such payment is listed by the dry run, before anything is changed.
// - An employee the books name and the app does not have stops it, unless --map names the app's employee or
//   --add-missing-employees asks for the employee to be added.
// - With --workbook the project types are read from the "Projects overview" sheet of the admin's workbook.
// - With --demo-live the lock date is the demo's own (the day before its open books start) unless
//   --locked-through gives another.
import fs from 'fs'
import path from 'path'
import { pool } from '../db'
import { parseClientMap } from '../modules/books/import/clientMap'
import { runDivisionFacts } from '../modules/books/import/divisions'
import type { DemoReceipt, ImportExtras } from '../modules/books/import/extras'
import { parseInvoiceNumbers, REPLACED_REASON } from '../modules/books/import/invoices'
import { parseLedgerDecisions } from '../modules/books/import/ledgerDecisions'
import { parseProjectMap } from '../modules/books/import/projectMap'
import { startReadOnlyBooks } from '../modules/books/import/readOnlyServer'
import { type ImportResult, type NameMap, runCheck, runImport } from '../modules/books/import/run'
import { readWorkbook, type Sheets } from '../modules/books/import/workbook'

const VALUE_FLAGS = ['--org', '--export', '--demo-live', '--map', '--project-map', '--client-map', '--invoice-numbers', '--ledger-decisions', '--workbook', '--locked-through', '--label', '--figures-out', '--cancelled-by']
const SWITCHES = ['--apply', '--check', '--create-missing-projects', '--rename-projects', '--add-missing-employees', '--all-figures', '--divisions']
const USAGE =
  'Usage: import-books.js --org <organization> (--demo-live <folder> | --export <export.xlsx> --locked-through <YYYY-MM-DD>) --project-map <project-map.csv> --client-map <client-map.csv> [--invoice-numbers <invoice-numbers.csv>] [--ledger-decisions <ledger-decisions.csv>] [--workbook <workbook.xlsx>] [--rename-projects] [--map <names.json>] [--add-missing-employees] [--cancelled-by <login email>] [--locked-through <YYYY-MM-DD>] [--label <name>] [--create-missing-projects] [--apply | --check [--figures-out <file.json>] [--all-figures]]\n   or: import-books.js --org <organization> (--demo-live <folder> | --export <export.xlsx>) --divisions [--map <names.json>] [--apply]'

export function readArguments(argv: string[]) {
  const values: Record<string, string> = {}
  const switches = new Set<string>()
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    if (SWITCHES.includes(flag)) switches.add(flag)
    else if (VALUE_FLAGS.includes(flag) && argv[index + 1] !== undefined) values[flag] = argv[++index]
    else return null
  }
  if (!values['--org']) return null
  // one source of the books, never two
  if (Boolean(values['--export']) === Boolean(values['--demo-live'])) return null
  // only the division facts: nothing else is read, so nothing else may be asked for (the map file says how the app
  // spells a supplier)
  if (switches.has('--divisions')) return Object.keys(values).every((flag) => ['--org', '--export', '--demo-live', '--map'].includes(flag)) && [...switches].every((flag) => flag === '--divisions' || flag === '--apply') ? { values, switches } : null
  if (values['--export'] && !values['--locked-through']) return null
  if (switches.has('--apply') && switches.has('--check')) return null
  if (!switches.has('--check') && (!values['--project-map'] || !values['--client-map'])) return null
  if ((values['--figures-out'] || switches.has('--all-figures')) && !(switches.has('--check') && values['--demo-live'])) return null
  return { values, switches }
}

export function printResult(result: ImportResult, mode: 'dry' | 'apply' | 'check', print: (line: string) => void = console.log) {
  const { counts } = result
  print(`\nRead ${counts.postings} postings: ${counts.entries} entries on ${counts.accounts} accounts, ${counts.categories} categories${counts.invoices === undefined ? '' : `, ${counts.invoices} invoice(s) to load`}.`)
  for (const note of result.notes) print(`  note: ${note}`)
  if (result.checks.length > 0) {
    print('\nChecks (source / books):')
    for (const check of result.checks) print(`  ${check.ok ? 'OK  ' : check.required ? 'FAIL' : 'look'}  ${check.check}: ${check.workbook} / ${check.books}`)
  }
  if (result.problems.length > 0) {
    print(`\n${result.problems.length} problem(s):`)
    for (const problem of result.problems) print(`  - ${problem}`)
  }
  if (result.invoicesMerged && result.invoicesMerged.length > 0) {
    print(`\nInvoices the app already has (${result.invoicesMerged.length}): each stays ONE invoice, with the books' number, lines, total and paid state:`)
    for (const row of result.invoicesMerged) print(`  ${row.appNumber} -> ${row.number}  ${row.client}: total ${money(row.total)}${row.appTotal === row.total ? '' : ` (the app said ${money(row.appTotal)})`}, paid ${money(row.paid)}${row.paymentsKept > 0 ? `, ${row.paymentsKept} payment(s) of the app stay (${money(row.paymentsKeptCents)})` : ''}`)
  }
  if (result.paymentsCancelled) {
    const verb = result.applied ? 'CANCELLED' : mode === 'check' ? '' : 'that --apply will CANCEL'
    if (result.paymentsCancelled.length > 0) {
      print(`\nPayments of the app ${verb} (${result.paymentsCancelled.length}), never deleted, with the reason "${REPLACED_REASON}":`)
      for (const row of result.paymentsCancelled) print(`  payment ${row.id}  ${row.date}  ${money(Math.round(row.amount * 100))}  "${row.reason}"${row.method ? ` (${row.method})` : ''}  on ${row.appInvoice} (${row.invoice}), ${row.client}${row.receipt ? `  + its receipt ${row.receipt}, cancelled with it` : ''}`)
    } else if (mode !== 'check') print('\nNo payment of the app is cancelled.')
  }
  if (result.receipts) print(`\nReceipts of the demo: ${result.receipts.loaded} made${result.receipts.skipped.length > 0 ? `, ${result.receipts.skipped.length} not made (see the notes)` : ''}.`)
  if (mode === 'check') print(result.ok ? '\nThe books equal their source.' : '\nThe books do NOT equal their source.')
  else if (result.applied) print(`\nLoaded. ${counts.suppliers_added} supplier(s), ${counts.customers_added ?? 0} customer(s), ${counts.employees_added ?? 0} employee(s) and ${counts.projects_added} project(s) added, ${counts.projects_renamed ?? 0} renamed, ${counts.fee_rates} fee rate(s) set${counts.project_types === undefined ? '' : `, ${counts.project_types} project type(s) set`}. The history is locked and Site Accounts is archived.`)
  else if (result.ok) print('\nEverything checks out. Nothing was changed; run again with --apply to load it.')
  else print('\nNothing was changed.')
}

const money = (cents: number) => (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// ---- the admin's demo as the source (--demo-live) ----

// the loader and the figure check live with the test harness, which loads the same demo in memory: one loader,
// so that the real import reads exactly what the in-memory demo reads
const TOOLS = path.resolve(__dirname, '..', '..', 'tools', 'test-harness')
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const inside = (folder: string, file: string) => !path.relative(folder, file).startsWith('..') && !path.isAbsolute(path.relative(folder, file))

type Demo = { ask: (code: string) => unknown; close: () => void }
type Loader = {
  openDemo: (folder: string) => Promise<Demo>
  sheetsFromDemo: (demo: Demo) => Sheets
  receiptsFromDemo: (demo: Demo) => DemoReceipt[] & { savedSignature?: string }
  nextNumbersFromDemo: (demo: Demo) => { invoice: string; estimate: string }
  lockDate: (sheets: Sheets) => string
}
type FigureCheck = {
  compareWithDemo: (options: { live: Loader; demo: Demo; get: (url: string) => Promise<{ status: number; json: unknown }>; receipts: { skipped: { number: string; reason: string }[] }; employeeNames?: Record<string, string>; print: Print; all: boolean; title: string }) => Promise<{
    result: { figures: { screen: string; where: string; demo: string; books: string; ok: boolean; why: string }[]; blanks: { agree: number; total: number } }
    differing: unknown[]
    start: string
    today: string
  }>
}
type Print = (line: string) => void

// eslint-disable-next-line @typescript-eslint/no-require-imports -- plain scripts shared with the test harness
const tool = <T>(name: string): T => require(path.join(TOOLS, name)) as T

// Every figure on every screen of the demo against Books' own figure, reading only (see readOnlyServer.ts)
async function compareFigures(loader: Loader, demo: Demo, receipts: DemoReceipt[], organization: { id: string; name: string }, employeeNames: Record<string, string> | undefined, print: Print, all: boolean, outFile: string | undefined) {
  // a receipt of the demo that Books does not have: the import could not make it (its line is gone from the demo)
  const have = new Set((await pool.query('SELECT voucher_number FROM books_vouchers WHERE organization_id = $1 AND cancelled_at IS NULL', [organization.id])).rows.map((row: { voucher_number: string }) => row.voucher_number))
  const skipped = receipts.filter((receipt) => !have.has(receipt.number)).map((receipt) => ({ number: receipt.number, reason: 'the line it was made for is no longer in the demo, or the receipt was cancelled since' }))
  const server = await startReadOnlyBooks(organization)
  try {
    const compared = await tool<FigureCheck>('books-figure-check.cjs').compareWithDemo({ live: loader, demo, get: server.get, receipts: { skipped }, employeeNames, print, all, title: `Every figure of the demo's screens against Books (${organization.name})` })
    const { figures, blanks } = compared.result
    const agree = figures.filter((figure) => figure.ok).length
    print(`\n${agree} of ${figures.length} figures match the demo${agree === figures.length ? '.' : `; ${figures.length - agree} do not (listed above).`}`)
    if (outFile) {
      fs.writeFileSync(outFile, JSON.stringify({ organization: organization.name, from: compared.start, to: compared.today, agree, total: figures.length, blanks, figures }, null, 1))
      print(`Saved to ${outFile}`)
    }
    return { agree, total: figures.length }
  } finally {
    await server.close()
  }
}

// Runs the command and hands back its exit code (0: everything checks out). It never ends the process and never
// closes the database: `main` below does both.
export async function run(argv: string[], print: Print = console.log): Promise<number> {
  const args = readArguments(argv)
  if (!args) {
    print(USAGE)
    return 1
  }
  const { values, switches } = args
  // the maps are read first: an open question in one of them stops everything, before any database is reached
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
      print(`${file} is not ready (${problems.length}):`)
      for (const problem of problems) print(`  - ${problem}`)
    }
    print('\nNothing was read or changed.')
    return 1
  }
  const demoFolder = values['--demo-live'] ? path.resolve(values['--demo-live']) : null
  const figuresOut = values['--figures-out'] ? path.resolve(values['--figures-out']) : undefined
  for (const [what, place] of [['The demo folder', demoFolder], ['The file of --figures-out', figuresOut]] as const) {
    if (place && inside(REPO_ROOT, place)) {
      print(`${what} is inside the repository (${place}): the admin's data must stay outside it.`)
      return 1
    }
  }
  if (demoFolder && !fs.existsSync(demoFolder)) {
    print(`Not found: ${demoFolder}`)
    return 1
  }
  const org = await pool.query('SELECT id, name FROM organizations WHERE lower(trim(name)) = lower(trim($1))', [values['--org']])
  if (org.rows.length !== 1) {
    print(`No single organization named "${values['--org']}".`)
    return 1
  }
  const organization = { id: String(org.rows[0].id), name: String(org.rows[0].name) }
  // who cancels the app's payments that the books replace: a user of this organization, by login email
  let cancelledBy: string | null = null
  if (values['--cancelled-by']) {
    const user = await pool.query('SELECT u.id FROM app_users u JOIN organization_members m ON m.user_id = u.id WHERE m.organization_id = $1 AND lower(trim(u.email)) = lower(trim($2))', [organization.id, values['--cancelled-by']])
    if (user.rows.length !== 1) {
      print(`No user of ${organization.name} has the login email given with --cancelled-by.`)
      return 1
    }
    cancelledBy = String(user.rows[0].id)
  }
  const names = values['--map'] ? (JSON.parse(fs.readFileSync(values['--map'], 'utf8')) as NameMap) : undefined
  const workbook = values['--workbook'] ? await readWorkbook(values['--workbook']) : undefined
  const mode = switches.has('--check') ? 'check' : switches.has('--apply') ? 'apply' : 'dry'

  // ---- the source of the books ----
  const loader = demoFolder ? tool<Loader>('books-demo-live.cjs') : null
  const demo = loader && demoFolder ? await loader.openDemo(demoFolder) : null
  try {
    const book = loader && demo ? loader.sheetsFromDemo(demo) : await readWorkbook(values['--export'])
    if (switches.has('--divisions')) {
      print(`${mode === 'apply' ? 'Writing' : 'Trying (nothing will be changed)'}: the construction divisions of ${organization.name}`)
      const facts = await runDivisionFacts(book, { organizationId: organization.id, apply: mode === 'apply', names: names?.suppliers })
      for (const note of facts.notes) print(`  ${note}`)
      for (const problem of facts.problems) print(`  - ${problem}`)
      if (!facts.said) print('  The source says nothing about construction divisions.')
      print(facts.problems.length > 0 ? '\nNothing was changed.' : facts.applied ? `\nWritten: ${facts.changed} change(s). No line of the books was read or written.` : `\nNothing was changed (${facts.changed} change(s) to write); run again with --apply to write ${facts.changed === 1 ? 'it' : 'them'}.`)
      return facts.problems.length === 0 && facts.said ? 0 : 1
    }
    const receipts = loader && demo ? loader.receiptsFromDemo(demo) : undefined
    const extras: ImportExtras = {
      addMissingEmployees: switches.has('--add-missing-employees'),
      ...(loader && demo && receipts ? { receipts, savedSignature: receipts.savedSignature, nextNumbers: loader.nextNumbersFromDemo(demo) } : {}),
    }
    const lockedThrough = values['--locked-through'] ?? loader!.lockDate(book)
    const options = { organizationId: organization.id, lockedThrough, label: values['--label'] ?? `ledger through ${lockedThrough}` }
    print(`${mode === 'check' ? 'Checking' : mode === 'apply' ? 'Loading' : 'Trying (nothing will be changed)'}: ${organization.name}`)
    print(`Source: ${demoFolder ? `the demo in ${demoFolder}` : values['--export']}. Locked through ${lockedThrough}.`)
    const result =
      mode === 'check'
        ? await runCheck(book, { ...options, names, ledgerDecisions })
        : await runImport(book, { ...options, apply: mode === 'apply', createMissingProjects: switches.has('--create-missing-projects'), names, projectMap, clientMap, invoiceNumbers, cancelledBy, ledgerDecisions, workbook, renameProjects: switches.has('--rename-projects'), extras })
    printResult(result, mode, print)
    // the figures of the demo's screens: only with the demo itself as the source, and only against books that are
    // really there (after --apply; a dry run has rolled everything back)
    if (mode === 'check' && loader && demo && receipts && result.problems.length === 0) await compareFigures(loader, demo, receipts, organization, names?.employees, print, switches.has('--all-figures'), figuresOut)
    else if (mode === 'apply' && result.applied && demoFolder) print('\nNext: run the same command with --check in place of --apply, to compare every figure of the demo with Books.')
    return result.ok ? 0 : 1
  } finally {
    demo?.close()
  }
}

async function main() {
  const code = await run(process.argv.slice(2))
  await pool.end()
  process.exit(code)
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
