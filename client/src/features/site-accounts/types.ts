// What one division of one site adds up to
export type DivisionTotal = { id: string; name: string; spent: string; receipts: number }

// A construction site: a project that was marked as one
export type Site = { id: string; name: string; client_name: string; spent: string; receipts: number; divisions: DivisionTotal[] }

export type DivisionOption = { id: string; name: string }
export type ProjectOption = { id: string; name: string; client_name: string }

// Everything the page shows, as the server sends it
export type Overview = { sites: Site[]; divisions: DivisionOption[]; available_projects: ProjectOption[] }

export type ReceiptInput = { project_id: string; division_id: string; supplier_name: string; amount: number; expense_date: string; reference: string }
export type SavedReceipt = { id: string; project_id: string; division_id: string; amount: string; has_file: boolean }
