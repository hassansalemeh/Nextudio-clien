import { z } from 'zod'
import { ToolName } from './toolNames'
import { listSuppliers } from '../../site-accounts/site-accounts.service'
import { isSiteAccountsEnabled, SITE_ACCOUNTS_NOT_ENABLED } from './siteAccountsGate'

export const listSupplierBalancesTool = {
  name: ToolName.ListSupplierBalances,
  description:
    'List suppliers with what they have billed, what has been paid, and what is currently owed to them. ' +
    'Only works for a company that has Site Accounts enabled.',

  input: z.object({}),

  async run(organizationId: string) {
    if (!(await isSiteAccountsEnabled(organizationId))) return SITE_ACCOUNTS_NOT_ENABLED

    const { suppliers, total_owed } = await listSuppliers(organizationId)
    const rows = suppliers.slice(0, 50).map((supplier) => ({
      name: supplier.name,
      trade: supplier.trade,
      billed: supplier.billed,
      paid: supplier.paid,
      owed: supplier.owed,
      currency: 'USD',
      source: { type: 'supplier', id: supplier.id, label: supplier.name, path: '/site-accounts' },
    }))
    return { enabled: true, total_owed, currency: 'USD', truncated: suppliers.length > 50, rows }
  },
}
