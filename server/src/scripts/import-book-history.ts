// Loads earlier history into the Money page of Site Accounts from a prepared file: the accounts
// (the company's own money, and money held for clients) with every line of each.
//
// Usage (from server/, after `npm run build`):
//   node dist/scripts/import-book-history.js <file.json> <organization>            check only, changes nothing
//   node dist/scripts/import-book-history.js <file.json> <organization> --apply    load it
//   node dist/scripts/import-book-history.js <file.json> <organization> --undo     take that load back out
//
// Safe by construction:
// - Without --apply or --undo it only reads, and prints what it would do.
// - A load is all-or-nothing (one transaction) and is refused if the same batch was already loaded.
// - Every entry it creates carries the file's batch label, so --undo removes exactly that load and
//   nothing entered through the page.
import fs from 'fs'
import { pool } from '../db'

type ImportFile = {
  batch: string
  books: {
    name: string
    kind: 'company' | 'client'
    client_name: string | null
    // in the order of the original sheet; date is null where the sheet had none
    entries: { date: string | null; direction: 'in' | 'out'; amount: number; description: string; category: string | null }[]
  }[]
}

const key = (name: string) => name.trim().toLowerCase()
const cents = (value: number) => Math.round(value * 100)
const usd = (valueInCents: number) => (valueInCents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

function totalsOf(entries: ImportFile['books'][number]['entries']) {
  let moneyIn = 0
  let moneyOut = 0
  for (const entry of entries) {
    if (entry.direction === 'in') moneyIn += cents(entry.amount)
    else moneyOut += cents(entry.amount)
  }
  return { moneyIn, moneyOut }
}

async function main() {
  const [filePath, organizationName, flag] = process.argv.slice(2)
  if (!filePath || !organizationName || (flag !== undefined && flag !== '--apply' && flag !== '--undo')) {
    console.log('Usage: import-book-history.js <file.json> <organization> [--apply | --undo]')
    process.exit(1)
  }
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8')) as ImportFile
  if (!data.batch || !Array.isArray(data.books)) {
    console.log('This file is not a Money history file.')
    process.exit(1)
  }

  const org = await pool.query('SELECT id, name FROM organizations WHERE lower(trim(name)) = lower(trim($1))', [organizationName])
  if (org.rows.length !== 1) {
    console.log(`No single organization named "${organizationName}".`)
    process.exit(1)
  }
  const organizationId = org.rows[0].id
  console.log(`Organization: ${org.rows[0].name}    Batch: ${data.batch}`)

  const already = await pool.query('SELECT count(*)::int AS entries FROM account_book_entries WHERE organization_id = $1 AND import_batch = $2', [organizationId, data.batch])
  const loaded = already.rows[0].entries as number

  if (flag === '--undo') {
    if (loaded === 0) {
      console.log('Nothing from this batch is loaded. Nothing to undo.')
      return
    }
    const removed = await pool.query('DELETE FROM account_book_entries WHERE organization_id = $1 AND import_batch = $2', [organizationId, data.batch])
    console.log(`Removed ${removed.rowCount} entries of this batch.`)
    console.log('The accounts themselves are kept (they hold no amounts).')
    return
  }

  // ---- check everything before touching anything ----
  const problems: string[] = []
  const seen = new Set<string>()
  for (const book of data.books) {
    if (!book.name?.trim()) problems.push('An account has no name.')
    if (book.kind !== 'company' && book.kind !== 'client') problems.push(`Account "${book.name}": kind must be company or client.`)
    if (seen.has(key(book.name))) problems.push(`The account "${book.name}" is in the file twice.`)
    seen.add(key(book.name))
    book.entries.forEach((entry, index) => {
      const where = `Account "${book.name}", line ${index + 1}`
      if (entry.direction !== 'in' && entry.direction !== 'out') problems.push(`${where}: no direction.`)
      if (typeof entry.amount !== 'number' || !Number.isFinite(entry.amount) || cents(entry.amount) === 0) problems.push(`${where}: no amount.`)
      if (!entry.description?.trim()) problems.push(`${where}: no description.`)
      if (entry.date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) problems.push(`${where}: the date "${entry.date}" is not YYYY-MM-DD.`)
    })
  }
  if (loaded > 0) problems.push(`This batch is already loaded (${loaded} entries). Use --undo first to load it again.`)

  const existing = await pool.query('SELECT id, name, kind FROM account_books WHERE organization_id = $1', [organizationId])
  const existingByName = new Map<string, { id: string; kind: string }>()
  for (const row of existing.rows) existingByName.set(key(row.name), { id: String(row.id), kind: row.kind })
  for (const book of data.books) {
    const found = existingByName.get(key(book.name))
    if (found && found.kind !== book.kind) problems.push(`The account "${book.name}" already exists as ${found.kind} money, but the file says ${book.kind}.`)
  }

  console.log('In the file:')
  for (const book of data.books) {
    const { moneyIn, moneyOut } = totalsOf(book.entries)
    const undated = book.entries.filter((entry) => entry.date === null).length
    console.log(`  ${book.name} (${book.kind === 'company' ? 'company money' : 'client money'}): ${book.entries.length} entries, in ${usd(moneyIn)}, out ${usd(moneyOut)}, balance ${usd(moneyIn - moneyOut)}${undated ? `, ${undated} without a date` : ''}`)
  }

  if (problems.length > 0) {
    console.log('\nNot loaded. To fix first:')
    for (const problem of [...new Set(problems)].slice(0, 40)) console.log(`  - ${problem}`)
    process.exit(1)
  }
  if (flag !== '--apply') {
    console.log('\nCheck passed. Nothing was changed. Run again with --apply to load it.')
    return
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    let created = 0
    for (const book of data.books) {
      let bookId = existingByName.get(key(book.name))?.id
      if (!bookId) {
        const inserted = await client.query('INSERT INTO account_books (organization_id, name, kind, client_name) VALUES ($1, $2, $3, $4) RETURNING id', [
          organizationId,
          book.name.trim(),
          book.kind,
          book.kind === 'client' ? book.client_name : null,
        ])
        bookId = String(inserted.rows[0].id)
        created += 1
      }
      for (let index = 0; index < book.entries.length; index += 1) {
        const entry = book.entries[index]
        await client.query(
          `INSERT INTO account_book_entries (organization_id, book_id, direction, amount, entry_date, description, category, position, import_batch)
           VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9)`,
          [organizationId, bookId, entry.direction, entry.amount, entry.date, entry.description.trim(), entry.category?.trim() || null, index + 1, data.batch]
        )
      }
      // what is now stored for this batch must equal the file, to the cent
      const stored = await client.query(
        `SELECT coalesce(sum(amount) FILTER (WHERE direction = 'in'), 0) AS money_in, coalesce(sum(amount) FILTER (WHERE direction = 'out'), 0) AS money_out
         FROM account_book_entries WHERE book_id = $1 AND import_batch = $2`,
        [bookId, data.batch]
      )
      const { moneyIn, moneyOut } = totalsOf(book.entries)
      if (cents(Number(stored.rows[0].money_in)) !== moneyIn || cents(Number(stored.rows[0].money_out)) !== moneyOut) {
        throw new Error(`The loaded totals of "${book.name}" do not match the file. Nothing was kept.`)
      }
    }
    await client.query('COMMIT')
    console.log(`\nLoaded. ${created} new accounts created; every total matches the file.`)
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
  .finally(() => pool.end())
