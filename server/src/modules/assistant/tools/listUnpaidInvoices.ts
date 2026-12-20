import { z } from 'zod'
import { ToolName } from './toolNames'
import { todayInCompanyTimezone } from '../../../shared'
import { listInvoices } from '../../invoices/invoices.service'
import { daysBetween } from './dateHelpers'

export const listUnpaidInvoicesTool = {
  name: ToolName.ListUnpaidInvoices,
  description:
    'List invoices that are not fully paid yet, with how many days overdue they are (past the due date). ' +
    'Use for questions about outstanding invoices, overdue clients, or money owed to the company.',

  input: z.object({}),

  async run(organizationId: string) {
    const today = todayInCompanyTimezone()
    const unpaid = (await listInvoices(organizationId))
      .filter((invoice) => invoice.status !== 'paid')
      .sort((a, b) => (a.due_date ?? a.invoice_date).localeCompare(b.due_date ?? b.invoice_date))

    const rows = unpaid.slice(0, 50).map((invoice) => ({
      invoice_number: invoice.invoice_number,
      client_name: invoice.client_name,
      project_name: invoice.project_name,
      invoice_date: invoice.invoice_date,
      due_date: invoice.due_date,
      total: invoice.total,
      amount_due: invoice.amount_due,
      currency: invoice.currency,
      status: invoice.status,
      days_overdue: invoice.due_date ? Math.max(0, daysBetween(invoice.due_date, today)) : null,
      source: { type: 'invoice', id: invoice.id, label: invoice.invoice_number, path: `/invoices/${invoice.id}` },
    }))
    return { truncated: unpaid.length > 50, rows }
  },
}
