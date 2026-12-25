import { z } from 'zod'
import { idString, isoDate, optionalIsoDate } from '../../shared'

// What the Suppliers, Employees and Customers screens of Books send. The messages are the ones the screens show.

const line = (label: string, max: number) =>
  z
    .string({ error: `${label} must be text` })
    .trim()
    .max(max, `${label} must be ${max} characters or fewer`)
    .nullable()
    .optional()
    .transform((value) => value || null)

const email = z
  .union([z.literal(''), z.email('Enter a valid email').max(200, 'Email is too long')])
  .nullable()
  .optional()
  .transform((value) => value || null)

export const yearQuery = z.object({ year: z.coerce.number({ error: 'The year must be a number' }).int().min(2000).max(2100) })

// "Add a supplier"
export const supplierCardBody = z.object({
  name: z.string({ error: 'Enter a name.' }).trim().min(1, 'Enter a name.').max(150, 'Name must be 150 characters or fewer'),
  trade: line('Type of service', 100),
  phone: line('Phone', 50),
  email,
  notes: line('Notes', 500),
})

// "Edit" of a supplier: the name is only read when the supplier can still be renamed
export const supplierCardEditBody = supplierCardBody.extend({ name: z.string({ error: 'Enter a name.' }).trim().max(150, 'Name must be 150 characters or fewer').optional() })

export const EMPLOYEE_STATUSES = ['Active', 'On leave', 'Left'] as const

// "Add or update an employee": a name that is already listed updates that employee
export const employeeCardBody = z.object({
  name: z.string({ error: 'Enter a name.' }).trim().min(1, 'Enter a name.').max(200, 'Name must be 200 characters or fewer'),
  role: line('Role', 200),
  monthly_salary: z.number({ error: 'Monthly salary must be a number' }).finite('Monthly salary must be a number').min(0, 'Monthly salary cannot be negative').max(9999999999.99, 'Monthly salary is too large').nullable().optional().default(null),
  start_date: optionalIsoDate('Start date'),
  phone: line('Phone', 50),
  nssf_number: line('NSSF number', 50),
  status: z.enum(EMPLOYEE_STATUSES, { error: 'Choose the status' }),
})

// A statement of account of one supplier or one employee. as: the words under the title (a supplier that is paid
// every month is shown as a monthly service provider, without its account). today: the day on the reader's clock.
export const partyStatementQuery = z.object({
  kind: z.enum(['supplier', 'employee'], { error: 'Choose a supplier or an employee' }),
  id: idString('id'),
  as: z.enum(['provider']).optional(),
  today: isoDate('Today').optional(),
  format: z.enum(['json', 'pdf']).optional().default('json'),
})
