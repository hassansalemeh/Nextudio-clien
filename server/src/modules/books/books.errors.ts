import type express from 'express'
import { postgresErrorCode, sendError } from '../../shared'

// The database's own Books rules (see the books migration) raise errors whose text starts with one of these words.
// They only fire if the program's own checks were somehow bypassed; this turns them into a clear answer instead of a 500.
function databaseMessage(err: unknown): string {
  const meta = (err as { meta?: { driverAdapterError?: { cause?: { originalMessage?: string; message?: string } } } } | undefined)?.meta
  const cause = meta?.driverAdapterError?.cause
  return `${cause?.originalMessage ?? ''} ${cause?.message ?? ''} ${(err as { message?: string } | undefined)?.message ?? ''}`
}

export function sendBooksError(res: express.Response, err: unknown, fallback: string, uniqueMessage?: string) {
  const text = databaseMessage(err)
  if (text.includes('BOOKS_PERIOD_LOCKED')) return res.status(409).json({ error: 'That date is in a locked period, so nothing in it can change' })
  if (text.includes('BOOKS_UNBALANCED')) return res.status(400).json({ error: 'The entry does not balance' })
  if (text.includes('BOOKS_IMMUTABLE')) return res.status(409).json({ error: 'Posted entries are never changed. Reverse the entry instead' })
  if (postgresErrorCode(err) === '23503') return res.status(400).json({ error: 'One of the chosen items does not exist in this company' })
  return sendError(res, err, fallback, uniqueMessage)
}
