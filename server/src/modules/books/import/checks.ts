import { Prisma } from '../../../generated/prisma/client'
import { cents } from '../books.shared'
import { partnerStatements } from '../partners.service'
import type { Plan } from './plan'
import { type ExportData, key, usd } from './workbook'

// The books must say what the export's own totals say. Every row compares one figure of the export with the same
// figure read back from Books. A required row that differs means nothing is written (or, for the check script, that
// the books no longer equal the export). The rows that are not required compare figures the demo worked out with
// presentation rules of its own (see the design, 14.2): they are shown so that the admin can look at any difference.

export type CheckRow = { check: string; workbook: string; books: string; ok: boolean; required: boolean; differences?: string[] }

type Db = Prisma.TransactionClient

const live = Prisma.sql`e.reversal_of_id IS NULL AND e.reversed_at IS NULL`
// Books' own rule for the company's money in and money out (a line that does not say how its source counted it)
const ownRule = Prisma.sql`e.kind IN ('money_in', 'money_out', 'fee_from_site') AND NOT EXISTS (SELECT 1 FROM books_entry_lines t JOIN books_accounts ta ON ta.id = t.account_id WHERE t.entry_id = e.id AND ta.kind = 'clearing')`

// One row for a list of named figures: how many agree, and which do not
function listCheck(check: string, required: boolean, wanted: { name: string; cents: number }[], books: Map<string, number>): CheckRow {
  const differences = wanted.filter((row) => (books.get(key(row.name)) ?? 0) !== row.cents).map((row) => `${row.name}: the export says ${usd(row.cents)}, the books say ${usd(books.get(key(row.name)) ?? 0)}`)
  return { check, workbook: `${wanted.length} agree`, books: `${wanted.length - differences.length} agree`, ok: differences.length === 0, required, differences }
}

// employeeNames, supplierNames: the map file's names, for employees and suppliers the app calls otherwise than the
// export does
export async function computeChecks(db: Db, organizationId: string, plan: Plan, data: ExportData, batchId: bigint, employeeNames: Record<string, string> = {}, supplierNames: Record<string, string> = {}): Promise<CheckRow[]> {
  const org = BigInt(organizationId)
  const rows: CheckRow[] = []

  const loaded = await db.$queryRaw<{ lines: number; debit: Prisma.Decimal | null; credit: Prisma.Decimal | null }[]>`
    SELECT count(*)::int AS lines, sum(l.debit) AS debit, sum(l.credit) AS credit
    FROM books_entry_lines l JOIN books_entries e ON e.id = l.entry_id
    WHERE e.organization_id = ${org} AND e.import_batch_id = ${batchId} AND e.reversal_of_id IS NULL`
  rows.push({ check: 'postings loaded from the General ledger', workbook: String(plan.ledger.rows), books: String(loaded[0].lines), ok: loaded[0].lines === plan.ledger.rows, required: true })
  rows.push({ check: 'total debits', workbook: usd(plan.ledger.debit), books: usd(cents(loaded[0].debit ?? 0)), ok: cents(loaded[0].debit ?? 0) === plan.ledger.debit, required: true })
  rows.push({ check: 'total credits', workbook: usd(plan.ledger.credit), books: usd(cents(loaded[0].credit ?? 0)), ok: cents(loaded[0].credit ?? 0) === plan.ledger.credit, required: true })

  const balances = await db.$queryRaw<{ code: string; balance: Prisma.Decimal }[]>`
    SELECT a.code, sum(l.debit - l.credit) AS balance
    FROM books_entry_lines l JOIN books_accounts a ON a.id = l.account_id
    WHERE l.organization_id = ${org} GROUP BY a.code`
  const balanceOf = new Map(balances.map((row) => [row.code, cents(row.balance)]))
  for (const account of [...data.moneyAccounts, ...data.projectAccounts]) {
    const books = balanceOf.get(account.code) ?? 0
    rows.push({ check: `balance of ${account.code} ${account.name}`, workbook: usd(account.balance), books: usd(books), ok: books === account.balance, required: true })
  }

  // as the Suppliers and Employees screens count it: money the demo shows on two accounts counts once
  const paid = async (column: 'supplier_id' | 'employee_id', table: 'suppliers' | 'employees', name: 'name' | 'full_name') => {
    const totals = await db.$queryRaw<{ name: string; paid: Prisma.Decimal }[]>`
      SELECT p.${Prisma.raw(name)} AS name, sum(e.amount) AS paid
      FROM books_entries e JOIN ${Prisma.raw(table)} p ON p.id = e.${Prisma.raw(column)}
      WHERE e.organization_id = ${org} AND e.kind = 'money_out' AND NOT e.is_mirror AND ${live} GROUP BY p.${Prisma.raw(name)}`
    return new Map(totals.map((row) => [key(row.name), cents(row.paid)]))
  }
  rows.push(listCheck('paid to each supplier', true, data.suppliers.map((supplier) => ({ name: supplierNames[supplier.name] ?? supplier.name, cents: supplier.paid })), await paid('supplier_id', 'suppliers', 'name')))
  rows.push(listCheck('paid to each employee', false, data.employees.map((employee) => ({ name: employeeNames[employee.name] ?? employee.name, cents: employee.paid })), await paid('employee_id', 'employees', 'full_name')))

  const statements = await partnerStatements(organizationId, { from: null, to: null }, db)
  const putIn = new Map(statements.map((statement) => [key(statement.partner.name), statement.put_in]))
  const taken = new Map(statements.map((statement) => [key(statement.partner.name), statement.paid]))
  rows.push(listCheck('put in by each partner', true, data.partners.map((partner) => ({ name: partner.name, cents: partner.putIn })), putIn))
  rows.push(listCheck('taken by each partner', true, data.partners.map((partner) => ({ name: partner.name, cents: partner.taken })), taken))

  if (data.monthly.length > 0) {
    // the dashboard's rule: real cash into and out of the company's own accounts, with transfers (and whatever
    // goes through the money in transit account) and openings left out; a line the source says how it counted is
    // counted that way; and the source's own small corrections of a month are added. A fee charged on a site cost
    // is not money in until its cash is moved, and the history holds no such move of its own.
    const flows = await db.$queryRaw<{ month: string; money_in: Prisma.Decimal | null; money_out: Prisma.Decimal | null }[]>`
      SELECT month, sum(money_in) AS money_in, sum(money_out) AS money_out FROM (
        SELECT to_char(e.entry_date, 'YYYY-MM') AS month,
               CASE WHEN e.source_counted = 'in' THEN l.debit + l.credit WHEN e.source_counted IS NULL AND ${ownRule} THEN l.debit ELSE 0 END AS money_in,
               CASE WHEN e.source_counted = 'out' THEN l.debit + l.credit WHEN e.source_counted IS NULL AND ${ownRule} THEN l.credit ELSE 0 END AS money_out
        FROM books_entry_lines l JOIN books_accounts a ON a.id = l.account_id JOIN books_entries e ON e.id = l.entry_id
        WHERE l.organization_id = ${org} AND a.kind = 'money' AND a.project_id IS NULL AND e.kind <> 'opening' AND ${live}
        UNION ALL
        SELECT to_char(c.month, 'YYYY-MM'), c.money_in, c.money_out FROM books_month_corrections c WHERE c.organization_id = ${org}
      ) x GROUP BY 1`
    const monthIn = new Map(flows.map((row) => [row.month, cents(row.money_in ?? 0)]))
    const monthOut = new Map(flows.map((row) => [row.month, cents(row.money_out ?? 0)]))
    rows.push(listCheck('money in per month (dashboard)', false, data.monthly.map((month) => ({ name: month.month, cents: month.in })), monthIn))
    rows.push(listCheck('money out per month (dashboard)', false, data.monthly.map((month) => ({ name: month.month, cents: month.out })), monthOut))
  }
  return rows
}

// The customers of the export: each one is a client of the app with its code. A customer is found by its code (the
// app may spell the client's name differently), else by its name. The amounts per customer are shown to look at:
// the export works them out from its own invoices list, by the name each invoice was billed to.
export async function customerChecks(db: Db, organizationId: string, data: ExportData, invoiceNumbers: string[], importedAt: Date): Promise<CheckRow[]> {
  if (!data.customers) return []
  const org = BigInt(organizationId)
  const rows = await db.$queryRaw<{ name: string; code: string | null; invoiced: Prisma.Decimal | null; open: Prisma.Decimal | null }[]>`
    SELECT c.name, d.code, sum(i.total) AS invoiced,
           sum(greatest(i.total - i.paid_before - i.written_off - coalesce((SELECT sum(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.cancelled_at IS NULL AND p.created_at < ${importedAt}), 0), 0)) AS open
    FROM clients c
    LEFT JOIN books_customer_details d ON d.client_id = c.id
    LEFT JOIN invoices i ON i.client_id = c.id AND i.organization_id = c.organization_id AND i.invoice_number IN (${invoiceNumbers.length > 0 ? Prisma.join(invoiceNumbers) : Prisma.sql`NULL`})
    WHERE c.organization_id = ${org}
    GROUP BY c.id, c.name, d.code`
  const wanted = data.customers.filter((row) => row.name !== '' && row.code !== '')
  const byCode = new Map(rows.filter((row) => row.code).map((row) => [row.code as string, row]))
  const byName = new Map(rows.map((row) => [key(row.name), row]))
  const wrongCode = wanted.filter((row) => !byCode.has(row.code)).map((row) => `Customers row ${row.row}: ${byName.has(key(row.name)) ? 'the app has another code for this client' : 'no client of the app has this code'}`)
  const named = data.customers.filter((row) => row.name !== '')
  const clientOf = (row: (typeof named)[number]) => (row.code !== '' ? byCode.get(row.code) : undefined) ?? byName.get(key(row.name))
  const figures = (figure: 'invoiced' | 'open') => new Map(named.map((row) => [key(row.name), cents(clientOf(row)?.[figure] ?? 0)]))
  return [
    { check: 'customers with their code', workbook: `${wanted.length} agree`, books: `${wanted.length - wrongCode.length} agree`, ok: wrongCode.length === 0, required: true, differences: wrongCode },
    listCheck('invoiced per customer', false, named.map((row) => ({ name: row.name, cents: row.invoiced })), figures('invoiced')),
    listCheck('still to pay per customer', false, named.map((row) => ({ name: row.name, cents: row.open })), figures('open')),
  ]
}
