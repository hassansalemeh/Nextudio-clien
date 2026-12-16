import type { z } from 'zod'
import { prisma } from '../../db'
import { HttpError, roundMoney } from '../../shared'
import { MAX_RECEIPT_FILE_BYTES, cleanFileName, detectReceiptMimeType } from './site-accounts.files'
import type { expenseBody } from './site-accounts.schemas'
import * as repository from './site-accounts.repository'

// Site Accounts: each construction site with its divisions and what was spent on each. One receipt =
// one row in site_expenses, filed under one site (a project marked as a construction site) and one
// division, optionally with the photo or PDF of the receipt.

type Division = { id: string; name: string; spent: string; receipts: number }

// Everything the page shows, in one request
export async function loadOverview(organizationId: string) {
  const [sites, spending, divisions, availableProjects] = await Promise.all([
    repository.selectSites(organizationId),
    repository.selectSpendingBySiteAndDivision(organizationId),
    repository.selectDivisions(organizationId),
    repository.selectProjectsNotSites(organizationId),
  ])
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
      }
    }),
    divisions,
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
    return repository.insertExpense(tx, organizationId, { ...body, amount }, userId)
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
