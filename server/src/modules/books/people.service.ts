import type { z } from 'zod'
import { prisma } from '../../db'
import { HttpError, roundMoney } from '../../shared'
import { fromCents, moneyText } from './books.shared'
import type { payProviderBody, supplierDetailsBody } from './books.schemas'
import { createMoneyOutWithinTransaction, loadEntry } from './entries.service'
import { accountBalances, FLOW_LABELS, selectFlows } from './reportdocs.service'
import * as reportsRepository from './reports.repository'
import { profitAndLoss, toCollect } from './reports.service'

// Partners, what Books keeps about suppliers (chart code, email, monthly service providers), and the dashboard.

type Range = { from: string | null; to: string | null }
const sumOf = (values: number[]) => values.reduce((total, value) => total + value, 0)

// Each partner is one account of the chart (kind: partners), with its own code
export async function listPartners(organizationId: string, range: Range) {
  const partners = (await accountBalances(organizationId, range)).filter((row) => row.kind === 'partners')
  return {
    from: range.from,
    to: range.to,
    partners: partners.map((row) => ({ account_id: row.id, code: row.code, name: row.name, opening: fromCents(row.opening), put_in: fromCents(row.in), paid: fromCents(row.out), balance: fromCents(row.closing) })),
    totals: { put_in: fromCents(sumOf(partners.map((row) => row.in))), paid: fromCents(sumOf(partners.map((row) => row.out))), balance: fromCents(sumOf(partners.map((row) => row.closing))) },
  }
}

export async function selectSupplierDetails(organizationId: string) {
  const rows = await prisma.books_supplier_details.findMany({ where: { organization_id: BigInt(organizationId) } })
  return new Map(
    rows.map((row) => [
      row.supplier_id.toString(),
      { code: row.code, email: row.email, is_monthly_provider: row.is_monthly_provider, monthly_amount: row.monthly_amount === null ? null : moneyText(row.monthly_amount), category_id: row.category_id?.toString() ?? null },
    ])
  )
}

// Only what Books itself keeps about the supplier. The shared supplier record (name, phone) is not changed here.
export async function saveSupplierDetails(organizationId: string, supplierId: string, input: z.infer<typeof supplierDetailsBody>) {
  const org = BigInt(organizationId)
  if ((await prisma.suppliers.count({ where: { organization_id: org, id: BigInt(supplierId) } })) === 0) throw new HttpError(404, 'Supplier not found')
  if (input.category_id && (await prisma.books_categories.count({ where: { organization_id: org, id: BigInt(input.category_id), direction: 'out' } })) === 0) throw new HttpError(400, 'Choose a money-out category')
  const data = {
    code: input.code,
    email: input.email,
    is_monthly_provider: input.is_monthly_provider,
    monthly_amount: input.monthly_amount === null ? null : roundMoney(input.monthly_amount),
    category_id: input.category_id ? BigInt(input.category_id) : null,
  }
  await prisma.books_supplier_details.upsert({ where: { supplier_id: BigInt(supplierId) }, create: { supplier_id: BigInt(supplierId), organization_id: org, ...data }, update: data })
  return { id: supplierId, ...input }
}

const providerReference = (supplierId: string, month: string) => `SVC-${supplierId}-${month}`

export async function providerPaidMonths(organizationId: string, month: string) {
  const rows = await prisma.books_entries.findMany({
    where: { organization_id: BigInt(organizationId), external_ref: { startsWith: 'SVC-', endsWith: `-${month}` }, reversal_of_id: null, reversed_at: null },
    select: { supplier_id: true },
  })
  return new Set(rows.map((row) => row.supplier_id?.toString() ?? ''))
}

// "Pay this month" for a monthly service provider: one money-out entry, refused twice for the same month unless confirmed
export async function payProvider(organizationId: string, input: z.infer<typeof payProviderBody>, userId: string) {
  const org = BigInt(organizationId)
  const supplier = await prisma.suppliers.findFirst({ where: { organization_id: org, id: BigInt(input.supplier_id) }, select: { id: true, name: true } })
  if (!supplier) throw new HttpError(400, 'Supplier does not exist')
  const details = await prisma.books_supplier_details.findUnique({ where: { supplier_id: supplier.id } })
  if (!details?.is_monthly_provider) throw new HttpError(400, `${supplier.name} is not a monthly service provider`)
  const amountValue = roundMoney(input.amount ?? Number(details.monthly_amount ?? 0))
  if (!(amountValue > 0)) throw new HttpError(400, `${supplier.name} has no monthly amount set. Type the amount`)
  const categoryId = input.category_id ?? details.category_id?.toString() ?? null
  if (!categoryId) throw new HttpError(400, `Choose the category ${supplier.name} is paid under`)
  const reference = providerReference(input.supplier_id, input.month)
  const id = await prisma.$transaction(async (tx) => {
    if (!input.confirm_again && (await reportsRepository.selectSalaryEntry(tx, organizationId, reference))) {
      throw new HttpError(409, `${supplier.name} was already paid for ${input.month}`)
    }
    return createMoneyOutWithinTransaction(
      tx,
      organizationId,
      {
        entry_date: input.entry_date,
        money_account_id: input.money_account_id,
        category_id: categoryId,
        amount: amountValue,
        project_id: null,
        description: `${supplier.name} - ${input.month}`.slice(0, 500),
        external_ref: reference,
        client_id: null,
        supplier_id: input.supplier_id,
        employee_id: null,
        counterparty_name: null,
      },
      userId
    )
  })
  return loadEntry(organizationId, id)
}

// ---- dashboard ----

export type DashboardQuery = { year: number | null; scope: 'company' | 'projects' | 'project'; project_id: string | null; month: string | null }

// The year at a glance for the company's own money, all projects' client money, or one project's
export async function dashboard(organizationId: string, query: DashboardQuery) {
  const today = new Date().toISOString().slice(0, 10)
  const year = query.year ?? Number(today.slice(0, 4))
  const from = `${year}-01-01`
  const to = today.slice(0, 4) === String(year) ? today : `${year}-12-31`
  if (query.scope === 'project' && !query.project_id) throw new HttpError(400, 'Choose the project')
  const projectId = query.scope === 'project' ? query.project_id : null
  const inScope = (row: { kind: string; project_id: string | null }) => (query.scope === 'company' ? row.kind === 'money' && row.project_id === null : row.kind === 'project' && (projectId === null || row.project_id === projectId))
  const balances = (await accountBalances(organizationId, { from, to })).filter(inScope)
  const flows = await selectFlows(organizationId, { from, to }, query.scope === 'company' ? { kind: 'money', companyOnly: true } : { kind: 'project', projectId })
  const months = Array.from({ length: 12 }, (_, index) => {
    const month = `${year}-${String(index + 1).padStart(2, '0')}`
    const mine = flows.filter((flow) => flow.month === month)
    return { month, in: fromCents(sumOf(mine.map((flow) => flow.in))), out: fromCents(sumOf(mine.map((flow) => flow.out))) }
  })
  const month = query.month ?? to.slice(0, 7)
  const byCategory = new Map<string, { in: number; out: number }>()
  for (const flow of flows.filter((row) => row.month === month)) {
    const label = flow.category ?? FLOW_LABELS[flow.kind] ?? flow.kind
    const sum = byCategory.get(label) ?? { in: 0, out: 0 }
    byCategory.set(label, { in: sum.in + flow.in, out: sum.out + flow.out })
  }
  const glance = query.scope === 'company' ? await profitAndLoss(organizationId, { from, to }) : null
  return {
    year,
    scope: query.scope,
    project_id: projectId,
    from,
    to,
    // the money from the opening of the year to today
    opening: fromCents(sumOf(balances.map((row) => row.opening))),
    money_in: fromCents(sumOf(flows.map((flow) => flow.in))),
    money_out: fromCents(sumOf(flows.map((flow) => flow.out))),
    now: fromCents(sumOf(balances.map((row) => row.closing))),
    accounts: balances.filter((row) => row.opening !== 0 || row.in !== 0 || row.out !== 0).map((row) => ({ account_id: row.id, code: row.code, name: row.name, opening: fromCents(row.opening), in: fromCents(row.in), out: fromCents(row.out), now: fromCents(row.closing) })),
    months,
    month,
    categories: [...byCategory.entries()].map(([label, sum]) => ({ label, in: fromCents(sum.in), out: fromCents(sum.out) })).sort((x, y) => Number(y.in) + Number(y.out) - Number(x.in) - Number(x.out)),
    glance: glance
      ? { income: glance.income_total, costs: glance.costs_total, result_before_partners: glance.result_before_partners, paid_to_partners: glance.partners.paid, result_after_partners: glance.result_after_partners, to_collect: (await toCollect(organizationId)).total_to_collect }
      : null,
  }
}
