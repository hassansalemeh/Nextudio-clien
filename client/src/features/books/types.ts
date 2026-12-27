export type Account = {
  id: string
  code: string
  name: string
  kind: 'money' | 'project' | 'income' | 'expense' | 'partners' | 'pass_through' | 'equity' | 'clearing'
  money_type: string | null
  report_group: string | null
  project_id: string | null
  project_name: string | null
  external_number: string | null
  // a few words the admin keeps with the account
  note: string | null
  // a project's own account whose site costs are sorted by construction division
  by_division: boolean
  is_active: boolean
  total_debit: string
  total_credit: string
  balance: string
}

export type Category = {
  id: string
  name: string
  direction: 'in' | 'out'
  account_id: string | null
  account_code: string | null
  account_name: string | null
  account_kind: string | null
  to_project_account: boolean
  needs_project: boolean
  records_payment: boolean
  is_active: boolean
  position: number
}

export type EntryLine = { id: string; account_id: string; account_code: string; account_name: string; account_kind: string; debit: string; credit: string }

export type Entry = {
  id: string
  entry_date: string
  kind: 'money_in' | 'money_out' | 'transfer' | 'fee_from_site' | 'fee_adjust' | 'fee_move' | 'correction' | 'opening'
  amount: string
  description: string
  category_id: string | null
  category_name: string | null
  project_id: string | null
  project_name: string | null
  supplier_id: string | null
  employee_id: string | null
  counterparty_name: string | null
  who: string | null
  // a site cost: the rate and the fee it was charged (charged, not collected)
  fee_percent: string | null
  fee_amount: string | null
  // the fee charged on this site cost, also when an import brought the fee in as a line of its own
  fee_charged?: string | null
  // the site cost a fee entry was charged on
  parent_entry_id?: string | null
  // the corrected version of a line that was corrected
  edited: boolean
  correction_id: string | null
  // a correction entry in the open month points to the locked line it corrects
  corrects_entry_id: string | null
  // a partners line that belongs to one partner (empty: split between all partners)
  partner_id: string | null
  invoice_number: string | null
  open_item_ref: string | null
  payment_id: string | null
  external_ref: string | null
  // how the imported books named the line, whether it is of their closed year ('history') or typed after, and their
  // own id of the line (several entries with one id are one line there). Empty on a line made in Books.
  source_label?: string | null
  source_part?: string | null
  source_type?: string | null
  source_line?: string | null
  // the construction division chosen for the line: null (never chosen), '' (set to none) or its two digits
  division?: string | null
  reversal_of_id: string | null
  reversed_at: string | null
  reverse_reason: string | null
  imported: boolean
  // recorded_money false: a receipt made afterwards for this line (it recorded nothing)
  voucher: { id: string; voucher_type: string; voucher_number: string; cancelled: boolean; recorded_money: boolean } | null
  lines: EntryLine[]
}

export type Project = { id: string; name: string; client_id: string; client_name: string }

export type PaymentToPost = { id: string; payment_date: string; amount: string; reason: string; project_name: string; client_name: string; invoice_number: string | null; locked: boolean }

export type Voucher = {
  id: string
  voucher_type: 'payment' | 'receipt'
  voucher_number: string
  entry_id: string
  // false: made for lines already in the books, so cancelling it leaves the money where it is
  recorded_money: boolean
  // a voucher for a move between accounts (a transfer voucher), and the account the money left or arrived in
  is_transfer?: boolean
  money_account_type?: string | null
  money_account_is_safe?: boolean
  created_at?: string
  entry_date: string
  amount: string
  party_name: string
  party_phone: string | null
  service: string | null
  category_name: string | null
  money_account_name: string | null
  project_name: string | null
  items: { description: string; amount: string }[]
  other_party_signed_by: string | null
  company_signed_by: string | null
  has_photo: boolean
  cancelled: boolean
  cancel_reason: string | null
}

export type Mapping = {
  header_row: number
  date: number
  description: number | null
  amount_mode: 'single' | 'in_out'
  amount: number | null
  money_in: number | null
  money_out: number | null
  flip_sign: boolean
  date_format: 'dmy' | 'mdy'
}

export type StatementPreview = { rows: string[][]; total_rows: number; mapping: Mapping | null; remembered: boolean; found: { lines: number; skipped: number } | null }

export type StatementSummary = { id: string; account_id: string; account_name: string; file_name: string; period_from: string; period_to: string; lines: number; matched: number; unmatched: number; ignored: number }

export type StatementLine = {
  id: string
  line_date: string
  amount: string
  description: string
  status: 'unmatched' | 'matched' | 'added' | 'ignored'
  entry: { id: string; entry_date: string; description: string } | null
}

export type Statement = {
  id: string
  account_id: string
  account_name: string
  file_name: string
  period_from: string
  period_to: string
  lines: StatementLine[]
  not_in_books: StatementLine[]
  not_on_statement: { entry_line_id: string; entry_id: string; entry_date: string; amount: string; description: string }[]
  totals: { statement: string; matched: string; not_in_books: string; ignored: string }
}

export type Overview = {
  money_accounts: { id: string; code: string; name: string; money_type: string | null; balance: string; is_active: boolean; project_id: string | null }[]
  // two totals that are never added together: the company's own accounts, and the projects' accounts (client money)
  company_accounts_total: string
  project_accounts_total: string
  client_money_held: string
  company_money: string
  // clients' money on its way to a project's own account, and the company's own money in its own accounts
  clients_money_in_company_accounts: string
  own_money_in_company_accounts: string
  month: string
  this_month: PlSummary
  this_year: PlSummary
  to_collect: string
  payments_to_post: number
  statement_lines_not_in_books: number
}
type PlSummary = { income: string; costs: string; result_before_partners: string; paid_to_partners: string; result_after_partners: string }

export type PlGroup = { key: string; label: string; total: string; accounts: { account_id: string; code: string; name: string; amount: string }[] }
export type ProfitAndLoss = {
  income: PlGroup[]
  income_total: string
  costs: PlGroup[]
  costs_total: string
  result_before_partners: string
  partners: { paid: string; received: string; accounts: { account_id: string; code: string; name: string; paid: string; received: string }[] }
  result_after_partners: string
}

export type TrialBalance = { accounts: { account_id: string; code: string; name: string; kind: string; debit: string; credit: string }[]; total_debit: string; total_credit: string; balanced: boolean }

export type AccountStatement = {
  account: { id: string; code: string; name: string; kind: string }
  opening_balance: string
  total_in: string
  total_out: string
  closing_balance: string
  lines: { line_id: string; entry_id: string; entry_date: string; description: string; category_name: string | null; reference: string | null; reversed: boolean; is_reversal: boolean; money_in: string; money_out: string; balance: string }[]
}

export type ProjectsReport = {
  projects: {
    project_id: string
    project_name: string
    client_name: string | null
    fee_percent: string
    fees: string
    paid_back: string
    sub_consultants: string
    client_costs: string
    other_costs: string
    earnings: string
    site_money_received: string
    site_costs_paid: string
    fees_taken_from_site: string
    site_money_held: string
    // the locked history an import brought in: cash received in the company's accounts and the fees in it
    imported: ImportedMoney
    // entered since: cash into the company's accounts, and fees charged whose cash is still in the project's account
    since_import: string
    // the cash in the project's own account(s); null when it has none
    project_account: string | null
  }[]
  totals: { fees: string; earnings: string; site_money_held: string; imported: ImportedMoney; since_import: string }
}
export type ImportedMoney = { received: string; design_fees: string; contracting_fees: string; other_fees: string; paid_back: string }

export type ToCollect = {
  invoices: { id: string; invoice_number: string; previous_number: string | null; title: string; invoice_date: string; client_name: string | null; project_name: string | null; total: string; paid: string; written_off: string; kind: 'normal' | 'retention' | 'site_works'; to_collect: string; open: boolean }[]
  open_items: { id: string; external_ref: string; description: string; as_of: string; client_name: string | null; project_id: string | null; project_name: string | null; amount_open: string; collected: string; to_collect: string; open: boolean; cancelled: boolean }[]
  total_to_collect: string
  retention_to_collect: string
  site_works_to_collect: string
}

export type SupplierRow = { id: string; name: string; trade: string | null; phone: string | null; notes?: string | null; projects?: string; is_active: boolean; paid: string; payments: number; last_paid: string | null; code: string | null; email: string | null; is_monthly_provider: boolean; monthly_amount: string | null; category_id: string | null; provider_paid_this_month: boolean }
export type EmployeeRow = { id: string; full_name: string; position: string; monthly_salary: string; is_active: boolean; paid_in_month: string; paid_in_year: string; last_paid: string | null; salary_paid_for_month: boolean }

export type Locks = { open_months?: { month: string; lines: number; money_in: string; money_out: string }[]; locked_through: string | null; site_accounts_archived: boolean; months: { month: string; locked_at: string }[]; reopened: { month: string; locked_at: string; unlocked_at: string; reason: string | null }[]; log: { id: string; action: 'lock' | 'reopen' | 'start_date'; month: string | null; locked_through: string | null; reason: string | null; at: string; by: string | null }[] }

// What every Books tab is handed: the company's accounts, categories and projects, and a way to load them again
// year: the year the screens show. It is the current year, but a new year only starts on the screens once the last
// month of the year before is locked. historyEnd: the last day of the imported, closed books (null: none imported).
export type BooksData = { accounts: Account[]; categories: Category[]; projects: Project[]; year: string; historyEnd: string | null; reload: () => Promise<void> }

// What the receipt form shows before anything is typed
export type ReceiptFormInfo = { next_receipt_number: string; next_payment_number: string; saved_signature: string | null; reader_enabled: boolean }

export type FeeSettings = { contracting_fee_category_id: string | null; design_fee_category_id: string | null; receipt_voucher_prefix: string; payment_voucher_prefix: string; default_signer_id?: string | null }
export type CompanyDetails = { name: string | null; address: string | null; phone: string | null; mobile: string | null; website: string | null; vat_number: string | null; footer: string | null; bank_details: string | null }

export type FeeLine = { entry_id: string; entry_date: string; description: string; base_amount: string; fee_percent: string; fee_amount: string }

export type FeeInvoice = {
  id: string
  invoice_number: string
  issued_on: string
  charged_total: string
  discount_kind: 'none' | 'amount' | 'round5'
  discount_amount: string
  total: string
  status: 'official' | 'paid' | 'cancelled'
  lines: FeeLine[]
}

export type ProjectType = 'design' | 'contracting' | 'design_build' | 'project_management'
export const PROJECT_TYPE_LABELS: Record<ProjectType, string> = { design: 'Design', contracting: 'Contracting', design_build: 'Design & build', project_management: 'Project management' }
export type ProjectSetting = { project_id: string; project_type: ProjectType | null; fees_count_as: 'contracting' | 'design' }

// A customer: a client of the app with its code in the chart. Never the same card as a supplier.
export type CustomerRow = { id: string; name: string; code: string | null; contact_name: string | null; email: string | null; phone: string | null; address?: string | null; projects: string; invoiced: string; paid: string; written_off: string; to_pay: string; also_supplier_id: string | null }

export type ProjectFees = {
  project_id: string
  project_name: string
  fee_percent: string
  fees_count_as: 'contracting' | 'design'
  project_type: ProjectType | null
  charged: string
  discounted: string
  collected: string
  outstanding: string
  invoiced_before: string
  preview: { lines: FeeLine[]; total: string; rounded_down_to_5: string }
  invoices: FeeInvoice[]
}

export type Correction = {
  id: string
  kind: string
  before: { entry_date: string; amount: string; description: string }
  after: { entry_date: string; amount: string; description: string }
  changes: Record<string, { from: unknown; to: unknown }>
  corrected_at: string
  undone: boolean
  can_undo: boolean
}

// A report as rows: what the screen shows and what the PDF prints are the same thing
// kinds, when given, has one value per row: 'h' a heading across the table, 't' a total, 's' a quieter row
export type ReportSection = { heading?: string; columns: { label: string; right?: boolean }[]; rows: string[][]; kinds?: string[]; total?: string[]; note?: string }
export type ReportDocument = { name: string; title: string; subtitle: string; sections: ReportSection[] }

export type PartnerRow = { id: string; code: string | null; name: string; is_active: boolean; opening: string; put_in: string; paid: string; balance: string; lines?: number }
export type Partners = { partners: PartnerRow[]; totals: { put_in: string; paid: string; balance: string }; shared_note?: string | null }

export type FeeSummary = { payments: string; fees_on_payments: string; payments_and_fees: string; taken_from_site: string; fees_charged: string; collected: string; not_collected: string }
// One page of a money list. count: every line the filters keep; lines and total: the live ones among them;
// mirrors_hidden: lines the import shows on another account too, left out so that the money counts once.
export type EntriesPage = { entries: Entry[]; count: number; lines: number; total: string; mirrors_hidden: number; offset: number; limit: number; fee_summary: FeeSummary | null }

export type Dashboard = {
  year: number
  scope: 'company' | 'projects' | 'project'
  from: string
  to: string
  opening: string
  money_in: string
  money_out: string
  now: string
  // fees charged on site costs whose cash is still in the project accounts (all projects, or the one chosen)
  fees_not_moved: string
  accounts: { account_id: string; code: string; name: string; note: string | null; opening: string; in: string; out: string; now: string }[]
  // only for the company: every account of its own with what it holds today (and the clients' money it states it
  // keeps), and every project's own account with the fees charged inside it and what is left for the client
  company_accounts: { account_id: string; code: string; name: string; note: string | null; now: string; clients_money_kept: string | null }[]
  project_accounts: { account_id: string; project_id: string; code: string; name: string; note: string | null; cash: string; fees_inside: string; clients_money: string }[]
  months: { month: string; in: string; out: string }[]
  month: string
  categories: { label: string; in: string; out: string }[]
  // only for client money (all projects, or one): how the project accounts get to today's money
  // paid_company: the projects (by the short name the books use) whose account paid Nextudio otherwise than as a fee
  client_money: { opening: string; received: string; paid_out: string; moved_to_company: string; paid_company?: string[]; put_back: string; today: string } | null
  glance: { income: string; costs: string; result_before_partners: string; paid_to_partners: string; result_after_partners: string; to_collect: string } | null
  // only for the company: opening + money in - money out = the company's own money; with the clients' money that
  // sits in the company's accounts (worked out from the lines) that is what the accounts hold
  // clients_money_stated: the accounts themselves state the clients' money kept in them (imported books do); what
  // the lines add up to is then in clients_money_from_lines, and the difference shows in `other`
  bridge: { clients_money_parts?: { project_id: string; label: string; amount: string; account_name: string }[]; opening_accounts: { account_id: string; code: string; name: string; amount: string }[]; clients_money_stated: boolean; clients_money_from_lines: string; own_opening: string; money_in: string; money_out: string; corrections: string; put_back: string; other: string; own_now: string; clients_money: string; now: string; clients: { project_id: string | null; project_name: string | null; amount: string }[] } | null
}

// ---- construction divisions ----
export type Division = { code: string; name: string; label: string }
export type DivisionReport = {
  // the first day of the books
  since: string | null
  // the project accounts that sort their site costs by division, in their order
  accounts: { id: string; name: string; code: string }[]
  // one row per division that has a payment ('' : not assigned), with what each account paid
  rows: { division: string; label: string; amounts: Record<string, string>; payments: number; total: string; lines: { entry_id: string; date: string; account_id: string; account: string; who: string; description: string; amount: string }[] }[]
  totals: { amounts: Record<string, string>; payments: number; total: string }
}
