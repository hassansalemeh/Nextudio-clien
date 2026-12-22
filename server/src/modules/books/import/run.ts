import type { Prisma } from '../../../generated/prisma/client'
import { prisma } from '../../../db'
import { dateInput, dateOnly, fromCents } from '../books.shared'
import { postEntry } from '../posting'
import { type CheckRow, computeChecks, lineListChecks, supplierIdsByName } from './checks'
import { buildPlan, type Mapping, type Plan } from './plan'
import { type AccountSheet, type ExportData, parseAccountSheet, parseExport, type Sheets } from './workbook'

// Loads the admin's reconciled workbook into Books as locked history, once per company.
//
// - Without `apply` it changes nothing: it posts everything inside a transaction, runs every check, and rolls back.
// - With `apply` it is all or nothing: one transaction, kept only if every check passes. A check that fails, a
//   label with no rule or a line with no partner means nothing at all is written.
// - A second load with the same label is refused.
// - Only after a load that passed its checks are the books locked through the lock date and Site Accounts archived.
// It never creates a project, a client or an employee, and never reads or changes Site Accounts data.

export type ImportOptions = {
  organizationId: string
  // everything up to and including this day is the imported history, locked afterwards
  lockedThrough: string
  apply: boolean
  // the demo export still lists rows typed into the demo after the lock date: they were entered in Books by hand
  demoRowsEnteredByHand?: boolean
}

export type ImportResult = {
  applied: boolean
  // true when the books would be (or were) loaded with every check passing
  ok: boolean
  problems: string[]
  notes: string[]
  checks: CheckRow[]
  counts: { sheets: number; lines: number; entries: number; accounts: number; open_items: number; suppliers_added: number; fee_rates: number }
}

export type Prepared = { plan: Plan; sheets: AccountSheet[]; exported: ExportData | null; problems: string[] }

const key = (value: string) => value.trim().toLowerCase()
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))

// Everything that can be worked out, and refused, without a database
export function prepare(workbook: Sheets, exportBook: Sheets | null, mapping: Mapping, options: Pick<ImportOptions, 'lockedThrough' | 'demoRowsEnteredByHand'>): Prepared {
  const problems: string[] = []
  for (const field of ['label', 'opening_date', 'equity_account', 'accounts', 'sheets', 'rules', 'projects'] as const) {
    if (mapping[field] === undefined || mapping[field] === null) problems.push(`the mapping file has no "${field}"`)
  }
  if (problems.length > 0) return { plan: { entries: [], accounts: [], closing: [], equityCents: 0, problems, notes: [], lines: [] }, sheets: [], exported: null, problems }
  if (!isDate(mapping.opening_date)) problems.push('"opening_date" in the mapping must be a date like 2026-01-01')
  if (!isDate(options.lockedThrough)) problems.push('the lock date must be a date like 2026-01-31')

  const sheets = workbook.map((entry) => parseAccountSheet(entry.sheet, entry.data)).filter((sheet): sheet is AccountSheet => sheet !== null)
  for (const [name, target] of Object.entries(mapping.sheets)) {
    if (('account' in target || 'project_id' in target) && workbook.some((entry) => entry.sheet === name) && !sheets.some((sheet) => sheet.sheet === name)) {
      problems.push(`sheet "${name}" is mapped to an account but has no heading row with Date ... Balance`)
    }
  }
  const plan = buildPlan(sheets, mapping, workbook.map((entry) => entry.sheet))
  problems.push(...plan.problems)
  for (const entry of plan.entries) {
    if (entry.date > options.lockedThrough) problems.push(`${entry.source} is dated ${entry.date}, after the lock date ${options.lockedThrough}`)
    if (entry.date < mapping.opening_date) problems.push(`${entry.source} is dated ${entry.date}, before the opening date ${mapping.opening_date}`)
  }

  const exported = exportBook ? parseExport(exportBook) : null
  if (exported) {
    const typed = exported.demoRows.filter((sheet) => sheet.rows > 0)
    if (typed.length > 0 && !options.demoRowsEnteredByHand) {
      problems.push(`the demo export holds rows typed after the lock date (${typed.map((sheet) => `${sheet.sheet}: ${sheet.rows}`).join(', ')}). The import does not load them: enter them in Books by hand, then run again with --demo-rows-entered-by-hand`)
    }
    const missing = (kind: string, names: string[], mapped: Record<string, unknown> | undefined) => {
      for (const name of names) if (mapped?.[name] === undefined) problems.push(`${kind} "${name}" of the demo export is not under "export" in the mapping`)
    }
    missing('fee rate project', exported.feeRates.filter((rate) => rate.percent !== null).map((rate) => rate.project), mapping.export?.fee_rates)
    missing('supplier', exported.suppliers.map((supplier) => supplier.name), mapping.export?.suppliers)
    missing('employee', exported.employees.map((employee) => employee.name), mapping.export?.employees)
    for (const rate of exported.feeRates) if (rate.percent !== null && (rate.percent < 0 || rate.percent > 100)) problems.push(`the fee rate of "${rate.project}" is not between 0 and 100`)
    for (const invoice of exported.openInvoices) if (invoice.cents <= 0 || invoice.reference === '') problems.push(`open invoice "${invoice.label}" has no number or no amount still to collect`)
  }
  for (const check of lineListChecks(plan, workbook, mapping)) {
    if (!check.ok) problems.push(`${check.check}: the list has ${check.workbook}, the account sheets have ${check.books}`)
  }
  return { plan, sheets, exported, problems: [...new Set(problems)] }
}

class RolledBack extends Error {
  constructor(public result: ImportResult) {
    super('rolled back')
  }
}

export async function runImport(workbook: Sheets, exportBook: Sheets | null, mapping: Mapping, options: ImportOptions): Promise<ImportResult> {
  const { plan, sheets, exported, problems } = prepare(workbook, exportBook, mapping, options)
  const counts = { sheets: sheets.length, lines: plan.lines.length, entries: plan.entries.length, accounts: plan.accounts.length, open_items: 0, suppliers_added: 0, fee_rates: 0 }
  const result: ImportResult = { applied: false, ok: false, problems, notes: plan.notes, checks: lineListChecks(plan, workbook, mapping), counts }
  if (problems.length > 0) return result

  const org = BigInt(options.organizationId)
  const organization = await prisma.organizations.findUnique({ where: { id: org }, select: { id: true, books_locked_through: true } })
  if (!organization) return { ...result, problems: ['this company does not exist'] }
  if (await prisma.books_import_batches.findFirst({ where: { organization_id: org, label: mapping.label }, select: { id: true } })) {
    return { ...result, problems: [`an import named "${mapping.label}" was already loaded for this company`] }
  }

  try {
    await prisma.$transaction((tx) => load(tx, plan, exported, workbook, mapping, options, result), { timeout: 30 * 60 * 1000, maxWait: 60 * 1000 })
    return { ...result, applied: true, ok: true }
  } catch (error) {
    if (error instanceof RolledBack) return error.result
    throw error
  }
}

async function load(tx: Prisma.TransactionClient, plan: Plan, exported: ExportData | null, workbook: Sheets, mapping: Mapping, options: ImportOptions, result: ImportResult) {
  const organizationId = options.organizationId
  const org = BigInt(organizationId)
  const problems: string[] = []
  const stop = () => {
    throw new RolledBack({ ...result, problems })
  }
  // lets this one transaction write into the months that are, or are about to be, locked
  await tx.$executeRawUnsafe("SET LOCAL books.import_in_progress = 'on'")

  // ---- everything the mapping points at must be this company's ----
  const idsOf = (values: (string | null | undefined)[]) => [...new Set(values.filter((value): value is string => typeof value === 'string' && /^\d+$/.test(value)))]
  const known = async (what: string, ids: string[], find: (ids: bigint[]) => Promise<{ id: bigint }[]>) => {
    const found = new Set((await find(ids.map((id) => BigInt(id)))).map((row) => row.id.toString()))
    for (const id of ids) if (!found.has(id)) problems.push(`${what} ${id} does not exist in this company`)
  }
  const who = Object.values(mapping.who ?? {})
  const openTargets = Object.values(mapping.export?.open_invoices ?? {})
  await known('project', idsOf([...plan.accounts.map((account) => account.project_id), ...plan.entries.map((entry) => entry.project_id), ...Object.values(mapping.export?.fee_rates ?? {}), ...openTargets.map((target) => target.project_id)]), (ids) =>
    tx.projects.findMany({ where: { organization_id: org, id: { in: ids } }, select: { id: true } })
  )
  await known('supplier', idsOf([...who.map((target) => target.supplier_id), ...Object.values(mapping.export?.suppliers ?? {})]), (ids) => tx.suppliers.findMany({ where: { organization_id: org, id: { in: ids } }, select: { id: true } }))
  await known('employee', idsOf([...who.map((target) => target.employee_id), ...Object.values(mapping.export?.employees ?? {})]), (ids) => tx.employees.findMany({ where: { organization_id: org, id: { in: ids } }, select: { id: true } }))
  await known('client', idsOf([...who.map((target) => target.client_id), ...openTargets.map((target) => target.client_id)]), (ids) => tx.clients.findMany({ where: { organization_id: org, id: { in: ids } }, select: { id: true } }))
  for (const [name, target] of Object.entries(mapping.export?.employees ?? {})) if (target !== 'skip' && !/^\d+$/.test(target)) problems.push(`employee "${name}" must be mapped to an employee id or "skip" (employees are added by hand first)`)
  for (const [name, target] of Object.entries(mapping.export?.suppliers ?? {})) if (target !== 'skip' && target !== 'create' && !/^\d+$/.test(target)) problems.push(`supplier "${name}" must be mapped to a supplier id, "create" or "skip"`)
  if (problems.length > 0) stop()

  // ---- the accounts: used as they are when the code exists, added when it does not ----
  const accountIds = new Map<string, string>()
  const existing = await tx.books_accounts.findMany({ where: { organization_id: org }, select: { id: true, code: true, kind: true, project_id: true, is_active: true } })
  for (const account of plan.accounts) {
    const found = existing.find((row) => key(row.code) === key(account.code))
    const projectId = account.kind === 'project' || account.kind === 'money' ? (account.project_id ?? null) : null
    if (found) {
      if (found.kind !== account.kind) problems.push(`account ${account.code} is already in Books as "${found.kind}", but the mapping says "${account.kind}"`)
      else if ((found.project_id?.toString() ?? null) !== projectId) problems.push(`account ${account.code} is already in Books for another project`)
      else if (!found.is_active) problems.push(`account ${account.code} is switched off in Books`)
      accountIds.set(account.code, found.id.toString())
      continue
    }
    const taken = account.kind === 'project' ? existing.find((row) => row.kind === 'project' && row.project_id?.toString() === projectId) : account.kind === 'equity' ? existing.find((row) => row.kind === 'equity') : undefined
    if (taken) {
      problems.push(`Books already has account ${taken.code} for ${account.kind === 'equity' ? 'opening balances' : `project ${projectId}`}; use that code in the mapping instead of ${account.code}`)
      continue
    }
    const created = await tx.books_accounts.create({
      data: {
        organization_id: org,
        code: account.code.trim(),
        name: account.name,
        kind: account.kind,
        money_type: account.kind === 'money' ? (account.money_type ?? 'cash') : null,
        report_group: account.kind === 'income' || account.kind === 'expense' ? (account.report_group ?? (account.kind === 'income' ? 'other_income' : 'other_costs')) : null,
        project_id: projectId === null ? null : BigInt(projectId),
      },
      select: { id: true },
    })
    accountIds.set(account.code, created.id.toString())
  }
  if (problems.length > 0) stop()

  // ---- the categories the rules name ----
  const categories = await tx.books_categories.findMany({ where: { organization_id: org }, select: { id: true, name: true, direction: true } })
  const categoryIds = new Map(categories.map((category) => [`${category.direction}|${key(category.name)}`, category.id.toString()]))
  for (const category of mapping.categories ?? []) {
    const name = `${category.direction}|${key(category.name)}`
    if (categoryIds.has(name)) continue
    const accountId = category.to_project_account ? null : accountIds.get(category.account ?? '')
    if (accountId === undefined) {
      problems.push(`category "${category.name}" names account ${category.account ?? '(none)'}, which is not under "accounts"`)
      continue
    }
    const created = await tx.books_categories.create({
      data: {
        organization_id: org,
        name: category.name.trim(),
        direction: category.direction,
        account_id: accountId === null ? null : BigInt(accountId),
        to_project_account: category.to_project_account ?? false,
        needs_project: category.needs_project ?? category.to_project_account ?? false,
        records_payment: category.records_payment ?? false,
      },
      select: { id: true },
    })
    categoryIds.set(name, created.id.toString())
  }

  // ---- suppliers the export lists and the company does not have yet ----
  let suppliers = await supplierIdsByName(tx, organizationId)
  for (const supplier of exported?.suppliers ?? []) {
    if (mapping.export?.suppliers?.[supplier.name] !== 'create' || suppliers.has(key(supplier.name))) continue
    await tx.suppliers.create({ data: { organization_id: org, name: supplier.name, trade: supplier.trade } })
    result.counts.suppliers_added++
  }
  suppliers = await supplierIdsByName(tx, organizationId)

  const batch = await tx.books_import_batches.create({ data: { organization_id: org, label: mapping.label, checked_totals: [] }, select: { id: true } })

  // ---- the entries ----
  for (const entry of plan.entries) {
    const direction = entry.kind === 'money_in' ? 'in' : entry.kind === 'money_out' ? 'out' : null
    const categoryId = entry.category && direction ? categoryIds.get(`${direction}|${key(entry.category)}`) : null
    if (entry.category && direction && categoryId === undefined) {
      problems.push(`${entry.source}: there is no "${entry.category}" category for money ${direction}; add it under "categories"`)
      continue
    }
    let supplierId = entry.who?.supplier_id ?? null
    if (entry.who?.supplier_name !== undefined) {
      supplierId = suppliers.get(key(entry.who.supplier_name)) ?? null
      if (supplierId === null) {
        problems.push(`${entry.source}: there is no supplier named "${entry.who.supplier_name}"`)
        continue
      }
    }
    await postEntry(
      tx,
      organizationId,
      {
        entry_date: entry.date,
        kind: entry.kind,
        amount: entry.cents / 100,
        description: entry.description || 'Imported line',
        category_id: categoryId ?? null,
        project_id: entry.project_id,
        client_id: entry.who?.client_id ?? null,
        supplier_id: supplierId,
        employee_id: entry.who?.employee_id ?? null,
        counterparty_name: entry.counterparty_name,
        external_ref: entry.reference,
        import_batch_id: batch.id.toString(),
        import_source: entry.source,
        created_by: null,
      },
      entry.lines.map((line) => ({ account_id: accountIds.get(line.account)!, debit: line.debit, credit: line.credit, project_id: line.project_id ?? null })),
      { loadingLockedHistory: true }
    )
  }
  if (problems.length > 0) stop()

  // ---- fee rates and open invoices from the demo export ----
  for (const rate of exported?.feeRates ?? []) {
    const projectId = mapping.export?.fee_rates?.[rate.project]
    if (rate.percent === null || !projectId || projectId === 'skip') continue
    await tx.projects.updateMany({ where: { organization_id: org, id: BigInt(projectId) }, data: { nextudio_share_percent: rate.percent } })
    result.counts.fee_rates++
  }
  for (const invoice of exported?.openInvoices ?? []) {
    const target = mapping.export?.open_invoices?.[invoice.reference] ?? mapping.export?.open_invoices?.[invoice.label] ?? {}
    await tx.books_open_items.create({
      data: {
        organization_id: org,
        client_id: target.client_id ? BigInt(target.client_id) : null,
        project_id: target.project_id ? BigInt(target.project_id) : null,
        description: invoice.label || invoice.reference,
        external_ref: invoice.reference,
        amount_open: fromCents(invoice.cents),
        as_of: dateInput(options.lockedThrough),
        import_batch_id: batch.id,
      },
    })
    result.counts.open_items++
  }

  // ---- the books must now say what the workbook says, or nothing is kept ----
  result.checks = [...result.checks, ...(await computeChecks(tx, organizationId, plan, workbook, exported, mapping, options.lockedThrough))]
  const failed = result.checks.filter((check) => !check.ok)
  if (failed.length > 0) {
    for (const check of failed) problems.push(`check failed: ${check.check}: the workbook says ${check.workbook}, the books say ${check.books}`)
    stop()
  }
  if (!options.apply) throw new RolledBack({ ...result, ok: true })

  await tx.books_import_batches.update({ where: { id: batch.id }, data: { checked_totals: result.checks, checked_at: new Date() } })
  const current = await tx.organizations.findUniqueOrThrow({ where: { id: org }, select: { books_locked_through: true, site_accounts_archived_at: true } })
  const lockedThrough = current.books_locked_through && dateOnly(current.books_locked_through) > options.lockedThrough ? current.books_locked_through : dateInput(options.lockedThrough)
  await tx.organizations.update({ where: { id: org }, data: { books_locked_through: lockedThrough, site_accounts_archived_at: current.site_accounts_archived_at ?? new Date() } })
}

// Reads only: are the books still what the workbook says? Run any time after the import.
export async function runCheck(workbook: Sheets, exportBook: Sheets | null, mapping: Mapping, options: Pick<ImportOptions, 'organizationId' | 'lockedThrough'>): Promise<ImportResult> {
  const { plan, sheets, exported, problems } = prepare(workbook, exportBook, mapping, { lockedThrough: options.lockedThrough, demoRowsEnteredByHand: true })
  const counts = { sheets: sheets.length, lines: plan.lines.length, entries: plan.entries.length, accounts: plan.accounts.length, open_items: 0, suppliers_added: 0, fee_rates: 0 }
  const result: ImportResult = { applied: false, ok: false, problems, notes: plan.notes, checks: [], counts }
  if (problems.length > 0) return result
  const org = BigInt(options.organizationId)
  const batch = await prisma.books_import_batches.findFirst({ where: { organization_id: org, label: mapping.label }, select: { id: true } })
  if (!batch) return { ...result, problems: [`no import named "${mapping.label}" has been loaded for this company`] }
  const loaded = await prisma.books_entries.count({ where: { organization_id: org, import_batch_id: batch.id } })
  const reversed = await prisma.books_entries.count({ where: { organization_id: org, import_batch_id: batch.id, reversed_at: { not: null } } })
  const checks: CheckRow[] = [
    { check: 'entries loaded by the import', workbook: String(plan.entries.length), books: String(loaded), ok: loaded === plan.entries.length },
    { check: 'imported entries reversed since', workbook: '0', books: String(reversed), ok: reversed === 0 },
    ...lineListChecks(plan, workbook, mapping),
    ...(await computeChecks(prisma, options.organizationId, plan, workbook, exported, mapping, options.lockedThrough)),
  ]
  return { ...result, checks, ok: checks.every((check) => check.ok) }
}
