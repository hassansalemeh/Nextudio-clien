import { Prisma } from '../../generated/prisma/client'
import { PROJECT_TYPES, type ProjectType } from './books.schemas'
import { prisma } from '../../db'
import { cents, dateInput, dateOnly, type Db, LIVE_ENTRY, moneyText } from './books.shared'

// Fees charged on site costs: the company's settings, what each project's fees count as, and the fee invoices.

export async function selectSettings(organizationId: string, db: Db = prisma) {
  const row = await db.books_settings.findUnique({ where: { organization_id: BigInt(organizationId) } })
  return {
    contracting_fee_category_id: row?.contracting_fee_category_id?.toString() ?? null,
    design_fee_category_id: row?.design_fee_category_id?.toString() ?? null,
    receipt_voucher_prefix: row?.receipt_voucher_prefix ?? 'RV',
    payment_voucher_prefix: row?.payment_voucher_prefix ?? 'PV',
    default_signer_id: row?.default_signer_id?.toString() ?? null,
  }
}

const COMPANY_FIELDS = ['name', 'address', 'phone', 'mobile', 'website', 'vat_number', 'footer', 'bank_details'] as const
export type CompanyDetails = Record<(typeof COMPANY_FIELDS)[number], string | null>

// What is printed on every document. The name falls back to the company's name in the app.
export async function selectCompanyDetails(organizationId: string, db: Db = prisma): Promise<CompanyDetails> {
  const org = BigInt(organizationId)
  const row = await db.books_company_details.findUnique({ where: { organization_id: org } })
  const organization = row?.name ? null : await db.organizations.findUnique({ where: { id: org }, select: { name: true } })
  return { name: row?.name ?? organization?.name ?? null, address: row?.address ?? null, phone: row?.phone ?? null, mobile: row?.mobile ?? null, website: row?.website ?? null, vat_number: row?.vat_number ?? null, footer: row?.footer ?? null, bank_details: row?.bank_details ?? null }
}

// The details as they were first filled in are kept next to them, so that they can be put back.
export async function upsertCompanyDetails(organizationId: string, input: CompanyDetails, db: Db = prisma) {
  const org = BigInt(organizationId)
  const fields = Object.fromEntries(COMPANY_FIELDS.map((field) => [field, input[field]]))
  const row = await db.books_company_details.findUnique({ where: { organization_id: org } })
  const first = row === null ? fields : Object.fromEntries(COMPANY_FIELDS.map((field) => [field, row[field]]))
  const data = { ...fields, updated_at: new Date(), ...(row === null || row.original === null ? { original: first } : {}) }
  await db.books_company_details.upsert({ where: { organization_id: org }, create: { organization_id: org, ...data }, update: data })
}

// "Back to the original details": the details as they were first filled in. False when there are none to go back to.
export async function restoreCompanyDetails(organizationId: string, db: Db = prisma) {
  const org = BigInt(organizationId)
  const row = await db.books_company_details.findUnique({ where: { organization_id: org }, select: { original: true } })
  if (!row || row.original === null || typeof row.original !== 'object' || Array.isArray(row.original)) return false
  const original = row.original as Record<string, unknown>
  const data = Object.fromEntries(COMPANY_FIELDS.map((field) => [field, typeof original[field] === 'string' ? (original[field] as string) : null]))
  await db.books_company_details.update({ where: { organization_id: org }, data: { ...data, updated_at: new Date() } })
  return true
}

export async function upsertSettings(organizationId: string, input: { contracting_fee_category_id: string | null; design_fee_category_id: string | null; receipt_voucher_prefix?: string; payment_voucher_prefix?: string; default_signer_id?: string | null }, db: Db = prisma) {
  const data = {
    contracting_fee_category_id: input.contracting_fee_category_id ? BigInt(input.contracting_fee_category_id) : null,
    design_fee_category_id: input.design_fee_category_id ? BigInt(input.design_fee_category_id) : null,
    ...(input.receipt_voucher_prefix ? { receipt_voucher_prefix: input.receipt_voucher_prefix } : {}),
    ...(input.payment_voucher_prefix ? { payment_voucher_prefix: input.payment_voucher_prefix } : {}),
    ...(input.default_signer_id !== undefined ? { default_signer_id: input.default_signer_id ? BigInt(input.default_signer_id) : null } : {}),
    updated_at: new Date(),
  }
  await db.books_settings.upsert({ where: { organization_id: BigInt(organizationId) }, create: { organization_id: BigInt(organizationId), ...data }, update: data })
}

export async function selectFeesCountAs(organizationId: string, projectId: string, db: Db = prisma): Promise<'contracting' | 'design'> {
  const row = await db.books_project_settings.findUnique({ where: { organization_id_project_id: { organization_id: BigInt(organizationId), project_id: BigInt(projectId) } } })
  return row?.fees_count_as === 'design' ? 'design' : 'contracting'
}

const isProjectType = (value: string | null | undefined): value is ProjectType => (PROJECT_TYPES as readonly string[]).includes(value ?? '')

export async function selectProjectType(organizationId: string, projectId: string, db: Db = prisma): Promise<ProjectType | null> {
  const row = await db.books_project_settings.findUnique({ where: { organization_id_project_id: { organization_id: BigInt(organizationId), project_id: BigInt(projectId) } } })
  return isProjectType(row?.project_type) ? row.project_type : null
}

// the type and what the fees count as, of every project that has said either
export async function selectProjectSettings(organizationId: string) {
  const rows = await prisma.books_project_settings.findMany({ where: { organization_id: BigInt(organizationId) } })
  // position: where the project stands in the lists of projects (null: after the others, as it was made)
  return rows.map((row) => ({ project_id: row.project_id.toString(), project_type: isProjectType(row.project_type) ? row.project_type : null, fees_count_as: row.fees_count_as === 'design' ? 'design' : 'contracting', position: row.position }))
}

export async function upsertProjectFeeSettings(tx: Db, organizationId: string, projectId: string, input: { fee_percent: number; fees_count_as: 'contracting' | 'design'; project_type?: ProjectType | null }) {
  const org = BigInt(organizationId)
  await tx.projects.updateMany({ where: { organization_id: org, id: BigInt(projectId) }, data: { nextudio_share_percent: input.fee_percent } })
  await tx.books_project_settings.upsert({
    where: { organization_id_project_id: { organization_id: org, project_id: BigInt(projectId) } },
    create: { organization_id: org, project_id: BigInt(projectId), fees_count_as: input.fees_count_as, project_type: input.project_type ?? null },
    update: { fees_count_as: input.fees_count_as, ...(input.project_type !== undefined ? { project_type: input.project_type } : {}) },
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

// The income accounts behind the company's design fee and contracting fee categories (null: not chosen yet)
export async function selectFeeAccounts(organizationId: string, db: Db = prisma) {
  const settings = await selectSettings(organizationId, db)
  const accountOf = async (id: string | null) => {
    if (!id) return null
    const category = await db.books_categories.findFirst({ where: { organization_id: BigInt(organizationId), id: BigInt(id) }, select: { account_id: true } })
    return category?.account_id?.toString() ?? null
  }
  return { design: await accountOf(settings.design_fee_category_id), contracting: await accountOf(settings.contracting_fee_category_id) }
}

// Fees charged to a project (site costs typed in Books, and the fee lines an import brought in)
const FEE_CHARGE_KINDS = ['money_out', 'fee_adjust']

// Charged site costs of a project that are not on a fee invoice yet, oldest first
export async function selectUninvoicedCharges(organizationId: string, projectId: string, through: string | null, db: Db = prisma) {
  const rows = await db.books_entries.findMany({
    where: {
      organization_id: BigInt(organizationId),
      project_id: BigInt(projectId),
      kind: { in: FEE_CHARGE_KINDS },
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

// What the project was charged, what was taken off as discounts, and what "Move earned fees" already moved to the
// company (whole cents, live entries only). Fee due = charged - discounted - moved. For one project, or (null) for
// every project together.
export async function selectFeeTotals(organizationId: string, projectId: string | null, db: Db = prisma) {
  const org = BigInt(organizationId)
  const project = projectId === null ? {} : { project_id: BigInt(projectId) }
  const charged = await db.books_entries.aggregate({ where: { organization_id: org, ...project, kind: { in: FEE_CHARGE_KINDS }, ...LIVE_ENTRY }, _sum: { fee_amount: true } })
  const moved = await db.books_entries.aggregate({ where: { organization_id: org, ...project, kind: 'fee_move', ...LIVE_ENTRY }, _sum: { amount: true } })
  const discounts = await db.books_fee_invoices.aggregate({ where: { organization_id: org, ...project, cancelled_at: null }, _sum: { discount_amount: true, charged_total: true } })
  return { charged: cents(charged._sum.fee_amount ?? 0), moved: cents(moved._sum.amount ?? 0), discounted: cents(discounts._sum.discount_amount ?? 0), invoiced: cents(discounts._sum.charged_total ?? 0) }
}

// how the imported books name a fee the company took straight from a project's site money
const FEE_TAKEN_LABEL = 'fee taken from site money'

// Fees between two dates, for one project or (null) all of them: charged on site costs, taken straight from site
// money, and earned fees moved to the company (whole cents, live entries only)
export async function selectFeeSummary(organizationId: string, range: { from: string | null; to: string | null }, projectId: string | null, db: Db = prisma) {
  const where = {
    organization_id: BigInt(organizationId),
    ...(projectId === null ? {} : { project_id: BigInt(projectId) }),
    ...LIVE_ENTRY,
    ...(range.from || range.to ? { entry_date: { ...(range.from ? { gte: dateInput(range.from) } : {}), ...(range.to ? { lte: dateInput(range.to) } : {}) } } : {}),
  }
  const charged = await db.books_entries.aggregate({ where: { ...where, kind: { in: FEE_CHARGE_KINDS } }, _sum: { fee_amount: true } })
  // also a money-in line of the imported books that those books name a fee taken from site money
  const taken = await db.books_entries.aggregate({ where: { ...where, OR: [{ kind: 'fee_from_site' }, { kind: 'money_in', is_mirror: false, source_label: { contains: FEE_TAKEN_LABEL, mode: 'insensitive' } }] }, _sum: { amount: true } })
  const moved = await db.books_entries.aggregate({ where: { ...where, kind: 'fee_move' }, _sum: { amount: true } })
  return { charged: cents(charged._sum.fee_amount ?? 0), taken: cents(taken._sum.amount ?? 0), moved: cents(moved._sum.amount ?? 0) }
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
