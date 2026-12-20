import { apiDelete, apiFetch, apiGet, apiPost } from '../../shared/api/client'
import type { BookKind, BookList, BookStatement, CaptureKind, CaptureMatch, CaptureSuggestion, CompanyMoney, MissingReceipt, DivisionOption, DivisionReceipts, SiteMoneyPage, Overview, ReceiptInput, SavedReceipt, Statement, SupplierList, SupplierOption, SearchResults, MonthEnd, ReceiptForm } from './types'
import { photoForReader } from './photoForReader'

// Turns a response into its JSON body, or throws the server's own message (falling back to `fallback`)
async function readBody<T>(response: Response, fallback: string): Promise<T> {
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.error || fallback)
  return body as T
}

export async function fetchOverview(): Promise<Overview> {
  return readBody(await apiGet('/api/site-accounts'), 'Could not load Site Accounts.')
}

// Both return the refreshed overview
export async function addSite(projectId: string): Promise<Overview> {
  return readBody(await apiPost('/api/site-accounts/sites', { project_id: projectId }), 'Could not add the site.')
}
export async function removeSite(projectId: string): Promise<Overview> {
  return readBody(await apiDelete(`/api/site-accounts/sites/${projectId}`), 'Could not remove the site.')
}

export async function createDivision(name: string): Promise<DivisionOption> {
  return readBody(await apiPost('/api/site-accounts/divisions', { name }), 'Could not add the division.')
}

export async function createReceipt(input: ReceiptInput): Promise<SavedReceipt> {
  return readBody(await apiPost('/api/site-accounts/expenses', input), 'Could not save the receipt.')
}

// The photo or PDF goes up as the request body itself, exactly as it is on the device
export async function uploadReceiptFile(receiptId: string, file: File): Promise<SavedReceipt> {
  const response = await apiFetch(`/api/site-accounts/expenses/${receiptId}/file?name=${encodeURIComponent(file.name || 'receipt')}`, {
    method: 'PUT',
    // some phones give a photo no type at all; the server decides what the file is from its contents anyway
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  })
  return readBody(response, 'Could not upload the receipt file.')
}

// ---- suppliers and what they are owed ----

export async function createSupplier(input: { name: string; trade: string; phone: string }): Promise<SupplierOption> {
  return readBody(await apiPost('/api/site-accounts/suppliers', input), 'Could not add the supplier.')
}

export async function fetchSuppliers(): Promise<SupplierList> {
  return readBody(await apiGet('/api/site-accounts/suppliers'), 'Could not load the suppliers.')
}

// The whole history, or one month ('YYYY-MM')
export async function fetchStatement(supplierId: string, month: string): Promise<Statement> {
  return readBody(await apiGet(`/api/site-accounts/suppliers/${supplierId}${month ? `?month=${month}` : ''}`), 'Could not load the statement.')
}

export async function recordPayment(supplierId: string, input: { amount: number; payment_date: string; note: string; project_id: string | null }): Promise<Statement> {
  return readBody(await apiPost(`/api/site-accounts/suppliers/${supplierId}/payments`, input), 'Could not record the payment.')
}

export async function cancelEntry(kind: 'bill' | 'payment', id: string, reason: string): Promise<void> {
  const path = kind === 'bill' ? `/api/site-accounts/expenses/${id}/cancel` : `/api/site-accounts/payments/${id}/cancel`
  await readBody(await apiPost(path, { reason }), 'Could not cancel it.')
}

// Where the stored photo or PDF of a receipt opens from
export const receiptFileUrl = (receiptId: string) => `/api/site-accounts/expenses/${receiptId}/file`

// ---- the Money page: the company's own money, and money held for clients ----

export async function fetchBooks(): Promise<BookList> {
  return readBody(await apiGet('/api/site-accounts/books'), 'Could not load the accounts.')
}

export async function createBook(input: { name: string; kind: BookKind; client_name: string }): Promise<BookStatement> {
  return readBody(await apiPost('/api/site-accounts/books', input), 'Could not add the account.')
}

// The whole history, or one month ('YYYY-MM')
export async function fetchBookStatement(bookId: string, month: string): Promise<BookStatement> {
  return readBody(await apiGet(`/api/site-accounts/books/${bookId}${month ? `?month=${month}` : ''}`), 'Could not load the statement.')
}

export async function addBookEntry(
  bookId: string,
  input: { direction: 'in' | 'out'; amount: number; entry_date: string; description: string; category: string }
): Promise<BookStatement> {
  return readBody(await apiPost(`/api/site-accounts/books/${bookId}/entries`, input), 'Could not save the entry.')
}

export async function cancelBookEntry(entryId: string, reason: string): Promise<void> {
  await readBody(await apiPost(`/api/site-accounts/book-entries/${entryId}/cancel`, { reason }), 'Could not cancel it.')
}

// ---- the money of one site, and the receipts behind a division card ----

export async function fetchSiteMoney(projectId: string): Promise<SiteMoneyPage> {
  return readBody(await apiGet(`/api/site-accounts/sites/${projectId}`), 'Could not load the site.')
}

export async function addSiteMoney(
  projectId: string,
  input: { kind: 'client_in' | 'to_company'; amount: number; entry_date: string; note: string; place_id: string | null }
): Promise<SiteMoneyPage> {
  return readBody(await apiPost(`/api/site-accounts/sites/${projectId}/money`, input), 'Could not save the entry.')
}

export async function cancelSiteMoney(entryId: string, reason: string): Promise<void> {
  await readBody(await apiPost(`/api/site-accounts/site-money/${entryId}/cancel`, { reason }), 'Could not cancel it.')
}

export async function fetchDivisionReceipts(projectId: string, divisionId: string): Promise<DivisionReceipts> {
  return readBody(await apiGet(`/api/site-accounts/sites/${projectId}/divisions/${divisionId}`), 'Could not load the receipts.')
}

// The company's own money as one page: its places, the total, and one list of everything in and out
export async function fetchCompanyMoney(month: string, place: string): Promise<CompanyMoney> {
  const query = new URLSearchParams()
  if (month) query.set('month', month)
  if (place) query.set('place', place)
  const suffix = query.toString()
  return readBody(await apiGet(`/api/site-accounts/company-money${suffix ? `?${suffix}` : ''}`), 'Could not load the money.')
}

// Add: given who was paid (or who paid), what it most likely is and where it belongs
export async function fetchCaptureSuggestion(who: string): Promise<CaptureSuggestion> {
  return readBody(await apiPost('/api/site-accounts/capture/suggest', { who }), 'Could not work out where this belongs.')
}

// Add: before saving, does this look like something already in?
export async function checkCapture(input: {
  kind: CaptureKind
  amount: number
  date: string
  who: string
  supplier_id: string | null
  reference: string
  site_id: string | null
  place_id: string | null
}): Promise<{ matches: CaptureMatch[] }> {
  return readBody(await apiPost('/api/site-accounts/capture/check', input), 'Could not check for the same entry.')
}

export async function fetchMissingReceipts(): Promise<{ receipts: MissingReceipt[] }> {
  return readBody(await apiGet('/api/site-accounts/missing-receipts'), 'Could not load the missing receipts.')
}

// One search across suppliers, sites, receipts, the company's money and client payments
export async function searchEverything(query: string): Promise<SearchResults> {
  return readBody(await apiGet(`/api/site-accounts/search?q=${encodeURIComponent(query)}`), 'Could not search.')
}

// The month-end page for one month ('YYYY-MM'), or the latest month with anything when empty
export async function fetchMonthEnd(month: string): Promise<MonthEnd> {
  return readBody(await apiGet(`/api/site-accounts/month-end${month ? `?month=${month}` : ''}`), 'Could not load the month.')
}

// Add: reads a receipt photo or PDF and proposes who, how much, when and its number. Saves nothing.
// A photo is first redrawn as a JPEG (see photoForReader): that is what lets iPhone photos be read.
export async function readReceiptFile(file: File): Promise<ReceiptForm> {
  const body = await photoForReader(file)
  const response = await apiFetch('/api/site-accounts/capture/read', {
    method: 'POST',
    // some phones give a photo no type at all; the server decides what the file is from its contents anyway
    headers: { 'Content-Type': body.type || 'application/octet-stream' },
    body,
  })
  return readBody(response, 'Could not read the receipt.')
}
