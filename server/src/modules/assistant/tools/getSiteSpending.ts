import { z } from 'zod'
import { ToolName } from './toolNames'
import { idString } from '../../../shared'
import { siteSpendingByDivision } from '../../site-accounts/site-accounts.service'
import { isSiteAccountsEnabled, SITE_ACCOUNTS_NOT_ENABLED } from './siteAccountsGate'

export const getSiteSpendingTool = {
  name: ToolName.GetSiteSpending,
  description:
    'What was spent on one construction site, by division (materials, labor, etc), optionally for one month. ' +
    'Use the project_id of the site from a source given by list_projects. Only works for a company that has Site Accounts enabled.',

  input: z.object({
    project_id: idString('project_id'),
    month: z.string().regex(/^\d{4}-\d{2}$/, 'month must be YYYY-MM').optional(),
  }),

  async run(organizationId: string, args: { project_id: string; month?: string }) {
    if (!(await isSiteAccountsEnabled(organizationId))) return SITE_ACCOUNTS_NOT_ENABLED

    const divisions = await siteSpendingByDivision(organizationId, args.project_id, args.month ?? null)
    const total = divisions.reduce((sum, division) => sum + Number(division.spent), 0).toFixed(2)
    return {
      enabled: true,
      month: args.month ?? 'all time',
      total_spent: total,
      currency: 'USD',
      divisions,
      source: { type: 'project', id: args.project_id, label: 'Site spending', path: '/site-accounts' },
    }
  },
}
