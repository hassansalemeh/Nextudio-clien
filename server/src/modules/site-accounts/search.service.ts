import * as repository from './search.repository'

// One search box for everything in Site Accounts: suppliers, sites, receipts, the company's own
// money, client payments. A few of each, newest first; each result knows where it lives so the page
// can open it. Text of fewer than 2 characters finds nothing (it would match everything).
export async function searchEverything(organizationId: string, query: string) {
  const text = query.trim()
  const empty = { query: text, suppliers: [], sites: [], receipts: [], money: [], site_money: [] }
  if (text.length < 2) return empty
  // "1,200", "$450", "450.00": also look for that exact amount
  const numeric = text.replace(/[$,\s]/g, '')
  const amount = /^\d+(\.\d{1,2})?$/.test(numeric) ? Number(numeric) : null
  const [suppliers, sites, receipts, money, siteMoney] = await Promise.all([
    repository.searchSuppliers(organizationId, text),
    repository.searchSites(organizationId, text),
    repository.searchReceipts(organizationId, text, amount),
    repository.searchMoneyEntries(organizationId, text, amount),
    repository.searchSiteMoney(organizationId, text, amount),
  ])
  return { query: text, suppliers, sites, receipts, money, site_money: siteMoney }
}
