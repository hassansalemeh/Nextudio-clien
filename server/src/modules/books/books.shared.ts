import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

export type Db = typeof prisma | Prisma.TransactionClient

// Prisma returns native BigInt/Decimal/Date; the API sends ids as strings, money as "12.50" and dates as YYYY-MM-DD,
// the same shape the rest of the app's routes answer with.
export const dateOnly = (value: Date) => value.toISOString().slice(0, 10)
export const dateInput = (value: string) => new Date(`${value}T00:00:00Z`)
export const moneyText = (value: Prisma.Decimal | number) => (typeof value === 'number' ? value.toFixed(2) : value.toFixed(2))
export const idText = (value: bigint | null | undefined) => (value === null || value === undefined ? null : value.toString())
export const bigIdOrNull = (value: string | null | undefined) => (value ? BigInt(value) : null)

// Money is added up in whole cents, so 0.1 + 0.2 is exactly 0.3 and a balance check never fails on a rounding crumb.
export const cents = (amount: number | string | Prisma.Decimal) => Math.sign(Number(amount)) * Math.round(Math.abs(Number(amount)) * 100 + 1e-7)
export const fromCents = (value: number) => (value / 100).toFixed(2)

// The one rounding rule of Books: 2 decimals at every step, half away from zero (2.345 -> 2.35, -2.345 -> -2.35).
// The tiny nudge undoes binary crumbs such as 1.005 * 100 = 100.49999999999999.
export const roundCents = (amount: number) => (Math.sign(amount) * Math.round(Math.abs(amount) * 100 + 1e-7)) / 100

// Accounts whose balance is shown as debit minus credit; every other kind is shown as credit minus debit, so a
// project account, an income account or the partners' account reads as a positive number when it holds money.
export const DEBIT_KINDS = new Set(['money', 'expense', 'clearing'])
export const balanceCents = (kind: string, debitCents: number, creditCents: number) =>
  DEBIT_KINDS.has(kind) ? debitCents - creditCents : creditCents - debitCents

// "Live" entries are the ones that still count as what happened: not reversed and not a reversal. Account balances
// add up every line (a reversal cancels its original exactly); anything that asks "is this payment / open invoice
// already in the books" looks only at live entries.
export const LIVE_ENTRY = { reversal_of_id: null, reversed_at: null } as const

// The type the imported books gave a line (null for a line made in Books). A line as it was loaded has it at the end
// of import_source, where the import writes it after the rows it read. The corrected version of such a line keeps it
// in source_type: it is not a row of the import any more, so it has no import_source.
export const sourceTypeOf = (entry: { source_part: string | null; source_type: string | null; import_source: string | null }) =>
  entry.source_part === null ? null : (entry.source_type ?? entry.import_source?.match(/^[^:]*: (.+)$/s)?.[1] ?? null)

export const MONEY_TYPE_TO_PAYMENT_METHOD: Record<string, string> = {
  cash: 'cash',
  bank: 'bank_transfer',
  card: 'card',
  wallet: 'other',
}
