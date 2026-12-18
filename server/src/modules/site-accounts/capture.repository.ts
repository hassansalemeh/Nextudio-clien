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
