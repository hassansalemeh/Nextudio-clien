import { Prisma } from '../../../generated/prisma/client'
import { balanceCents, cents, dateInput, type Db } from '../books.shared'
import type { Mapping, Plan } from './plan'
import { cellText, type ExportData, labelledAmount, projectTable, type Sheets, toCents, usd } from './workbook'

// Compares the books as they stand in the database with what the workbook itself says. The import runs this
// inside its own transaction, before anything is kept; the check script runs it again later, reading only.

export type CheckRow = { check: string; workbook: string; books: string; ok: boolean }

type Sum = { account_id: string; code: string; kind: string; report_group: string | null; account_project: string | null; project_id: string | null; entry_kind: string; live: boolean; debit: number; credit: number }

async function selectSums(db: Db, organizationId: string, asOf: string): Promise<Sum[]> {
  const rows = await db.$queryRaw<{ account_id: bigint; code: string; kind: string; report_group: string | null; account_project: bigint | null; project_id: bigint | null; entry_kind: string; live: boolean; debit: Prisma.Decimal; credit: Prisma.Decimal }[]>`
    SELECT l.account_id, a.code, a.kind, a.report_group, a.project_id AS account_project, l.project_id, e.kind AS entry_kind,
           (e.reversal_of_id IS NULL AND e.reversed_at IS NULL) AS live, sum(l.debit) AS debit, sum(l.credit) AS credit
    FROM books_entry_lines l
    JOIN books_entries e ON e.id = l.entry_id
    JOIN books_accounts a ON a.id = l.account_id
    WHERE l.organization_id = ${BigInt(organizationId)} AND e.entry_date <= ${dateInput(asOf)}
    GROUP BY l.account_id, a.code, a.kind, a.report_group, a.project_id, l.project_id, e.kind, 8`
  return rows.map((row) => ({
    account_id: row.account_id.toString(),
    code: row.code,
    kind: row.kind,
    report_group: row.report_group,
    account_project: row.account_project === null ? null : row.account_project.toString(),
    project_id: row.project_id === null ? null : row.project_id.toString(),
    entry_kind: row.entry_kind,
    live: row.live,
    debit: cents(row.debit),
    credit: cents(row.credit),
  }))
}

async function selectPaid(db: Db, organizationId: string, column: 'supplier_id' | 'employee_id', asOf: string) {
  const rows = await db.$queryRaw<{ id: bigint; paid: Prisma.Decimal }[]>`
    SELECT e.${Prisma.raw(column)} AS id, sum(CASE e.kind WHEN 'money_out' THEN e.amount WHEN 'money_in' THEN -e.amount ELSE 0 END) AS paid
    FROM books_entries e
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.${Prisma.raw(column)} IS NOT NULL
      AND e.reversal_of_id IS NULL AND e.reversed_at IS NULL AND e.entry_date <= ${dateInput(asOf)}
    GROUP BY 1`
  return new Map(rows.map((row) => [row.id.toString(), cents(row.paid)]))
}

const key = (value: string) => value.trim().toLowerCase()
const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0)

export async function supplierIdsByName(db: Db, organizationId: string) {
  const rows = await db.suppliers.findMany({ where: { organization_id: BigInt(organizationId) }, select: { id: true, name: true }, orderBy: { id: 'asc' } })
  const byName = new Map<string, string>()
  for (const row of rows) if (!byName.has(key(row.name))) byName.set(key(row.name), row.id.toString())
  return byName
}

export async function computeChecks(db: Db, organizationId: string, plan: Plan, workbook: Sheets, exported: ExportData | null, mapping: Mapping, asOf: string): Promise<CheckRow[]> {
  const checks: CheckRow[] = []
  const add = (check: string, workbookCents: number | null, booksCents: number | null) =>
    checks.push({ check, workbook: workbookCents === null ? 'not found' : usd(workbookCents), books: booksCents === null ? 'not found' : usd(booksCents), ok: workbookCents !== null && workbookCents === booksCents })
  const sums = await selectSums(db, organizationId, asOf)
  const natural = (rows: Sum[]) => total(rows.map((row) => balanceCents(row.kind, row.debit, row.credit)))
  const byCode = (code: string) => sums.filter((row) => key(row.code) === key(code))

  // 1. every account sheet: the balance the sheet ends on is the balance of its account in Books
  for (const sheet of plan.closing) {
    const rows = byCode(sheet.account)
    add(`closing balance of sheet "${sheet.sheet}" (account ${sheet.account})`, sheet.cents, natural(rows))
  }

  // 2. the books balance, and the opening balances sit in equity
  const debit = total(sums.map((row) => row.debit))
  const credit = total(sums.map((row) => row.credit))
  checks.push({ check: 'trial balance: total debits equal total credits', workbook: usd(debit), books: usd(credit), ok: debit === credit })
  add('opening balances held in the equity account', plan.equityCents, natural(sums.filter((row) => row.kind === 'equity')))

  // 3. figures the workbook's own totals sheets give
  const income = natural(sums.filter((row) => row.kind === 'income'))
  const costs = natural(sums.filter((row) => row.kind === 'expense'))
  const partners = sums.filter((row) => row.kind === 'partners' && row.live)
  const figures: Record<string, number> = {
    income,
    costs,
    result_before_partners: income - costs,
    partners_paid: total(partners.map((row) => row.debit)),
    partners_received: total(partners.map((row) => row.credit)),
    result_after_partners: income - costs - total(partners.map((row) => row.debit)),
    money: natural(sums.filter((row) => row.kind === 'money' && row.account_project === null)),
    site_money_held: natural(sums.filter((row) => row.kind === 'project')),
  }
  for (const spec of mapping.checks?.labelled ?? []) {
    const data = workbook.find((entry) => entry.sheet === spec.sheet)?.data
    for (const [label, what] of Object.entries(spec.rows)) {
      const books = what.figure !== undefined ? (figures[what.figure] ?? null) : total((what.accounts ?? []).map((code) => natural(byCode(code))))
      add(`"${label}" on sheet "${spec.sheet}"`, data ? labelledAmount(data, spec.label_column, spec.amount_column, label) : null, books)
    }
  }

  // 4. tables with one row per project
  for (const spec of mapping.checks?.by_project ?? []) {
    const data = workbook.find((entry) => entry.sheet === spec.sheet)?.data
    const table = data ? projectTable(data, spec.project_column) : null
    if (!table) {
      add(`per-project table on sheet "${spec.sheet}"`, null, null)
      continue
    }
    const projects = { ...mapping.projects, ...(spec.projects ?? {}) }
    for (const row of table.rows) {
      const label = cellText(row[spec.project_column])
      if (!(label in projects)) {
        checks.push({ check: `project "${label}" on sheet "${spec.sheet}"`, workbook: 'listed', books: 'not in the mapping', ok: false })
        continue
      }
      const projectId = projects[label]
      if (projectId === null) continue
      const held = sums.filter((sum) => sum.kind === 'project' && sum.account_project === projectId)
      const live = held.filter((sum) => sum.live)
      const of = (kinds: string[], side: 'debit' | 'credit') => total(live.filter((sum) => kinds.includes(sum.entry_kind)).map((sum) => sum[side]))
      for (const [heading, figure] of Object.entries(spec.columns)) {
        const column = table.header.indexOf(heading)
        const books =
          figure === 'held'
            ? natural(held)
            : figure === 'site_in'
              ? of(['money_in', 'opening'], 'credit')
              : figure === 'site_out'
                ? of(['money_out', 'opening'], 'debit')
                : figure === 'fees_from_site'
                  ? of(['fee_from_site'], 'debit') - of(['fee_from_site'], 'credit')
                  : figure.startsWith('account:')
                    ? total(figure.slice(8).split(',').map((code) => natural(byCode(code).filter((sum) => sum.project_id === projectId))))
                    : null
        add(`"${heading}" of project "${label}" on sheet "${spec.sheet}"`, column < 0 ? null : (toCents(row[column]) ?? 0), books)
      }
    }
  }

  // 5. the fixed lists of the demo export: what each supplier and employee was paid, and what is still to collect
  if (exported) {
    const suppliers = await supplierIdsByName(db, organizationId)
    const paidSuppliers = await selectPaid(db, organizationId, 'supplier_id', asOf)
    for (const supplier of exported.suppliers) {
      const target = mapping.export?.suppliers?.[supplier.name]
      if (target === undefined || target === 'skip') continue
      const id = target === 'create' ? suppliers.get(key(supplier.name)) : target
      add(`paid to supplier "${supplier.name}"`, supplier.paidCents, id === undefined ? null : (paidSuppliers.get(id) ?? 0))
    }
    const paidEmployees = await selectPaid(db, organizationId, 'employee_id', asOf)
    for (const employee of exported.employees) {
      const target = mapping.export?.employees?.[employee.name]
      if (target === undefined || target === 'skip') continue
      add(`paid to employee "${employee.name}"`, employee.paidCents, paidEmployees.get(target) ?? 0)
    }
    if (exported.openInvoices.length > 0) {
      const open = await db.books_open_items.findMany({ where: { organization_id: BigInt(organizationId), cancelled_at: null, import_batch_id: { not: null } }, select: { amount_open: true } })
      add(`still to collect on ${exported.openInvoices.length} open invoice(s)`, total(exported.openInvoices.map((invoice) => invoice.cents)), total(open.map((item) => cents(item.amount_open))))
    }
  }
  return checks
}

// The workbook's own line lists (for example "money in by project") against the lines of its account sheets:
// the same number of lines and the same total. Needs no database.
export function lineListChecks(plan: Plan, workbook: Sheets, mapping: Mapping): CheckRow[] {
  return (mapping.checks?.line_lists ?? []).map((spec) => {
    const data = workbook.find((entry) => entry.sheet === spec.sheet)?.data ?? []
    const headerIndex = data.findIndex((row) => row.some((cell) => cellText(cell) === spec.amount_column))
    const column = headerIndex < 0 ? -1 : data[headerIndex].findIndex((cell) => cellText(cell) === spec.amount_column)
    const listed: number[] = []
    for (let index = headerIndex + 1; headerIndex >= 0 && index < data.length && data[index].some((cell) => cell !== null && cell !== ''); index++) {
      const value = toCents(data[index][column])
      if (value !== null) listed.push(Math.abs(value))
    }
    const lines = plan.lines.filter((line) => spec.from.sheets.includes(line.sheet) && line.cents > 0 === (spec.from.direction === 'in') && (!spec.from.labels || spec.from.labels.includes(line.label)))
    const mine = lines.map((line) => Math.abs(line.cents))
    return {
      check: `line list on sheet "${spec.sheet}" against the account sheets`,
      workbook: headerIndex < 0 ? 'not found' : `${listed.length} lines, ${usd(total(listed))}`,
      books: `${mine.length} lines, ${usd(total(mine))}`,
      ok: headerIndex >= 0 && listed.length === mine.length && total(listed) === total(mine),
    }
  })
}
