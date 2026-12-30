import { Prisma } from '../../generated/prisma/client'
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
    log: (await db.books_lock_log.findMany({ where: { organization_id: org }, orderBy: { id: 'desc' }, take: 500 })).map((row) => ({
      id: row.id.toString(),
      action: row.action,
      month: row.month === null ? null : dateOnly(row.month).slice(0, 7),
      locked_through: row.locked_through === null ? null : dateOnly(row.locked_through),
      reason: row.reason,
      at: row.at,
      by: row.user_name,
    })),
    months: locks
      .filter((lock) => lock.unlocked_at === null)
      .map((lock) => ({ month: dateOnly(lock.month).slice(0, 7), locked_at: lock.locked_at })),
    // every lock that was opened again, with when: the record that a closed month was changed
    reopened: locks
      .filter((lock) => lock.unlocked_at !== null)
      .map((lock) => ({ month: dateOnly(lock.month).slice(0, 7), locked_at: lock.locked_at, unlocked_at: lock.unlocked_at, reason: lock.unlock_reason })),
  }
}

// How many lines each month holds, from a day on (YYYY-MM -> lines). Live entries only, and a line shown on a second
// account too counts once. An import can make several entries from one line of the imported books (a transfer is
// two): they count as that one line, and what those books only work out, and do not keep, is not a line.
// The fee charged on a site cost is a line of its own (the imported books keep it as one): a site cost typed in
// Books carries its fee inside its own entry, and counts as the two lines it is.
export async function selectLineCountsByMonth(organizationId: string, from: string | null, db: Db = prisma) {
  const rows = await db.$queryRaw<{ month: string; lines: bigint }[]>`
    SELECT to_char(e.entry_date, 'YYYY-MM') AS month,
      count(DISTINCT coalesce('line:' || e.source_line, 'entry:' || e.id::text))
        + count(*) FILTER (WHERE e.kind = 'money_out' AND EXISTS (SELECT 1 FROM books_entry_lines l JOIN books_accounts a ON a.id = l.account_id WHERE l.entry_id = e.id AND a.kind = 'income' AND l.credit > 0)) AS lines
    FROM books_entries e
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.reversal_of_id IS NULL AND e.reversed_at IS NULL AND NOT e.is_mirror
      AND e.source_part IS DISTINCT FROM 'calculated'
      ${from ? Prisma.sql`AND e.entry_date >= ${dateInput(from)}` : Prisma.empty}
    GROUP BY 1`
  return new Map(rows.map((row) => [row.month, Number(row.lines)]))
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
export async function updateMonthLockOpened(tx: Prisma.TransactionClient, lockId: bigint, userId: string, reason: string) {
  await tx.$executeRaw`UPDATE books_month_locks SET unlocked_at = now(), unlocked_by = ${BigInt(userId)}, unlock_reason = ${reason} WHERE id = ${lockId}`
}

// One more row in the lock log. The table only ever grows: the database refuses to change or delete its rows.
export async function insertLockLog(tx: Db, organizationId: string, userId: string, row: { action: 'lock' | 'reopen' | 'start_date'; month?: string | null; locked_through?: string | null; reason?: string | null }) {
  const user = await tx.app_users.findUnique({ where: { id: BigInt(userId) }, select: { email: true } })
  await tx.books_lock_log.create({
    data: {
      organization_id: BigInt(organizationId),
      action: row.action,
      month: row.month ? dateInput(row.month) : null,
      locked_through: row.locked_through ? dateInput(row.locked_through) : null,
      reason: row.reason ?? null,
      user_id: BigInt(userId),
      user_name: user?.email ?? null,
    },
  })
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
