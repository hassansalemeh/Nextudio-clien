import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { cents, dateInput, dateOnly, type Db, LIVE_ENTRY, moneyText } from './books.shared'

// Fees charged on site costs: the company's settings, what each project's fees count as, and the fee invoices.

export type FeeTiming = 'collected' | 'charged'

export async function selectSettings(organizationId: string, db: Db = prisma) {
  const row = await db.books_settings.findUnique({ where: { organization_id: BigInt(organizationId) } })
  return {
    fee_income_timing: (row?.fee_income_timing ?? 'collected') as FeeTiming,
    contracting_fee_category_id: row?.contracting_fee_category_id?.toString() ?? null,
    design_fee_category_id: row?.design_fee_category_id?.toString() ?? null,
  }
}

export async function upsertSettings(organizationId: string, input: { fee_income_timing: FeeTiming; contracting_fee_category_id: string | null; design_fee_category_id: string | null }, db: Db = prisma) {
  const data = {
    fee_income_timing: input.fee_income_timing,
    contracting_fee_category_id: input.contracting_fee_category_id ? BigInt(input.contracting_fee_category_id) : null,
    design_fee_category_id: input.design_fee_category_id ? BigInt(input.design_fee_category_id) : null,
    updated_at: new Date(),
  }
  await db.books_settings.upsert({ where: { organization_id: BigInt(organizationId) }, create: { organization_id: BigInt(organizationId), ...data }, update: data })
}

export async function selectFeesCountAs(organizationId: string, projectId: string, db: Db = prisma): Promise<'contracting' | 'design'> {
  const row = await db.books_project_settings.findUnique({ where: { organization_id_project_id: { organization_id: BigInt(organizationId), project_id: BigInt(projectId) } } })
  return row?.fees_count_as === 'design' ? 'design' : 'contracting'
}

export async function upsertProjectFeeSettings(tx: Db, organizationId: string, projectId: string, input: { fee_percent: number; fees_count_as: 'contracting' | 'design' }) {
  const org = BigInt(organizationId)
  await tx.projects.updateMany({ where: { organization_id: org, id: BigInt(projectId) }, data: { nextudio_share_percent: input.fee_percent } })
  await tx.books_project_settings.upsert({
    where: { organization_id_project_id: { organization_id: org, project_id: BigInt(projectId) } },
    create: { organization_id: org, project_id: BigInt(projectId), fees_count_as: input.fees_count_as },
    update: { fees_count_as: input.fees_count_as },
  })
}

// The fee category a project's fees post to (design or contracting), with the income account behind it
export async function selectFeeCategory(organizationId: string, projectId: string, db: Db = prisma) {
  const settings = await selectSettings(organizationId, db)
  const countAs = await selectFeesCountAs(organizationId, projectId, db)
  const id = countAs === 'design' ? settings.design_fee_category_id : settings.contracting_fee_category_id
  if (!id) return null
  return db.books_categories.findFirst({ where: { organization_id: BigInt(organizationId), id: BigInt(id), is_active: true }, include: { account: { select: { id: true, kind: true } } } })
}

export async function selectReceivableAccount(organizationId: string, db: Db = prisma) {
  const row = await db.books_accounts.findFirst({ where: { organization_id: BigInt(organizationId), kind: 'receivable', is_active: true }, select: { id: true } })
  return row ? row.id.toString() : null
}

// Fees charged to a project and counted as income already, but not collected yet (whole cents)
export async function selectReceivableCents(organizationId: string, projectId: string, db: Db = prisma) {
  const rows = await db.$queryRaw<{ balance: Prisma.Decimal | null }[]>`
    SELECT sum(l.debit) - sum(l.credit) AS balance
    FROM books_entry_lines l JOIN books_accounts a ON a.id = l.account_id
    WHERE l.organization_id = ${BigInt(organizationId)} AND a.kind = 'receivable' AND l.project_id = ${BigInt(projectId)}`
  return cents(rows[0]?.balance ?? 0)
}

// Charged site costs of a project that are not on a fee invoice yet, oldest first
export async function selectUninvoicedCharges(organizationId: string, projectId: string, through: string | null, db: Db = prisma) {
  const rows = await db.books_entries.findMany({
    where: {
      organization_id: BigInt(organizationId),
      project_id: BigInt(projectId),
      kind: 'money_out',
      fee_amount: { gt: 0 },
      fee_invoice_line: { is: null },
      ...LIVE_ENTRY,
      ...(through ? { entry_date: { lte: dateInput(through) } } : {}),
    },
    select: { id: true, entry_date: true, description: true, amount: true, fee_percent: true, fee_amount: true },
    orderBy: [{ entry_date: 'asc' }, { id: 'asc' }],
  })
  return rows.map((row) => ({
    entry_id: row.id.toString(),
    entry_date: dateOnly(row.entry_date),
    description: row.description,
    base_amount: moneyText(row.amount),
    fee_percent: (row.fee_percent ?? new Prisma.Decimal(0)).toFixed(2),
    fee_amount: moneyText(row.fee_amount ?? 0),
  }))
}

// What the project was charged, and what was taken from its site money as fees (whole cents, live entries only)
export async function selectFeeTotals(organizationId: string, projectId: string, db: Db = prisma) {
  const org = BigInt(organizationId)
  const charged = await db.books_entries.aggregate({ where: { organization_id: org, project_id: BigInt(projectId), kind: 'money_out', ...LIVE_ENTRY }, _sum: { fee_amount: true } })
  const taken = await db.$queryRaw<{ taken: Prisma.Decimal | null }[]>`
    SELECT sum(l.debit) - sum(l.credit) AS taken
    FROM books_entry_lines l JOIN books_entries e ON e.id = l.entry_id JOIN books_accounts a ON a.id = l.account_id
    WHERE l.organization_id = ${org} AND a.kind = 'project' AND a.project_id = ${BigInt(projectId)}
      AND e.kind = 'fee_from_site' AND e.reversal_of_id IS NULL AND e.reversed_at IS NULL`
  const discounts = await db.books_fee_invoices.aggregate({ where: { organization_id: org, project_id: BigInt(projectId), cancelled_at: null }, _sum: { discount_amount: true } })
  return { charged: cents(charged._sum.fee_amount ?? 0), collected: cents(taken[0]?.taken ?? 0), discounted: cents(discounts._sum.discount_amount ?? 0) }
}

const INVOICE_INCLUDE = { entries: { include: { entry: { select: { entry_date: true, description: true } } }, orderBy: { entry_id: 'asc' } } } satisfies Prisma.books_fee_invoicesInclude
type InvoiceRow = Prisma.books_fee_invoicesGetPayload<{ include: typeof INVOICE_INCLUDE }>

async function mapInvoices(organizationId: string, rows: InvoiceRow[], db: Db) {
  const paymentIds = rows.map((row) => row.payment_entry_id).filter((id): id is bigint => id !== null)
  const live = new Set((await db.books_entries.findMany({ where: { organization_id: BigInt(organizationId), id: { in: paymentIds }, reversed_at: null }, select: { id: true } })).map((row) => row.id.toString()))
  return rows.map((row) => {
    const paid = row.payment_entry_id !== null && live.has(row.payment_entry_id.toString())
    return {
      id: row.id.toString(),
      project_id: row.project_id.toString(),
      invoice_number: row.invoice_number,
      issued_on: dateOnly(row.issued_on),
      charged_total: moneyText(row.charged_total),
      discount_kind: row.discount_kind,
      discount_amount: moneyText(row.discount_amount),
      total: moneyText(row.total),
      status: row.cancelled_at !== null ? 'cancelled' : paid ? 'paid' : 'official',
      payment_entry_id: paid ? row.payment_entry_id!.toString() : null,
      discount_entry_id: row.discount_entry_id?.toString() ?? null,
      cancel_reason: row.cancel_reason,
      lines: row.entries.map((line) => ({
        entry_id: line.entry_id.toString(),
        entry_date: dateOnly(line.entry.entry_date),
        description: line.entry.description,
        base_amount: moneyText(line.base_amount),
        fee_percent: line.fee_percent.toFixed(2),
        fee_amount: moneyText(line.fee_amount),
      })),
    }
  })
}

export async function selectFeeInvoices(organizationId: string, projectId: string, db: Db = prisma) {
  const rows = await db.books_fee_invoices.findMany({ where: { organization_id: BigInt(organizationId), project_id: BigInt(projectId) }, include: INVOICE_INCLUDE, orderBy: { id: 'desc' } })
  return mapInvoices(organizationId, rows, db)
}

export async function selectFeeInvoice(organizationId: string, id: string, db: Db = prisma) {
  const row = await db.books_fee_invoices.findFirst({ where: { organization_id: BigInt(organizationId), id: BigInt(id) }, include: INVOICE_INCLUDE })
  return row ? (await mapInvoices(organizationId, [row], db))[0] : null
}

export async function selectLastFeeInvoiceNumber(tx: Db, organizationId: string, prefix: string) {
  const rows = await tx.books_fee_invoices.findMany({ where: { organization_id: BigInt(organizationId), invoice_number: { startsWith: `${prefix}-` } }, select: { invoice_number: true } })
  return rows.reduce((max, row) => Math.max(max, Number(row.invoice_number.slice(prefix.length + 1)) || 0), 0)
}
