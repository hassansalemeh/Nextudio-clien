import { z } from 'zod'
import { ToolName } from './toolNames'
import { listMissingReceipts } from '../../site-accounts/capture.service'
import { isSiteAccountsEnabled, SITE_ACCOUNTS_NOT_ENABLED } from './siteAccountsGate'

export const listMissingReceiptsTool = {
  name: ToolName.ListMissingReceipts,
  description:
    'List site expenses entered with no receipt photo or PDF filed yet, and how many days old each is. ' +
    'Only works for a company that has Site Accounts enabled.',

  input: z.object({}),

  async run(organizationId: string) {
    if (!(await isSiteAccountsEnabled(organizationId))) return SITE_ACCOUNTS_NOT_ENABLED

    const { receipts } = await listMissingReceipts(organizationId)
    const rows = receipts.slice(0, 50).map((receipt) => ({
      date: receipt.date,
      amount: receipt.amount,
      currency: 'USD',
      who: receipt.who,
      where: receipt.where,
      days_old: receipt.days,
      source: { type: 'site-accounts', id: receipt.id, label: 'Missing receipt', path: '/site-accounts' },
    }))
    return { enabled: true, truncated: receipts.length > 50, rows }
  },
}
