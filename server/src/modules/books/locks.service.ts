import { prisma } from '../../db'
import { HttpError } from '../../shared'
import * as locksRepository from './locks.repository'

// Month close. Two locks work together: everything on or before organizations.books_locked_through (the imported
// history) is locked for good, and after that each month is locked on its own once its statements are matched.
// What a lock means - no entry in it can be posted, reversed or changed - is enforced in posting.ts and again by
// the database itself.

const monthStartOf = (month: string) => `${month}-01`

export async function loadLocks(organizationId: string) {
  return locksRepository.selectLockState(organizationId)
}

// The months that are still open, oldest first: from the first day after the locked history to this month, without
// the months locked on their own. Each with its number of lines and the company's money in and money out, as the
// dashboard counts them.
export async function openMonths(organizationId: string, moneyOfYear: (year: number) => Promise<{ month: string; in: string; out: string }[]>) {
  const state = await locksRepository.selectLockState(organizationId)
  const today = new Date().toISOString().slice(0, 10)
  const firstOpenDay = state.locked_through === null ? null : new Date(Date.parse(`${state.locked_through}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)
  const counts = await locksRepository.selectLineCountsByMonth(organizationId, firstOpenDay)
  const first = (firstOpenDay ?? [...counts.keys()].sort()[0] ?? today).slice(0, 7)
  const locked = new Set(state.months.map((row) => row.month))
  const months: string[] = []
  for (let month = first > today.slice(0, 7) ? today.slice(0, 7) : first; month <= today.slice(0, 7) && months.length < 120; ) {
    months.push(month)
    const [year, index] = month.split('-').map(Number)
    month = index === 12 ? `${year + 1}-01` : `${year}-${String(index + 1).padStart(2, '0')}`
  }
  const money = new Map<string, { in: string; out: string }>()
  for (const year of new Set(months.map((month) => Number(month.slice(0, 4))))) for (const row of await moneyOfYear(year)) money.set(row.month, row)
  return months.filter((month) => !locked.has(month)).map((month) => ({ month, lines: counts.get(month) ?? 0, money_in: money.get(month)?.in ?? '0.00', money_out: money.get(month)?.out ?? '0.00' }))
}

// What every screen needs to know about the calendar of the books, read fast: the locked history, the months locked
// on their own, and the last day of the imported, closed books (null: none imported).
export async function calendar(organizationId: string) {
  const org = BigInt(organizationId)
  const company = await prisma.organizations.findUniqueOrThrow({ where: { id: org }, select: { books_locked_through: true } })
  const months = await prisma.books_month_locks.findMany({ where: { organization_id: org, unlocked_at: null }, select: { month: true } })
  const history = await prisma.books_entries.aggregate({ where: { organization_id: org, source_part: 'history' }, _max: { entry_date: true } })
  const day = (date: Date | null) => (date === null ? null : date.toISOString().slice(0, 10))
  return { locked_through: day(company.books_locked_through), months: [...new Set(months.map((row) => day(row.month)!.slice(0, 7)))].sort(), history_end: day(history._max.entry_date) }
}

export async function lockMonth(organizationId: string, month: string, userId: string, confirmUnmatched: boolean) {
  const monthStart = monthStartOf(month)
  await prisma.$transaction(async (tx) => {
    const { monthEnd, isOver } = await locksRepository.selectMonthFacts(tx, monthStart)
    if (!isOver) throw new HttpError(400, 'A month can only be locked once it is over')
    const state = await locksRepository.selectLockState(organizationId, tx)
    if (state.locked_through !== null && monthEnd <= state.locked_through) throw new HttpError(400, 'That month is already locked: it is before the start of the books')
    if (await locksRepository.selectActiveMonthLock(tx, organizationId, monthStart)) throw new HttpError(400, 'That month is already locked')
    const unmatched = await locksRepository.countUnmatchedStatementLines(tx, organizationId, monthStart, monthEnd)
    if (unmatched > 0 && !confirmUnmatched) {
      throw new HttpError(409, `${unmatched} statement line${unmatched === 1 ? ' is' : 's are'} not matched yet in ${month}. Match them first, or confirm to lock anyway`)
    }
    await locksRepository.insertMonthLock(tx, organizationId, monthStart, userId)
    await locksRepository.insertLockLog(tx, organizationId, userId, { action: 'lock', month: monthStart, reason: unmatched > 0 ? `Locked with ${unmatched} statement line${unmatched === 1 ? '' : 's'} not matched` : null })
  })
  return locksRepository.selectLockState(organizationId)
}

// Reopening a month needs a written reason. The lock's row keeps who opened it, when and why, and the lock log
// gets one more line that can never be changed.
export async function reopenMonth(organizationId: string, month: string, userId: string, reason: string) {
  await prisma.$transaction(async (tx) => {
    const lock = await locksRepository.selectActiveMonthLock(tx, organizationId, monthStartOf(month))
    if (!lock) throw new HttpError(404, 'That month is not locked')
    await locksRepository.updateMonthLockOpened(tx, lock.id, userId, reason)
    await locksRepository.insertLockLog(tx, organizationId, userId, { action: 'reopen', month: monthStartOf(month), reason })
  })
  return locksRepository.selectLockState(organizationId)
}

// The start of the books: everything dated up to `date` is locked (null: nothing is). The admin can set it freely
// until an import has loaded the history; after that it only moves forward, so loaded history stays locked.
export async function moveLockedThrough(organizationId: string, date: string | null, userId: string) {
  await prisma.$transaction(async (tx) => {
    if (date !== null && !(await locksRepository.selectDateNotInFuture(tx, date))) throw new HttpError(400, 'The lock date cannot be in the future')
    const state = await locksRepository.selectLockState(organizationId, tx)
    const imported = (await tx.books_import_batches.count({ where: { organization_id: BigInt(organizationId) } })) > 0
    if (imported && state.locked_through !== null && (date === null || date < state.locked_through)) {
      throw new HttpError(400, `The imported history is locked through ${state.locked_through}; the start date can only move forward`)
    }
    await locksRepository.updateLockedThrough(tx, organizationId, date)
    await locksRepository.insertLockLog(tx, organizationId, userId, { action: 'start_date', locked_through: date, reason: date === null ? 'Start date removed' : null })
  })
  return locksRepository.selectLockState(organizationId)
}
