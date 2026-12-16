import { z } from 'zod'
import { idString, isoDate, optionalText, text } from '../../shared'

export const projectIdParams = z.object({ projectId: idString('Project id') })
export const expenseIdParams = z.object({ expenseId: idString('Receipt id') })

export const addSiteBody = z.object({ project_id: idString('Project') })
export const divisionBody = z.object({ name: text('Division name', { max: 100 }) })

export const expenseBody = z.object({
  project_id: idString('Site'),
  division_id: idString('Division'),
  supplier_name: optionalText('Supplier', { max: 150 }),
  amount: z.number({ error: 'Amount must be greater than 0' }).finite('Amount must be greater than 0').positive('Amount must be greater than 0'),
  expense_date: isoDate('Date'),
  reference: optionalText('Receipt no.', { max: 100 }),
})

// The file itself is the request body; only its name travels in the address
export const fileQuery = z.object({ name: text('File name', { max: 200 }) })
