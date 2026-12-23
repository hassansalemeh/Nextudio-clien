import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { dateInput, dateOnly, type Db } from './books.shared'

export async function selectLockState(organizationId: string, db: Db = prisma) {
  const org = BigInt(organizationId)
  const company = await db.organizations.findUniqueOrThrow({
    where: { id: org },
    select: { books_locked_through: true, site_accounts_archived_at: true },
  })
  const locks = await db.books_month_locks.findMany({ where: { organization_id: org }, orderBy: [{ month: 'desc' }, { id: 'desc' }] })
  return {
    locked_through: company.books_locked_through === null ? null : dateOnly(company.books_locked_through),
    site_accounts_archived: company.site_accounts_archived_at !== null,
    months: locks
      .filter((lock) => lock.unlocked_at === null)
      .map((lock) => ({ month: dateOnly(lock.month).slice(0, 7), locked_at: lock.locked_at })),
    // every lock that was opened again, with when: the record that a closed month was changed
    reopened: locks
      .filter((lock) => lock.unlocked_at !== null)
      .map((lock) => ({ month: dateOnly(lock.month).slice(0, 7), locked_at: lock.locked_at, unlocked_at: lock.unlocked_at })),
  }
}

export async function selectActiveMonthLock(tx: Db, organizationId: string, monthStart: string) {
  return tx.books_month_locks.findFirst({
    where: { organization_id: BigInt(organizationId), month: dateInput(monthStart), unlocked_at: null },
    select: { id: true },
  })
}

export async function insertMonthLock(tx: Db, organizationId: string, monthStart: string, userId: string) {
  await tx.books_month_locks.create({ data: { organization_id: BigInt(organizationId), month: dateInput(monthStart), locked_by: BigInt(userId) } })
}

// unlocked_at = now() is the database server's clock
export async function updateMonthLockOpened(tx: Prisma.TransactionClient, lockId: bigint, userId: string) {
  await tx.$executeRaw`UPDATE books_month_locks SET unlocked_at = now(), unlocked_by = ${BigInt(userId)} WHERE id = ${lockId}`
}

// Statement lines dated in the month that are neither matched to the books, added to them, nor set aside
export async function countUnmatchedStatementLines(tx: Db, organizationId: string, monthStart: string, monthEnd: string) {
  return tx.books_statement_lines.count({
    where: { organization_id: BigInt(organizationId), status: 'unmatched', line_date: { gte: dateInput(monthStart), lte: dateInput(monthEnd) } },
  })
}

// Whether the month is over, by the database server's clock, and its last day
export async function selectMonthFacts(tx: Prisma.TransactionClient, monthStart: string) {
  const rows = await tx.$queryRaw<{ month_end: Date; is_over: boolean }[]>`
    SELECT (${monthStart}::date + interval '1 month' - interval '1 day')::date AS month_end,
           (${monthStart}::date + interval '1 month')::date <= current_date AS is_over`
  return { monthEnd: dateOnly(rows[0].month_end), isOver: rows[0].is_over }
}

export async function selectDateNotInFuture(tx: Prisma.TransactionClient, date: string) {
  const rows = await tx.$queryRaw<{ ok: boolean }[]>`SELECT ${date}::date <= current_date AS ok`
  return rows[0].ok
}

export async function updateLockedThrough(tx: Db, organizationId: string, date: string | null) {
  await tx.organizations.update({ where: { id: BigInt(organizationId) }, data: { books_locked_through: date === null ? null : dateInput(date) } })
}
