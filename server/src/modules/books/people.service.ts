import type { z } from 'zod'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import { fromCents, moneyText, roundCents } from './books.shared'
import type { payProviderBody, supplierDetailsBody } from './books.schemas'
import { createMoneyOutWithinTransaction, loadEntry } from './entries.service'
import { accountBalances, FLOW_LABELS, selectFlows } from './reportdocs.service'
import * as reportsRepository from './reports.repository'
import { profitAndLoss, toCollect } from './reports.service'

// Partners, what Books keeps about suppliers (chart code, email, monthly service providers), and the dashboard.

const sumOf = (values: number[]) => values.reduce((total, value) => total + value, 0)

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
    monthly_amount: input.monthly_amount === null ? null : roundCents(input.monthly_amount),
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
  const amountValue = roundCents(input.amount ?? Number(details.monthly_amount ?? 0))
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

const NOT_IN_OR_OUT = new Set(['transfer', 'fee_move', 'opening', 'correction'])

// Fees charged on site costs per month (less discounts), as a money-in flow of the company
async function selectFeesCharged(organizationId: string, from: string, to: string) {
  const rows = await prisma.books_entries.findMany({
    where: { organization_id: BigInt(organizationId), kind: { in: ['money_out', 'fee_adjust'] }, reversal_of_id: null, reversed_at: null, entry_date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
    select: { entry_date: true, kind: true, amount: true, fee_amount: true },
  })
  const byMonth = new Map<string, number>()
  for (const row of rows) {
    // a fee_adjust without a fee amount is a discount: a negative fee
    const fee = row.fee_amount !== null ? Math.round(Number(row.fee_amount) * 100) : row.kind === 'fee_adjust' ? -Math.round(Number(row.amount) * 100) : 0
    if (fee === 0) continue
    const month = row.entry_date.toISOString().slice(0, 7)
    byMonth.set(month, (byMonth.get(month) ?? 0) + fee)
  }
  return [...byMonth.entries()].map(([month, fee]) => ({ month, kind: 'fee_charged', category: 'Fees charged on site costs', in: Math.max(fee, 0), out: Math.max(-fee, 0) }))
}

export type DashboardQuery = { year: number | null; scope: 'company' | 'projects' | 'project'; project_id: string | null; month: string | null }

// The year at a glance for the company's own money, all projects' client money, or one project's
export async function dashboard(organizationId: string, query: DashboardQuery) {
  const today = new Date().toISOString().slice(0, 10)
  const year = query.year ?? Number(today.slice(0, 4))
  const from = `${year}-01-01`
  const to = today.slice(0, 4) === String(year) ? today : `${year}-12-31`
  if (query.scope === 'project' && !query.project_id) throw new HttpError(400, 'Choose the project')
  const projectId = query.scope === 'project' ? query.project_id : null
  // a project's money is what sits in its own account(s)
  const inScope = (row: { kind: string; project_id: string | null }) => row.kind === 'money' && (query.scope === 'company' ? row.project_id === null : row.project_id !== null && (projectId === null || row.project_id === projectId))
  const balances = (await accountBalances(organizationId, { from, to })).filter(inScope)
  const everyFlow = await selectFlows(organizationId, { from, to }, query.scope === 'company' ? { kind: 'money', companyOnly: true } : { kind: 'project', projectId })
  // The company's money in is what came into its own accounts plus the fees charged on site costs (income when
  // charged, even while the cash is still in the project's account); transfers, earned fees moved and openings
  // are neither money in nor money out. A project's own account shows everything that moved through it.
  const flows = query.scope === 'company' ? [...everyFlow.filter((flow) => !NOT_IN_OR_OUT.has(flow.kind)), ...(await selectFeesCharged(organizationId, from, to))] : everyFlow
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
