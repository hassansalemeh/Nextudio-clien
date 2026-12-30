import { z } from 'zod'
import { idString, isoDate, optionalIdString, optionalIsoDate, optionalText, text } from '../../shared'

export const ACCOUNT_KINDS = ['money', 'project', 'income', 'expense', 'partners', 'pass_through', 'equity', 'clearing'] as const
export const MONEY_TYPES = ['cash', 'wallet', 'bank', 'card'] as const
export const REPORT_GROUPS = ['fees', 'paid_back', 'other_income', 'staff', 'office', 'sub_consultants', 'client_costs', 'bank', 'other_costs', 'partners'] as const
export const ENTRY_KINDS = ['money_in', 'money_out', 'transfer', 'fee_from_site', 'fee_move', 'fee_adjust', 'correction', 'opening'] as const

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
  // a few words kept with the account, shown under its name; not sent: left as it is
  note: z.string().trim().max(500, 'The note is too long').nullable().optional(),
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
  // a partners category: the one partner the line belongs to (empty: split between all partners)
  partner_id: optionalIdString('Partner'),
  amount: amount(),
  project_id: optionalIdString('Project'),
  invoice_id: optionalIdString('Invoice'),
  open_item_id: optionalIdString('Open invoice'),
  description: text('Description', { max: 500 }),
  external_ref: optionalText('Reference', { max: 100 }),
  ...who,
})

// The construction division of a site cost: its two digits, or '' for none (see divisions.ts)
const division = z.string().regex(/^(\d{2})?$/, 'The division must be its two digits')

export const moneyOutBody = z.object({
  entry_date: isoDate('Date'),
  money_account_id: idString('Account'),
  category_id: idString('Category'),
  partner_id: optionalIdString('Partner'),
  amount: amount(),
  project_id: optionalIdString('Project'),
  description: text('Description', { max: 500 }),
  external_ref: optionalText('Reference', { max: 100 }),
  // kept only on a payment out of an account that sorts its site costs by division
  division: division.nullable().optional(),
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

// A fee taken from a project's site money: moves a fee that was charged (or any agreed fee) to the company
export const feeFromSiteBody = z.object({
  entry_date: isoDate('Date'),
  project_id: idString('Project'),
  // empty: the project's own fee category (design or contracting), as set in Settings
  category_id: optionalIdString('Category'),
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

// cancel_payment: the line is deleted for good, so the payment a fee line recorded is cancelled with it
export const reverseBody = z.object({ reason: text('A reason', { max: 500 }), cancel_payment: z.boolean().optional() })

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
  category_id: optionalIdString('Type'),
  supplier_id: optionalIdString('Supplier'),
  employee_id: optionalIdString('Employee'),
  // company: only lines that touch one of the company's own money accounts (not a site cash box)
  scope: z.enum(['company']).nullable().optional().default(null),
  q: z.string().trim().max(100).nullable().optional().transform((value) => value || null),
  limit: z.coerce.number().int().min(1).max(5000).optional().default(1000),
})

// one page of a money list; its totals are of every line the filters keep
export const entriesPageQuery = entriesQuery.omit({ limit: true }).extend({
  limit: z.coerce.number().int().min(1).max(500).optional().default(100),
  offset: z.coerce.number().int().min(0).optional().default(0),
  // asc: the oldest line first (the default is the newest first)
  order: z.enum(['asc', 'desc']).optional().default('desc'),
  // 1: leave out the lines that were reversed and their reversals (they stay in the books)
  live_only: z.enum(['1']).nullable().optional().default(null),
})

export const lockMonthBody = z.object({ confirm_unmatched: z.boolean().optional().default(false) })
// a month is never reopened without a written reason
export const reopenMonthBody = z.object({ reason: text('Reason', { max: 500 }) })
// locked_before: the start date of the open books; everything dated before it is locked. null: nothing is locked.
export const lockedThroughBody = z
  .object({ locked_through: isoDate('Locked through').nullable().optional(), locked_before: isoDate('Start date').nullable().optional() })
  .refine((body) => body.locked_through !== undefined || body.locked_before !== undefined, { message: 'Give the start date', path: ['locked_before'] })

// ---- corrections: only what is sent changes; the account never does ----
export const correctionBody = z.object({
  entry_date: isoDate('Date').optional(),
  money_account_id: idString('Account').optional(),
  category_id: idString('Category').optional(),
  amount: amount().optional(),
  project_id: idString('Project').nullable().optional(),
  description: text('Description', { max: 500 }).optional(),
  client_id: idString('Client').nullable().optional(),
  supplier_id: idString('Supplier').nullable().optional(),
  employee_id: idString('Employee').nullable().optional(),
  counterparty_name: z.string().trim().min(1).max(200).nullable().optional(),
  // helper B: take the fee charged on a site cost off, on its own (the site cost itself stays)
  remove_fee: z.literal(true).optional(),
  // money out: the construction division chosen in the form ('' : none)
  division: division.optional(),
})

// ---- construction divisions ----
export const divisionGuessQuery = z.object({
  // a line that is being edited ...
  entry_id: optionalIdString('Entry'),
  // ... or what is picked in the form of a new line
  account_id: optionalIdString('Account'),
  category_id: optionalIdString('Category'),
  supplier_id: optionalIdString('Supplier'),
  employee_id: optionalIdString('Employee'),
  who: optionalText('Who', { max: 200 }),
  description: optionalText('Description', { max: 500 }),
})
export const divisionReportQuery = z.object({ account_id: optionalIdString('Account') })
// A correction entry in the open month for a line of a locked month: how much more (+) or less (-) it should have been
export const correctionEntryBody = z.object({
  entry_date: isoDate('Date'),
  difference: z.number({ error: 'Enter the difference' }).finite().refine((value) => Math.abs(value) >= 0.01, 'The difference cannot be 0').refine((value) => Math.abs(value) <= 999999999999.99, 'The difference is too large'),
  description: text('Description', { max: 500 }),
})
export const correctionsQuery = z.object({ from: optionalIsoDate('From'), to: optionalIsoDate('To') })
export const duplicatesQuery = z.object({
  account_id: idString('Account'),
  entry_date: isoDate('Date'),
  amount: z.coerce.number().finite().positive('Amount must be greater than 0'),
})

// ---- fees on site costs ----
const voucherPrefix = (label: string) => z.string({ error: `${label} is required` }).trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/, `${label}: letters, numbers, - and _ only, at most 20`)
export const booksSettingsBody = z.object({
  receipt_voucher_prefix: voucherPrefix('Receipt prefix').optional(),
  payment_voucher_prefix: voucherPrefix('Payment voucher prefix').optional(),
  // the stored signature put on every receipt and voucher for the company (null: none)
  default_signer_id: idString('Stored signature').nullable().optional(),
  // both must be sent (empty = none chosen), so a body that forgot them never clears the fee categories
  contracting_fee_category_id: idString('Contracting fee category').nullable(),
  design_fee_category_id: idString('Design fee category').nullable(),
})
// The company's details as printed on every document: every field must be sent (empty = none)
const companyText = (label: string, max: number) => z.string({ error: `${label} is required` }).trim().max(max, `${label} is too long`).transform((value) => (value === '' ? null : value)).nullable()
export const companyDetailsBody = z.object({
  name: companyText('Name', 200),
  address: companyText('Address', 600),
  phone: companyText('Phone', 60),
  mobile: companyText('Mobile', 60),
  website: companyText('Website', 200),
  vat_number: companyText('VAT number', 60),
  footer: companyText('Footer', 600),
  bank_details: companyText('Bank details', 1000),
})
// {YY} or {YYYY} for the year, {N}, {NN}, {NNN}... for the counter; null goes back to the app's own numbering
const numberPattern = z
  .object({
    pattern: z
      .string()
      .trim()
      .min(3, 'The pattern is too short')
      .max(60, 'The pattern is too long')
      .regex(/\{N+\}/, 'The pattern needs a counter, for example {NNN}')
      .regex(/^([A-Za-z0-9_\-\/. ]|\{YY\}|\{YYYY\}|\{N+\})+$/, 'Use letters, digits, - _ / . and the tokens {YY}, {YYYY}, {NNN}'),
    next_number: z.number().int('The next number must be a whole number').min(1, 'The next number must be 1 or more').max(99999999),
  })
  .nullable()
export const numberPatternsBody = z.object({ invoice: numberPattern, estimate: numberPattern })
// A new project with its client, fee rate and (optionally) its own account for the client's site money
// the kinds of project
export const PROJECT_TYPES = ['design', 'contracting', 'design_build', 'project_management'] as const
export type ProjectType = (typeof PROJECT_TYPES)[number]

export const linkedProjectBody = z.object({
  client_id: optionalIdString('Client'),
  new_client: z
    .object({ name: text('Client name', { max: 200 }), email: z.string().trim().email('The client email is not valid').max(200).nullable().optional().default(null), phone: optionalText('Phone', { max: 50 }) })
    .nullable()
    .optional()
    .default(null),
  name: text('Project name', { max: 200 }),
  start_date: optionalIsoDate('Start date'),
  fee_percent: z.number().finite().min(0, 'The fee rate must be between 0 and 100').max(100, 'The fee rate must be between 0 and 100').optional().default(0),
  fees_count_as: z.enum(['contracting', 'design']).optional().default('contracting'),
  project_type: z.enum(PROJECT_TYPES).nullable().optional().default(null),
  // the fee agreed with the client for the whole project (optional)
  total_fee: z.number().finite().min(0, 'The agreed fee cannot be negative').max(99999999.99, 'The agreed fee is too large').nullable().optional().default(null),
  site_account: z
    .object({ code: text('Code', { max: 40 }), name: text('Account name', { max: 200 }), money_type: z.enum(MONEY_TYPES).optional().default('cash') })
    .nullable()
    .optional()
    .default(null),
})
export const projectFeeSettingsBody = z.object({
  fee_percent: z.number().finite().min(0, 'The fee rate must be between 0 and 100').max(100, 'The fee rate must be between 0 and 100'),
  fees_count_as: z.enum(['contracting', 'design']),
  // left out: the type is kept as it is
  project_type: z.enum(PROJECT_TYPES).nullable().optional(),
})
export const feeInvoiceBody = z.object({
  issued_on: isoDate('Date'),
  // only the site costs dated up to this day; empty: all of them
  through: optionalIsoDate('Up to'),
  discount_kind: z.enum(['none', 'amount', 'round5']).optional().default('none'),
  discount_amount: z.number().finite().positive().nullable().optional().default(null),
})
// "Move earned fees": the fee was already income when charged, so this only moves the cash
export const feeMoveBody = z.object({
  entry_date: isoDate('Date'),
  project_id: idString('Project'),
  from_account_id: idString('From account'),
  to_account_id: idString('To account'),
  amount: amount(),
  description: optionalText('Description', { max: 500 }),
  external_ref: optionalText('Reference', { max: 100 }),
})
export const feeInvoicePayBody = z.object({
  entry_date: isoDate('Date'),
  from_account_id: idString('From account'),
  to_account_id: idString('To account'),
  description: optionalText('Description', { max: 500 }),
})

// ---- vouchers ----

export const VOUCHER_TYPES = ['payment', 'receipt'] as const
export const voucherPartyParams = z.object({ id: idString('id'), party: z.enum(['other_party', 'company']) })

// a signature drawn on the pad: a PNG data URL (about 1 MB of image at most)
const signature = (label: string) => z.string({ error: `${label} is required` }).min(30, `${label} is required`).max(1_500_000, `${label} is too large`)

export const voucherBody = z.object({
  voucher_type: z.enum(VOUCHER_TYPES, { error: 'Choose a payment voucher or a receipt voucher' }),
  entry_date: isoDate('Date'),
  money_account_id: idString('Account'),
  category_id: idString('Category'),
  project_id: optionalIdString('Project'),
  invoice_id: optionalIdString('Invoice'),
  open_item_id: optionalIdString('Open invoice'),
  client_id: optionalIdString('Client'),
  supplier_id: optionalIdString('Supplier'),
  employee_id: optionalIdString('Employee'),
  party_name: text('Name', { max: 200 }),
  party_phone: optionalText('Phone', { max: 40 }),
  service: optionalText('What it is for', { max: 300 }),
  items: z
    .array(z.object({ description: text('Item', { max: 300 }), amount: amount('Item amount') }), { error: 'Add at least one item' })
    .min(1, 'Add at least one item')
    .max(50, 'A voucher holds at most 50 items'),
  other_party_signature: signature("The other party's signature"),
  other_party_signer_name: optionalText('Signed by', { max: 200 }),
  company_signature: signature("The company's signature").nullable().optional().default(null),
  company_signer_name: optionalText('Signed for the company by', { max: 200 }),
  company_signer_id: optionalIdString('Stored signature'),
})

// "Make receipt": a receipt (money in) or a payment voucher (money out) for lines that are already in the books.
// It records no money. Several lines make a combined receipt. The other party may sign on the pad, or on the paper.
export const voucherForEntriesBody = z.object({
  entry_ids: z.array(idString('Line'), { error: 'Choose at least one line' }).min(1, 'Choose at least one line').max(50, 'A receipt holds at most 50 lines'),
  // the receipt's own lines (they must add up to the money already in the books) and the project written on it
  items: z.array(z.object({ description: text('Item', { max: 300 }), amount: amount('Item amount') })).min(1, 'Add at least one item').max(50, 'A voucher holds at most 50 items').nullable().optional().default(null),
  project_id: optionalIdString('Project'),
  party_name: optionalText('Name', { max: 200 }),
  party_phone: optionalText('Phone', { max: 40 }),
  service: optionalText('What it is for', { max: 300 }),
  other_party_signature: signature("The other party's signature").nullable().optional().default(null),
  other_party_signer_name: optionalText('Signed by', { max: 200 }),
  company_signature: signature("The company's signature").nullable().optional().default(null),
  company_signer_name: optionalText('Signed for the company by', { max: 200 }),
  company_signer_id: optionalIdString('Stored signature'),
})

// Nextudio's own signature, saved from the Receipts screen (a PNG data URL)
export const savedSignatureBody = z.object({ image: signature('The signature') })
// Editing a move between accounts made in Books: the old move is reversed and the new one posted, in one step
export const moveReplaceBody = z.object({
  // the other entries of the same move, when the imported books held it as one line and Books as several
  also_reverse: z.array(idString('Line')).max(10).optional().default([]),
  move: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('transfer'), values: transferBody }),
    z.object({ kind: z.literal('fee_move'), values: feeMoveBody }),
    z.object({ kind: z.literal('fee_from_site'), values: feeFromSiteBody }),
  ]),
})

export const vouchersQuery = z.object({
  voucher_type: z.enum(VOUCHER_TYPES).nullable().optional().default(null),
  limit: z.coerce.number().int().min(1).max(2000).optional().default(500),
})

// ---- statements ----

const column = z.number().int().min(0).max(200)
export const statementMapping = z.object({
  header_row: z.number().int().min(1).max(200),
  date: column,
  description: column.nullable().optional().default(null),
  amount_mode: z.enum(['single', 'in_out'], { error: 'Choose one amount column, or a money-in and a money-out column' }),
  amount: column.nullable().optional().default(null),
  money_in: column.nullable().optional().default(null),
  money_out: column.nullable().optional().default(null),
  flip_sign: z.boolean().optional().default(false),
  date_format: z.enum(['dmy', 'mdy']).optional().default('dmy'),
})

// the file travels inside the JSON body (a statement is small), so the mapping can travel with it
const fileBase64 = z.string({ error: 'Choose a file' }).min(1, 'Choose a file').max(4_200_000, 'The largest a statement file can be is 3 MB')

export const statementFileBody = z.object({ account_id: idString('Account'), file_base64: fileBase64 })
export const statementUploadBody = z.object({
  // true: a statement of this account already saved for the same days is replaced by this one
  replace: z.boolean().optional().default(false),
  account_id: idString('Account'),
  file_name: text('File name', { max: 200 }),
  file_base64: fileBase64,
  mapping: statementMapping,
})
export const statementsQuery = z.object({ account_id: optionalIdString('Account') })
export const statementLineParams = z.object({ id: idString('id'), lineId: idString('lineId') })
export const statementMatchBody = z.object({ entry_line_id: idString('Line') })
export const statementAddBody = z.object({
  category_id: optionalIdString('Category'),
  transfer_account_id: optionalIdString('Other account'),
  project_id: optionalIdString('Project'),
  invoice_id: optionalIdString('Invoice'),
  open_item_id: optionalIdString('Open invoice'),
  description: optionalText('Description', { max: 500 }),
  ...who,
})

// ---- reports, to collect, suppliers, employees ----

export const rangeQuery = z.object({ from: optionalIsoDate('From'), to: optionalIsoDate('To') })
export const suppliersQuery = rangeQuery.extend({ project_id: optionalIdString('Project') })
export const accountStatementQuery = z.object({
  account_id: idString('Account'),
  from: optionalIsoDate('From'),
  to: optionalIsoDate('To'),
  // 1: leave out the lines that were reversed and their reversals (they stay in the books)
  live_only: z.enum(['1']).nullable().optional().default(null),
})
export const trialBalanceQuery = z.object({ as_of: optionalIsoDate('As of') })
const monthText = z.string({ error: 'Choose a month' }).regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'The month must look like 2027-01')
export const employeesQuery = z.object({ month: monthText })

export const openItemBody = z.object({
  description: text('Description', { max: 300 }),
  external_ref: text('Invoice number', { max: 80 }),
  amount_open: amount('Amount still to collect'),
  as_of: isoDate('As of'),
  client_id: optionalIdString('Client'),
  project_id: optionalIdString('Project'),
})

export const supplierBody = z.object({
  name: text('Supplier name', { max: 150 }),
  trade: optionalText('What for', { max: 100 }),
  phone: optionalText('Phone', { max: 50 }),
  notes: optionalText('Notes', { max: 500 }),
})

export const paySalaryBody = z.object({
  employee_id: idString('Employee'),
  month: monthText,
  entry_date: isoDate('Date'),
  money_account_id: idString('Account'),
  amount: amount().nullable().optional().default(null),
  category_id: optionalIdString('Category'),
  confirm_again: z.boolean().optional().default(false),
})

// ---- report documents, partners, supplier details, monthly providers, dashboard ----
export const DOCUMENT_NAMES = ['trial-balance', 'profit-and-loss', 'balance-sheet', 'cash-flow', 'account-balances', 'general-ledger', 'account-statement', 'partners', 'supplier-statement', 'employee-statement'] as const
export const documentParams = z.object({ name: z.enum(DOCUMENT_NAMES, { error: 'There is no such report' }) })
export const documentQuery = z.object({
  from: optionalIsoDate('From'),
  to: optionalIsoDate('To'),
  as_of: optionalIsoDate('As of'),
  account_id: optionalIdString('Account'),
  partner_id: optionalIdString('Partner'),
  supplier_id: optionalIdString('Supplier'),
  employee_id: optionalIdString('Employee'),
  project_id: optionalIdString('Project'),
  format: z.enum(['json', 'pdf']).optional().default('json'),
})

export const partnerBody = z.object({
  name: text('Name', { max: 120 }),
  code: optionalText('Code', { max: 40 }),
  is_active: z.boolean().optional().default(true),
})

const sentText = (label: string, max: number) =>
  z
    .string({ error: `${label} must be text` })
    .trim()
    .max(max, `${label} must be ${max} characters or fewer`)
    .nullable()
    .optional()
    .transform((value) => (value === undefined ? undefined : value || null))

export const supplierDetailsBody = z.object({
  // must be sent (empty = no code), so a body that forgot everything never wipes what Books keeps about a supplier
  code: z.string({ error: 'Code is required (it can be empty)' }).trim().max(40, 'Code is too long').nullable().transform((value) => value || null),
  email: z.union([z.literal(''), z.email('Enter a valid email').max(200)]).nullable().optional().transform((value) => value || null),
  is_monthly_provider: z.boolean().optional().default(false),
  monthly_amount: z.number().finite().min(0).nullable().optional().default(null),
  category_id: optionalIdString('Category'),
  // the shared supplier record: each is changed only when it is sent (not sent stays undefined, empty clears it)
  trade: sentText('Type of service', 100),
  phone: sentText('Phone', 50),
  notes: sentText('Notes', 500),
  // what a monthly service provider does for the company, shown on the Employees screen: changed only when sent
  monthly_service: sentText('Service', 200),
})

export const customerDetailsBody = z.object({
  code: z.string({ error: 'Code is required (it can be empty)' }).trim().max(40, 'Code is too long').nullable().transform((value) => value || null),
})

export const payProviderBody = z.object({
  supplier_id: idString('Supplier'),
  month: monthText,
  entry_date: isoDate('Date'),
  money_account_id: idString('Account'),
  amount: amount().nullable().optional().default(null),
  category_id: optionalIdString('Category'),
  confirm_again: z.boolean().optional().default(false),
})

export const dashboardQuery = z.object({
  year: z.coerce.number().int().min(2000).max(2100).nullable().optional().default(null),
  scope: z.enum(['company', 'projects', 'project']).optional().default('company'),
  project_id: optionalIdString('Project'),
  month: monthText.nullable().optional().default(null),
})
