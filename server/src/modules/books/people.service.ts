import type { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import { fromCents, moneyText, roundCents } from './books.shared'
import type { customerDetailsBody, payProviderBody, supplierDetailsBody } from './books.schemas'
import { createMoneyOutWithinTransaction, loadEntry } from './entries.service'
import * as feesRepository from './fees.repository'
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

// ---- customers: the app's clients, each with its code in the chart, what was invoiced, paid and is still to pay.
// A customer who is also a supplier has a card of each: the two are only pointed at each other, never merged. ----
export async function customers(organizationId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.$queryRaw<{ id: bigint; name: string; contact_name: string | null; email: string | null; phone: string | null; code: string | null; projects: string | null; invoiced: Prisma.Decimal; paid: Prisma.Decimal; written_off: Prisma.Decimal; open: Prisma.Decimal; supplier_id: bigint | null }[]>`
    SELECT c.id, c.name, c.contact_name, c.email, c.phone, d.code,
           (SELECT string_agg(p.name, ', ' ORDER BY p.name) FROM projects p WHERE p.client_id = c.id AND p.organization_id = c.organization_id) AS projects,
           coalesce(sum(i.total), 0) AS invoiced,
           coalesce(sum(i.paid_before + i.paid), 0) AS paid,
           coalesce(sum(i.written_off), 0) AS written_off,
           coalesce(sum(greatest(i.total - i.paid_before - i.paid - i.written_off, 0)), 0) AS open,
           (SELECT min(s.id) FROM suppliers s WHERE s.organization_id = c.organization_id AND lower(trim(s.name)) = lower(trim(c.name))) AS supplier_id
    FROM clients c
    LEFT JOIN books_customer_details d ON d.client_id = c.id
    LEFT JOIN (
      SELECT v.client_id, v.total, v.paid_before, v.written_off,
             coalesce((SELECT sum(amount) FROM payments WHERE payments.invoice_id = v.id AND payments.cancelled_at IS NULL), 0) AS paid
      FROM invoices v WHERE v.organization_id = ${org}
    ) i ON i.client_id = c.id
    WHERE c.organization_id = ${org}
    GROUP BY c.id, c.name, c.contact_name, c.email, c.phone, d.code
    ORDER BY d.code NULLS LAST, c.name`
  return rows.map((row) => ({
    id: row.id.toString(),
    name: row.name,
    code: row.code,
    contact_name: row.contact_name,
    email: row.email,
    phone: row.phone,
    projects: row.projects ?? '',
    invoiced: moneyText(row.invoiced),
    paid: moneyText(row.paid),
    written_off: moneyText(row.written_off),
    to_pay: moneyText(row.open),
    also_supplier_id: row.supplier_id === null ? null : row.supplier_id.toString(),
  }))
}

// Only the code Books keeps for the customer. The shared client record is not changed here.
export async function saveCustomerDetails(organizationId: string, clientId: string, input: z.infer<typeof customerDetailsBody>) {
  const org = BigInt(organizationId)
  if ((await prisma.clients.count({ where: { organization_id: org, id: BigInt(clientId) } })) === 0) throw new HttpError(404, 'Customer not found')
  await prisma.books_customer_details.upsert({ where: { client_id: BigInt(clientId) }, create: { client_id: BigInt(clientId), organization_id: org, code: input.code }, update: { code: input.code } })
  return { id: clientId, code: input.code }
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

type Flow = Awaited<ReturnType<typeof selectFlows>>[number]

// The company's money in and money out are real cash into and out of its own accounts (the admin's rule, as the
// demo's dashboard counts them):
// - money in and money out entries on the company's accounts, and a fee taken from site money whose cash arrived;
// - cash moved from a project's account into a company account ("Move earned fees", or a transfer): money in. The
//   other way round (put back into a project's account) is neither, as in the demo;
// - moves between the company's own accounts, money in transit, openings and correction entries: neither.
// A fee charged on a site cost is income at once (profit and loss) but not money in: its cash stays in the project's
// account until someone moves it. It is shown apart, as "fees earned, not yet moved".
const MOVES = new Set(['transfer', 'fee_move'])
const NEVER_IN_OR_OUT = new Set(['opening', 'correction'])
function companyCash(flow: Flow): Flow | null {
  if (NEVER_IN_OR_OUT.has(flow.entry_kind)) return null
  if (MOVES.has(flow.entry_kind)) {
    if (!flow.with_project || flow.in === 0) return null
    return { ...flow, kind: flow.entry_kind === 'fee_move' ? 'fee_move' : 'from_project', category: null, out: 0 }
  }
  // any other line that went through the money in transit account is a move too
  return flow.kind === 'transfer' ? null : flow
}
const DASHBOARD_LABELS: Record<string, string> = { ...FLOW_LABELS, from_project: 'Moved from project accounts' }
const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)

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
  // A project's own account shows everything that moved through it; the company's shows real cash only.
  const flows = query.scope === 'company' ? everyFlow.map(companyCash).filter((flow): flow is Flow => flow !== null) : everyFlow
  // fees charged on site costs (less discounts) whose cash is still in the project's account, today
  const fees = await feesRepository.selectFeeTotals(organizationId, projectId)
  const months = Array.from({ length: 12 }, (_, index) => {
    const month = `${year}-${String(index + 1).padStart(2, '0')}`
    const mine = flows.filter((flow) => flow.month === month)
    return { month, in: fromCents(sumOf(mine.map((flow) => flow.in))), out: fromCents(sumOf(mine.map((flow) => flow.out))) }
  })
  const month = query.month ?? to.slice(0, 7)
  const byCategory = new Map<string, { in: number; out: number }>()
  for (const flow of flows.filter((row) => row.month === month)) {
    const label = flow.category ?? DASHBOARD_LABELS[flow.kind] ?? flow.kind
    const sum = byCategory.get(label) ?? { in: 0, out: 0 }
    byCategory.set(label, { in: sum.in + flow.in, out: sum.out + flow.out })
  }
  const glance = query.scope === 'company' ? await profitAndLoss(organizationId, { from, to }) : null
  // Client money has its own table: opening + received - paid out - moved to the company + put back = today.
  // An opening balance entered inside the year belongs to the opening.
  const sumFlows = (side: 'in' | 'out', kinds: (kind: string) => boolean) => sumOf(everyFlow.filter((flow) => kinds(flow.kind)).map((flow) => flow[side]))
  const startedWith = sumOf(balances.map((row) => row.opening)) + sumFlows('in', (kind) => kind === 'opening') - sumFlows('out', (kind) => kind === 'opening')
  const other = (kind: string) => kind !== 'money_in' && kind !== 'money_out' && kind !== 'opening'
  const clientMoney =
    query.scope === 'company'
      ? null
      : {
          opening: fromCents(startedWith),
          received: fromCents(sumFlows('in', (kind) => kind === 'money_in')),
          paid_out: fromCents(sumFlows('out', (kind) => kind === 'money_out')),
          moved_to_company: fromCents(sumFlows('out', other)),
          put_back: fromCents(sumFlows('in', other)),
          today: fromCents(sumOf(balances.map((row) => row.closing))),
        }
  // How the company gets from the opening to today's money. Clients' money that sits in the company's accounts on
  // its way to a project's own account is not the company's: it is worked out from the lines (never typed) and
  // kept apart, so that opening + money in - money out is the company's own money, and that plus the clients'
  // money is what the accounts hold.
  let bridge = null
  if (query.scope === 'company') {
    const net = (kinds: (flow: Flow) => boolean) => sumOf(everyFlow.filter(kinds).map((flow) => flow.in - flow.out))
    const clients = await reportsRepository.selectMoneyThrough(organizationId, to)
    const clientsNow = sumOf(clients.map((row) => row.cents))
    const clientsBefore = sumOf((await reportsRepository.selectMoneyThrough(organizationId, dayBefore(from))).map((row) => row.cents))
    const now = sumOf(balances.map((row) => row.closing))
    const ownOpening = sumOf(balances.map((row) => row.opening)) + net((flow) => flow.entry_kind === 'opening') - clientsBefore
    const moneyIn = sumOf(flows.map((flow) => flow.in))
    const moneyOut = sumOf(flows.map((flow) => flow.out))
    const corrections = net((flow) => flow.entry_kind === 'correction')
    // cash a company account gave back to a project's own account: neither money in nor money out
    const putBack = sumOf(everyFlow.filter((flow) => MOVES.has(flow.entry_kind) && flow.with_project).map((flow) => flow.out))
    const ownNow = now - clientsNow
    bridge = {
      own_opening: fromCents(ownOpening),
      money_in: fromCents(moneyIn),
      money_out: fromCents(moneyOut),
      corrections: fromCents(corrections),
      put_back: fromCents(putBack),
      // anything the rows above do not explain: shown, so that the table always adds up
      other: fromCents(ownNow - (ownOpening + moneyIn - moneyOut + corrections - putBack)),
      own_now: fromCents(ownNow),
      clients_money: fromCents(clientsNow),
      now: fromCents(now),
      clients: clients.map((row) => ({ project_id: row.project_id, project_name: row.project_name, amount: fromCents(row.cents) })),
    }
  }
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
    fees_not_moved: fromCents(fees.charged - fees.discounted - fees.moved),
    accounts: balances.filter((row) => row.opening !== 0 || row.in !== 0 || row.out !== 0).map((row) => ({ account_id: row.id, code: row.code, name: row.name, opening: fromCents(row.opening), in: fromCents(row.in), out: fromCents(row.out), now: fromCents(row.closing) })),
    client_money: clientMoney,
    bridge,
    months,
    month,
    categories: [...byCategory.entries()].map(([label, sum]) => ({ label, in: fromCents(sum.in), out: fromCents(sum.out) })).sort((x, y) => Number(y.in) + Number(y.out) - Number(x.in) - Number(x.out)),
    glance: glance
      ? { income: glance.income_total, costs: glance.costs_total, result_before_partners: glance.result_before_partners, paid_to_partners: glance.partners.paid, result_after_partners: glance.result_after_partners, to_collect: (await toCollect(organizationId)).total_to_collect }
      : null,
  }
}
