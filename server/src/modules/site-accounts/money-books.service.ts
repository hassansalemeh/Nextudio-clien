import type { z } from 'zod'
import { prisma } from '../../db'
import { HttpError, roundMoney } from '../../shared'
import type { bookBody, bookEntryBody } from './site-accounts.schemas'
import * as repository from './money-books.repository'
import { selectDateNotInFuture } from './site-accounts.repository'
import { selectCompanyName } from './site-money.repository'
import { loadCompanyShares } from './site-money.service'

// The Money page of Site Accounts. A "book" is one statement of account: money in, money out, balance.
// There are two kinds and they are never added together: the company's own money (its safe, its Whish
// account...) and money a client handed over for their project.

const sum = (values: string[]) => values.reduce((total, value) => total + Number(value), 0).toFixed(2)

export async function listBooks(organizationId: string) {
  const [books, shares, companyName] = await Promise.all([repository.selectBooks(organizationId), loadCompanyShares(organizationId), selectCompanyName(organizationId)])
  const company = books.filter((book) => book.kind === 'company')
  const client = books.filter((book) => book.kind === 'client')
  return {
    company,
    client,
    company_balance: sum(company.map((book) => book.balance)),
    client_balance: sum(client.map((book) => book.balance)),
    company_name: companyName,
    // what the company earned from each site it runs (its share of the site's money)
    site_shares: shares.sites,
    site_share_total: shares.total,
  }
}

export async function createBook(organizationId: string, body: z.infer<typeof bookBody>) {
  const id = await repository.insertBook(organizationId, body)
  return loadBookStatement(organizationId, id, null)
}

// A book's statement of account: every entry with the balance after it. With a month ('YYYY-MM') it
// is that month's statement: the balance brought in, the month's entries, the balance carried out.
// Cancelled entries are listed (marked) but never change a balance. Loaded lines that had no date
// come before everything else, so they count in the balance brought into any month.
export async function loadBookStatement(organizationId: string, bookId: string, month: string | null) {
  const book = await repository.selectBook(prisma, organizationId, bookId)
  if (!book) throw new HttpError(404, 'Account not found')
  const all = await repository.selectBookEntries(organizationId, bookId)

  let balance = 0
  let moneyIn = 0
  let moneyOut = 0
  // per category: what went out to it, less what came back from it
  const byCategory = new Map<string, number>()
  const withBalance = all.map((entry) => {
    if (!entry.cancelled_at) {
      const amount = Number(entry.amount)
      if (entry.direction === 'in') {
        balance += amount
        moneyIn += amount
      } else {
        balance -= amount
        moneyOut += amount
      }
      balance = Math.round(balance * 100) / 100
      if (entry.category) {
        byCategory.set(entry.category, (byCategory.get(entry.category) ?? 0) + (entry.direction === 'out' ? amount : -amount))
      }
    }
    return { ...entry, balance: balance.toFixed(2) }
  })

  const monthOf = (entry: { date: string | null }) => (entry.date === null ? '' : entry.date.slice(0, 7))
  const months = [...new Set(all.filter((entry) => entry.date !== null).map(monthOf))].sort().reverse()
  const inMonth = month === null ? withBalance : withBalance.filter((entry) => monthOf(entry) === month)
  const before = month === null ? [] : withBalance.filter((entry) => monthOf(entry) < month)
  const opening = before.length > 0 ? before[before.length - 1].balance : '0.00'
  const closing = inMonth.length > 0 ? inMonth[inMonth.length - 1].balance : opening

  return {
    book: { ...book, money_in: moneyIn.toFixed(2), money_out: moneyOut.toFixed(2), balance: balance.toFixed(2) },
    month,
    months,
    undated_entries: all.filter((entry) => entry.date === null).length,
    opening_balance: opening,
    closing_balance: closing,
    entries: inMonth,
    paid_to: [...byCategory.entries()]
      .map(([name, paid]) => ({ name, paid: (Math.round(paid * 100) / 100).toFixed(2) }))
      .sort((a, b) => Number(b.paid) - Number(a.paid)),
  }
}

export async function addBookEntry(organizationId: string, bookId: string, body: z.infer<typeof bookEntryBody>, userId: string) {
  const amount = roundMoney(body.amount)
  if (amount <= 0) throw new HttpError(400, 'Amount must be greater than 0')
  await prisma.$transaction(async (tx) => {
    if (!(await selectDateNotInFuture(tx, body.entry_date))) throw new HttpError(400, 'The date cannot be in the future')
    const book = await repository.selectBook(tx, organizationId, bookId)
    if (!book) throw new HttpError(404, 'Account not found')
    await repository.insertEntry(tx, organizationId, bookId, { ...body, amount }, userId)
  })
  return loadBookStatement(organizationId, bookId, null)
}

export async function cancelBookEntry(organizationId: string, entryId: string, reason: string, userId: string) {
  await prisma.$transaction(async (tx) => {
    const current = await repository.selectEntryState(tx, organizationId, entryId)
    if (!current) throw new HttpError(404, 'Entry not found')
    if (current.cancelled_at) throw new HttpError(400, 'This entry is already cancelled')
    if (current.from_site) throw new HttpError(400, "This is the company's share from a site. Cancel it on that site and it is cancelled here too.")
    if (!(await repository.updateEntryCancelled(tx, organizationId, entryId, userId, reason))) throw new HttpError(400, 'This entry is already cancelled')
  })
}

// The company's own money as one page: where it is kept (each place with its balance), what it has in
// total, and one list of everything that came in and went out - for the whole history, one month,
// and all places or one. The balance on each line is the balance of what is being looked at: of all
// the places together, or of the one chosen.
export async function loadCompanyMoney(organizationId: string, month: string | null, placeId: string | null) {
  const [books, all, shares, companyName] = await Promise.all([
    repository.selectBooks(organizationId),
    repository.selectCompanyEntries(organizationId),
    loadCompanyShares(organizationId),
    selectCompanyName(organizationId),
  ])
  const places = books.filter((book) => book.kind === 'company').map((book) => ({ id: book.id, name: book.name, balance: book.balance, entries: book.entries }))
  if (placeId !== null && !places.some((place) => place.id === placeId)) throw new HttpError(404, 'Place not found')
  const shown = placeId === null ? all : all.filter((entry) => entry.place_id === placeId)

  let balance = 0
  const withBalance = shown.map((entry) => {
    if (!entry.cancelled_at) balance = Math.round((balance + (entry.direction === 'in' ? 1 : -1) * Number(entry.amount)) * 100) / 100
    return { ...entry, balance: balance.toFixed(2) }
  })
  const monthOf = (entry: { date: string | null }) => (entry.date === null ? '' : entry.date.slice(0, 7))
  const months = [...new Set(shown.filter((entry) => entry.date !== null).map(monthOf))].sort().reverse()
  const inMonth = month === null ? withBalance : withBalance.filter((entry) => monthOf(entry) === month)
  const before = month === null ? [] : withBalance.filter((entry) => monthOf(entry) < month)
  const opening = before.length > 0 ? before[before.length - 1].balance : '0.00'
  const counted = inMonth.filter((entry) => !entry.cancelled_at)
  const total = (direction: 'in' | 'out') => counted.filter((entry) => entry.direction === direction).reduce((sum_, entry) => sum_ + Number(entry.amount), 0).toFixed(2)

  return {
    company_name: companyName,
    places,
    total_balance: sum(places.map((place) => place.balance)),
    month,
    place: placeId,
    months,
    undated_entries: shown.filter((entry) => entry.date === null).length,
    opening_balance: opening,
    closing_balance: inMonth.length > 0 ? inMonth[inMonth.length - 1].balance : opening,
    // of what is listed (the month and place chosen)
    money_in: total('in'),
    money_out: total('out'),
    entries: inMonth,
    // what the company took from each site it runs; recorded on the site itself
    site_shares: shares.sites,
    site_share_total: shares.total,
    // money held for clients that is not a site (kept apart, never in the totals above)
    client_accounts: books.filter((book) => book.kind === 'client'),
  }
}
