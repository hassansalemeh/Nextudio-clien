import { query } from './api'

// Sort and search for the Partners, Suppliers and Employees lists
export type SortKey = 'name' | 'code' | 'amount'
export const SORTS: { key: SortKey; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'code', label: 'Code' },
  { key: 'amount', label: 'Amount (largest first)' },
]

type Sortable = { name: string; code: string | null; amount: number }

export function sortAndSearch<T>(rows: T[], read: (row: T) => Sortable, sort: SortKey, search: string): T[] {
  const text = search.trim().toLowerCase()
  const kept = text ? rows.filter((row) => `${read(row).name} ${read(row).code ?? ''}`.toLowerCase().includes(text)) : [...rows]
  return kept.sort((a, b) => {
    const x = read(a)
    const y = read(b)
    if (sort === 'amount') return y.amount - x.amount || x.name.localeCompare(y.name)
    // rows without a code go last
    if (sort === 'code') return (x.code ?? '\uffff').localeCompare(y.code ?? '\uffff', undefined, { numeric: true }) || x.name.localeCompare(y.name)
    return x.name.localeCompare(y.name)
  })
}

export const yearStart = (date: string) => `${date.slice(0, 4)}-01-01`
export const yearEnd = (date: string) => `${date.slice(0, 4)}-12-31`

// account: '' = every account, 'company' = all the company's own money accounts together, otherwise one account
export type Filters = { account: string; project: string; category: string; q: string; from: string; to: string }
export const NO_FILTERS: Filters = { account: '', project: '', category: '', q: '', from: '', to: '' }

// how many lines of a money list are on screen at a time (the totals are always of every line)
export const PAGE_SIZE = 100

export const filterQuery = (kind: string, filters: Filters) =>
  query({
    kind,
    account_id: filters.account && filters.account !== 'company' ? filters.account : null,
    scope: filters.account === 'company' ? 'company' : null,
    project_id: filters.project,
    category_id: filters.category,
    q: filters.q,
    from: filters.from,
    to: filters.to,
  })

export const dayAfter = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)

// The next free number after the highest numeric code of a list (customers, suppliers); '' when none is a number
export function nextCode(codes: (string | null)[]) {
  const numbers = codes.filter((code): code is string => code !== null && /^\d+$/.test(code))
  if (numbers.length === 0) return ''
  const longest = Math.max(...numbers.map((code) => code.length))
  return String(Math.max(...numbers.map(Number)) + 1).padStart(longest, '0')
}
