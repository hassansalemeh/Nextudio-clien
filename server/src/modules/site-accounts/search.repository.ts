import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

// Search across everything in Site Accounts, for one company only. The text is matched as plain
// text anywhere in a name or note (so % and _ are not wildcards); a number also matches amounts.

const dateOnly = (value: Date) => value.toISOString().slice(0, 10)
const like = (text: string) => `%${text.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`)}%`
const LIMIT = 8

export async function searchSuppliers(organizationId: string, text: string) {
  const rows = await prisma.$queryRaw<{ id: bigint; name: string; trade: string | null }[]>`
    SELECT id, name, trade FROM suppliers
    WHERE organization_id = ${BigInt(organizationId)}
      AND (lower(name) LIKE ${like(text)} ESCAPE '\\' OR lower(coalesce(trade, '')) LIKE ${like(text)} ESCAPE '\\')
    ORDER BY lower(name) LIMIT ${LIMIT}`
  return rows.map((row) => ({ id: row.id.toString(), name: row.name, trade: row.trade }))
}

export async function searchSites(organizationId: string, text: string) {
  const rows = await prisma.$queryRaw<{ id: bigint; name: string; client_name: string }[]>`
    SELECT p.id, p.name, c.name AS client_name
    FROM projects p JOIN clients c ON c.id = p.client_id
    WHERE p.organization_id = ${BigInt(organizationId)} AND p.is_construction_site
      AND (lower(p.name) LIKE ${like(text)} ESCAPE '\\' OR lower(c.name) LIKE ${like(text)} ESCAPE '\\')
    ORDER BY lower(p.name) LIMIT ${LIMIT}`
  return rows.map((row) => ({ id: row.id.toString(), name: row.name, client_name: row.client_name }))
}

type ReceiptRow = {
  id: bigint
  expense_date: Date
  amount: Prisma.Decimal
  note: string | null
  reference: string | null
  supplier_name: string | null
  project_id: bigint
  project_name: string
  division_id: bigint
  division_name: string
  cancelled: boolean
}

// Receipts by what they were for, their number, their division, or their exact amount
export async function searchReceipts(organizationId: string, text: string, amount: number | null) {
  const rows = await prisma.$queryRaw<ReceiptRow[]>`
    SELECT e.id, e.expense_date, e.amount, e.note, e.reference, s.name AS supplier_name,
           e.project_id, p.name AS project_name, e.division_id, d.name AS division_name, e.cancelled_at IS NOT NULL AS cancelled
    FROM site_expenses e
    JOIN projects p ON p.id = e.project_id
    JOIN site_divisions d ON d.id = e.division_id
    LEFT JOIN suppliers s ON s.id = e.supplier_id
    WHERE e.organization_id = ${BigInt(organizationId)}
      AND (
        lower(coalesce(e.note, '')) LIKE ${like(text)} ESCAPE '\\'
        OR lower(coalesce(e.reference, '')) LIKE ${like(text)} ESCAPE '\\'
        OR lower(d.name) LIKE ${like(text)} ESCAPE '\\'
        OR (${amount}::numeric IS NOT NULL AND e.amount = ${amount}::numeric)
      )
    ORDER BY e.expense_date DESC, e.id DESC LIMIT ${LIMIT}`
  return rows.map((row) => ({
    id: row.id.toString(),
    date: dateOnly(row.expense_date),
    amount: row.amount.toFixed(2),
    note: row.note,
    reference: row.reference,
    who: row.supplier_name,
    site_id: row.project_id.toString(),
    division_id: row.division_id.toString(),
    where: `${row.project_name} · ${row.division_name}`,
    cancelled: row.cancelled,
  }))
}

type EntryRow = { id: bigint; entry_date: Date | null; amount: Prisma.Decimal; direction: 'in' | 'out'; description: string; category: string | null; book_id: bigint; book_name: string; book_kind: 'company' | 'client'; cancelled: boolean }

// The company's own money and money held for clients: by what it was, who it was for, or the amount
export async function searchMoneyEntries(organizationId: string, text: string, amount: number | null) {
  const rows = await prisma.$queryRaw<EntryRow[]>`
    SELECT e.id, e.entry_date, e.amount, e.direction, e.description, e.category, b.id AS book_id, b.name AS book_name, b.kind AS book_kind,
           e.cancelled_at IS NOT NULL AS cancelled
    FROM account_book_entries e JOIN account_books b ON b.id = e.book_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND b.is_active
      AND (
        lower(e.description) LIKE ${like(text)} ESCAPE '\\'
        OR lower(coalesce(e.category, '')) LIKE ${like(text)} ESCAPE '\\'
        OR (${amount}::numeric IS NOT NULL AND e.amount = ${amount}::numeric)
      )
    ORDER BY e.entry_date DESC NULLS LAST, e.id DESC LIMIT ${LIMIT}`
  return rows.map((row) => ({
    id: row.id.toString(),
    date: row.entry_date ? dateOnly(row.entry_date) : null,
    amount: row.amount.toFixed(2),
    direction: row.direction,
    description: row.description,
    category: row.category,
    place_id: row.book_id.toString(),
    place_name: row.book_name,
    kind: row.book_kind,
    cancelled: row.cancelled,
  }))
}

type SiteMoneyRow = { id: bigint; entry_date: Date; amount: Prisma.Decimal; kind: string; note: string | null; project_id: bigint; project_name: string; cancelled: boolean }

// Client payments and the company's share on a site: by their note or amount
export async function searchSiteMoney(organizationId: string, text: string, amount: number | null) {
  const rows = await prisma.$queryRaw<SiteMoneyRow[]>`
    SELECT m.id, m.entry_date, m.amount, m.kind, m.note, m.project_id, p.name AS project_name, m.cancelled_at IS NOT NULL AS cancelled
    FROM site_money_entries m JOIN projects p ON p.id = m.project_id
    WHERE m.organization_id = ${BigInt(organizationId)}
      AND (lower(coalesce(m.note, '')) LIKE ${like(text)} ESCAPE '\\' OR (${amount}::numeric IS NOT NULL AND m.amount = ${amount}::numeric))
    ORDER BY m.entry_date DESC, m.id DESC LIMIT ${LIMIT}`
  return rows.map((row) => ({
    id: row.id.toString(),
    date: dateOnly(row.entry_date),
    amount: row.amount.toFixed(2),
    kind: row.kind,
    note: row.note,
    site_id: row.project_id.toString(),
    site_name: row.project_name,
    cancelled: row.cancelled,
  }))
}

// For the Suppliers page filters: the sites each supplier has bills on, and the date of their latest bill
export async function selectSuppliersSites(organizationId: string) {
  const rows = await prisma.$queryRaw<{ supplier_id: bigint; project_name: string; last_date: Date }[]>`
    SELECT e.supplier_id, p.name AS project_name, max(e.expense_date) AS last_date
    FROM site_expenses e JOIN projects p ON p.id = e.project_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.supplier_id IS NOT NULL AND e.cancelled_at IS NULL
    GROUP BY e.supplier_id, p.name`
  return rows.map((row) => ({ supplier_id: row.supplier_id.toString(), site: row.project_name, last_date: dateOnly(row.last_date) }))
}
