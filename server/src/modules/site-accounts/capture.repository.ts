import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

// What the company's own history says about a name. Everything here is scoped to one company:
// what one company does never informs another's suggestions.

// Where this supplier's earlier receipts were filed: each site + division pair, how often, and when last
export async function selectSupplierHistory(organizationId: string, supplierId: string) {
  const rows = await prisma.$queryRaw<{ project_id: bigint; project_name: string; division_id: bigint; division_name: string; times: number; last_date: Date }[]>`
    SELECT e.project_id, p.name AS project_name, e.division_id, d.name AS division_name, count(*)::int AS times, max(e.expense_date) AS last_date
    FROM site_expenses e
    JOIN projects p ON p.id = e.project_id
    JOIN site_divisions d ON d.id = e.division_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.supplier_id = ${BigInt(supplierId)} AND e.cancelled_at IS NULL
      AND p.is_construction_site AND d.is_active
    GROUP BY e.project_id, p.name, e.division_id, d.name`
  return rows.map((row) => ({
    site_id: row.project_id.toString(),
    site_name: row.project_name,
    division_id: row.division_id.toString(),
    division_name: row.division_name,
    times: row.times,
    last_date: row.last_date.toISOString().slice(0, 10),
  }))
}

// The company's own money: earlier entries that name this person (in what it was, or who it was for),
// per place and direction
export async function selectCompanyHistory(organizationId: string, who: string) {
  // the name is matched as plain text: % and _ in it must not act as wildcards
  const pattern = `%${who.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`)}%`
  const rows = await prisma.$queryRaw<{ book_id: bigint; book_name: string; direction: 'in' | 'out'; times: number }[]>`
    SELECT b.id AS book_id, b.name AS book_name, e.direction, count(*)::int AS times
    FROM account_book_entries e JOIN account_books b ON b.id = e.book_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND b.kind = 'company' AND b.is_active AND e.cancelled_at IS NULL
      AND e.site_money_entry_id IS NULL
      AND (lower(e.description) LIKE ${pattern} ESCAPE '\\' OR lower(coalesce(e.category, '')) = ${who.toLowerCase()})
    GROUP BY b.id, b.name, e.direction`
  return rows.map((row) => ({ place_id: row.book_id.toString(), place_name: row.book_name, direction: row.direction, times: row.times }))
}

export type Db = typeof prisma | Prisma.TransactionClient

const dateOnly = (value: Date) => value.toISOString().slice(0, 10)

// ---- the safety net: is this already in, or is it the paper for something already in? ----

type ReceiptMatchRow = {
  id: bigint
  expense_date: Date
  amount: Prisma.Decimal
  reference: string | null
  supplier_name: string | null
  project_name: string
  division_name: string
  has_file: boolean
  same_number: boolean
}

// Receipts that could be the same as the one being added: the same supplier (or, like it, none) and
// either the same receipt number, or the same amount within a week of its date. Cancelled ones never count.
export async function selectReceiptMatches(organizationId: string, input: { supplier_id: string | null; amount: number; date: string; reference: string | null }) {
  const supplier = input.supplier_id === null ? null : BigInt(input.supplier_id)
  const reference = input.reference?.trim().toLowerCase() || null
  const rows = await prisma.$queryRaw<ReceiptMatchRow[]>`
    SELECT e.id, e.expense_date, e.amount, e.reference, s.name AS supplier_name, p.name AS project_name, d.name AS division_name,
           EXISTS (SELECT 1 FROM site_expense_files f WHERE f.site_expense_id = e.id) AS has_file,
           (${reference}::text IS NOT NULL AND lower(trim(coalesce(e.reference, ''))) = ${reference}::text) AS same_number
    FROM site_expenses e
    JOIN projects p ON p.id = e.project_id
    JOIN site_divisions d ON d.id = e.division_id
    LEFT JOIN suppliers s ON s.id = e.supplier_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.cancelled_at IS NULL
      AND e.supplier_id IS NOT DISTINCT FROM ${supplier}::bigint
      AND (
        (${reference}::text IS NOT NULL AND ${supplier}::bigint IS NOT NULL AND lower(trim(coalesce(e.reference, ''))) = ${reference}::text)
        OR (e.amount = ${input.amount} AND e.expense_date BETWEEN ${input.date}::date - 7 AND ${input.date}::date + 7)
      )
    ORDER BY same_number DESC, abs(e.expense_date - ${input.date}::date), e.id DESC
    LIMIT 3`
  return rows.map((row) => ({
    id: row.id.toString(),
    date: dateOnly(row.expense_date),
    amount: row.amount.toFixed(2),
    reference: row.reference,
    who: row.supplier_name,
    where: `${row.project_name} · ${row.division_name}`,
    has_file: row.has_file,
    same_number: row.same_number,
  }))
}

// The company's own money: the same amount, same direction, same place, naming the same person,
// within three days
export async function selectCompanyMatches(organizationId: string, input: { place_id: string; direction: 'in' | 'out'; amount: number; date: string; who: string }) {
  const pattern = `%${input.who.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`)}%`
  const rows = await prisma.$queryRaw<{ id: bigint; entry_date: Date; amount: Prisma.Decimal; description: string; book_name: string }[]>`
    SELECT e.id, e.entry_date, e.amount, e.description, b.name AS book_name
    FROM account_book_entries e JOIN account_books b ON b.id = e.book_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.cancelled_at IS NULL AND e.book_id = ${BigInt(input.place_id)}
      AND e.direction = ${input.direction} AND e.amount = ${input.amount}
      AND e.entry_date BETWEEN ${input.date}::date - 3 AND ${input.date}::date + 3
      AND (lower(coalesce(e.category, '')) = ${input.who.toLowerCase()} OR lower(e.description) LIKE ${pattern} ESCAPE '\\')
    ORDER BY abs(e.entry_date - ${input.date}::date), e.id DESC
    LIMIT 3`
  return rows.map((row) => ({ id: row.id.toString(), date: dateOnly(row.entry_date), amount: row.amount.toFixed(2), reference: null, who: row.description, where: row.book_name, has_file: false, same_number: false }))
}

// A client payment into a site: the same amount into the same site within three days
export async function selectClientInMatches(organizationId: string, input: { site_id: string; amount: number; date: string }) {
  const rows = await prisma.$queryRaw<{ id: bigint; entry_date: Date; amount: Prisma.Decimal; note: string | null; project_name: string }[]>`
    SELECT m.id, m.entry_date, m.amount, m.note, p.name AS project_name
    FROM site_money_entries m JOIN projects p ON p.id = m.project_id
    WHERE m.organization_id = ${BigInt(organizationId)} AND m.cancelled_at IS NULL AND m.kind = 'client_in'
      AND m.project_id = ${BigInt(input.site_id)} AND m.amount = ${input.amount}
      AND m.entry_date BETWEEN ${input.date}::date - 3 AND ${input.date}::date + 3
    ORDER BY abs(m.entry_date - ${input.date}::date), m.id DESC
    LIMIT 3`
  return rows.map((row) => ({ id: row.id.toString(), date: dateOnly(row.entry_date), amount: row.amount.toFixed(2), reference: null, who: row.note, where: row.project_name, has_file: false, same_number: false }))
}

type MissingRow = { id: bigint; expense_date: Date; amount: Prisma.Decimal; supplier_name: string | null; project_name: string; division_name: string; note: string | null; days: number }

// Receipts entered through the app that still have no photo or PDF. Loaded history is left out: it
// never had files, and nobody is going to chase paper for it.
export async function selectMissingReceipts(organizationId: string) {
  const rows = await prisma.$queryRaw<MissingRow[]>`
    SELECT e.id, e.expense_date, e.amount, s.name AS supplier_name, p.name AS project_name, d.name AS division_name, e.note,
           ((now() AT TIME ZONE 'Asia/Beirut')::date - e.expense_date)::int AS days
    FROM site_expenses e
    JOIN projects p ON p.id = e.project_id
    JOIN site_divisions d ON d.id = e.division_id
    LEFT JOIN suppliers s ON s.id = e.supplier_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.cancelled_at IS NULL AND e.import_batch IS NULL
      AND NOT EXISTS (SELECT 1 FROM site_expense_files f WHERE f.site_expense_id = e.id)
    ORDER BY e.expense_date, e.id`
  return rows.map((row) => ({
    id: row.id.toString(),
    date: dateOnly(row.expense_date),
    amount: row.amount.toFixed(2),
    who: row.supplier_name,
    where: `${row.project_name} · ${row.division_name}`,
    note: row.note,
    days: row.days,
  }))
}

export async function countMissingReceipts(organizationId: string) {
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM site_expenses e
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.cancelled_at IS NULL AND e.import_batch IS NULL
      AND NOT EXISTS (SELECT 1 FROM site_expense_files f WHERE f.site_expense_id = e.id)`
  return rows[0].count
}
