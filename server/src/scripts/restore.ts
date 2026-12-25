// Restores a backup file made by `npm run backup`.
//   npm run restore -- backups/file.json --dry-run     check the file and the database, change nothing
//   npm run restore -- backups/file.json               load into an EMPTY, already-migrated database
//   npm run restore -- backups/file.json --wipe --confirm=YES   DELETE everything first, then load (destructive!)
// Restoring to a brand new database: run `npm run migrate` first (creates the empty tables), then this.
import fs from 'fs'
import path from 'path'
import { pool } from '../db'
import { connectToTarget } from './migrate'

async function main() {
  const args = process.argv.slice(2)
  const fileArg = args.find((a) => !a.startsWith('--'))
  if (!fileArg) throw new Error('Usage: npm run restore -- <backup-file.json> [--dry-run] [--wipe --confirm=YES]')
  const dryRun = args.includes('--dry-run')
  const wipe = args.includes('--wipe')
  if (wipe && !args.includes('--confirm=YES')) throw new Error('--wipe deletes all current data. Add --confirm=YES if you really mean it.')

  const backup = JSON.parse(fs.readFileSync(path.resolve(fileArg), 'utf8')) as {
    meta: { format: string; created_at: string; counts: Record<string, number> }
    tables: Record<string, Record<string, unknown>[]>
  }
  if (backup.meta?.format !== 'nextudio-backup-v1') throw new Error('This is not a Nextudio backup file')
  console.log(`Backup from ${backup.meta.created_at}`)

  const schema = process.env.TARGET_SCHEMA ?? 'public'
  const client = await connectToTarget()
  try {
    const names = Object.keys(backup.tables)

    // every table in the backup must exist in the database (run the migrations first)
    const existing = new Set(
      (await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = $1`, [schema])).rows.map((r) => r.table_name)
    )
    const missing = names.filter((n) => !existing.has(n))
    if (missing.length) throw new Error(`These tables do not exist in the database: ${missing.join(', ')}. Run "npm run migrate" first.`)

    // Load order: a table after the tables it references. Some data links in a circle (an estimate belongs to a project,
    // and that project points back at its estimate and invoice; a login belongs to an employee, the employee to a
    // company member, and the member to a login). A circle is opened at a link that may be empty: that column is
    // loaded empty first and filled in a second step once every table exists. A link that must always be filled, or
    // that a rule of its table reads (an employee's login must name its employee), is never left empty, so its table
    // always comes after the table it points at.
    const strip = (name: unknown) => String(name).replace(/^"?[a-z_0-9]+"?\./, '').replace(/"/g, '')
    const deps = (
      await client.query(
        `SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent,
                (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
                 JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS cols,
                (SELECT bool_or(a.attnotnull OR EXISTS (SELECT 1 FROM pg_constraint rule WHERE rule.conrelid = c.conrelid AND rule.contype = 'c' AND a.attnum = ANY (rule.conkey)))
                 FROM unnest(c.conkey) k(attnum) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS required
         FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
         WHERE c.contype = 'f' AND n.nspname = $1`,
        [schema]
      )
    )
      .rows.map((r) => ({ child: strip(r.child), parent: strip(r.parent), cols: r.cols as string[], required: r.required === true }))
      .filter((d) => d.child !== d.parent && names.includes(d.child) && names.includes(d.parent))

    const ordered: string[] = []
    const placed = new Set<string>()
    const deferred: { table: string; cols: string[] }[] = [] // links that close a circle
    const waitingFor = (name: string, requiredOnly: boolean) => deps.filter((d) => d.child === name && !placed.has(d.parent) && (!requiredOnly || d.required))
    while (ordered.length < names.length) {
      const left = names.filter((n) => !placed.has(n))
      // a table whose links are all loaded; else, in a circle, the one that can wait for the fewest links
      let next = left.find((n) => waitingFor(n, false).length === 0)
      if (!next) {
        next = left.filter((n) => waitingFor(n, true).length === 0).sort((a, b) => waitingFor(a, false).length - waitingFor(b, false).length)[0]
        if (!next) throw new Error(`These tables need each other and none can be loaded first: ${left.join(', ')}`)
        for (const d of waitingFor(next, false)) deferred.push({ table: next, cols: d.cols })
      }
      placed.add(next)
      ordered.push(next)
    }

    // the target must be empty unless --wipe
    const nonEmpty: string[] = []
    for (const name of names) {
      const n = (await client.query(`SELECT count(*)::int AS n FROM "${name}"`)).rows[0].n
      if (n > 0) nonEmpty.push(`${name} (${n} rows)`)
    }
    if (nonEmpty.length && !wipe) {
      throw new Error(`The database is not empty: ${nonEmpty.join(', ')}. Restore into an empty database, or use --wipe --confirm=YES.`)
    }

    console.log(`${ordered.length} tables, ${ordered.reduce((sum, n) => sum + backup.tables[n].length, 0)} rows to restore.`)
    if (dryRun) {
      for (const name of ordered) console.log(`  ${name.padEnd(24)} ${backup.tables[name].length} rows`)
      console.log('Dry run finished: the file is valid and the database can receive it. Nothing was changed.')
      return
    }

    await client.query('BEGIN')
    // The rows are loaded exactly as the backup has them. The database's own triggers stay off for the load: some
    // add rows by themselves (a new company gets its standard site divisions, a new project its site fund), which
    // would collide with the same rows of the backup, and some guard the books (a locked month, a signed voucher,
    // the lock log, which refuses to be emptied). They are switched on again before anything is kept.
    const guarded = (
      await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE' ORDER BY table_name`, [schema])
    ).rows.map((r) => r.table_name as string)
    for (const name of guarded) await client.query(`ALTER TABLE "${name}" DISABLE TRIGGER USER`)
    if (wipe) await client.query(`TRUNCATE ${ordered.map((n) => `"${n}"`).join(', ')} RESTART IDENTITY CASCADE`)

    for (const name of ordered) {
      const rows = backup.tables[name]
      if (rows.length === 0) continue
      // only ordinary columns: generated columns (like line amounts) are recalculated by the database
      const cols = (
        await client.query(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = $1 AND table_name = $2 AND is_generated = 'NEVER' ORDER BY ordinal_position`,
          [schema, name]
        )
      ).rows.map((r) => `"${r.column_name}"`)
      // columns that close a circle start empty and are filled in below
      const later = new Set(deferred.filter((d) => d.table === name).flatMap((d) => d.cols.map((c) => `"${c}"`)))
      await client.query(
        `INSERT INTO "${name}" (${cols.join(', ')}) OVERRIDING SYSTEM VALUE
         SELECT ${cols.map((c) => (later.has(c) ? 'NULL' : c)).join(', ')} FROM json_populate_recordset(null::"${name}", $1::json)`,
        [JSON.stringify(rows)]
      )
    }
    for (const link of deferred) {
      const rows = backup.tables[link.table]
      if (rows.length === 0) continue
      const set = link.cols.map((c) => `"${c}" = x."${c}"`).join(', ')
      await client.query(
        `UPDATE "${link.table}" t SET ${set} FROM json_populate_recordset(null::"${link.table}", $1::json) x WHERE t.id = x.id`,
        [JSON.stringify(rows)]
      )
    }

    // numbering continues after the highest restored id / invoice number
    const withId = new Set(
      (await client.query(`SELECT table_name FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'id'`, [schema])).rows.map((r) => r.table_name as string)
    )
    for (const name of ordered) {
      // a table without an id column (a table of links, a table of details kept beside another) has no numbering
      if (!withId.has(name)) continue
      const seq = (await client.query(`SELECT pg_get_serial_sequence($1, 'id') AS s`, [`"${schema}"."${name}"`])).rows[0].s
      if (seq) await client.query(`SELECT setval($1, coalesce((SELECT max(id) FROM "${name}"), 1), (SELECT count(*) > 0 FROM "${name}"))`, [seq])
    }
    if (ordered.includes('invoices')) {
      const seq = await client.query(`SELECT to_regclass($1) AS s`, [`"${schema}".invoice_number_seq`])
      if (seq.rows[0].s) {
        await client.query(
          `SELECT setval($1, greatest(coalesce((SELECT max(substring(invoice_number from 9)::int) FROM invoices WHERE invoice_number ~ '^NEX-INV-[0-9]+$'), 0), 1),
                         coalesce((SELECT max(substring(invoice_number from 9)::int) FROM invoices WHERE invoice_number ~ '^NEX-INV-[0-9]+$'), 0) > 0)`,
          [`"${schema}".invoice_number_seq`]
        )
      }
    }

    // prove every table came back complete before committing
    for (const name of ordered) {
      const n = (await client.query(`SELECT count(*)::int AS n FROM "${name}"`)).rows[0].n
      if (n !== backup.tables[name].length) throw new Error(`Table ${name}: restored ${n} rows but the backup has ${backup.tables[name].length}`)
    }
    for (const name of guarded) await client.query(`ALTER TABLE "${name}" ENABLE TRIGGER USER`)
    await client.query('COMMIT')
    console.log('Restore complete. Every table matches the backup.')
    for (const name of ordered) console.log(`  ${name.padEnd(24)} ${backup.tables[name].length} rows`)
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw err
  } finally {
    client.release()
  }
}

main()
  .catch((err) => {
    console.error('Restore failed (nothing was changed):', err.message)
    process.exitCode = 1
  })
  .finally(() => pool.end())
