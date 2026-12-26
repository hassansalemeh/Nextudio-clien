// Books (FEAT-08): the rehearsal of the real import, on a COPY of the live database held in memory.
// Zero production connection (see books-harness.cjs): the backup file is restored into an in-memory database
// (PGlite) with the server's own restore script, and nothing here reads server/.env.
//
// What it does, with the same commands the runbook (docs/books-design.md, section 27) gives for the live database:
//   1. restores the backup file into the in-memory database, and applies the migrations that database did not have;
//   2. the dry run of `import-books --demo-live` (the real script): it must change nothing. When the books replace
//      a payment of the app, the dry run without --cancelled-by must list it and stop, and the one with it must
//      list every payment --apply will cancel;
//   3. a backup of that copy with the server's own backup script (into a temporary folder, deleted at the end);
//   4. `--apply`: all or nothing, the history locked and Site Accounts archived; a second `--apply` is refused.
//      An invoice both have is one invoice, the app's own row; exactly the listed payments are cancelled, each with
//      its receipt, none deleted, and no other payment or receipt changes;
//   5. `--check`: the books equal their source, and every figure on every screen of the demo against Books' own
//      figure. The check must not change one row of any table;
//   6. what the app had before is still there: no row of the app's own tables is gone;
//   7. the same-day undo: the backup of step 3 restored over the loaded books gives back the copy as it was.
//
// The backup, the admin's files and the demo stay OUTSIDE the repository; their paths are given here. Nothing of
// them is written anywhere but where --out says (never inside the repository).
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-live-copy-test.cjs --backup <backup.json> [--files <folder>]
//        [--demo <folder>] [--client-map <file>] [--project-map <file>] [--invoice-numbers <file>] [--map <names.json>]
//        [--workbook <file.xlsx>] [--add-missing-employees] [--rename-projects] [--cancelled-by <login email>]
//        [--no-undo] [--out <file.json>] [--port <number>]
//   --files   the folder of the admin's files (by default "books-import" next to the repo folder): the maps and the
//             workbook are taken from it unless given
//   --demo    the demo's folder (by default "demo-live" inside --files)
//   --map     the names file (by default "names.json" inside --files, when it is there)
//   --cancelled-by   the user who cancels the app's payments that the books replace. Without it the rehearsal names
//             the first owner of the company in the copy (the real import never picks a user by itself)
//   --out     where the figure comparison is saved (outside the repository)
//   --port    the port of the in-memory server (4100 unless given)
// Exit code: 0 when every step did what it must. Figures that differ from the demo are listed, not failed: on a
// copy of the live database the app's own data is in Books too.

const fs = require('fs')
const os = require('os')
const path = require('path')

const live = require('./books-demo-live.cjs')
live.refuseRealDatabase()

const { REPO_ROOT, SERVER_DIR, inside } = live
const { startBooksHarness } = require('./books-harness.cjs')

const OPTIONS = ['--backup', '--files', '--demo', '--client-map', '--project-map', '--invoice-numbers', '--map', '--workbook', '--cancelled-by', '--out', '--port']
const FLAGS = ['--add-missing-employees', '--rename-projects', '--no-undo']

function readArguments(argv) {
  const values = {}
  for (let index = 0; index < argv.length; index++) {
    if (FLAGS.includes(argv[index])) values[argv[index]] = true
    else if (OPTIONS.includes(argv[index]) && argv[index + 1] !== undefined) values[argv[index]] = argv[++index]
    else return null
  }
  return values['--backup'] ? values : null
}

async function main() {
  const args = readArguments(process.argv.slice(2))
  if (!args) throw new Error(`Usage: run-books-live-copy-test.cjs --backup <backup.json> ${OPTIONS.slice(1).map((name) => `[${name} <value>]`).join(' ')} ${FLAGS.map((name) => `[${name}]`).join(' ')}`)
  const port = Number(args['--port'] ?? 4100)
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 4000) throw new Error('--port must be a port number (never 4000)')
  const backupFile = path.resolve(args['--backup'])
  const folder = path.resolve(args['--files'] ?? path.join(REPO_ROOT, '..', 'books-import'))
  const demoFolder = path.resolve(args['--demo'] ?? path.join(folder, 'demo-live'))
  const file = (flag, name) => path.resolve(args[flag] ?? path.join(folder, name))
  const clientMap = file('--client-map', 'client-map.csv')
  const projectMap = file('--project-map', 'project-map.csv')
  const invoiceNumbers = file('--invoice-numbers', 'invoice-numbers.csv')
  const workbooks = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => /\.xlsx$/i.test(name) && !/export/i.test(name) && !name.startsWith('~$')) : []
  const workbook = args['--workbook'] ? path.resolve(args['--workbook']) : workbooks.length === 1 ? path.join(folder, workbooks[0]) : null
  const names = args['--map'] ? path.resolve(args['--map']) : fs.existsSync(path.join(folder, 'names.json')) ? path.join(folder, 'names.json') : null
  const outFile = args['--out'] ? path.resolve(args['--out']) : null
  for (const place of [backupFile, folder, demoFolder, clientMap, projectMap, ...(names ? [names] : []), ...(outFile ? [path.dirname(outFile)] : [])]) {
    if (!fs.existsSync(place)) throw new Error(`Not found: ${place}`)
  }
  for (const place of [backupFile, folder, demoFolder, clientMap, projectMap, invoiceNumbers, ...(workbook ? [workbook] : []), ...(names ? [names] : []), ...(outFile ? [outFile] : [])]) {
    if (inside(REPO_ROOT, place)) throw new Error(`${place} is inside the repository: real data must stay outside it`)
  }

  // the server's own request log would bury the result
  const print = console.log
  console.log = (...parts) => {
    if (!/^(GET|POST|PUT|PATCH|DELETE) \//.test(String(parts[0]))) print(...parts)
  }
  const h = await startBooksHarness('books-live-copy', { port, backupFile })
  const { db, record, log, changedTables } = h
  const fingerprint = () => h.fingerprint()
  const { run } = require(path.join(SERVER_DIR, 'dist', 'scripts', 'import-books.js'))

  const companies = (await db.query('select id, name, books_enabled, books_locked_through, site_accounts_archived_at from organizations order by id')).rows
  record('the copy holds one company, with Books switched off and nothing locked or archived', companies.length === 1 && companies[0].books_enabled === false && companies[0].books_locked_through === null && companies[0].site_accounts_archived_at === null)
  const company = companies[0]
  const booksTables = (await db.query("select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' and table_name like 'books\\_%' order by 1")).rows.map((row) => row.table_name)
  const asRestored = await fingerprint()
  // rows a migration of Books puts in by itself are not books: only what the import loads counts below
  const loadedTables = ['books_entries', 'books_entry_lines', 'books_import_batches', 'books_vouchers']
  record('Books is empty before the import', loadedTables.every((table) => asRestored[table] && asRestored[table].rows === 0), loadedTables.map((table) => `${table} ${asRestored[table]?.rows}`).join(', '))

  const base = ['--org', company.name, '--demo-live', demoFolder, '--project-map', projectMap, '--client-map', clientMap]
  if (fs.existsSync(invoiceNumbers)) base.push('--invoice-numbers', invoiceNumbers)
  if (workbook) base.push('--workbook', workbook)
  if (names) base.push('--map', names)
  if (args['--add-missing-employees']) base.push('--add-missing-employees')
  if (args['--rename-projects']) base.push('--rename-projects')
  // who cancels: the user named, else the first owner of the company in the copy. Never printed.
  const canceller = args['--cancelled-by'] ?? (await db.query("select u.email from app_users u join organization_members m on m.user_id = u.id where m.organization_id = $1 and m.role = 'owner' order by m.id limit 1", [company.id])).rows[0]?.email
  const by = canceller ? ['--cancelled-by', canceller] : []
  const lines = []
  const command = async (title, extra) => {
    log('')
    log(`==== ${title}: import-books ${[...base, ...extra].map((part, at, all) => (all[at - 1] === '--cancelled-by' ? '<login email>' : /\s/.test(part) ? `"${part}"` : part)).join(' ')} ====`)
    lines.length = 0
    const code = await run([...base, ...extra], (line) => {
      lines.push(String(line))
      print(line)
    })
    return { code, text: lines.join('\n') }
  }

  // ---- 2. the dry run ----
  // first without a user to cancel by: when the books replace a payment of the app, the import must stop and list it
  const paymentIds = (text) => [...text.matchAll(/^ {2}payment (\d+) /gm)].map((match) => match[1]).sort()
  const unnamed = await command('DRY RUN WITHOUT --cancelled-by', [])
  const toCancel = paymentIds(unnamed.text)
  if (toCancel.length > 0) {
    record('without --cancelled-by the dry run lists the payments to cancel, stops and changes nothing', unnamed.code !== 0 && /name the app's user who cancels them with --cancelled-by/.test(unnamed.text) && changedTables(asRestored, await fingerprint()).length === 0, `${toCancel.length} payment(s)`)
  }
  const dry = toCancel.length > 0 ? await command('DRY RUN', by) : unnamed
  record('the dry run says everything checks out', dry.code === 0 && /Everything checks out\. Nothing was changed/.test(dry.text))
  record('the dry run lists every payment of the app that --apply will cancel', paymentIds(dry.text).join() === toCancel.join() && (toCancel.length === 0 ? /No payment of the app is cancelled/.test(dry.text) : /that --apply will CANCEL/.test(dry.text)), `${toCancel.length} payment(s)`)
  const afterDry = await fingerprint()
  record('the dry run changed no row of any table', changedTables(asRestored, afterDry).length === 0, changedTables(asRestored, afterDry).join(', '))
  if (dry.code !== 0) {
    log('\nThe dry run did not pass: the import is not tried.')
    await h.finish('')
    return
  }

  // ---- 3. the backup before the import, with the server's own script ----
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'books-live-copy-'))
  const before = path.join(temporary, 'before-import.json')
  try {
    if (!args['--no-undo']) {
      const saved = await h.runScript('backup', [before])
      record('the backup script saves the copy as it is before the import', saved.ok && fs.existsSync(before))
    }

    const fundsBefore = (await db.query('select coalesce(max(id), 0) as id from money_locations')).rows[0].id
    // the app's invoices, payments and receipts as they are before the import
    const prints = async (table, skip) => (await db.query(`select id::text, md5(t::text) as print from ${table} t ${skip.length > 0 ? `where not (id::text = any($1))` : ''} order by id`, skip.length > 0 ? [skip] : [])).rows.map((row) => `${row.id}:${row.print}`).join()
    const receiptsOf = async (ids) => (await db.query('select id::text from receipts where payment_id::text = any($1) and cancelled_at is null order by id', [ids])).rows.map((row) => row.id)
    const receiptsToCancel = await receiptsOf(toCancel)
    const paymentsBefore = await prints('payments', toCancel)
    const receiptsBefore = await prints('receipts', receiptsToCancel)
    const invoicesBefore = (await db.query('select id::text, invoice_number from invoices order by id')).rows

    // ---- 4. the import ----
    const applied = await command('APPLY', [...by, '--apply'])
    record('--apply loads the books', applied.code === 0 && /\nLoaded\. /.test(applied.text))

    // ---- the invoices both have, and the app's payments the books replace ----
    const merged = [...dry.text.matchAll(/^ {2}(\S+) -> (\S+) {2}/gm)].map((match) => ({ app: match[1], books: match[2] }))
    const invoicesNow = (await db.query('select id::text, invoice_number, previous_number from invoices order by id')).rows
    const kept = invoicesBefore.filter((row) => invoicesNow.some((now) => now.id === row.id))
    const renamed = invoicesBefore.filter((row) => merged.some((pair) => pair.app === row.invoice_number))
    record(
      'an invoice both have is ONE invoice: the app\'s own row, under the number the books give it, its old number kept on it',
      kept.length === invoicesBefore.length && renamed.length === merged.length && renamed.every((row) => { const now = invoicesNow.find((other) => other.id === row.id); return now.previous_number === row.invoice_number && now.invoice_number !== row.invoice_number }) && invoicesNow.length === invoicesBefore.length + Number(/(\d+) invoice\(s\) to load/.exec(applied.text)?.[1] ?? NaN) - merged.length,
      `${merged.length} of the app's ${invoicesBefore.length} invoice(s); ${invoicesNow.length} invoices now`
    )
    const cancelledNow = (await db.query("select id::text from payments where cancel_reason = 'Replaced by the admin''s books' and cancelled_at is not null and cancelled_by is not null order by id::text")).rows.map((row) => row.id).sort()
    const receiptsCancelledNow = (await db.query("select id::text from receipts where cancel_reason = 'Replaced by the admin''s books' and cancelled_at is not null order by id")).rows.map((row) => row.id)
    record(
      '--apply cancelled exactly the payments the dry run listed, each with its receipt, with the admin\'s reason; none is deleted',
      cancelledNow.join() === toCancel.join() && receiptsCancelledNow.join() === receiptsToCancel.join() && paymentIds(applied.text).join() === toCancel.join(),
      `${cancelledNow.length} payment(s), ${receiptsCancelledNow.length} receipt(s)`
    )
    record('no other payment or receipt of the app changed', (await prints('payments', toCancel)) === paymentsBefore && (await prints('receipts', receiptsToCancel)) === receiptsBefore)
    const state = (await db.query('select books_enabled, books_locked_through::text as locked, site_accounts_archived_at from organizations where id = $1', [company.id])).rows[0]
    const lock = /Locked through (\d{4}-\d{2}-\d{2})/.exec(applied.text)?.[1]
    record('the history is locked through the day the import said, and Site Accounts is archived', Boolean(lock) && state.locked === lock && state.site_accounts_archived_at !== null, `locked through ${state.locked}`)
    record('Books is still switched off: the import never switches it on', state.books_enabled === false)
    const afterApply = await fingerprint()
    const again = await command('APPLY A SECOND TIME', [...by, '--apply'])
    record('a second --apply is refused and changes nothing', again.code !== 0 && /was already loaded for this company/.test(again.text) && changedTables(afterApply, await fingerprint()).length === 0)

    // ---- 6. what the app had is still there ----
    const gone = Object.keys(asRestored).filter((table) => !booksTables.includes(table) && afterApply[table].rows < asRestored[table].rows)
    record('no row of the app is gone', gone.length === 0, gone.join(', '))
    const grown = Object.keys(asRestored).filter((table) => !booksTables.includes(table) && afterApply[table].rows > asRestored[table].rows)
    log(`  tables of the app that got rows: ${grown.map((table) => `${table} +${afterApply[table].rows - asRestored[table].rows}`).join(', ') || 'none'}`)
    const touched = Object.keys(asRestored).filter((table) => !booksTables.includes(table) && !grown.includes(table) && afterApply[table].print !== asRestored[table].print)
    log(`  tables of the app with a changed row (and no new one): ${touched.join(', ') || 'none'}`)
    const siteAccounts = ['account_books', 'account_book_entries', 'site_expenses', 'site_expense_files', 'site_money_entries', 'supplier_payments', 'supplier_agreements', 'money_movements', 'money_movement_revisions', 'site_divisions']
    record('no row of Site Accounts was changed by the import', siteAccounts.every((table) => !asRestored[table] || asRestored[table].print === afterApply[table].print), siteAccounts.filter((table) => asRestored[table] && asRestored[table].print !== afterApply[table].print).join(', '))
    // the app itself gives every new project its site fund (a row of money_locations), as when a project is added by hand
    const fundsNow = (await db.query('select md5(coalesce(string_agg(md5(t::text), \'\' order by md5(t::text)), \'\')) as print from money_locations t where id <= $1', [fundsBefore])).rows[0].print
    record('the money locations the app had are unchanged; each new project got its site fund from the app', fundsNow === asRestored.money_locations.print && afterApply.money_locations.rows - asRestored.money_locations.rows === afterApply.projects.rows - asRestored.projects.rows, `${afterApply.money_locations.rows - asRestored.money_locations.rows} new for ${afterApply.projects.rows - asRestored.projects.rows} new project(s)`)

    // ---- 5. the check: the source, then every figure of the demo ----
    const checkArgs = ['--check', ...(outFile ? ['--figures-out', outFile] : [])]
    const checked = await command('CHECK', checkArgs)
    record('--check: the books equal their source', checked.code === 0 && /The books equal their source\./.test(checked.text))
    const figures = /(\d+) of (\d+) figures match the demo/.exec(checked.text)
    record('--check compared the figures of every screen of the demo', Boolean(figures), figures ? `${figures[1]} of ${figures[2]} match` : 'no comparison was printed')
    record('--check changed no row of any table', changedTables(afterApply, await fingerprint()).length === 0, changedTables(afterApply, await fingerprint()).join(', '))

    // ---- 7. the same-day undo ----
    if (!args['--no-undo']) {
      const restored = await h.runScript('restore', [before, '--wipe', '--confirm=YES'])
      const afterUndo = await fingerprint()
      // rows the migrations put in by themselves, and the backup keeps no sessions or migration list
      const different = changedTables(afterDry, afterUndo).filter((table) => table !== 'schema_migrations')
      record('the undo (restore of the backup made before the import) gives back the copy as it was', restored.ok && different.length === 0, different.join(', '))
      record('after the undo Books is empty again, nothing is locked and Site Accounts is not archived', loadedTables.every((table) => afterUndo[table].rows === 0) && (await db.query('select 1 from organizations where books_locked_through is not null or site_accounts_archived_at is not null or books_enabled')).rows.length === 0)
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true })
  }
  record('the temporary backup is deleted', !fs.existsSync(temporary))
  await h.finish('the real import, rehearsed on a copy of the live database in memory: dry run, backup, apply, check and undo')
}

main().catch((error) => {
  console.error(error.stack ?? error.message ?? error)
  process.exit(1)
})
