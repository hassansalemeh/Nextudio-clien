import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { type Db, compareNames, dateOnly, money, toDate, zero } from './lookups'

export type BookKind = 'company' | 'client'

// Every book with what went in, what went out and how many entries it holds (cancelled ones never count)
export async function selectBooks(organizationId: string) {
  const org = BigInt(organizationId)
  const [books, sums] = await Promise.all([
    prisma.account_books.findMany({ where: { organization_id: org, is_active: true }, select: { id: true, name: true, kind: true, client_name: true } }),
    prisma.account_book_entries.groupBy({ by: ['book_id', 'direction'], where: { organization_id: org, cancelled_at: null }, _sum: { amount: true }, _count: { _all: true } }),
  ])
  return books
    // the company's own places first, then the accounts held for clients; each group A to Z
    .sort((a, b) => (a.kind === b.kind ? compareNames(a.name, b.name) : a.kind > b.kind ? -1 : 1))
    .map((book) => {
      const mine = sums.filter((row) => row.book_id === book.id)
      const total = (direction: string) => mine.filter((row) => row.direction === direction).reduce((sum, row) => sum.plus(row._sum.amount ?? 0), zero())
      return {
        id: book.id.toString(),
        name: book.name,
        kind: book.kind as BookKind,
        client_name: book.client_name,
        money_in: money(total('in')),
        money_out: money(total('out')),
        balance: money(total('in').minus(total('out'))),
        entries: mine.reduce((count, row) => count + row._count._all, 0),
      }
    })
}

export async function selectBook(db: Db, organizationId: string, bookId: string) {
  const row = await db.account_books.findFirst({ where: { id: BigInt(bookId), organization_id: BigInt(organizationId) }, select: { id: true, name: true, kind: true, client_name: true } })
  return row ? { id: row.id.toString(), name: row.name, kind: row.kind as BookKind, client_name: row.client_name } : null
}

export async function insertBook(organizationId: string, input: { name: string; kind: BookKind; client_name: string | null }) {
  const row = await prisma.account_books.create({
    data: { organization_id: BigInt(organizationId), name: input.name.trim(), kind: input.kind, client_name: input.kind === 'client' ? input.client_name : null },
    select: { id: true },
  })
  return row.id.toString()
}

const ENTRY_SELECT = { id: true, direction: true, amount: true, entry_date: true, description: true, category: true, cancelled_at: true, cancel_reason: true, book_id: true, site_money_entry_id: true } satisfies Prisma.account_book_entriesSelect

// Statement order: loaded lines that had no date first (in their sheet's order), then by date; inside
// one day the loaded order, then the order they were typed in.
const STATEMENT_ORDER: Prisma.account_book_entriesOrderByWithRelationInput[] = [
  { entry_date: { sort: 'asc', nulls: 'first' } },
  { position: { sort: 'asc', nulls: 'last' } },
  { created_at: 'asc' },
  { id: 'asc' },
]

type EntryRow = Prisma.account_book_entriesGetPayload<{ select: typeof ENTRY_SELECT }>

const entryOut = (row: EntryRow) => ({
  id: row.id.toString(),
  direction: row.direction as 'in' | 'out',
  amount: money(row.amount),
  date: row.entry_date ? dateOnly(row.entry_date) : null,
  description: row.description,
  category: row.category,
  cancelled_at: row.cancelled_at,
  cancel_reason: row.cancel_reason,
})

export async function selectBookEntries(organizationId: string, bookId: string) {
  const rows = await prisma.account_book_entries.findMany({ where: { organization_id: BigInt(organizationId), book_id: BigInt(bookId) }, select: ENTRY_SELECT, orderBy: STATEMENT_ORDER })
  return rows.map(entryOut)
}

export type EntryValues = { direction: 'in' | 'out'; amount: number; entry_date: string; description: string; category: string | null }

export async function insertEntry(tx: Prisma.TransactionClient, organizationId: string, bookId: string, input: EntryValues, userId: string) {
  await tx.account_book_entries.create({
    data: {
      organization_id: BigInt(organizationId),
      book_id: BigInt(bookId),
      direction: input.direction,
      amount: input.amount,
      entry_date: toDate(input.entry_date),
      description: input.description,
      category: input.category,
      created_by_user_id: BigInt(userId),
    },
  })
}

export async function selectEntryState(tx: Prisma.TransactionClient, organizationId: string, entryId: string) {
  const row = await tx.account_book_entries.findFirst({ where: { id: BigInt(entryId), organization_id: BigInt(organizationId) }, select: { cancelled_at: true, book_id: true, site_money_entry_id: true } })
  return row ? { cancelled_at: row.cancelled_at, book_id: row.book_id.toString(), from_site: row.site_money_entry_id !== null } : null
}

// Cancels it only if it is not cancelled yet, and says whether it did: when two people cancel the same
// entry at the same moment, the database lets exactly one of them through
export async function updateEntryCancelled(tx: Prisma.TransactionClient, organizationId: string, entryId: string, userId: string, reason: string) {
  const result = await tx.account_book_entries.updateMany({
    where: { id: BigInt(entryId), organization_id: BigInt(organizationId), cancelled_at: null },
    data: { cancelled_at: new Date(), cancelled_by: BigInt(userId), cancel_reason: reason },
  })
  return result.count === 1
}

// Every entry of the company's own money, all places together, in date order
export async function selectCompanyEntries(organizationId: string) {
  const org = BigInt(organizationId)
  const places = await prisma.account_books.findMany({ where: { organization_id: org, kind: 'company', is_active: true }, select: { id: true, name: true } })
  if (places.length === 0) return []
  const names = new Map(places.map((place) => [place.id.toString(), place.name]))
  const rows = await prisma.account_book_entries.findMany({ where: { organization_id: org, book_id: { in: places.map((place) => place.id) } }, select: ENTRY_SELECT, orderBy: STATEMENT_ORDER })
  return rows.map((row) => ({
    ...entryOut(row),
    place_id: row.book_id.toString(),
    place_name: names.get(row.book_id.toString()) ?? '',
    // it is the company's share from a site: it is cancelled on that site, not here
    from_site: row.site_money_entry_id !== null,
  }))
}
