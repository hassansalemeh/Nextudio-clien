import type { z } from 'zod'
import { prisma } from '../../db'
import { HttpError, roundMoney } from '../../shared'
import { MAX_RECEIPT_FILE_BYTES, cleanFileName, detectReceiptMimeType } from './site-accounts.files'
import type { expenseBody, paymentBody, supplierBody } from './site-accounts.schemas'
import * as repository from './site-accounts.repository'
import { countMissingReceipts } from './capture.repository'
import * as siteMoney from './site-money.repository'

// Site Accounts: each construction site with its divisions and what was spent on each. One receipt =
// one row in site_expenses, filed under one site (a project marked as a construction site) and one
// division, optionally with the photo or PDF of the receipt.

type Division = { id: string; name: string; spent: string; receipts: number }

// Everything the page shows, in one request
export async function loadOverview(organizationId: string) {
  const [sites, spending, divisions, availableProjects, suppliers, moneyTotals, companyName, places, missingReceipts] = await Promise.all([
    repository.selectSites(organizationId),
    repository.selectSpendingBySiteAndDivision(organizationId),
    repository.selectDivisions(organizationId),
    repository.selectProjectsNotSites(organizationId),
    repository.selectSupplierOptions(organizationId),
    siteMoney.selectSiteMoneyTotals(organizationId),
    siteMoney.selectCompanyName(organizationId),
    siteMoney.selectPlaces(organizationId),
    countMissingReceipts(organizationId),
  ])
  const moneyBySite = new Map(moneyTotals.map((row) => [row.project_id, row]))
  const bySite = new Map<string, Division[]>()
  for (const row of spending) {
    const list = bySite.get(row.project_id) ?? []
    list.push({ id: row.division_id, name: row.division_name, spent: row.spent, receipts: row.receipts })
    bySite.set(row.project_id, list)
  }
  return {
    sites: sites.map((site) => {
      // biggest division first
      const siteDivisions = (bySite.get(site.id) ?? []).sort((a, b) => Number(b.spent) - Number(a.spent))
      return {
        ...site,
        spent: siteDivisions.reduce((sum, division) => sum + Number(division.spent), 0).toFixed(2),
        receipts: siteDivisions.reduce((sum, division) => sum + division.receipts, 0),
        divisions: siteDivisions,
        money: moneyBySite.get(site.id) ?? null,
      }
    }),
    company_name: companyName,
    // where the company keeps its own money (the safe, Whish, the bank...)
    places,
    // receipts entered through the app that still have no photo or PDF
    missing_receipts: missingReceipts,
    divisions,
    suppliers,
    available_projects: availableProjects,
  }
}

export async function addSite(organizationId: string, projectId: string) {
  const project = await repository.selectProject(prisma, organizationId, projectId)
  if (!project) throw new HttpError(400, 'Project does not exist')
  if (!project.is_construction_site) await repository.updateProjectIsSite(organizationId, projectId, true)
  return loadOverview(organizationId)
}

// Only a site with nothing filed under it can be taken out: its receipts would otherwise vanish from every total
export async function removeSite(organizationId: string, projectId: string) {
  const project = await repository.selectProject(prisma, organizationId, projectId)
  if (!project || !project.is_construction_site) throw new HttpError(404, 'Site not found')
  const receipts = await repository.selectActiveExpenseCount(organizationId, projectId)
  if (receipts > 0) {
    throw new HttpError(400, `This site has ${receipts} ${receipts === 1 ? 'receipt' : 'receipts'} filed under it and cannot be removed`)
  }
  await repository.updateProjectIsSite(organizationId, projectId, false)
  return loadOverview(organizationId)
}

export async function createDivision(organizationId: string, name: string) {
  return repository.insertDivision(organizationId, name)
}

export async function createExpense(organizationId: string, body: z.infer<typeof expenseBody>, userId: string) {
  const amount = roundMoney(body.amount)
  if (amount <= 0) throw new HttpError(400, 'Amount must be greater than 0')
  return prisma.$transaction(async (tx) => {
    if (!(await repository.selectDateNotInFuture(tx, body.expense_date))) throw new HttpError(400, 'The date cannot be in the future')
    const project = await repository.selectProject(tx, organizationId, body.project_id)
    if (!project) throw new HttpError(400, 'Site does not exist')
    if (!project.is_construction_site) throw new HttpError(400, 'This project is not one of the sites. Add it as a site first.')
    const division = await repository.selectDivision(tx, organizationId, body.division_id)
    if (!division) throw new HttpError(400, 'Division does not exist')
    if (!division.is_active) throw new HttpError(400, `The division "${division.name}" is no longer in use`)
    // Something to pay later is owed to someone: it needs its supplier. Something paid on the spot may
    // have none (a small cash purchase).
    if (body.payment === 'later' && body.supplier_id === null) throw new HttpError(400, 'Choose the supplier this is owed to')
    if (body.supplier_id !== null) {
      const supplier = await repository.selectSupplier(tx, organizationId, body.supplier_id)
      if (!supplier) throw new HttpError(400, 'Supplier does not exist')
      if (!supplier.is_active) throw new HttpError(400, `${supplier.name} is no longer in use`)
    }
    const expense = await repository.insertExpense(
      tx,
      organizationId,
      { project_id: body.project_id, division_id: body.division_id, supplier_id: body.supplier_id, amount, expense_date: body.expense_date, reference: body.reference, note: body.note },
      userId
    )
    // Paid on the spot to a known supplier: the bill and its payment are recorded together, so the
    // supplier's statement shows both and nothing is left owed.
    if (body.payment === 'paid' && body.supplier_id !== null) {
      await repository.insertPayment(tx, organizationId, { supplier_id: body.supplier_id, amount, payment_date: body.expense_date, note: null, site_expense_id: expense.id, project_id: body.project_id }, userId)
    }
    return expense
  })
}

export async function saveExpenseFile(organizationId: string, expenseId: string, fileName: string, body: unknown) {
  // express.raw leaves an empty object (not a Buffer) when the content type was not one it accepts
  if (!Buffer.isBuffer(body) || body.length === 0) throw new HttpError(400, 'Send the photo or PDF of the receipt')
  if (body.length > MAX_RECEIPT_FILE_BYTES) throw new HttpError(400, 'The largest a receipt file can be is 10 MB')
  const mimeType = detectReceiptMimeType(body)
  if (!mimeType) throw new HttpError(400, 'A receipt must be a photo (JPEG, PNG, WebP, HEIC) or a PDF')
  const expense = await repository.selectExpense(organizationId, expenseId)
  if (!expense) throw new HttpError(404, 'Receipt not found')
  if (expense.cancelled_at) throw new HttpError(400, 'This receipt is cancelled')
  await repository.upsertExpenseFile(organizationId, expenseId, { file_name: cleanFileName(fileName), mime_type: mimeType, data: body })
  return { ...expense, has_file: true }
}

export async function loadExpenseFile(organizationId: string, expenseId: string) {
  const file = await repository.selectExpenseFile(organizationId, expenseId)
  if (!file) throw new HttpError(404, 'This receipt has no file')
  return file
}

// ---- suppliers and what they are owed ----

export async function createSupplier(organizationId: string, input: z.infer<typeof supplierBody>) {
  return repository.insertSupplier(organizationId, input)
}

export async function listSuppliers(organizationId: string) {
  const rows = await repository.selectSuppliersWithBalance(organizationId)
  const suppliers = rows.map((row) => ({ ...row, owed: (Number(row.billed) - Number(row.paid)).toFixed(2) }))
  return {
    suppliers,
    // what the company owes in total: suppliers paid in advance (a negative balance) do not reduce it
    total_owed: suppliers.reduce((sum, supplier) => sum + Math.max(Number(supplier.owed), 0), 0).toFixed(2),
  }
}

// A supplier's statement of account: every bill and payment with the balance after each one.
// With a month ('YYYY-MM') it is that month's statement: the balance brought in, the month's entries,
// the balance carried out. Cancelled entries are listed (marked) but never change a balance.
export async function loadSupplierStatement(organizationId: string, supplierId: string, month: string | null) {
  const supplier = await repository.selectSupplier(prisma, organizationId, supplierId)
  if (!supplier) throw new HttpError(404, 'Supplier not found')
  const [all, sites] = await Promise.all([repository.selectSupplierEntries(organizationId, supplierId), siteMoney.selectSupplierSites(organizationId, supplierId)])

  let balance = 0
  let billed = 0
  let paid = 0
  const withBalance = all.map((entry) => {
    if (!entry.cancelled_at) {
      const amount = Number(entry.amount)
      if (entry.kind === 'bill') {
        balance += amount
        billed += amount
      } else {
        balance -= amount
        paid += amount
      }
      balance = Math.round(balance * 100) / 100
    }
    return { ...entry, balance: balance.toFixed(2) }
  })

  const months = [...new Set(all.map((entry) => entry.date.slice(0, 7)))].sort().reverse()
  const inMonth = month === null ? withBalance : withBalance.filter((entry) => entry.date.slice(0, 7) === month)
  const before = month === null ? [] : withBalance.filter((entry) => entry.date.slice(0, 7) < month)
  const opening = before.length > 0 ? before[before.length - 1].balance : '0.00'
  const closing = inMonth.length > 0 ? inMonth[inMonth.length - 1].balance : opening

  return {
    supplier: { ...supplier, billed: billed.toFixed(2), paid: paid.toFixed(2), owed: balance.toFixed(2) },
    month,
    months,
    // the sites this supplier has bills on: a payment to them comes out of one of these
    sites,
    opening_balance: opening,
    closing_balance: closing,
    entries: inMonth,
  }
}

export async function recordPayment(organizationId: string, supplierId: string, body: z.infer<typeof paymentBody>, userId: string) {
  const amount = roundMoney(body.amount)
  if (amount <= 0) throw new HttpError(400, 'Amount must be greater than 0')
  await prisma.$transaction(async (tx) => {
    if (!(await repository.selectDateNotInFuture(tx, body.payment_date))) throw new HttpError(400, 'The date cannot be in the future')
    const supplier = await repository.selectSupplier(tx, organizationId, supplierId)
    if (!supplier) throw new HttpError(404, 'Supplier not found')
    if (body.project_id !== null && !(await siteMoney.selectSite(tx, organizationId, body.project_id))) throw new HttpError(400, 'Site does not exist')
    await repository.insertPayment(tx, organizationId, { supplier_id: supplierId, amount, payment_date: body.payment_date, note: body.note, site_expense_id: null, project_id: body.project_id }, userId)
  })
  return loadSupplierStatement(organizationId, supplierId, null)
}

export async function cancelExpense(organizationId: string, expenseId: string, reason: string, userId: string) {
  await prisma.$transaction(async (tx) => {
    const current = await repository.selectExpenseForUpdate(tx, organizationId, expenseId)
    if (!current) throw new HttpError(404, 'Receipt not found')
    if (current.cancelled_at) throw new HttpError(400, 'This receipt is already cancelled')
    await repository.updateExpenseCancelled(tx, expenseId, userId, reason)
  })
}

export async function cancelPayment(organizationId: string, paymentId: string, reason: string, userId: string) {
  await prisma.$transaction(async (tx) => {
    const current = await repository.selectPaymentForUpdate(tx, organizationId, paymentId)
    if (!current) throw new HttpError(404, 'Payment not found')
    if (current.cancelled_at) throw new HttpError(400, 'This payment is already cancelled')
    if (current.site_expense_id !== null) throw new HttpError(400, 'This payment was made together with its receipt. Cancel the receipt and both are cancelled.')
    await repository.updatePaymentCancelled(tx, paymentId, userId, reason)
  })
}
