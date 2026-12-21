import { z } from 'zod'
import { ToolName } from './toolNames'
import { idString, roundMoney } from '../../../shared'
import { listInvoices } from '../../invoices/invoices.service'

export const getClientBalanceTool = {
  name: ToolName.GetClientBalance,
  description:
    'How much a client currently owes, across all their invoices. With no client_id, returns every client ' +
    'that currently owes money. Use the client_id from a source given by another tool.',

  input: z.object({ client_id: idString('client_id').optional() }),

  async run(organizationId: string, args: { client_id?: string }) {
    const invoices = await listInvoices(organizationId)
    const byClient = new Map<string, { client_id: string; client_name: string | null; balance_due: number }>()

    for (const invoice of invoices) {
      if (args.client_id && String(invoice.client_id) !== String(args.client_id)) continue
      const key = String(invoice.client_id)
      const entry = byClient.get(key) ?? { client_id: key, client_name: invoice.client_name, balance_due: 0 }
      entry.balance_due = roundMoney(entry.balance_due + invoice.amount_due)
      byClient.set(key, entry)
    }

    const rows = [...byClient.values()]
      .filter((entry) => args.client_id || entry.balance_due > 0)
      .sort((a, b) => b.balance_due - a.balance_due)
      .slice(0, 50)
      .map((entry) => ({
        client_name: entry.client_name,
        balance_due: entry.balance_due,
        currency: 'USD',
        source: { type: 'client', id: entry.client_id, label: entry.client_name, path: '/clients' },
      }))
    return rows
  },
}
