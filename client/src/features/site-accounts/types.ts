// What one division of one site adds up to
export type DivisionTotal = { id: string; name: string; spent: string; receipts: number }

// A construction site: a project that was marked as one
// The money of a site: it is run with the client's money. left = paid in - paid out - the company's share
export type SiteMoney = { client_paid: string; paid_in: string; paid_out: string; company_share: string; left: string }

export type Site = { id: string; name: string; client_name: string; spent: string; receipts: number; divisions: DivisionTotal[]; money: SiteMoney | null }

export type DivisionOption = { id: string; name: string }
export type ProjectOption = { id: string; name: string; client_name: string }

export type SupplierOption = { id: string; name: string; trade: string | null }

// Everything the Sites page shows, as the server sends it
export type Overview = { sites: Site[]; divisions: DivisionOption[]; suppliers: SupplierOption[]; available_projects: ProjectOption[]; company_name: string; places: { id: string; name: string }[]; missing_receipts: number }

// 'paid': the money was handed over with the receipt. 'later': a bill, added to what the supplier is owed.
export type PaymentChoice = 'paid' | 'later'
export type ReceiptInput = { project_id: string; division_id: string; supplier_id: string | null; payment: PaymentChoice; amount: number; expense_date: string; reference: string; note: string }
export type SavedReceipt = { id: string; project_id: string; division_id: string; amount: string; has_file: boolean }

// ---- suppliers and what they are owed ----

// sites: the sites they have bills on; last_date: their latest bill (null when they have none)
export type SupplierBalance = { id: string; name: string; trade: string | null; phone: string | null; billed: string; paid: string; owed: string; sites: string[]; last_date: string | null }
export type SupplierList = { suppliers: SupplierBalance[]; total_owed: string }

// One line of a supplier's statement: a bill (it adds to what is owed), a payment (it brings it down),
// or 'paid': something bought and paid for at once - one line, and what is owed does not move.
export type StatementEntry = {
  kind: 'bill' | 'payment' | 'paid'
  id: string
  // for 'paid': the payment that goes with the bill (the id above is the bill's)
  payment_id: string | null
  // for 'paid': the site whose money paid it
  paid_from: string | null
  date: string
  amount: string
  reference: string | null
  note: string | null
  project_name: string | null
  division_name: string | null
  cancelled_at: string | null
  cancel_reason: string | null
  has_file: boolean
  // a payment made together with a receipt ("Paid now"): it is cancelled with that receipt, not alone
  with_bill: boolean
  balance: string
}

export type Statement = {
  supplier: { id: string; name: string; trade: string | null; phone: string | null; billed: string; paid: string; owed: string }
  month: string | null
  months: string[]
  // the sites this supplier has bills on: a payment to them comes out of one of these
  sites: { id: string; name: string }[]
  opening_balance: string
  closing_balance: string
  entries: StatementEntry[]
}

// ---- the Money page ----

// 'company': the company's own money. 'client': money a client handed over for their project.
export type BookKind = 'company' | 'client'
export type Book = { id: string; name: string; kind: BookKind; client_name: string | null; money_in: string; money_out: string; balance: string; entries: number }
export type BookList = {
  company: Book[]
  client: Book[]
  company_balance: string
  client_balance: string
  company_name: string
  // what the company earned from each site it runs (its share of the site's money)
  site_shares: { id: string; name: string; client_name: string; share: string }[]
  site_share_total: string
}

export type BookEntry = {
  id: string
  direction: 'in' | 'out'
  amount: string
  // empty for a loaded line whose original sheet had no date
  date: string | null
  description: string
  category: string | null
  cancelled_at: string | null
  cancel_reason: string | null
  balance: string
}

export type BookStatement = {
  book: { id: string; name: string; kind: BookKind; client_name: string | null; money_in: string; money_out: string; balance: string }
  month: string | null
  months: string[]
  undated_entries: number
  opening_balance: string
  closing_balance: string
  entries: BookEntry[]
  // what went out to each person or purpose, less what came back from them
  paid_to: { name: string; paid: string }[]
}

// ---- the money of one site, and the receipts behind a division card ----

export type SiteMoneyEntry = {
  id: string
  kind: 'client_in' | 'to_company' | 'from_company' | 'other_in' | 'other_out'
  label: string
  direction: 'in' | 'out'
  amount: string
  date: string
  note: string | null
  // for the company's share: the place it went into, when that was recorded
  place_name: string | null
  cancelled_at: string | null
  cancel_reason: string | null
}
export type SiteMoneyPage = {
  site: { id: string; name: string; client_name: string }
  company_name: string
  // where the company keeps its own money: its share can go straight into one of these
  places: { id: string; name: string }[]
  money: SiteMoney
  entries: SiteMoneyEntry[]
}

export type DivisionReceipt = {
  id: string
  date: string
  amount: string
  supplier_id: string | null
  supplier_name: string | null
  reference: string | null
  note: string | null
  cancelled_at: string | null
  cancel_reason: string | null
  has_file: boolean
}
export type DivisionReceipts = { site: { id: string; name: string; client_name: string }; division: { id: string; name: string }; spent: string; receipts: DivisionReceipt[] }

// ---- the company's own money as one page ----

export type CompanyEntry = BookEntry & { place_id: string; place_name: string; from_site: boolean }

export type CompanyMoney = {
  company_name: string
  // where the money is kept (the safe, Whish, the bank...), each with what is in it now
  places: { id: string; name: string; balance: string; entries: number }[]
  total_balance: string
  month: string | null
  place: string | null
  months: string[]
  undated_entries: number
  opening_balance: string
  closing_balance: string
  // of what is listed (the month and place chosen)
  money_in: string
  money_out: string
  entries: CompanyEntry[]
  site_shares: { id: string; name: string; client_name: string; share: string }[]
  site_share_total: string
  // money held for clients that is not a site; never in the totals
  client_accounts: Book[]
}

// ---- Add: one place to record anything ----

// site_cost: a supplier's receipt or a cost on a site.   client_in: the client paid for their site.
// company_out / company_in: the company's own money going out or coming in.
export type CaptureKind = 'site_cost' | 'client_in' | 'company_out' | 'company_in'
export type CaptureOption = { id: string; name: string; times: number }

// What the system proposes for a name, from the company's own history. Empty parts are questions
// for the user: it never guesses.
export type CaptureSuggestion = {
  who: string
  kind: CaptureKind | null
  // one sentence saying why it proposes this
  reason: string
  supplier: { id: string; name: string } | null
  // suppliers whose name looks like this one: "is it the same person?"
  similar_suppliers: { id: string; name: string }[]
  site: { id: string; name: string } | null
  site_options: CaptureOption[]
  division: { id: string; name: string } | null
  division_options: CaptureOption[]
  place: { id: string; name: string } | null
  // for a supplier: each site + division pair of their earlier receipts
  history: { site_id: string; division_id: string; division_name: string; times: number }[]
}

// Something already in that looks like what is being added
export type CaptureMatch = { id: string; date: string; amount: string; reference: string | null; who: string | null; where: string; has_file: boolean; same_number: boolean }

// A receipt entered through the app that still has no photo or PDF
export type MissingReceipt = { id: string; date: string; amount: string; who: string | null; where: string; note: string | null; days: number }

// ---- the one search box ----

export type SearchResults = {
  query: string
  suppliers: { id: string; name: string; trade: string | null }[]
  sites: { id: string; name: string; client_name: string }[]
  receipts: { id: string; date: string; amount: string; note: string | null; reference: string | null; who: string | null; site_id: string; division_id: string; where: string; cancelled: boolean }[]
  money: { id: string; date: string | null; amount: string; direction: 'in' | 'out'; description: string; category: string | null; place_id: string; place_name: string; kind: 'company' | 'client'; cancelled: boolean }[]
  site_money: { id: string; date: string; amount: string; kind: string; note: string | null; site_id: string; site_name: string; cancelled: boolean }[]
}

// ---- the month-end page ----

type MonthLine = { id: string; name: string; start: string; money_in: string; money_out: string; end: string }
type MonthReceipt = { id: string; date: string; amount: string; who: string | null; site_id: string; division_id: string; where: string }
export type MonthEnd = {
  month: string
  months: string[]
  sites: (MonthLine & { client_name: string; share: string; costs: string })[]
  site_totals: { start: string; end: string; money_in: string; money_out: string; share: string; costs: string }
  places: MonthLine[]
  place_totals: { start: string; end: string; money_in: string; money_out: string }
  client_accounts: MonthLine[]
  suppliers: { id: string; name: string; start: string; billed: string; paid: string; end: string }[]
  supplier_totals: { owed_start: string; billed: string; paid: string; owed_end: string }
  checks: {
    missing_receipts: MonthReceipt[]
    twins: (MonthReceipt & { other_date: string })[]
    sites_overspent: { id: string; name: string; end: string }[]
    suppliers_in_advance: { id: string; name: string; end: string }[]
    undated: { id: string; name: string; entries: number; net: string }[]
    cancelled: { what: string; date: string | null; amount: string; label: string | null; reason: string | null }[]
  }
}

// What the reader proposes from a receipt photo: a box is null when it could not be read
export type ReceiptForm = {
  who: string | null
  amount: number | null
  date: string | null
  reference: string | null
  // what it was for, as written on the receipt
  note: string | null
  unsure: string[]
}
