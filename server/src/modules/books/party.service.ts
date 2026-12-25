import fs from 'fs'
import path from 'path'
import type { z } from 'zod'
import { prisma } from '../../db'
import { HttpError, postgresErrorCode } from '../../shared'
import { escapeHtml } from '../documents/documents.layout'
import { renderHtmlPdf } from '../documents/documents.pdf'
import { cents, dateInput, dateOnly, type Db, fromCents, LIVE_ENTRY, moneyText, roundCents } from './books.shared'
import type { CompanyDetails } from './fees.repository'
import { loadCompanyDetails } from './fees.service'
import type { employeeCardBody, partyStatementQuery, supplierCardBody, supplierCardEditBody } from './party.schemas'
import * as reportsRepository from './reports.repository'
import { listSuppliers } from './reports.service'

// The Suppliers, Employees and Customers screens of Books, as the admin's books show them: the cards with
// everything they keep about someone, what can be added, changed and deleted there, and the statement of account
// of one supplier or employee (on the screen, and the same paper as a PDF).
//
// None of this posts or changes a line of the books, so the lock of a period has nothing to refuse here: someone
// who has a line in the books can never be deleted, and the lines themselves are changed only through the money
// screens, which follow the lock.

// two names are the same person when they only differ by capitals or by spaces around them
const sameName = (value: string) => value.trim().toLowerCase()
const yearRange = (year: number) => ({ from: `${year}-01-01`, to: `${year}-12-31` })

// The next free number after the highest numeric code of a list; `first` when the list has none yet
function nextCode(codes: (string | null)[], first: string | null): string | null {
  const numbers = codes.filter((code): code is string => code !== null && /^\d+$/.test(code))
  if (numbers.length === 0) return first
  const longest = Math.max(...numbers.map((code) => code.length))
  return String(Math.max(...numbers.map(Number)) + 1).padStart(longest, '0')
}

// A row of another part of the app still points at what is being deleted
const usedElsewhere = (err: unknown) => postgresErrorCode(err) === '23503' || (err as { code?: string } | undefined)?.code === 'P2003'

// ---- suppliers ----

async function supplierLineCounts(organizationId: bigint, db: Db = prisma) {
  const rows = await db.books_entries.groupBy({ by: ['supplier_id'], where: { organization_id: organizationId, supplier_id: { not: null } }, _count: { _all: true } })
  return new Map(rows.map((row) => [row.supplier_id!.toString(), row._count._all]))
}

// Every supplier with what Books keeps about it and what it was paid in the year.
// locked: it came with the imported books and nobody changed it since. can_rename and can_delete: only someone
// added here who has no line in the books.
export async function listSupplierCards(organizationId: string, year: number) {
  const org = BigInt(organizationId)
  const range = yearRange(year)
  const base = await listSuppliers(organizationId, range)
  const details = new Map((await prisma.books_supplier_details.findMany({ where: { organization_id: org }, select: { supplier_id: true, monthly_service: true, origin: true, edited_at: true } })).map((row) => [row.supplier_id.toString(), row]))
  const lines = await supplierLineCounts(org)
  const paidFor = await reportsRepository.selectSupplierProjects(organizationId, range)
  return {
    year,
    total_paid: base.total_paid,
    suppliers: base.suppliers.map((supplier) => {
      const extra = details.get(supplier.id)
      const free = extra?.origin !== 'import' && (lines.get(supplier.id) ?? 0) === 0
      return {
        ...supplier,
        monthly_service: extra?.monthly_service ?? null,
        project_names: (paidFor.get(supplier.id) ?? []).slice().sort((x, y) => x.localeCompare(y)),
        locked: extra?.origin === 'import' && !extra.edited_at,
        can_rename: free,
        can_delete: free,
      }
    }),
  }
}

async function nextSupplierCode(organizationId: bigint, db: Db) {
  const rows = await db.books_supplier_details.findMany({ where: { organization_id: organizationId }, select: { code: true } })
  return nextCode(rows.map((row) => row.code), null)
}

// "Add a supplier": a new supplier takes the next free supplier account number
export async function createSupplierCard(organizationId: string, input: z.infer<typeof supplierCardBody>) {
  const org = BigInt(organizationId)
  return prisma.$transaction(async (tx) => {
    const listed = await tx.suppliers.findMany({ where: { organization_id: org }, select: { name: true } })
    if (listed.some((supplier) => sameName(supplier.name) === sameName(input.name))) throw new HttpError(409, 'That supplier is already in the list.')
    const supplier = await tx.suppliers.create({ data: { organization_id: org, name: input.name, trade: input.trade, phone: input.phone, notes: input.notes }, select: { id: true } })
    const code = await nextSupplierCode(org, tx)
    await tx.books_supplier_details.create({ data: { supplier_id: supplier.id, organization_id: org, code, email: input.email, origin: 'books' } })
    return { id: supplier.id.toString(), name: input.name, code }
  })
}

// "Edit" of a supplier: the service, the phone, the email and the notes. The name changes only while nothing in
// the books is linked to it. What makes a supplier a monthly service provider is not touched here.
export async function saveSupplierCard(organizationId: string, supplierId: string, input: z.infer<typeof supplierCardEditBody>) {
  const org = BigInt(organizationId)
  const id = BigInt(supplierId)
  return prisma.$transaction(async (tx) => {
    const supplier = await tx.suppliers.findFirst({ where: { organization_id: org, id }, select: { id: true, name: true } })
    if (!supplier) throw new HttpError(404, 'Supplier not found.')
    const kept = await tx.books_supplier_details.findUnique({ where: { supplier_id: id } })
    const canRename = kept?.origin !== 'import' && ((await supplierLineCounts(org, tx)).get(supplierId) ?? 0) === 0
    let name = supplier.name
    if (canRename && input.name !== undefined) {
      if (!input.name) throw new HttpError(400, 'Enter a name.')
      if (sameName(input.name) !== sameName(supplier.name)) {
        const others = await tx.suppliers.findMany({ where: { organization_id: org, id: { not: id } }, select: { name: true } })
        if (others.some((other) => sameName(other.name) === sameName(input.name!))) throw new HttpError(409, 'Another supplier already has that name.')
      }
      name = input.name
    }
    await tx.suppliers.update({ where: { id }, data: { name, trade: input.trade, phone: input.phone, notes: input.notes } })
    const code = kept?.code ?? (await nextSupplierCode(org, tx))
    const edited = new Date()
    await tx.books_supplier_details.upsert({ where: { supplier_id: id }, create: { supplier_id: id, organization_id: org, code, email: input.email, edited_at: edited }, update: { code, email: input.email, edited_at: edited } })
    return { id: supplierId, name, code }
  })
}

// "Delete": only a supplier that was added here and has no line in the books
export async function deleteSupplierCard(organizationId: string, supplierId: string) {
  const org = BigInt(organizationId)
  const id = BigInt(supplierId)
  try {
    await prisma.$transaction(async (tx) => {
      const supplier = await tx.suppliers.findFirst({ where: { organization_id: org, id }, select: { id: true } })
      if (!supplier) throw new HttpError(404, 'Supplier not found.')
      const kept = await tx.books_supplier_details.findUnique({ where: { supplier_id: id }, select: { origin: true } })
      if (kept?.origin === 'import' || ((await supplierLineCounts(org, tx)).get(supplierId) ?? 0) > 0) throw new HttpError(409, 'This supplier has payments in the books, so it stays in the list.')
      await tx.books_supplier_details.deleteMany({ where: { supplier_id: id } })
      await tx.suppliers.delete({ where: { id } })
    })
  } catch (err) {
    if (usedElsewhere(err)) throw new HttpError(409, 'This supplier is used elsewhere in the app, so it stays in the list.')
    throw err
  }
  return { id: supplierId }
}

// ---- employees ----

async function employeeLineCounts(organizationId: bigint, db: Db = prisma) {
  const rows = await db.books_entries.groupBy({ by: ['employee_id'], where: { organization_id: organizationId, employee_id: { not: null } }, _count: { _all: true } })
  return new Map(rows.map((row) => [row.employee_id!.toString(), row._count._all]))
}

// Every employee with what Books keeps about them and what they were paid in the year.
// paid_imported: the part of the year's payments that came with the imported books. projects: the projects they
// have a line for. can_delete: only an employee added here who has no line in the books.
// staff: the category salaries are paid under and what the imported books paid under it in the year.
export async function listEmployeeCards(organizationId: string, year: number) {
  const org = BigInt(organizationId)
  const range = yearRange(year)
  const dates = { gte: dateInput(range.from), lte: dateInput(range.to) }
  const inYear = await reportsRepository.selectPaidTotals(organizationId, 'employee_id', range)
  const ever = await reportsRepository.selectPaidTotals(organizationId, 'employee_id', { from: null, to: null })
  const paidOut = { organization_id: org, kind: 'money_out', is_mirror: false, ...LIVE_ENTRY }
  const imported = new Map(
    (await prisma.books_entries.groupBy({ by: ['employee_id'], where: { ...paidOut, employee_id: { not: null }, import_batch_id: { not: null }, entry_date: dates }, _sum: { amount: true } })).map((row) => [row.employee_id!.toString(), cents(row._sum.amount ?? 0)])
  )
  const details = new Map((await prisma.books_employee_details.findMany({ where: { organization_id: org } })).map((row) => [row.employee_id.toString(), row]))
  const lines = await employeeLineCounts(org)
  const projectNames = new Map((await prisma.projects.findMany({ where: { organization_id: org }, select: { id: true, name: true } })).map((row) => [row.id.toString(), row.name]))
  const worked = await prisma.books_entries.findMany({ where: { organization_id: org, is_mirror: false, ...LIVE_ENTRY, employee_id: { not: null }, project_id: { not: null } }, distinct: ['employee_id', 'project_id'], select: { employee_id: true, project_id: true } })
  const projectsOf = (employeeId: string) => worked.filter((row) => row.employee_id!.toString() === employeeId).map((row) => projectNames.get(row.project_id!.toString()) ?? '').filter(Boolean).sort((x, y) => x.localeCompare(y))
  const rows = await prisma.employees.findMany({ where: { organization_id: org }, select: { id: true, full_name: true, position: true, monthly_salary: true, is_active: true }, orderBy: { full_name: 'asc' } })
  const employees = rows
    // someone who left stays listed while Books keeps a card of them or paid them this year
    .filter((row) => row.is_active || details.has(row.id.toString()) || (inYear.get(row.id.toString())?.paid ?? 0) > 0)
    .map((row) => {
      const id = row.id.toString()
      const extra = details.get(id)
      return {
        id,
        full_name: row.full_name,
        code: extra?.code ?? null,
        role: row.position,
        // nothing is said about someone whose status was never set, unless they are marked as gone in the app
        status: extra?.status ?? (row.is_active ? '' : 'Left'),
        monthly_salary: moneyText(row.monthly_salary),
        start_date: extra?.start_date ? dateOnly(extra.start_date) : null,
        phone: extra?.phone ?? null,
        nssf_number: extra?.nssf_number ?? null,
        is_active: row.is_active,
        paid_in_year: fromCents(inYear.get(id)?.paid ?? 0),
        paid_imported: fromCents(imported.get(id) ?? 0),
        last_paid: ever.get(id)?.last_paid ?? null,
        project_names: projectsOf(id),
        can_delete: extra?.origin === 'books' && (lines.get(id) ?? 0) === 0,
      }
    })
  const staffIds = await reportsRepository.selectStaffCategories(organizationId)
  let staff: { category_id: string; category: string; imported: string } | null = null
  if (staffIds.length === 1) {
    const category = await prisma.books_categories.findUnique({ where: { id: BigInt(staffIds[0]) }, select: { name: true } })
    const total = await prisma.books_entries.aggregate({ where: { ...paidOut, category_id: BigInt(staffIds[0]), import_batch_id: { not: null }, entry_date: dates }, _sum: { amount: true } })
    if (category) staff = { category_id: staffIds[0], category: category.name, imported: fromCents(cents(total._sum.amount ?? 0)) }
  }
  return { year, employees, staff }
}

// "Add or update an employee": a name that is already listed updates that employee's details (all of them, as
// typed); a new name adds an employee, with the next free staff account number (none while no employee has one)
export async function saveEmployeeCard(organizationId: string, input: z.infer<typeof employeeCardBody>) {
  const org = BigInt(organizationId)
  const salary = roundCents(input.monthly_salary ?? 0)
  const card = { status: input.status, start_date: input.start_date ? dateInput(input.start_date) : null, phone: input.phone, nssf_number: input.nssf_number }
  return prisma.$transaction(async (tx) => {
    const listed = await tx.employees.findMany({ where: { organization_id: org }, select: { id: true, full_name: true } })
    const known = listed.find((employee) => sameName(employee.full_name) === sameName(input.name))
    const freeCode = async () => nextCode((await tx.books_employee_details.findMany({ where: { organization_id: org }, select: { code: true } })).map((row) => row.code), null)
    if (known) {
      await tx.employees.update({ where: { id: known.id }, data: { position: input.role ?? '', monthly_salary: salary, is_active: input.status !== 'Left' } })
      const kept = await tx.books_employee_details.findUnique({ where: { employee_id: known.id }, select: { code: true } })
      const code = kept?.code ?? (await freeCode())
      await tx.books_employee_details.upsert({ where: { employee_id: known.id }, create: { employee_id: known.id, organization_id: org, code, ...card }, update: { code, ...card } })
      return { id: known.id.toString(), name: known.full_name, created: false }
    }
    const employee = await tx.employees.create({ data: { organization_id: org, full_name: input.name, position: input.role ?? '', kind: 'staff', monthly_salary: salary, is_active: input.status !== 'Left' }, select: { id: true } })
    await tx.books_employee_details.create({ data: { employee_id: employee.id, organization_id: org, code: await freeCode(), ...card, origin: 'books' } })
    return { id: employee.id.toString(), name: input.name, created: true }
  })
}

// "Delete": only an employee that was added here and has no line in the books
export async function deleteEmployeeCard(organizationId: string, employeeId: string) {
  const org = BigInt(organizationId)
  const id = BigInt(employeeId)
  try {
    await prisma.$transaction(async (tx) => {
      const employee = await tx.employees.findFirst({ where: { organization_id: org, id }, select: { id: true } })
      if (!employee) throw new HttpError(404, 'Employee not found.')
      const kept = await tx.books_employee_details.findUnique({ where: { employee_id: id }, select: { origin: true } })
      if (kept?.origin !== 'books' || ((await employeeLineCounts(org, tx)).get(employeeId) ?? 0) > 0) throw new HttpError(409, 'This employee has payments in the books, so they stay in the list.')
      await tx.books_employee_details.deleteMany({ where: { employee_id: id } })
      await tx.employees.delete({ where: { id } })
    })
  } catch (err) {
    if (usedElsewhere(err)) throw new HttpError(409, 'This employee is used elsewhere in the app, so they stay in the list.')
    throw err
  }
  return { id: employeeId }
}

// ---- customers ----

// What the imported books say about the customers list: how many customers they brought (null: nothing imported)
export async function customerFacts(organizationId: string) {
  const row = await prisma.books_settings.findUnique({ where: { organization_id: BigInt(organizationId) }, select: { wave_customers: true } })
  return { wave_customers: row?.wave_customers ?? null }
}

// ---- the statement of account of one supplier or one employee ----

const usd = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const cash = (valueInCents: number) => `$${usd.format(valueInCents / 100)}`
// "2026-12-01" -> "1 Dec 2026" and "December 1, 2026"
const shortDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const longDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

export type PartyStatement = {
  kind: 'supplier' | 'employee'
  role: string
  name: string
  code: string | null
  period: string
  statement_date: string
  payments: number
  total_paid: string
  lines: { date: string; description: string; type: string; project: string; paid_from: string; amount: string; total_paid: string }[]
}

// Everything paid to (or received back from) one supplier or one employee, oldest first, with a running total.
// Every date: a statement of account is the whole account, whatever year the screens show.
export async function partyStatement(organizationId: string, query: Pick<z.infer<typeof partyStatementQuery>, 'kind' | 'id' | 'as' | 'today'>): Promise<PartyStatement> {
  const org = BigInt(organizationId)
  const id = BigInt(query.id)
  const today = query.today ?? new Date().toISOString().slice(0, 10)
  let name: string | undefined
  let code: string | null = null
  if (query.kind === 'supplier') {
    name = (await prisma.suppliers.findFirst({ where: { organization_id: org, id }, select: { name: true } }))?.name
    code = (await prisma.books_supplier_details.findUnique({ where: { supplier_id: id }, select: { code: true } }))?.code ?? null
  } else {
    name = (await prisma.employees.findFirst({ where: { organization_id: org, id }, select: { full_name: true } }))?.full_name
    code = (await prisma.books_employee_details.findUnique({ where: { employee_id: id }, select: { code: true } }))?.code ?? null
  }
  if (name === undefined) throw new HttpError(404, `${query.kind === 'supplier' ? 'Supplier' : 'Employee'} not found.`)
  const provider = query.kind === 'supplier' && query.as === 'provider'
  const entries = await prisma.books_entries.findMany({
    where: { organization_id: org, [query.kind === 'supplier' ? 'supplier_id' : 'employee_id']: id, kind: { in: ['money_in', 'money_out'] }, is_mirror: false, ...LIVE_ENTRY },
    select: { id: true, entry_date: true, kind: true, amount: true, description: true, project_id: true, source_label: true, source_part: true, import_source: true, category: { select: { name: true } } },
    orderBy: [{ entry_date: 'asc' }, { id: 'asc' }],
  })
  const projects = await reportsRepository.selectProjects(organizationId, [...new Set(entries.map((entry) => entry.project_id).filter((value): value is bigint => value !== null).map(String))])
  const projectName = new Map(projects.map((project) => [project.id, project.name]))
  // the account the money was paid from: the entry's line on a money account
  const paidFrom = new Map<string, string>()
  const moneyLines = await prisma.books_entry_lines.findMany({ where: { organization_id: org, entry_id: { in: entries.map((entry) => entry.id) }, account: { kind: 'money' } }, select: { entry_id: true, account: { select: { name: true } } }, orderBy: { id: 'asc' } })
  for (const line of moneyLines) if (!paidFrom.has(line.entry_id.toString())) paidFrom.set(line.entry_id.toString(), line.account.name)
  let running = 0
  const lines = entries.map((entry) => {
    const paid = entry.kind === 'money_out' ? cents(entry.amount) : -cents(entry.amount)
    running += paid
    return {
      date: dateOnly(entry.entry_date),
      description: entry.description,
      // the type the imported books gave the line (written by the import after the rows it read), else how they
      // named it, else the category of a line made in Books: what the money lists show as its type
      type: (entry.source_part === null ? null : (entry.import_source?.match(/^[^:]*: (.+)$/s)?.[1] ?? null)) ?? entry.source_label ?? entry.category?.name ?? '',
      project: entry.project_id === null ? '' : (projectName.get(entry.project_id.toString()) ?? ''),
      paid_from: paidFrom.get(entry.id.toString()) ?? '',
      amount: paid < 0 ? `-${cash(-paid)}` : cash(paid),
      total_paid: cash(running),
    }
  })
  return {
    kind: query.kind,
    role: provider ? 'Monthly service provider' : query.kind === 'supplier' ? 'Supplier' : 'Employee',
    name,
    code: provider ? null : code,
    period: lines.length > 0 ? `${shortDay(lines[0].date)} to ${shortDay(today)}` : '-',
    statement_date: longDay(today),
    payments: lines.length,
    total_paid: cash(running),
    lines,
  }
}

// The logo, embedded so that it prints
let logo: string | null = null
const logoData = () => (logo ??= `data:image/webp;base64,${fs.readFileSync(path.resolve(__dirname, '../../../assets/nextudio-logo.webp')).toString('base64')}`)

// The statement as a sheet of paper, the same as the one on the screen
export function partyHtml(statement: PartyStatement, company: CompanyDetails): string {
  const e = escapeHtml
  const address = (company.address ?? '').split('\n').map((part) => part.trim()).filter(Boolean)
  const contact = [company.phone, company.mobile, company.website].filter((part): part is string => Boolean(part))
  const rows = statement.lines
    .map((line) => `<tr><td>${e(line.date)}</td><td>${e(line.description)} <span class="mu">(${e(line.type)})</span></td><td>${e(line.project)}</td><td>${e(line.paid_from)}</td><td class="n">${e(line.amount)}</td><td class="n">${e(line.total_paid)}</td></tr>`)
    .join('')
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { font-family: Arial, Helvetica, sans-serif; font-size: 12px; line-height: 1.35; color: #111; margin: 0; }
  .rh { display: flex; justify-content: space-between; gap: 12px; padding: 0 0 14px; }
  .lg img { display: block; width: 60mm; height: auto; margin-top: 2mm; }
  .rt { text-align: right; font-size: 11px; }
  .rt h3 { font-size: 28px; font-weight: 400; letter-spacing: 0.5px; margin: 0; line-height: 1; }
  .pj { color: #888; margin: 4px 0 12px; }
  .co b { font-size: 12px; }
  .mid { display: flex; justify-content: space-between; gap: 12px; border-top: 1px solid #ddd; padding: 14px 0; }
  .to span { color: #999; display: block; }
  .meta { display: grid; grid-template-columns: auto auto; gap: 3px 12px; align-content: start; font-size: 11px; margin: 0; }
  .meta dt { font-weight: 700; text-align: right; }
  .meta dd { margin: 0; }
  .meta .hl { background: #f0f0f0; padding: 3px 6px; }
  table { width: 100%; border-collapse: collapse; page-break-inside: auto; }
  tr { page-break-inside: avoid; }
  th { background: #000; color: #fff; font-weight: 600; padding: 7px 8px; text-align: left; font-size: 11px; }
  td { padding: 7px 8px; border-bottom: 2px solid #e6e6e6; vertical-align: top; font-size: 11px; white-space: nowrap; }
  td:nth-child(2) { white-space: normal; width: 100%; }
  .n { text-align: right; }
  .mu { color: #888; }
  .ft { text-align: center; color: #888; font-size: 11px; padding: 14px 0 0; }
</style></head><body>
  <div class="rh">
    <div class="lg"><img src="${logoData()}" alt=""></div>
    <div class="rt"><h3>STATEMENT OF ACCOUNT</h3><div class="pj">${e(statement.role)} · ${e(statement.name)}</div>
      <div class="co"><b>${e(company.name ?? '')}</b>${address.map((part) => `<br>${e(part)}`).join('')}${contact.length > 0 ? `<br><br>${contact.map((part) => e(part)).join('<br>')}` : ''}</div></div>
  </div>
  <div class="mid">
    <div class="to"><span>STATEMENT FOR</span><b>${e(statement.name)}</b><br>${e(statement.role)}${statement.code ? ` · account ${e(statement.code)}` : ''}</div>
    <dl class="meta"><dt>Period:</dt><dd>${e(statement.period)}</dd><dt>Statement Date:</dt><dd>${e(statement.statement_date)}</dd><dt>Payments:</dt><dd>${statement.payments}</dd><dt class="hl">Total Paid (USD):</dt><dd class="hl"><b>${e(statement.total_paid)}</b></dd></dl>
  </div>
  <table>
    <thead><tr><th>Date</th><th>Description</th><th>Project</th><th>Paid from</th><th class="n">Amount</th><th class="n">Total paid</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6">No payments yet.</td></tr>'}<tr><td></td><td><b>Total paid</b></td><td></td><td></td><td></td><td class="n"><b>${e(statement.total_paid)}</b></td></tr></tbody>
  </table>
  <div class="ft">Thank you for your cooperation</div>
</body></html>`
}

export async function partyPdf(organizationId: string, query: Pick<z.infer<typeof partyStatementQuery>, 'kind' | 'id' | 'as' | 'today'>) {
  const statement = await partyStatement(organizationId, query)
  const company = await loadCompanyDetails(organizationId)
  // the file's name, as the admin's books name it: letters, digits and spaces of the person's name only
  const fileName = `${statement.kind === 'employee' ? 'Employee statement' : 'Statement'} ${statement.name.replace(/[^\w ]+/g, '')}.pdf`
  return { pdf: await renderHtmlPdf(partyHtml(statement, company)), fileName }
}
