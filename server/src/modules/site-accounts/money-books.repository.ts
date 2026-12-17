import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

type Db = typeof prisma | Prisma.TransactionClient

const money = (value: Prisma.Decimal) => value.toFixed(2)
const dateOnly = (value: Date) => value.toISOString().slice(0, 10)

export type BookKind = 'company' | 'client'
type BookRow = { id: bigint; name: string; kind: BookKind; client_name: string | null; money_in: Prisma.Decimal; money_out: Prisma.Decimal; entries: number }

const bookOut = (row: BookRow) => ({
  id: row.id.toString(),
  name: row.name,
  kind: row.kind,
  client_name: row.client_name,
  money_in: money(row.money_in),
  money_out: money(row.money_out),
  balance: money(row.money_in.minus(row.money_out)),
  entries: row.entries,
})

// Every book with what went in, what went out and how many entries it holds (cancelled ones never count)
export async function selectBooks(organizationId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.$queryRaw<BookRow[]>`
    SELECT b.id, b.name, b.kind, b.client_name,
           coalesce(sum(e.amount) FILTER (WHERE e.direction = 'in'), 0)::numeric(14,2) AS money_in,
           coalesce(sum(e.amount) FILTER (WHERE e.direction = 'out'), 0)::numeric(14,2) AS money_out,
           count(e.id)::int AS entries
    FROM account_books b
    LEFT JOIN account_book_entries e ON e.book_id = b.id AND e.cancelled_at IS NULL
    WHERE b.organization_id = ${org} AND b.is_active
    GROUP BY b.id
    ORDER BY b.kind DESC, lower(b.name)`
  return rows.map(bookOut)
}

export async function selectBook(db: Db, organizationId: string, bookId: string) {
  const rows = await db.$queryRaw<{ id: bigint; name: string; kind: BookKind; client_name: string | null }[]>`
    SELECT id, name, kind, client_name FROM account_books
    WHERE id = ${BigInt(bookId)} AND organization_id = ${BigInt(organizationId)}`
  const row = rows[0]
  return row ? { id: row.id.toString(), name: row.name, kind: row.kind, client_name: row.client_name } : null
}

export async function insertBook(organizationId: string, input: { name: string; kind: BookKind; client_name: string | null }) {
  const rows = await prisma.$queryRaw<{ id: bigint }[]>`
    INSERT INTO account_books (organization_id, name, kind, client_name)
    VALUES (${BigInt(organizationId)}, ${input.name.trim()}, ${input.kind}, ${input.kind === 'client' ? input.client_name : null})
    RETURNING id`
  return rows[0].id.toString()
}

type EntryRow = {
  id: bigint
  direction: 'in' | 'out'
  amount: Prisma.Decimal
  entry_date: Date | null
  description: string
  category: string | null
  cancelled_at: Date | null
  cancel_reason: string | null
}

// A book's entries in statement order: loaded lines that had no date first (in their sheet's order),
// then by date; inside one day the loaded order, then the order they were typed in.
export async function selectBookEntries(organizationId: string, bookId: string) {
  const rows = await prisma.$queryRaw<EntryRow[]>`
    SELECT id, direction, amount, entry_date, description, category, cancelled_at, cancel_reason
    FROM account_book_entries
    WHERE organization_id = ${BigInt(organizationId)} AND book_id = ${BigInt(bookId)}
    ORDER BY entry_date NULLS FIRST, position NULLS LAST, created_at, id`
  return rows.map((row) => ({
    id: row.id.toString(),
    direction: row.direction,
    amount: money(row.amount),
    date: row.entry_date ? dateOnly(row.entry_date) : null,
    description: row.description,
    category: row.category,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
  }))
}

export type EntryValues = { direction: 'in' | 'out'; amount: number; entry_date: string; description: string; category: string | null }

export async function insertEntry(tx: Prisma.TransactionClient, organizationId: string, bookId: string, input: EntryValues, userId: string) {
  await tx.$executeRaw`
    INSERT INTO account_book_entries (organization_id, book_id, direction, amount, entry_date, description, category, created_by_user_id)
    VALUES (${BigInt(organizationId)}, ${BigInt(bookId)}, ${input.direction}, ${input.amount}, ${input.entry_date}::date,
            ${input.description}, ${input.category}, ${BigInt(userId)})`
}

// FOR UPDATE: two people cancelling the same entry at once must not both pass the "already cancelled?" check
export async function selectEntryForUpdate(tx: Prisma.TransactionClient, organizationId: string, entryId: string) {
  const rows = await tx.$queryRaw<{ cancelled_at: Date | null; book_id: bigint; site_money_entry_id: bigint | null }[]>`
    SELECT cancelled_at, book_id, site_money_entry_id FROM account_book_entries
    WHERE id = ${BigInt(entryId)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  return rows[0] ? { cancelled_at: rows[0].cancelled_at, book_id: rows[0].book_id.toString(), from_site: rows[0].site_money_entry_id !== null } : null
}

export async function updateEntryCancelled(tx: Prisma.TransactionClient, entryId: string, userId: string, reason: string) {
  await tx.$executeRaw`
    UPDATE account_book_entries SET cancelled_at = now(), cancelled_by = ${BigInt(userId)}, cancel_reason = ${reason}
    WHERE id = ${BigInt(entryId)}`
}

type CompanyEntryRow = EntryRow & { book_id: bigint; book_name: string; from_site: boolean }

// Every entry of the company's own money, all places together, in date order
export async function selectCompanyEntries(organizationId: string) {
  const rows = await prisma.$queryRaw<CompanyEntryRow[]>`
    SELECT e.id, e.direction, e.amount, e.entry_date, e.description, e.category, e.cancelled_at, e.cancel_reason,
           b.id AS book_id, b.name AS book_name, e.site_money_entry_id IS NOT NULL AS from_site
    FROM account_book_entries e JOIN account_books b ON b.id = e.book_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND b.kind = 'company' AND b.is_active
    ORDER BY e.entry_date NULLS FIRST, e.position NULLS LAST, e.created_at, e.id`
  return rows.map((row) => ({
    id: row.id.toString(),
    direction: row.direction,
    amount: money(row.amount),
    date: row.entry_date ? dateOnly(row.entry_date) : null,
    description: row.description,
    category: row.category,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
    place_id: row.book_id.toString(),
    place_name: row.book_name,
    // it is the company's share from a site: it is cancelled on that site, not here
    from_site: row.from_site,
  }))
}
