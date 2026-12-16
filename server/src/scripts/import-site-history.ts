// Loads earlier history into Site Accounts from a prepared file: the sites, divisions and suppliers it
// names, then every bill and payment. Used once per company, to bring over what was kept in the
// previous accounting software.
//
// Usage (from server/, after `npm run build`):
//   node dist/scripts/import-site-history.js <file.json> <organization>            check only, changes nothing
//   node dist/scripts/import-site-history.js <file.json> <organization> --apply    load it
//   node dist/scripts/import-site-history.js <file.json> <organization> --undo     take that load back out
//
// Safe by construction:
// - Without --apply or --undo it only reads, and prints what it would do.
// - A load is all-or-nothing (one transaction) and is refused if the same batch was already loaded.
// - Every row it creates carries the file's batch label, so --undo removes exactly that load and
//   nothing entered through the page.
import fs from 'fs'
import type { PoolClient } from 'pg'
import { pool } from '../db'

type ImportFile = {
  batch: string
  // each site of the old system, and the name of the project it corresponds to in this system
  sites: { source_name: string; project_name: string }[]
  bills: { site: string; division: string; supplier: string | null; amount: number; date: string; note: string | null; reference: string | null; order: number }[]
  // site: the site whose money paid it (its source name), when the old system says so
  payments: { supplier: string; amount: number; date: string; note: string | null; order: number; site?: string | null }[]
  // money in and out of a site that is neither a bill nor a payment to a supplier:
  // what the client paid in, the company's share, and the like
  site_money?: { site: string; kind: 'client_in' | 'to_company' | 'from_company' | 'other_in' | 'other_out'; amount: number; date: string; note: string | null; order: number }[]
}

const MONEY_KINDS = ['client_in', 'to_company', 'from_company', 'other_in', 'other_out']

const key = (name: string) => name.trim().toLowerCase()
const cents = (value: number) => Math.round(value * 100)
const usd = (valueInCents: number) => (valueInCents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

// Keeps the original order inside one day: the statement sorts by date, then by this moment.
// Bills and payments share one sequence, so a bill and its payment stay in the order they were entered.
function momentOf(date: string, order: number) {
  return new Date(new Date(`${date}T00:00:00Z`).getTime() + order * 1000)
}

async function main() {
  const [filePath, organizationName, flag] = process.argv.slice(2)
  if (!filePath || !organizationName || (flag !== undefined && flag !== '--apply' && flag !== '--undo')) {
    console.log('Usage: import-site-history.js <file.json> <organization> [--apply | --undo]')
    process.exit(1)
  }
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8')) as ImportFile
  const siteMoney = data.site_money ?? []
  if (!data.batch || !Array.isArray(data.sites) || !Array.isArray(data.bills) || !Array.isArray(data.payments)) {
    console.log('This file is not a Site Accounts history file.')
    process.exit(1)
  }

  const org = await pool.query('SELECT id, name, site_accounts_enabled FROM organizations WHERE lower(trim(name)) = lower(trim($1))', [organizationName])
  if (org.rows.length !== 1) {
    console.log(`No single organization named "${organizationName}".`)
    process.exit(1)
  }
  const organizationId = org.rows[0].id
  console.log(`Organization: ${org.rows[0].name}    Batch: ${data.batch}`)

  const already = await pool.query(
    `SELECT (SELECT count(*) FROM site_expenses WHERE organization_id = $1 AND import_batch = $2)::int AS bills,
            (SELECT count(*) FROM supplier_payments WHERE organization_id = $1 AND import_batch = $2)::int AS payments,
            (SELECT count(*) FROM site_money_entries WHERE organization_id = $1 AND import_batch = $2)::int AS money`,
    [organizationId, data.batch]
  )
  const loaded = already.rows[0] as { bills: number; payments: number; money: number }

  if (flag === '--undo') {
    if (loaded.bills === 0 && loaded.payments === 0 && loaded.money === 0) {
      console.log('Nothing from this batch is loaded. Nothing to undo.')
      return
    }
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const payments = await client.query('DELETE FROM supplier_payments WHERE organization_id = $1 AND import_batch = $2', [organizationId, data.batch])
      const bills = await client.query('DELETE FROM site_expenses WHERE organization_id = $1 AND import_batch = $2', [organizationId, data.batch])
      const money = await client.query('DELETE FROM site_money_entries WHERE organization_id = $1 AND import_batch = $2', [organizationId, data.batch])
      await client.query('COMMIT')
      console.log(`Removed ${bills.rowCount} bills, ${payments.rowCount} payments and ${money.rowCount} site money entries of this batch.`)
      console.log('The sites, divisions and suppliers it created are kept (they hold no amounts).')
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    } finally {
      client.release()
    }
    return
  }

  // ---- check everything before touching anything ----
  const problems: string[] = []
  const projects = await pool.query('SELECT id, name FROM projects WHERE organization_id = $1 ORDER BY lower(name)', [organizationId])
  const projectByName = new Map<string, string>()
  const duplicatedNames = new Set<string>()
  for (const row of projects.rows) {
    if (projectByName.has(key(row.name))) duplicatedNames.add(key(row.name))
    projectByName.set(key(row.name), String(row.id))
  }
  const projectOfSite = new Map<string, string>()
  for (const site of data.sites) {
    const id = projectByName.get(key(site.project_name))
    if (!id) problems.push(`Site "${site.source_name}": no project named "${site.project_name}" in this organization.`)
    else if (duplicatedNames.has(key(site.project_name))) problems.push(`Site "${site.source_name}": more than one project is named "${site.project_name}".`)
    else projectOfSite.set(site.source_name, id)
  }
  for (const bill of data.bills) {
    if (!data.sites.some((site) => site.source_name === bill.site)) problems.push(`A bill names the site "${bill.site}", which is not in the file's list of sites.`)
    if (!(bill.amount > 0)) problems.push(`A bill on ${bill.date} has no positive amount.`)
    if (!bill.division.trim()) problems.push(`A bill on ${bill.date} has no division.`)
  }
  for (const payment of data.payments) {
    if (!(payment.amount > 0)) problems.push(`A payment on ${payment.date} has no positive amount.`)
    if (!payment.supplier.trim()) problems.push(`A payment on ${payment.date} has no supplier.`)
    if (payment.site && !data.sites.some((site) => site.source_name === payment.site)) problems.push(`A payment names the site "${payment.site}", which is not in the file's list of sites.`)
  }
  for (const entry of siteMoney) {
    if (!data.sites.some((site) => site.source_name === entry.site)) problems.push(`A site money entry names the site "${entry.site}", which is not in the file's list of sites.`)
    if (!(entry.amount > 0)) problems.push(`A site money entry on ${entry.date} has no positive amount.`)
    if (!MONEY_KINDS.includes(entry.kind)) problems.push(`A site money entry on ${entry.date} has an unknown kind "${entry.kind}".`)
  }
  if (loaded.bills > 0 || loaded.payments > 0 || loaded.money > 0) {
    problems.push(`This batch is already loaded (${loaded.bills} bills, ${loaded.payments} payments, ${loaded.money} site money entries). Use --undo first to load it again.`)
  }

  const billTotal = data.bills.reduce((sum, bill) => sum + cents(bill.amount), 0)
  const paymentTotal = data.payments.reduce((sum, payment) => sum + cents(payment.amount), 0)
  const moneyTotal = siteMoney.reduce((sum, entry) => sum + cents(entry.amount), 0)
  const supplierNames = new Map<string, string>()
  for (const name of [...data.bills.map((bill) => bill.supplier), ...data.payments.map((payment) => payment.supplier)]) {
    if (name && !supplierNames.has(key(name))) supplierNames.set(key(name), name.trim())
  }
  const divisionNames = new Map<string, string>()
  for (const bill of data.bills) if (!divisionNames.has(key(bill.division))) divisionNames.set(key(bill.division), bill.division.trim())

  console.log(`In the file: ${data.sites.length} sites, ${divisionNames.size} divisions, ${supplierNames.size} suppliers,`)
  console.log(`             ${data.bills.length} bills (${usd(billTotal)}), ${data.payments.length} payments (${usd(paymentTotal)}).`)
  if (siteMoney.length > 0) console.log(`             ${siteMoney.length} site money entries (${usd(moneyTotal)}).`)
  // per site, exactly what the page will show once loaded
  for (const site of data.sites) {
    const of = (kind: string) => siteMoney.filter((entry) => entry.site === site.source_name && entry.kind === kind).reduce((sum, entry) => sum + cents(entry.amount), 0)
    const costs = data.bills.filter((bill) => bill.site === site.source_name).reduce((sum, bill) => sum + cents(bill.amount), 0)
    const paidOut =
      data.payments.filter((payment) => payment.site === site.source_name).reduce((sum, payment) => sum + cents(payment.amount), 0) +
      data.bills.filter((bill) => bill.site === site.source_name && !bill.supplier).reduce((sum, bill) => sum + cents(bill.amount), 0) +
      of('other_out')
    const paidIn = of('client_in') + of('from_company') + of('other_in')
    console.log(`  site "${site.source_name}"  ->  project "${site.project_name}"${projectOfSite.has(site.source_name) ? '' : '   << NOT FOUND'}`)
    console.log(`        costs ${usd(costs)}${siteMoney.length > 0 ? `, client paid in ${usd(of('client_in'))}, paid out ${usd(paidOut)}, company share ${usd(of('to_company') - of('from_company'))}, left ${usd(paidIn - paidOut - of('to_company'))}` : ''}`)
  }

  if (problems.length > 0) {
    console.log('\nCannot load this file:')
    for (const problem of [...new Set(problems)].slice(0, 30)) console.log(`  - ${problem}`)
    if (problems.some((problem) => problem.includes('no project named'))) {
      console.log('\nThe projects of this organization are:')
      for (const row of projects.rows) console.log(`  ${row.name}`)
      console.log('\nIn the file, set "project_name" of each site to one of these names, exactly.')
    }
    process.exit(1)
  }

  if (flag !== '--apply') {
    console.log('\nCheck passed. Nothing was changed. Run again with --apply to load it.')
    return
  }

  // ---- load it, all or nothing ----
  const client: PoolClient = await pool.connect()
  try {
    await client.query('BEGIN')

    for (const projectId of projectOfSite.values()) {
      await client.query('UPDATE projects SET is_construction_site = true WHERE id = $1 AND organization_id = $2', [projectId, organizationId])
    }

    // divisions and suppliers: reuse the ones that exist (same name, whatever the capitals), create the rest
    const divisionId = new Map<string, string>()
    const existingDivisions = await client.query('SELECT id, name FROM site_divisions WHERE organization_id = $1', [organizationId])
    for (const row of existingDivisions.rows) divisionId.set(key(row.name), String(row.id))
    let newDivisions = 0
    for (const [nameKey, name] of divisionNames) {
      if (divisionId.has(nameKey)) continue
      const created = await client.query('INSERT INTO site_divisions (organization_id, name) VALUES ($1, $2) RETURNING id', [organizationId, name])
      divisionId.set(nameKey, String(created.rows[0].id))
      newDivisions++
    }
    const supplierId = new Map<string, string>()
    const existingSuppliers = await client.query('SELECT id, name FROM suppliers WHERE organization_id = $1', [organizationId])
    for (const row of existingSuppliers.rows) supplierId.set(key(row.name), String(row.id))
    let newSuppliers = 0
    for (const [nameKey, name] of supplierNames) {
      if (supplierId.has(nameKey)) continue
      const created = await client.query('INSERT INTO suppliers (organization_id, name) VALUES ($1, $2) RETURNING id', [organizationId, name])
      supplierId.set(nameKey, String(created.rows[0].id))
      newSuppliers++
    }

    for (const bill of data.bills) {
      const moment = momentOf(bill.date, bill.order)
      await client.query(
        `INSERT INTO site_expenses (organization_id, project_id, division_id, supplier_id, amount, expense_date, reference, note, import_batch, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
        [organizationId, projectOfSite.get(bill.site), divisionId.get(key(bill.division)), bill.supplier ? supplierId.get(key(bill.supplier)) : null,
          bill.amount, bill.date, bill.reference, bill.note, data.batch, moment]
      )
    }
    for (const payment of data.payments) {
      await client.query(
        `INSERT INTO supplier_payments (organization_id, supplier_id, amount, payment_date, note, import_batch, created_at, project_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [organizationId, supplierId.get(key(payment.supplier)), payment.amount, payment.date, payment.note, data.batch, momentOf(payment.date, payment.order),
          payment.site ? projectOfSite.get(payment.site) : null]
      )
    }
    for (const entry of siteMoney) {
      await client.query(
        `INSERT INTO site_money_entries (organization_id, project_id, kind, amount, entry_date, note, import_batch, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [organizationId, projectOfSite.get(entry.site), entry.kind, entry.amount, entry.date, entry.note, data.batch, momentOf(entry.date, entry.order)]
      )
    }

    // the load must add up to the file, to the cent, or none of it is kept
    const check = await client.query(
      `SELECT (SELECT coalesce(sum(amount), 0) FROM site_expenses WHERE organization_id = $1 AND import_batch = $2) AS bills,
              (SELECT coalesce(sum(amount), 0) FROM supplier_payments WHERE organization_id = $1 AND import_batch = $2) AS payments,
              (SELECT coalesce(sum(amount), 0) FROM site_money_entries WHERE organization_id = $1 AND import_batch = $2) AS money`,
      [organizationId, data.batch]
    )
    if (cents(Number(check.rows[0].bills)) !== billTotal || cents(Number(check.rows[0].payments)) !== paymentTotal || cents(Number(check.rows[0].money)) !== moneyTotal) {
      throw new Error('The loaded totals do not match the file. Nothing was kept.')
    }

    await client.query('COMMIT')
    console.log(`\nLoaded: ${data.bills.length} bills, ${data.payments.length} payments and ${siteMoney.length} site money entries.`)
    console.log(`Created ${newDivisions} new divisions and ${newSuppliers} new suppliers; ${projectOfSite.size} projects are now sites.`)
    if (!org.rows[0].site_accounts_enabled) console.log('Note: Site Accounts is switched off for this organization, so nobody can see it yet.')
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
