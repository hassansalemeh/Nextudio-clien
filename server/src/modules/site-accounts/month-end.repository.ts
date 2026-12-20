import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

// The month-end page: for one month, what each site, each place the company keeps money, each client
// account and the suppliers started with, what moved, and what they ended with - plus the things worth
// a second look. Everything here only reads; cancelled entries never count.

const dateOnly = (value: Date) => value.toISOString().slice(0, 10)
const money = (value: Prisma.Decimal | null) => (value ?? new Prisma.Decimal(0)).toFixed(2)

// Every month that has anything in it, newest first
export async function selectMonths(organizationId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.$queryRaw<{ month: string }[]>`
    SELECT DISTINCT to_char(d, 'YYYY-MM') AS month FROM (
      SELECT expense_date AS d FROM site_expenses WHERE organization_id = ${org}
      UNION ALL SELECT payment_date FROM supplier_payments WHERE organization_id = ${org}
      UNION ALL SELECT entry_date FROM site_money_entries WHERE organization_id = ${org}
      UNION ALL SELECT entry_date FROM account_book_entries WHERE organization_id = ${org} AND entry_date IS NOT NULL
    ) dates ORDER BY month DESC`
  return rows.map((row) => row.month)
}

type SiteRow = {
  id: bigint; name: string; client_name: string
  in_before: Prisma.Decimal; out_before: Prisma.Decimal; share_before: Prisma.Decimal
  in_month: Prisma.Decimal; out_month: Prisma.Decimal; share_month: Prisma.Decimal; costs_month: Prisma.Decimal
}

// Each site's money: in = from the client (and anything else put in); out = paid to suppliers from the
// site's money, plus costs with no supplier; share = what the company took. Same rule as the Sites page.
export async function selectSites(organizationId: string, first: string, next: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.$queryRaw<SiteRow[]>`
    WITH moves AS (
      SELECT project_id, entry_date AS d,
             CASE WHEN kind IN ('client_in', 'from_company', 'other_in') THEN amount ELSE 0 END AS money_in,
             CASE WHEN kind = 'other_out' THEN amount ELSE 0 END AS money_out,
             CASE WHEN kind = 'to_company' THEN amount ELSE 0 END AS share
      FROM site_money_entries WHERE organization_id = ${org} AND cancelled_at IS NULL
      UNION ALL
      SELECT project_id, payment_date, 0, amount, 0 FROM supplier_payments
      WHERE organization_id = ${org} AND project_id IS NOT NULL AND cancelled_at IS NULL
      UNION ALL
      SELECT project_id, expense_date, 0, amount, 0 FROM site_expenses
      WHERE organization_id = ${org} AND supplier_id IS NULL AND cancelled_at IS NULL
    )
    SELECT p.id, p.name, c.name AS client_name,
           coalesce(sum(m.money_in) FILTER (WHERE m.d < ${first}::date), 0) AS in_before,
           coalesce(sum(m.money_out) FILTER (WHERE m.d < ${first}::date), 0) AS out_before,
           coalesce(sum(m.share) FILTER (WHERE m.d < ${first}::date), 0) AS share_before,
           coalesce(sum(m.money_in) FILTER (WHERE m.d >= ${first}::date AND m.d < ${next}::date), 0) AS in_month,
           coalesce(sum(m.money_out) FILTER (WHERE m.d >= ${first}::date AND m.d < ${next}::date), 0) AS out_month,
           coalesce(sum(m.share) FILTER (WHERE m.d >= ${first}::date AND m.d < ${next}::date), 0) AS share_month,
           coalesce((SELECT sum(e.amount) FROM site_expenses e WHERE e.organization_id = ${org} AND e.project_id = p.id AND e.cancelled_at IS NULL
                     AND e.expense_date >= ${first}::date AND e.expense_date < ${next}::date), 0) AS costs_month
    FROM projects p
    JOIN clients c ON c.id = p.client_id
    LEFT JOIN moves m ON m.project_id = p.id
    WHERE p.organization_id = ${org} AND p.is_construction_site
    GROUP BY p.id, p.name, c.name
    ORDER BY lower(p.name)`
  return rows.map((row) => {
    const start = row.in_before.minus(row.out_before).minus(row.share_before)
    return {
      id: row.id.toString(),
      name: row.name,
      client_name: row.client_name,
      start: money(start),
      money_in: money(row.in_month),
      money_out: money(row.out_month),
      share: money(row.share_month),
      end: money(start.plus(row.in_month).minus(row.out_month).minus(row.share_month)),
      // the receipts dated this month, paid or not
      costs: money(row.costs_month),
    }
  })
}

type BookRow = { id: bigint; name: string; kind: 'company' | 'client'; before: Prisma.Decimal; in_month: Prisma.Decimal; out_month: Prisma.Decimal; undated: number; undated_net: Prisma.Decimal }

// Each place the company keeps money, and each account held for a client. Entries with no date are
// counted from the very start - the same way their own statement lists them first - so the latest
// figures are exact and earlier months are approximate. How many there are is returned so the page says so.
export async function selectBooks(organizationId: string, first: string, next: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.$queryRaw<BookRow[]>`
    SELECT b.id, b.name, b.kind,
           coalesce(sum(CASE WHEN e.direction = 'in' THEN e.amount ELSE -e.amount END) FILTER (WHERE e.entry_date IS NULL OR e.entry_date < ${first}::date), 0) AS before,
           coalesce(sum(e.amount) FILTER (WHERE e.direction = 'in' AND e.entry_date >= ${first}::date AND e.entry_date < ${next}::date), 0) AS in_month,
           coalesce(sum(e.amount) FILTER (WHERE e.direction = 'out' AND e.entry_date >= ${first}::date AND e.entry_date < ${next}::date), 0) AS out_month,
           (count(*) FILTER (WHERE e.id IS NOT NULL AND e.entry_date IS NULL))::int AS undated,
           coalesce(sum(CASE WHEN e.direction = 'in' THEN e.amount ELSE -e.amount END) FILTER (WHERE e.entry_date IS NULL), 0) AS undated_net
    FROM account_books b
    LEFT JOIN account_book_entries e ON e.book_id = b.id AND e.cancelled_at IS NULL
    WHERE b.organization_id = ${org} AND b.is_active
    GROUP BY b.id, b.name, b.kind
    ORDER BY b.kind DESC, b.id`
  return rows.map((row) => ({
    id: row.id.toString(),
    name: row.name,
    kind: row.kind,
    start: money(row.before),
    money_in: money(row.in_month),
    money_out: money(row.out_month),
    end: money(row.before.plus(row.in_month).minus(row.out_month)),
    undated: row.undated,
    undated_net: money(row.undated_net),
  }))
}

type SupplierRow = { id: bigint; name: string; billed_before: Prisma.Decimal; paid_before: Prisma.Decimal; billed_month: Prisma.Decimal; paid_month: Prisma.Decimal }

// What each supplier was owed at the start, what they billed and were paid in the month, and the end
export async function selectSuppliers(organizationId: string, first: string, next: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.$queryRaw<SupplierRow[]>`
    WITH lines AS (
      SELECT supplier_id, expense_date AS d, amount AS billed, 0::numeric AS paid FROM site_expenses
      WHERE organization_id = ${org} AND supplier_id IS NOT NULL AND cancelled_at IS NULL
      UNION ALL
      SELECT supplier_id, payment_date, 0, amount FROM supplier_payments WHERE organization_id = ${org} AND cancelled_at IS NULL
    )
    SELECT s.id, s.name,
           coalesce(sum(l.billed) FILTER (WHERE l.d < ${first}::date), 0) AS billed_before,
           coalesce(sum(l.paid) FILTER (WHERE l.d < ${first}::date), 0) AS paid_before,
           coalesce(sum(l.billed) FILTER (WHERE l.d >= ${first}::date AND l.d < ${next}::date), 0) AS billed_month,
           coalesce(sum(l.paid) FILTER (WHERE l.d >= ${first}::date AND l.d < ${next}::date), 0) AS paid_month
    FROM suppliers s LEFT JOIN lines l ON l.supplier_id = s.id
    WHERE s.organization_id = ${org}
    GROUP BY s.id, s.name
    ORDER BY lower(s.name)`
  return rows.map((row) => {
    const start = row.billed_before.minus(row.paid_before)
    return {
      id: row.id.toString(),
      name: row.name,
      start: money(start),
      billed: money(row.billed_month),
      paid: money(row.paid_month),
      end: money(start.plus(row.billed_month).minus(row.paid_month)),
    }
  })
}

type ReceiptRow = { id: bigint; expense_date: Date; amount: Prisma.Decimal; supplier_name: string | null; project_id: bigint; project_name: string; division_id: bigint; division_name: string }

// Receipts entered in the app, dated in the month, that still have no photo or PDF
export async function selectMissingInMonth(organizationId: string, first: string, next: string) {
  const rows = await prisma.$queryRaw<ReceiptRow[]>`
    SELECT e.id, e.expense_date, e.amount, s.name AS supplier_name, e.project_id, p.name AS project_name, e.division_id, d.name AS division_name
    FROM site_expenses e
    JOIN projects p ON p.id = e.project_id
    JOIN site_divisions d ON d.id = e.division_id
    LEFT JOIN suppliers s ON s.id = e.supplier_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.cancelled_at IS NULL AND e.import_batch IS NULL
      AND e.expense_date >= ${first}::date AND e.expense_date < ${next}::date
      AND NOT EXISTS (SELECT 1 FROM site_expense_files f WHERE f.site_expense_id = e.id)
    ORDER BY e.expense_date, e.id`
  return rows.map(receiptLine)
}

// Two receipts that could be the same one entered twice: the same supplier, site, division and amount
// within three days of each other, at least one of them dated in the month. Only the later one is listed.
export async function selectTwins(organizationId: string, first: string, next: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.$queryRaw<(ReceiptRow & { other_date: Date })[]>`
    SELECT e.id, e.expense_date, e.amount, s.name AS supplier_name, e.project_id, p.name AS project_name, e.division_id, d.name AS division_name,
           o.expense_date AS other_date
    FROM site_expenses e
    JOIN site_expenses o ON o.organization_id = e.organization_id AND o.supplier_id = e.supplier_id AND o.project_id = e.project_id
         AND o.division_id = e.division_id AND o.amount = e.amount AND o.cancelled_at IS NULL
         AND (o.expense_date, o.id) < (e.expense_date, e.id) AND e.expense_date - o.expense_date <= 3
    JOIN projects p ON p.id = e.project_id
    JOIN site_divisions d ON d.id = e.division_id
    JOIN suppliers s ON s.id = e.supplier_id
    WHERE e.organization_id = ${org} AND e.cancelled_at IS NULL
      AND e.expense_date >= ${first}::date AND e.expense_date < ${next}::date
    ORDER BY e.expense_date, e.id`
  // a receipt with several look-alikes before it is still one line
  const seen = new Set<string>()
  return rows.filter((row) => !seen.has(row.id.toString()) && seen.add(row.id.toString())).map((row) => ({ ...receiptLine(row), other_date: dateOnly(row.other_date) }))
}

function receiptLine(row: ReceiptRow) {
  return {
    id: row.id.toString(),
    date: dateOnly(row.expense_date),
    amount: row.amount.toFixed(2),
    who: row.supplier_name,
    site_id: row.project_id.toString(),
    division_id: row.division_id.toString(),
    where: `${row.project_name} · ${row.division_name}`,
  }
}

type CancelledRow = { what: string; d: Date | null; amount: Prisma.Decimal; label: string | null; reason: string | null }

// Everything dated in the month that was cancelled, with the reason given
export async function selectCancelled(organizationId: string, first: string, next: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.$queryRaw<CancelledRow[]>`
    SELECT * FROM (
      SELECT 'Receipt' AS what, e.expense_date AS d, e.amount, coalesce(s.name, p.name) AS label, e.cancel_reason AS reason
      FROM site_expenses e JOIN projects p ON p.id = e.project_id LEFT JOIN suppliers s ON s.id = e.supplier_id
      WHERE e.organization_id = ${org} AND e.cancelled_at IS NOT NULL
      UNION ALL
      SELECT 'Payment', sp.payment_date, sp.amount, s.name, sp.cancel_reason
      FROM supplier_payments sp JOIN suppliers s ON s.id = sp.supplier_id
      WHERE sp.organization_id = ${org} AND sp.cancelled_at IS NOT NULL AND sp.site_expense_id IS NULL
      UNION ALL
      SELECT 'Site money', m.entry_date, m.amount, p.name, m.cancel_reason
      FROM site_money_entries m JOIN projects p ON p.id = m.project_id
      WHERE m.organization_id = ${org} AND m.cancelled_at IS NOT NULL
      UNION ALL
      SELECT 'Money entry', e.entry_date, e.amount, b.name, e.cancel_reason
      FROM account_book_entries e JOIN account_books b ON b.id = e.book_id
      WHERE e.organization_id = ${org} AND e.cancelled_at IS NOT NULL AND e.site_money_entry_id IS NULL
    ) x
    WHERE d >= ${first}::date AND d < ${next}::date
    ORDER BY d, what`
  return rows.map((row) => ({ what: row.what, date: row.d ? dateOnly(row.d) : null, amount: row.amount.toFixed(2), label: row.label, reason: row.reason }))
}
