import type { z } from 'zod'
import { prisma } from '../../db'
import { HttpError, roundMoney } from '../../shared'
import type { siteMoneyBody } from './site-accounts.schemas'
import { selectDateNotInFuture, selectDivision } from './site-accounts.repository'
import { selectBook } from './money-books.repository'
import * as repository from './site-money.repository'

// The money of a site: what the client paid in, what went out to suppliers and on costs, the
// company's share, and what is left. Sites are run with the client's money, so this is kept apart
// from the company's own money (the Money page).

const KIND_LABEL: Record<repository.SiteMoneyKind, string> = {
  client_in: 'Client paid in',
  to_company: 'Company share',
  from_company: 'Put back by the company',
  other_in: 'Other money in',
  other_out: 'Other money out',
}

// One site: its money, and every entry that is neither a receipt nor a payment to a supplier
export async function loadSiteMoney(organizationId: string, projectId: string) {
  const site = await repository.selectSite(prisma, organizationId, projectId)
  if (!site) throw new HttpError(404, 'Site not found')
  const [totals, entries, companyName, places] = await Promise.all([
    repository.selectSiteMoneyTotals(organizationId, projectId),
    repository.selectSiteMoneyEntries(organizationId, projectId),
    repository.selectCompanyName(organizationId),
    repository.selectPlaces(organizationId),
  ])
  return {
    site,
    company_name: companyName,
    // where the company keeps its own money: the share can go straight into one of these
    places,
    money: totals[0],
    entries: entries.map((entry) => ({ ...entry, label: KIND_LABEL[entry.kind], direction: entry.kind === 'client_in' || entry.kind === 'from_company' || entry.kind === 'other_in' ? 'in' : 'out' })),
  }
}

export async function addSiteMoney(organizationId: string, projectId: string, body: z.infer<typeof siteMoneyBody>, userId: string) {
  const amount = roundMoney(body.amount)
  if (amount <= 0) throw new HttpError(400, 'Amount must be greater than 0')
  await prisma.$transaction(async (tx) => {
    if (!(await selectDateNotInFuture(tx, body.entry_date))) throw new HttpError(400, 'The date cannot be in the future')
    const site = await repository.selectSite(tx, organizationId, projectId)
    if (!site) throw new HttpError(404, 'Site not found')
    const intoPlace = body.kind === 'to_company' ? body.place_id : null
    if (intoPlace !== null) {
      const place = await selectBook(tx, organizationId, intoPlace)
      if (!place || place.kind !== 'company') throw new HttpError(400, 'That place does not exist')
    }
    const entryId = await repository.insertSiteMoneyEntry(tx, organizationId, projectId, { kind: body.kind, amount, entry_date: body.entry_date, note: body.note }, userId)
    // the share lands in the company's own money in the same step, so nobody enters it twice
    if (intoPlace !== null) {
      await repository.insertShareIntoPlace(tx, organizationId, intoPlace, entryId, { amount, entry_date: body.entry_date, description: `Share from ${site.name}${body.note ? ` (${body.note})` : ''}`, category: site.name }, userId)
    }
  })
  return loadSiteMoney(organizationId, projectId)
}

export async function cancelSiteMoney(organizationId: string, entryId: string, reason: string, userId: string) {
  await prisma.$transaction(async (tx) => {
    const current = await repository.selectSiteMoneyEntryState(tx, organizationId, entryId)
    if (!current) throw new HttpError(404, 'Entry not found')
    const cancelled = !current.cancelled_at && (await repository.updateSiteMoneyEntryCancelled(tx, organizationId, entryId, userId, reason))
    if (!cancelled) throw new HttpError(400, 'This entry is already cancelled')
    // and the matching entry in the company's own money, if the share was put into a place
    await repository.updateShareInPlaceCancelled(tx, organizationId, entryId, userId, reason)
  })
}

// What opens when a division card is pressed: every receipt under that division of that site
export async function loadDivisionReceipts(organizationId: string, projectId: string, divisionId: string) {
  const site = await repository.selectSite(prisma, organizationId, projectId)
  if (!site) throw new HttpError(404, 'Site not found')
  const division = await selectDivision(prisma, organizationId, divisionId)
  if (!division) throw new HttpError(404, 'Division not found')
  const receipts = await repository.selectDivisionReceipts(organizationId, projectId, divisionId)
  const counted = receipts.filter((receipt) => !receipt.cancelled_at)
  return {
    site,
    division: { id: division.id, name: division.name },
    spent: counted.reduce((sum, receipt) => sum + Number(receipt.amount), 0).toFixed(2),
    receipts,
  }
}

// For the Money page: the company's share from each site (what it earned by running them)
export async function loadCompanyShares(organizationId: string) {
  const totals = await repository.selectSiteMoneyTotals(organizationId)
  const sites = await Promise.all(totals.map(async (row) => ({ ...(await repository.selectSite(prisma, organizationId, row.project_id))!, share: row.company_share })))
  const withShare = sites.filter((site) => Number(site.share) !== 0).sort((a, b) => Number(b.share) - Number(a.share))
  return { sites: withShare, total: withShare.reduce((sum, site) => sum + Number(site.share), 0).toFixed(2) }
}
