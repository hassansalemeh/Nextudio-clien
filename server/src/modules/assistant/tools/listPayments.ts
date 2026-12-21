import { z } from 'zod'
import { ToolName } from './toolNames'
import { idString, isoDate } from '../../../shared'
import { listPayments } from '../../payments/payments.service'

export const listPaymentsTool = {
  name: ToolName.ListPayments,
  description:
    'List payments received from clients in a date range, optionally for one project. ' +
    'Use the project_id from a source given by list_projects.',

  input: z.object({ from: isoDate('from'), to: isoDate('to'), project_id: idString('project_id').optional() }),

  async run(organizationId: string, args: { from: string; to: string; project_id?: string }) {
    const all = await listPayments(organizationId, args.project_id ?? null)
    const inRange = all.filter((payment) => !payment.cancelled_at && payment.payment_date >= args.from && payment.payment_date <= args.to)

    const rows = inRange.slice(0, 50).map((payment) => ({
      payment_date: payment.payment_date,
      amount: payment.amount,
      currency: 'USD',
      method: payment.method,
      client_name: payment.client_name,
      project_name: payment.project_name,
      source: { type: 'project', id: payment.project_id, label: payment.project_name, path: `/projects/${payment.project_id}` },
    }))
    return { truncated: inRange.length > 50, rows }
  },
}
