import { apiDelete, apiFetch, apiGet, apiPost } from '../../shared/api/client'
import type { DivisionOption, Overview, ReceiptInput, SavedReceipt, Statement, SupplierList, SupplierOption } from './types'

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

export async function recordPayment(supplierId: string, input: { amount: number; payment_date: string; note: string }): Promise<Statement> {
  return readBody(await apiPost(`/api/site-accounts/suppliers/${supplierId}/payments`, input), 'Could not record the payment.')
}

export async function cancelEntry(kind: 'bill' | 'payment', id: string, reason: string): Promise<void> {
  const path = kind === 'bill' ? `/api/site-accounts/expenses/${id}/cancel` : `/api/site-accounts/payments/${id}/cancel`
  await readBody(await apiPost(path, { reason }), 'Could not cancel it.')
}

// Where the stored photo or PDF of a receipt opens from
export const receiptFileUrl = (receiptId: string) => `/api/site-accounts/expenses/${receiptId}/file`
