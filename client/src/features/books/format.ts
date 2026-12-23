const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export const money = (value: string | number) => usd.format(Number(value))
export const isNegative = (value: string | number) => Number(value) < 0

export const KIND_LABELS: Record<string, string> = {
  money_in: 'Money in',
  money_out: 'Money out',
  transfer: 'Transfer',
  fee_from_site: 'Fee from site money',
  fee_adjust: 'Fee discount',
  opening: 'Opening balance',
}

export const ACCOUNT_KIND_LABELS: Record<string, string> = {
  money: 'Money (safe, Whish, bank, card)',
  project: 'Project account (client money held)',
  income: 'Income',
  expense: 'Cost',
  partners: 'Partners',
  pass_through: 'Money passed on for others',
  receivable: 'Fees charged, not collected',
  equity: 'Opening balance equity',
  clearing: 'Transfers on the way',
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
