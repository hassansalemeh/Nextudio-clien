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
  // what it was for, in the user's words
  note: optionalText('Note', { max: 300 }),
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
  // the site whose money pays it; left out: not from a site's money
  project_id: optionalIdString('Site'),
})

export const cancelBody = z.object({ reason: text('A reason', { max: 500 }) })

// One month of a supplier's statement, as 'YYYY-MM'. Left out: the whole history.
export const statementQuery = z.object({
  month: z.union([z.null(), z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must look like 2026-12')]).optional().default(null),
})

// ---- the Money page: books (statements of account) and their entries ----

export const bookIdParams = z.object({ bookId: idString('Account id') })
export const bookEntryIdParams = z.object({ entryId: idString('Entry id') })

export const bookBody = z.object({
  name: text('Account name', { max: 100 }),
  // 'company': the company's own money. 'client': money a client handed over for their project.
  kind: z.enum(['company', 'client'], { error: 'Say whether it is company money or client money' }),
  client_name: optionalText('Client', { max: 150 }),
})

export const bookEntryBody = z.object({
  direction: z.enum(['in', 'out'], { error: 'Say whether the money came in or went out' }),
  amount: positiveAmount,
  entry_date: isoDate('Date'),
  description: text('Description', { max: 300 }),
  category: optionalText('Paid to / for', { max: 100 }),
})

// ---- the money of a site ----

export const siteDivisionParams = z.object({ projectId: idString('Site id'), divisionId: idString('Division id') })
export const siteMoneyEntryIdParams = z.object({ entryId: idString('Entry id') })

export const siteMoneyBody = z.object({
  // 'client_in': the client paid money in for the site. 'to_company': the company's share, taken out of it.
  kind: z.enum(['client_in', 'to_company'], { error: 'Say whether the client paid in or it is the company share' }),
  amount: positiveAmount,
  entry_date: isoDate('Date'),
  note: optionalText('Note', { max: 300 }),
  // for the company share: the place it went into (the safe, Whish...); left out: not recorded in any
  place_id: optionalIdString('Place'),
})

// The company's own money, all places together: one month, one place, or everything
export const companyMoneyQuery = z.object({
  month: z.union([z.null(), z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must look like 2026-12')]).optional().default(null),
  place: z.union([z.null(), z.string().regex(/^\d+$/, 'place must be an id')]).optional().default(null),
})

// ---- Add: one place to record anything; the system works out where it belongs ----

export const captureSuggestBody = z.object({
  // who was paid, or who paid: a supplier, a client, an employee...
  who: text('Who', { max: 150 }),
})

// Before saving: does this look like something already in?
export const captureCheckBody = z.object({
  kind: z.enum(['site_cost', 'client_in', 'company_out', 'company_in'], { error: 'Say what it is' }),
  amount: positiveAmount,
  date: isoDate('Date'),
  who: optionalText('Who', { max: 150 }).transform((value) => value ?? ''),
  supplier_id: optionalIdString('Supplier'),
  reference: optionalText('Receipt no.', { max: 100 }),
  site_id: optionalIdString('Site'),
  place_id: optionalIdString('Place'),
})

// One search box for everything
export const searchQuery = z.object({ q: z.string().max(100).optional().default('') })

// The month-end page: one month ('YYYY-MM'), or none for the latest month that has anything
export const monthEndQuery = z.object({
  month: z.union([z.null(), z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must look like 2026-12')]).optional().default(null),
})
