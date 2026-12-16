// What one division of one site adds up to
export type DivisionTotal = { id: string; name: string; spent: string; receipts: number }

// A construction site: a project that was marked as one
export type Site = { id: string; name: string; client_name: string; spent: string; receipts: number; divisions: DivisionTotal[] }

export type DivisionOption = { id: string; name: string }
export type ProjectOption = { id: string; name: string; client_name: string }

export type SupplierOption = { id: string; name: string; trade: string | null }

// Everything the Sites page shows, as the server sends it
export type Overview = { sites: Site[]; divisions: DivisionOption[]; suppliers: SupplierOption[]; available_projects: ProjectOption[] }

// 'paid': the money was handed over with the receipt. 'later': a bill, added to what the supplier is owed.
export type PaymentChoice = 'paid' | 'later'
export type ReceiptInput = { project_id: string; division_id: string; supplier_id: string | null; payment: PaymentChoice; amount: number; expense_date: string; reference: string }
export type SavedReceipt = { id: string; project_id: string; division_id: string; amount: string; has_file: boolean }

// ---- suppliers and what they are owed ----

export type SupplierBalance = { id: string; name: string; trade: string | null; phone: string | null; billed: string; paid: string; owed: string }
export type SupplierList = { suppliers: SupplierBalance[]; total_owed: string }

// One line of a supplier's statement: a bill (it adds to what is owed) or a payment (it brings it down)
export type StatementEntry = {
  kind: 'bill' | 'payment'
  id: string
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
  opening_balance: string
  closing_balance: string
  entries: StatementEntry[]
}
