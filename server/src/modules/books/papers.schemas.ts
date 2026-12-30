import { z } from 'zod'

// An invoice or an estimate as the Books editor sends it: the paper as typed, line by line.
const line = (max: number) => z.string({ error: 'Text is expected' }).max(max, `At most ${max} characters`).optional().default('')
const dateOrEmpty = z
  .string({ error: 'A date is expected' })
  .trim()
  .refine((value) => value === '' || (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))), { message: 'The date is not a real date' })
  .optional()
  .default('')

const paperItem = z.object({
  service: line(300),
  description: line(5000),
  quantity: z.number({ error: 'The quantity must be a number' }).finite().min(0, 'The quantity must be 0 or more'),
  unit_price: z.number({ error: 'The unit price must be a number' }).finite().min(0, 'The unit price must be 0 or more'),
  vat: z.boolean().optional().default(false),
})

export const paperBody = z.object({
  number: z.string({ error: 'The number is required' }).trim().min(1, 'The number is required').max(100, 'The number is too long'),
  date: dateOrEmpty,
  due: dateOrEmpty,
  client: line(300),
  email: line(300),
  po: line(300),
  summary: line(2000),
  project_id: z.string().regex(/^\d+$/, 'The project is not valid').nullable().optional().default(null),
  items: z.array(paperItem).max(200, 'At most 200 items'),
  discount: z
    .object({ name: line(200), amount: z.number({ error: 'The discount must be a number' }).finite().min(0, 'The discount must be 0 or more'), type: z.enum(['$', '%']) })
    .nullable()
    .optional()
    .default(null),
  memo: line(20000),
  footer: line(1000),
  intro: line(20000),
  pterms: line(20000),
  tline: line(20000),
  notes: line(20000),
  excl: line(20000),
  accept: z.boolean().optional().default(false),
  crep: line(300),
  ctitle: line(300),
  nrep: line(300),
  ntitle: line(300),
  // sign for the company with its saved e-signature
  sign: z.boolean().optional().default(false),
})

export const ESTIMATE_STATES = ['draft', 'pending', 'accepted', 'rejected', 'approved'] as const
export const estimateStatusBody = z.object({ status: z.enum(ESTIMATE_STATES, { error: 'The status is not one of the list' }) })

export type PaperInput = z.infer<typeof paperBody>

// "Make it official" on the fee invoice card: the dates picked and the discount
const day = (label: string) => z.string({ error: `${label} is required` }).regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be a date`)
export const feeOfficialBody = z.object({
  from: day('From'),
  to: day('To'),
  discount: z.number({ error: 'The discount must be a number' }).finite().min(0, 'The discount must be 0 or more').optional().default(0),
})
export type FeeOfficialInput = z.infer<typeof feeOfficialBody>

// "+ New customer" in the editor: the customer is saved and picked in one step
export const quickCustomerBody = z.object({
  name: z.string({ error: 'Enter the customer.' }).trim().min(1, 'Enter the customer.').max(200, 'The name is too long'),
  email: line(300),
  phone: line(50),
})
export type QuickCustomerInput = z.infer<typeof quickCustomerBody>
