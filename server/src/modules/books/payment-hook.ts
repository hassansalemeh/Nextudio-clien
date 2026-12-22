import type { Prisma } from '../../generated/prisma/client'
import { HttpError } from '../../shared'
import { dateOnly } from './books.shared'
import * as entriesRepository from './entries.repository'
import { isDateLocked, reverseEntry } from './posting'

// Called by the payments and receipts services, inside their own transaction, whenever a payment is corrected or
// cancelled. If that payment is in the books, its entry is reversed in the same transaction, so the books never keep
// a payment the Payments page no longer has. If the entry is in a locked period, the whole change is refused: a
// locked month can't change. For a company that doesn't use Books there is never an entry, and nothing happens.
export async function reverseBooksEntryForPayment(tx: Prisma.TransactionClient, organizationId: string, paymentId: string, userId: string, reason: string) {
  const live = await entriesRepository.selectLiveEntryForPayment(tx, organizationId, paymentId)
  if (!live) return
  const date = dateOnly(live.entry_date)
  if (await isDateLocked(tx, organizationId, date)) {
    throw new HttpError(409, `This payment is in the books in a locked period (${date}), so it can no longer change`)
  }
  await reverseEntry(tx, organizationId, live.id.toString(), userId, reason)
}
