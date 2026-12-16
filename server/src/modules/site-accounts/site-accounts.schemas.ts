import { z } from 'zod'
import { idString, isoDate, optionalIdString, optionalText, text } from '../../shared'

export const projectIdParams = z.object({ projectId: idString('Project id') })
export const expenseIdParams = z.object({ expenseId: idString('Receipt id') })
export const supplierIdParams = z.object({ supplierId: idString('Supplier id') })
export const paymentIdParams = z.object({ paymentId: idString('Payment id') })

export const addSiteBody = z.object({ project_id: idString('Project') })
export const divisionBody = z.object({ name: text('Division name', { max: 100 }) })

export const expenseBody = z.object({
  project_id: idString('Site'),
  division_id: idString('Division'),
  supplier_id: optionalIdString('Supplier'),
  // 'paid': the money was handed over with the receipt. 'later': it is a bill, added to what the supplier is owed.
  payment: z.enum(['paid', 'later'], { error: 'Say whether it was paid now or is to pay later' }),
  amount: z.number({ error: 'Amount must be greater than 0' }).finite('Amount must be greater than 0').positive('Amount must be greater than 0'),
  expense_date: isoDate('Date'),
  reference: optionalText('Receipt no.', { max: 100 }),
})

// The file itself is the request body; only its name travels in the address
export const fileQuery = z.object({ name: text('File name', { max: 200 }) })

const positiveAmount = z.number({ error: 'Amount must be greater than 0' }).finite('Amount must be greater than 0').positive('Amount must be greater than 0')

export const supplierBody = z.object({
  name: text('Supplier name', { max: 150 }),
  trade: optionalText('Trade', { max: 100 }),
  phone: optionalText('Phone', { max: 50 }),
})

// A payment made to a supplier on its own (not together with a receipt)
export const paymentBody = z.object({
  amount: positiveAmount,
  payment_date: isoDate('Date'),
  note: optionalText('Note', { max: 300 }),
})

export const cancelBody = z.object({ reason: text('A reason', { max: 500 }) })

// One month of a supplier's statement, as 'YYYY-MM'. Left out: the whole history.
export const statementQuery = z.object({
  month: z.union([z.null(), z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must look like 2026-12')]).optional().default(null),
})
