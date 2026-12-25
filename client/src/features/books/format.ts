const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const usdWhole = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0 })

// "$1,234.50", and "$1,234" when there are no cents
export const money = (value: string | number) => {
  const cents = Math.round(Number(value) * 100)
  return cents % 100 === 0 ? usdWhole.format(cents / 100) : usd.format(cents / 100)
}
// an amount that is taken away, always with its minus sign: "-$1,234"
export const minus = (value: string | number) => money(-Math.abs(Number(value)))

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
// "2026-12" or "2026-12-24" -> "December 2026"
export const monthName = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`
// "2026-12-24" -> "Dec 24, 2026"
export const dayName = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1].slice(0, 3)} ${Number(day.slice(8, 10))}, ${day.slice(0, 4)}`
// "2026-12-24" -> "24 Dec 2026"
export const dayShort = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1].slice(0, 3)} ${day.slice(0, 4)}`

// Which months are locked and which month is open, in one sentence. lockedThrough: the last locked day, or null.
export function lockSentence(lockedThrough: string | null, today: string) {
  if (!lockedThrough) return 'No month is locked yet: add, edit or delete any line until you lock its month on Month close.'
  const year = lockedThrough.slice(0, 4)
  const last = Number(lockedThrough.slice(5, 7))
  const next = last === 12 ? `${Number(year) + 1}-01` : `${year}-${String(last + 1).padStart(2, '0')}`
  const open = MONTHS[Number(next.slice(5, 7)) - 1]
  const locked = last === 1 ? `Jan ${year} is` : `Jan to ${MONTHS[last - 1].slice(0, 3)} ${year} are`
  const sameYear = today.slice(0, 4) === next.slice(0, 4)
  return `${locked} reconciled and locked. ${open}${sameYear ? '' : ' ' + next.slice(0, 4)} is open: add, edit or delete any ${open} line until you lock the month on Month close.`
}
export const isNegative = (value: string | number) => Number(value) < 0

export const KIND_LABELS: Record<string, string> = {
  money_in: 'Money in',
  money_out: 'Money out',
  transfer: 'Transfer',
  fee_from_site: 'Fee from site money',
  fee_adjust: 'Fee charged or discounted',
  fee_move: 'Earned fees moved',
  correction: 'Correction entry',
  opening: 'Opening balance',
}

export const ACCOUNT_KIND_LABELS: Record<string, string> = {
  money: "Money (safe, Whish, bank, card, or a project's own account)",
  project: 'Client money held (the one control account)',
  income: 'Income',
  expense: 'Cost',
  partners: 'Partners',
  pass_through: 'Money passed on for others',
  equity: 'Opening balance equity',
  clearing: 'Money in transit (transfers pass through it)',
}

export const MONEY_TYPE_LABELS: Record<string, string> = { cash: 'Cash', wallet: 'Whish / wallet', bank: 'Bank', card: 'Card' }

export const REPORT_GROUP_LABELS: Record<string, string> = {
  fees: 'Fees',
  paid_back: 'Costs paid back by clients',
  other_income: 'Other income',
  staff: 'Staff',
  office: 'Office costs',
  sub_consultants: 'Sub-consultants',
  client_costs: 'Costs paid for clients',
  bank: 'Bank charges',
  other_costs: 'Other costs',
}

export const monthStart = (date: string) => `${date.slice(0, 7)}-01`

// One line of a double-entry posting, as shown to the admin
export type PostingRow = { side: 'Dr' | 'Cr'; code: string; name: string; amount: string | number }

export function rowsFromLines(lines: { account_code: string; account_name: string; debit: string; credit: string }[]): PostingRow[] {
  return lines.map((line) => (Number(line.debit) > 0 ? { side: 'Dr', code: line.account_code, name: line.account_name, amount: line.debit } : { side: 'Cr', code: line.account_code, name: line.account_name, amount: line.credit }))
}

// The year the screens show: the current year, unless a month of an earlier year is still open. So when a new year
// starts, the year before stays on the screens until its December is locked on Month close.
export function booksYear(lockedThrough: string | null, lockedMonths: string[], today: string) {
  const thisYear = today.slice(0, 4)
  const next = (month: string) => (month.endsWith('-12') ? `${Number(month.slice(0, 4)) + 1}-01` : `${month.slice(0, 5)}${String(Number(month.slice(5, 7)) + 1).padStart(2, '0')}`)
  const locked = new Set(lockedMonths)
  // the month of the first day after the locked history; without such history, the first month locked by hand
  let month = lockedThrough ? new Date(Date.parse(`${lockedThrough}T00:00:00Z`) + 86400000).toISOString().slice(0, 7) : [...lockedMonths].sort()[0]
  if (!month) return thisYear
  while (locked.has(month) && month.slice(0, 4) < thisYear) month = next(month)
  return month.slice(0, 4) < thisYear ? month.slice(0, 4) : thisYear
}

// "A", "A and B", "A, B and C"
export const listOf = (names: string[]) => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)
// "A", "A or B", "A, B or C"
export const orList = (names: string[]) => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`)
