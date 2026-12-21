import { z } from 'zod'
import { ToolName } from './toolNames'
import { loadMonthEnd } from '../../site-accounts/month-end.service'
import { isSiteAccountsEnabled, SITE_ACCOUNTS_NOT_ENABLED } from './siteAccountsGate'

export const getMonthEndTool = {
  name: ToolName.GetMonthEnd,
  description:
    'Site Accounts month-end summary: money in/out by site, what is owed to suppliers, and things worth a ' +
    "second look (overspent sites, suppliers paid in advance). With no month, uses the latest month that has anything. " +
    'Only works for a company that has Site Accounts enabled.',

  input: z.object({ month: z.string().regex(/^\d{4}-\d{2}$/, 'month must be YYYY-MM').optional() }),

  async run(organizationId: string, args: { month?: string }) {
    if (!(await isSiteAccountsEnabled(organizationId))) return SITE_ACCOUNTS_NOT_ENABLED

    const monthEnd = await loadMonthEnd(organizationId, args.month ?? null)
    return {
      enabled: true,
      month: monthEnd.month,
      currency: 'USD',
      site_totals: monthEnd.site_totals,
      supplier_totals: monthEnd.supplier_totals,
      sites_overspent: monthEnd.checks.sites_overspent,
      suppliers_in_advance: monthEnd.checks.suppliers_in_advance,
      missing_receipts_count: monthEnd.checks.missing_receipts.length,
      source: { type: 'site-accounts', id: 'month-end', label: `Month-end (${monthEnd.month})`, path: '/site-accounts' },
    }
  },
}
