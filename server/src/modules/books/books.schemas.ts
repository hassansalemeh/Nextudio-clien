import { z } from 'zod'
import { idString, isoDate, optionalIdString, optionalIsoDate, optionalText, text } from '../../shared'

export const ACCOUNT_KINDS = ['money', 'project', 'income', 'expense', 'partners', 'pass_through', 'equity', 'clearing'] as const
export const MONEY_TYPES = ['cash', 'wallet', 'bank', 'card'] as const
export const REPORT_GROUPS = ['fees', 'paid_back', 'other_income', 'staff', 'office', 'sub_consultants', 'client_costs', 'bank', 'other_costs', 'partners'] as const
export const ENTRY_KINDS = ['money_in', 'money_out', 'transfer', 'fee_from_site', 'opening'] as const

// An amount typed into Books: more than 0, at most what a numeric(14,2) column holds
export function amount(label = 'Amount') {
  return z
    .number({ error: `${label} must be a number` })
    .finite(`${label} must be a number`)
    .positive(`${label} must be greater than 0`)
    .max(999999999999.99, `${label} is too large`)
}

export const idParams = z.object({ id: idString('id') })
export const monthParams = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'The month must look like 2027-01') })

export const accountBody = z.object({
  code: text('Code', { max: 40 }),
  name: text('Name', { max: 200 }),
  kind: z.enum(ACCOUNT_KINDS, { error: 'Choose what kind of account this is' }),
  money_type: z.enum(MONEY_TYPES).nullable().optional().default(null),
  report_group: z.enum(REPORT_GROUPS).nullable().optional().default(null),
  project_id: optionalIdString('Project'),
  external_number: optionalText('Statement number', { max: 80 }),
  is_active: z.boolean().optional().default(true),
})

export const categoryBody = z.object({
  name: text('Name', { max: 120 }),
  direction: z.enum(['in', 'out'], { error: 'Choose money in or money out' }),
  account_id: optionalIdString('Account'),
  to_project_account: z.boolean().optional().default(false),
  needs_project: z.boolean().optional().default(false),
  records_payment: z.boolean().optional().default(false),
  is_active: z.boolean().optional().default(true),
  position: z.number().int().min(0).max(10000).optional().default(0),
})

// Who paid or was paid: one of the company's own clients, suppliers or employees, or just a name
const who = {
  client_id: optionalIdString('Client'),
  supplier_id: optionalIdString('Supplier'),
  employee_id: optionalIdString('Employee'),
  counterparty_name: optionalText('Who', { max: 200 }),
}

export const moneyInBody = z.object({
  entry_date: isoDate('Date'),
  money_account_id: idString('Account'),
  category_id: idString('Category'),
  amount: amount(),
  project_id: optionalIdString('Project'),
  invoice_id: optionalIdString('Invoice'),
  open_item_id: optionalIdString('Open invoice'),
  description: text('Description', { max: 500 }),
  external_ref: optionalText('Reference', { max: 100 }),
  ...who,
})

export const moneyOutBody = z.object({
  entry_date: isoDate('Date'),
  money_account_id: idString('Account'),
  category_id: idString('Category'),
  amount: amount(),
  project_id: optionalIdString('Project'),
  description: text('Description', { max: 500 }),
  external_ref: optionalText('Reference', { max: 100 }),
  ...who,
})

export const transferBody = z.object({
  entry_date: isoDate('Date'),
  from_account_id: idString('From account'),
  to_account_id: idString('To account'),
  amount: amount(),
  description: text('Description', { max: 500 }),
  external_ref: optionalText('Reference', { max: 100 }),
})

// A fee taken from a project's site money: always confirmed by the admin, never posted on its own
export const feeFromSiteBody = z.object({
  entry_date: isoDate('Date'),
  project_id: idString('Project'),
  category_id: idString('Category'),
  amount: amount(),
  fee_percent: z.number().finite().min(0).max(100).nullable().optional().default(null),
  parent_entry_id: optionalIdString('Client site payment'),
  // where the cash went, if it physically moved (from a site cash box to the safe, say)
  from_account_id: optionalIdString('From account'),
  to_account_id: optionalIdString('To account'),
  invoice_id: optionalIdString('Invoice'),
  description: text('Description', { max: 500 }),
  external_ref: optionalText('Reference', { max: 100 }),
})

export const reverseBody = z.object({ reason: text('A reason', { max: 500 }) })

export const postPaymentBody = z.object({
  money_account_id: idString('Account'),
  category_id: idString('Category'),
})

export const entriesQuery = z.object({
  from: optionalIsoDate('From'),
  to: optionalIsoDate('To'),
  account_id: optionalIdString('Account'),
  project_id: optionalIdString('Project'),
  kind: z.enum(ENTRY_KINDS).nullable().optional().default(null),
  limit: z.coerce.number().int().min(1).max(5000).optional().default(1000),
})

export const feeSuggestionQuery = z.object({
  project_id: idString('Project'),
  amount: z.coerce.number().finite().positive('Amount must be greater than 0'),
})

export const lockMonthBody = z.object({ confirm_unmatched: z.boolean().optional().default(false) })
export const lockedThroughBody = z.object({ locked_through: isoDate('Locked through') })
