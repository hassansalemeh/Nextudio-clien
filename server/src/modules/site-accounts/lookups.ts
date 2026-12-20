import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

// Small helpers shared by the Site Accounts repositories.
//
// Everything in this module goes through Prisma's model calls (findMany, groupBy, create, updateMany):
// no SQL is written by hand. The tables are read by their own columns only, and a name that lives in
// another table (a project's, a supplier's, a division's) is looked up here by id - always inside the
// same company (organization_id), so one company can never read another's names.

export type Db = typeof prisma | Prisma.TransactionClient

export const money = (value: Prisma.Decimal | null | undefined) => (value ?? new Prisma.Decimal(0)).toFixed(2)
export const zero = () => new Prisma.Decimal(0)
export const dateOnly = (value: Date) => value.toISOString().slice(0, 10)
// a calendar date ('YYYY-MM-DD') as the Date a date column holds
export const toDate = (value: string) => new Date(`${value}T00:00:00Z`)
export const addDays = (value: string, days: number) => new Date(toDate(value).getTime() + days * 86_400_000)
export const daysBetween = (a: Date, b: Date) => Math.round((a.getTime() - b.getTime()) / 86_400_000)

// Names in A-to-Z order whatever their capitals
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: false })
export const compareNames = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)

// Text typed by someone, for a "contains" filter: % and _ must be read as plain characters
export const plain = (text: string) => text.replace(/[\\%_]/g, (char) => `\\${char}`)
export const contains = (text: string) => ({ contains: plain(text), mode: 'insensitive' as const })
export const sameText = (text: string) => ({ equals: plain(text), mode: 'insensitive' as const })

const ids = (values: (bigint | null | undefined)[]) => [...new Set(values.filter((value): value is bigint => value !== null && value !== undefined))]

export async function projectsById(db: Db, organizationId: bigint, wanted: (bigint | null | undefined)[]) {
  const list = ids(wanted)
  const rows = list.length === 0 ? [] : await db.projects.findMany({ where: { organization_id: organizationId, id: { in: list } }, select: { id: true, name: true, client_id: true, is_construction_site: true } })
  return new Map(rows.map((row) => [row.id.toString(), row]))
}

export async function clientNamesById(db: Db, organizationId: bigint, wanted: (bigint | null | undefined)[]) {
  const list = ids(wanted)
  const rows = list.length === 0 ? [] : await db.clients.findMany({ where: { organization_id: organizationId, id: { in: list } }, select: { id: true, name: true } })
  return new Map(rows.map((row) => [row.id.toString(), row.name]))
}

export async function divisionsById(db: Db, organizationId: bigint, wanted: (bigint | null | undefined)[]) {
  const list = ids(wanted)
  const rows = list.length === 0 ? [] : await db.site_divisions.findMany({ where: { organization_id: organizationId, id: { in: list } }, select: { id: true, name: true, is_active: true } })
  return new Map(rows.map((row) => [row.id.toString(), row]))
}

export async function supplierNamesById(db: Db, organizationId: bigint, wanted: (bigint | null | undefined)[]) {
  const list = ids(wanted)
  const rows = list.length === 0 ? [] : await db.suppliers.findMany({ where: { organization_id: organizationId, id: { in: list } }, select: { id: true, name: true } })
  return new Map(rows.map((row) => [row.id.toString(), row.name]))
}

export async function booksById(db: Db, organizationId: bigint, wanted: (bigint | null | undefined)[]) {
  const list = ids(wanted)
  const rows = list.length === 0 ? [] : await db.account_books.findMany({ where: { organization_id: organizationId, id: { in: list } }, select: { id: true, name: true, kind: true, is_active: true } })
  return new Map(rows.map((row) => [row.id.toString(), row]))
}

// Which of these receipts have a photo or PDF (the file itself is never loaded here)
export async function receiptsWithFile(db: Db, organizationId: bigint, expenseIds: bigint[]) {
  const rows = expenseIds.length === 0 ? [] : await db.site_expense_files.findMany({ where: { organization_id: organizationId, site_expense_id: { in: expenseIds } }, select: { site_expense_id: true } })
  return new Set(rows.map((row) => row.site_expense_id.toString()))
}
