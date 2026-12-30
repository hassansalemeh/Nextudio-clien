import type { z } from 'zod'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import * as accountsRepository from './accounts.repository'
import { balanceCents, cents, DEBIT_KINDS, fromCents, roundCents } from './books.shared'
import type { openItemBody, paySalaryBody, supplierBody } from './books.schemas'
import * as entriesRepository from './entries.repository'
import * as feesRepository from './fees.repository'
import { createMoneyOutWithinTransaction, loadEntry } from './entries.service'
import { selectFeeInvoicePaid } from './papers.repository'
import { providerPaidMonths, selectSupplierDetails } from './people.service'
import * as reportsRepository from './reports.repository'

type Range = { from: string | null; to: string | null }

const INCOME_GROUPS = [
  { key: 'fees', label: 'Fees' },
  { key: 'paid_back', label: 'Costs paid back by clients' },
  { key: 'other_income', label: 'Other income' },
]
const COST_GROUPS = [
  { key: 'staff', label: 'Staff' },
  { key: 'office', label: 'Office costs' },
  { key: 'bank', label: 'Bank charges' },
  { key: 'other_costs', label: 'Other costs' },
  { key: 'sub_consultants', label: 'Sub-consultants' },
  { key: 'client_costs', label: 'Costs paid for clients' },
]
const sumOf = (values: number[]) => values.reduce((total, value) => total + value, 0)
const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)

// ---- account statement: every line of one account with a running balance ----

// liveOnly: a line that was reversed (edited or deleted) and its reversal are left out, the way the screens and the
// printed reports show an account. The two sit on the same date and cancel each other, so no balance changes.
export async function accountStatement(organizationId: string, accountId: string, range: Range, liveOnly = false) {
  const account = await accountsRepository.selectAccountRow(organizationId, accountId)
  if (!account) throw new HttpError(404, 'Account not found')
  const sign = DEBIT_KINDS.has(account.kind) ? 1 : -1
  let running = 0
  if (range.from) {
    const before = (await reportsRepository.selectSumsByAccount(organizationId, { from: null, to: dayBefore(range.from) })).get(accountId)
    running = before ? balanceCents(account.kind, before.debit, before.credit) : 0
  }
  // An opening balance entered inside the period belongs to the opening: it is no money in and no money out.
  const everyLine = (await reportsRepository.selectAccountLines(organizationId, accountId, range)).filter((row) => !liveOnly || (!row.reversed && !row.is_reversal))
  for (const line of everyLine.filter((row) => row.kind === 'opening')) running += sign * (line.debit - line.credit)
  const opening = running
  const lines = everyLine.filter((row) => row.kind !== 'opening').map((line) => {
    running += sign * (line.debit - line.credit)
    // "in" is what makes this account's balance go up: a debit for money and costs, a credit for the rest
    const up = sign > 0 ? line.debit : line.credit
    const down = sign > 0 ? line.credit : line.debit
    return { ...line, fee_charged: fromCents(line.fee_charged), debit: fromCents(line.debit), credit: fromCents(line.credit), money_in: fromCents(up), money_out: fromCents(down), balance: fromCents(running) }
  })
  return {
    account: { id: accountId, code: account.code, name: account.name, kind: account.kind },
    from: range.from,
    to: range.to,
    opening_balance: fromCents(opening),
    total_in: fromCents(sumOf(lines.map((line) => Math.round(Number(line.money_in) * 100)))),
    total_out: fromCents(sumOf(lines.map((line) => Math.round(Number(line.money_out) * 100)))),
    closing_balance: fromCents(running),
    lines,
  }
}

// Every money account over the dates, as its own statement gives it: the company's own accounts, then each
// project's own account (client money), in the order they were added. With the clients' money a company account
// states it keeps, and for a project's account the fees charged inside it that are not moved yet and its fee rate.
export async function moneyAccounts(organizationId: string, range: Range) {
  const accounts = (await reportsRepository.selectAccountList(organizationId)).filter((account) => account.kind === 'money').sort((x, y) => Number(x.id) - Number(y.id))
  const projects = await prisma.projects.findMany({ where: { organization_id: BigInt(organizationId), id: { in: accounts.filter((account) => account.project_id !== null).map((account) => BigInt(account.project_id as string)) } }, select: { id: true, nextudio_share_percent: true } })
  const imported = await reportsRepository.selectImportedClosings(organizationId)
  const withSheet = await reportsRepository.selectAccountsWithSheet(organizationId)
  const rows = []
  for (const account of [...accounts.filter((row) => row.project_id === null), ...accounts.filter((row) => row.project_id !== null)]) {
    // in and out count live lines only: a line that was reversed is not money in and money out again
    const statement = await accountStatement(organizationId, account.id, range, true)
    const live = statement.lines
    const fees = account.project_id === null ? null : await feesRepository.selectFeeTotals(organizationId, account.project_id)
    const project = projects.find((row) => row.id.toString() === account.project_id)
    rows.push({
      account_id: account.id,
      code: account.code,
      name: account.name,
      note: account.note,
      project_id: account.project_id,
      clients_money_kept: account.clients_money_kept === null ? null : fromCents(account.clients_money_kept),
      // the imported books' own statement sheet of the account is kept, and can be shown as it was
      has_sheet: withSheet.has(account.id),
      fees_inside: fees ? fromCents(fees.charged - fees.discounted - fees.moved) : null,
      fee_percent: project ? project.nextudio_share_percent.toFixed(2) : null,
      opening: statement.opening_balance,
      in: fromCents(sumOf(live.map((line) => cents(line.money_in)))),
      out: fromCents(sumOf(live.map((line) => cents(line.money_out)))),
      closing: statement.closing_balance,
      // what it held at the end of the imported books (null: no line of it was imported)
      imported_closing: imported.last_day !== null && imported.closings.has(account.id) ? fromCents(imported.closings.get(account.id) ?? 0) : null,
    })
  }
  // whose client money a company account keeps, when the projects' accounts say
  const keptParts = (await reportsRepository.selectKeptElsewhere(organizationId)).map((part) => ({ label: part.label, amount: fromCents(part.cents), account_name: part.in_account_name }))
  return { from: range.from, to: range.to, imported_last_day: imported.last_day, kept_parts: keptParts, accounts: rows }
}

// ---- profit and loss (cash basis) ----

export async function profitAndLoss(organizationId: string, range: Range) {
  const accounts = await reportsRepository.selectAccountList(organizationId)
  const sums = await reportsRepository.selectSumsByAccount(organizationId, range)
  const live = await reportsRepository.selectSumsByAccount(organizationId, range, true)
  const amountOf = (account: { id: string; kind: string }) => {
    const sum = sums.get(account.id)
    return sum ? balanceCents(account.kind, sum.debit, sum.credit) : 0
  }
  const section = (kind: string, groups: { key: string; label: string }[], fallback: string) =>
    groups.map((group) => {
      const rows = accounts
        .filter((account) => account.kind === kind && (account.report_group ?? fallback) === group.key)
        .map((account) => ({ account_id: account.id, code: account.code, name: account.name, cents: amountOf(account) }))
        .filter((row) => row.cents !== 0)
      return { key: group.key, label: group.label, total: fromCents(sumOf(rows.map((row) => row.cents))), cents: sumOf(rows.map((row) => row.cents)), accounts: rows.map(({ cents: value, ...row }) => ({ ...row, amount: fromCents(value) })) }
    })
  const income = section('income', INCOME_GROUPS, 'other_income')
  const costs = section('expense', COST_GROUPS, 'other_costs')
  const incomeTotal = sumOf(income.map((group) => group.cents))
  const costsTotal = sumOf(costs.map((group) => group.cents))

  // Partners: what was paid to them (salaries, commissions, drawings) comes off the result. What they put in is
  // shown beside it, but it is their money coming in, not income, so it is not added to the result.
  const partnerRows = accounts
    .filter((account) => account.kind === 'partners')
    .map((account) => ({ account_id: account.id, code: account.code, name: account.name, paid: live.get(account.id)?.debit ?? 0, received: live.get(account.id)?.credit ?? 0 }))
    .filter((row) => row.paid !== 0 || row.received !== 0)
  const paidToPartners = sumOf(partnerRows.map((row) => row.paid))
  const before = incomeTotal - costsTotal
  const strip = (groups: typeof income) => groups.map((group) => ({ key: group.key, label: group.label, total: group.total, accounts: group.accounts }))
  return {
    from: range.from,
    to: range.to,
    income: strip(income),
    income_total: fromCents(incomeTotal),
    costs: strip(costs),
    costs_total: fromCents(costsTotal),
    result_before_partners: fromCents(before),
    partners: {
      paid: fromCents(paidToPartners),
      received: fromCents(sumOf(partnerRows.map((row) => row.received))),
      accounts: partnerRows.map((row) => ({ account_id: row.account_id, code: row.code, name: row.name, paid: fromCents(row.paid), received: fromCents(row.received) })),
    },
    result_after_partners: fromCents(before - paidToPartners),
  }
}

// ---- trial balance: every account's balance on its own side; the two columns must be equal ----

export async function trialBalance(organizationId: string, asOf: string | null) {
  const accounts = await reportsRepository.selectAccountList(organizationId)
  const sums = await reportsRepository.selectSumsByAccount(organizationId, { from: null, to: asOf })
  const rows = accounts
    .map((account) => {
      const sum = sums.get(account.id) ?? { debit: 0, credit: 0 }
      const net = sum.debit - sum.credit
      return { account_id: account.id, code: account.code, name: account.name, kind: account.kind, moved: sum.debit !== 0 || sum.credit !== 0, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 }
    })
    // an account whose debits and credits cancel out has no balance to show
    .filter((row) => row.moved && (row.debit !== 0 || row.credit !== 0))
  const debit = sumOf(rows.map((row) => row.debit))
  const credit = sumOf(rows.map((row) => row.credit))
  return {
    as_of: asOf,
    accounts: rows.map((row) => ({ account_id: row.account_id, code: row.code, name: row.name, kind: row.kind, debit: fromCents(row.debit), credit: fromCents(row.credit) })),
    total_debit: fromCents(debit),
    total_credit: fromCents(credit),
    balanced: debit === credit,
  }
}

// ---- per project: what the company earned on it, and the client money held for it ----

export async function projectsReport(organizationId: string, range: Range) {
  const inRange = await reportsRepository.selectSumsByProject(organizationId, range)
  const toDate = await reportsRepository.selectSumsByProject(organizationId, { from: null, to: range.to })
  // the company's money per project, apart for the imported history and for what was entered since
  const company = await reportsRepository.selectCompanyMoneyByProject(organizationId, range)
  const feeAccounts = await feesRepository.selectFeeAccounts(organizationId)
  const accountList = await reportsRepository.selectAccountList(organizationId)
  const balances = await reportsRepository.selectSumsByAccount(organizationId, { from: null, to: range.to })
  const monthCorrections = await reportsRepository.selectMonthCorrections(organizationId)
  const ids = [...new Set([...inRange.map((row) => row.project_id), ...toDate.map((row) => row.project_id), ...company.cash.flatMap((row) => (row.project_id === null ? [] : [row.project_id]))])]
  const projects = await reportsRepository.selectProjects(organizationId, ids)
  const cashIn = (projectId: string, imported: boolean) => sumOf(company.cash.filter((row) => row.project_id === projectId && row.imported === imported).map((row) => row.cents))
  const rows = projects.map((project) => {
    const lines = company.accounts.filter((row) => row.project_id === project.id)
    const income = (imported: boolean, which: 'design' | 'contracting' | 'other' | 'charged') =>
      sumOf(
        lines
          .filter((row) => row.kind === 'income' && row.imported === imported)
          // a fee charged on a site cost: a line of its own in imported books, inside the site cost's own entry when
          // the site cost is typed in Books
          .filter((row) => (which === 'charged' ? row.entry_kind === 'fee_adjust' || row.entry_kind === 'money_out' : which === 'design' ? row.account_id === feeAccounts.design : which === 'contracting' ? row.account_id === feeAccounts.contracting : row.account_id !== feeAccounts.design && row.account_id !== feeAccounts.contracting))
          .map((row) => row.credit - row.debit),
      )
    const paidBackImported = sumOf(lines.filter((row) => row.kind === 'pass_through' && row.imported && row.entry_kind === 'money_in').map((row) => row.credit))
    const ownAccounts = accountList.filter((account) => account.kind === 'money' && account.project_id === project.id)
    const accountNow = sumOf(ownAccounts.map((account) => (balances.get(account.id)?.debit ?? 0) - (balances.get(account.id)?.credit ?? 0)))
    const mine = inRange.filter((row) => row.project_id === project.id)
    const net = (kind: string, groups: string[] | null, credit: boolean) =>
      sumOf(mine.filter((row) => row.kind === kind && (groups === null || groups.includes(row.report_group ?? ''))).map((row) => (credit ? row.credit - row.debit : row.debit - row.credit)))
    const fees = net('income', ['fees'], true)
    const paidBack = net('income', ['paid_back'], true)
    const otherIncome = net('income', null, true) - fees - paidBack
    const clientCosts = net('expense', ['client_costs'], false)
    const subConsultants = net('expense', ['sub_consultants'], false)
    const otherCosts = net('expense', null, false) - clientCosts - subConsultants
    const site = mine.filter((row) => row.kind === 'project')
    const siteOf = (entryKind: string, side: 'debit' | 'credit') => sumOf(site.filter((row) => row.entry_kind === entryKind).map((row) => row[side]))
    const feesCharged = sumOf(mine.filter((row) => row.kind === 'income' && row.entry_kind === 'money_out').map((row) => row.credit - row.debit))
    // the fee lines an import brought in are entries of their own (a discount is a debit there, and is not a charge)
    const feesChargedApart = sumOf(mine.filter((row) => row.kind === 'income' && row.entry_kind === 'fee_adjust').map((row) => row.credit))
    const held = sumOf(toDate.filter((row) => row.project_id === project.id && row.kind === 'project').map((row) => row.credit - row.debit))
    return {
      project_id: project.id,
      project_name: project.name,
      client_name: project.client_name,
      fee_percent: project.fee_percent,
      fees: fromCents(fees),
      paid_back: fromCents(paidBack),
      other_income: fromCents(otherIncome),
      sub_consultants: fromCents(subConsultants),
      client_costs: fromCents(clientCosts),
      other_costs: fromCents(otherCosts),
      earnings: fromCents(fees + paidBack + otherIncome - subConsultants - clientCosts - otherCosts),
      // the client's own money for site work: outside the company's profit and loss
      site_money_received: fromCents(siteOf('money_in', 'credit') + siteOf('opening', 'credit')),
      // a site cost entry also carries its fee (income credited in the same entry), which is not a site cost
      site_costs_paid: fromCents(siteOf('money_out', 'debit') - feesCharged + siteOf('opening', 'debit')),
      fees_charged: fromCents(feesCharged + feesChargedApart),
      fees_taken_from_site: fromCents(siteOf('fee_from_site', 'debit')),
      site_money_held: fromCents(held),
      // the locked history an import brought in: cash received in the company's accounts, as those books counted it,
      // and the fees in it per kind of fee
      imported: {
        received: fromCents(cashIn(project.id, true)),
        design_fees: fromCents(income(true, 'design')),
        contracting_fees: fromCents(income(true, 'contracting')),
        other_fees: fromCents(income(true, 'other')),
        paid_back: fromCents(paidBackImported),
      },
      // entered since: cash into the company's accounts, and fees charged whose cash is still in the project's account
      since_import: fromCents(cashIn(project.id, false) + income(false, 'charged')),
      // the cash in the project's own account(s); null when it has none
      project_account: ownAccounts.length === 0 ? null : fromCents(accountNow),
    }
  })
  const inRangeMonth = (month: string) => (!range.from || `${month}-31` >= range.from) && (!range.to || `${month}-01` <= range.to)
  const correctionsIn = sumOf([...monthCorrections.entries()].filter(([month]) => inRangeMonth(month)).map(([, sum]) => sum.in))
  const importedTotal = (key: keyof (typeof rows)[number]['imported']) => fromCents(sumOf(rows.map((row) => Math.round(Number(row.imported[key]) * 100))))
  const total = (key: 'fees' | 'earnings' | 'site_money_held') => fromCents(sumOf(rows.map((row) => Math.round(Number(row[key]) * 100))))
  return {
    from: range.from,
    to: range.to,
    projects: rows,
    totals: {
      fees: total('fees'),
      earnings: total('earnings'),
      site_money_held: total('site_money_held'),
      imported: {
        // every line of the imported history, also those that name no project, and what those books state on top of
        // their lines (the months' small corrections)
        received: fromCents(sumOf(company.cash.filter((row) => row.imported).map((row) => row.cents)) + correctionsIn),
        design_fees: importedTotal('design_fees'),
        contracting_fees: importedTotal('contracting_fees'),
        other_fees: importedTotal('other_fees'),
        paid_back: importedTotal('paid_back'),
      },
      since_import: fromCents(sumOf(rows.map((row) => Math.round(Number(row.since_import) * 100)))),
    },
  }
}

// ---- to collect: the app's own invoices, and the open invoices carried in from before Books ----

export async function toCollect(organizationId: string) {
  // the invoice of an official fee invoice is paid by the "Move earned fees" transfers that name it
  const feePaid = await selectFeeInvoicePaid(organizationId)
  const invoices = (await reportsRepository.selectInvoicesToCollect(organizationId)).map((invoice) => ({ ...invoice, paid: invoice.paid + (feePaid.get(invoice.id) ?? 0) })).map((invoice) => ({
    ...invoice,
    total: fromCents(invoice.total),
    paid: fromCents(invoice.paid),
    written_off: fromCents(invoice.written_off),
    // open = total - paid - written off
    to_collect: fromCents(Math.max(invoice.total - invoice.paid - invoice.written_off, 0)),
    open: invoice.total - invoice.paid - invoice.written_off > 0,
  }))
  const openItems = (await reportsRepository.selectOpenItems(organizationId)).map((item) => ({
    ...item,
    amount_open: fromCents(item.amount_open),
    collected: fromCents(item.collected),
    to_collect: fromCents(item.cancelled ? 0 : Math.max(item.amount_open - item.collected, 0)),
    open: !item.cancelled && item.amount_open - item.collected > 0,
  }))
  // "Still to collect" is the company's own money: normal invoices and retentions. A site-works contract is
  // client money for the site, so its open amount is shown apart and never added to it.
  const centsOf = (rows: { to_collect: string }[]) => sumOf(rows.map((row) => Math.round(Number(row.to_collect) * 100)))
  const own = invoices.filter((invoice) => invoice.kind !== 'site_works')
  const siteWorks = invoices.filter((invoice) => invoice.kind === 'site_works')
  return {
    invoices,
    open_items: openItems,
    total_to_collect: fromCents(centsOf(own) + centsOf(openItems)),
    retention_to_collect: fromCents(centsOf(own.filter((invoice) => invoice.kind === 'retention'))),
    site_works_to_collect: fromCents(centsOf(siteWorks)),
  }
}

export async function createOpenItem(organizationId: string, input: z.infer<typeof openItemBody>) {
  const problem = await entriesRepository.selectBelongs(prisma, organizationId, { client_id: input.client_id })
  if (problem) throw new HttpError(400, problem)
  if (input.project_id && !(await accountsRepository.selectProject(organizationId, input.project_id))) throw new HttpError(400, 'Project does not exist')
  await reportsRepository.insertOpenItem(organizationId, { ...input, amount_open: roundCents(input.amount_open) })
  return toCollect(organizationId)
}

export async function cancelOpenItem(organizationId: string, id: string, userId: string, reason: string) {
  const changed = await reportsRepository.updateOpenItemCancelled(organizationId, id, userId, reason)
  if (changed === 0) throw new HttpError(404, 'Open invoice not found, or already cancelled')
  return toCollect(organizationId)
}

// ---- suppliers and employees ----

export async function listSuppliers(organizationId: string, range: Range, projectId: string | null = null) {
  // with a project: only what was paid for that project
  const totals = await reportsRepository.selectPaidTotals(organizationId, 'supplier_id', range, projectId)
  // what Books keeps beside the shared supplier record: chart code, email, monthly service provider
  const details = await selectSupplierDetails(organizationId)
  const month = new Date().toISOString().slice(0, 7)
  const paidThisMonth = await providerPaidMonths(organizationId, month)
  // the projects each supplier was paid for; the project the books call the office is Nextudio itself, not a project
  const paidFor = await reportsRepository.selectSupplierProjects(organizationId, range)
  const projectsOf = (supplierId: string) => (paidFor.get(supplierId) ?? []).sort((x, y) => x.localeCompare(y)).join(', ')
  const rows = (await reportsRepository.selectSuppliers(organizationId)).map((supplier) => {
    const total = totals.get(supplier.id)
    const extra = details.get(supplier.id) ?? { code: null, email: null, is_monthly_provider: false, monthly_amount: null, category_id: null }
    return { ...supplier, ...extra, paid: fromCents(total?.paid ?? 0), payments: total?.payments ?? 0, last_paid: total?.last_paid ?? null, provider_paid_this_month: paidThisMonth.has(supplier.id), projects: projectsOf(supplier.id) }
  })
  return { from: range.from, to: range.to, suppliers: rows, total_paid: fromCents(sumOf([...totals.values()].map((total) => total.paid))) }
}

export async function createSupplier(organizationId: string, input: z.infer<typeof supplierBody>) {
  const id = await reportsRepository.insertSupplier(organizationId, input)
  return { id, ...input }
}

const monthRange = (month: string) => {
  const [year, number] = month.split('-').map(Number)
  return { from: `${month}-01`, to: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10) }
}
const salaryReference = (employeeId: string, month: string) => `SAL-${employeeId}-${month}`

export async function listEmployees(organizationId: string, month: string) {
  const inMonth = await reportsRepository.selectPaidTotals(organizationId, 'employee_id', monthRange(month))
  const inYear = await reportsRepository.selectPaidTotals(organizationId, 'employee_id', { from: `${month.slice(0, 4)}-01-01`, to: `${month.slice(0, 4)}-12-31` })
  const ever = await reportsRepository.selectPaidTotals(organizationId, 'employee_id', { from: null, to: null })
  // the staff account number Books keeps for each employee (none for someone it has no card of)
  const codes = new Map((await prisma.books_employee_details.findMany({ where: { organization_id: BigInt(organizationId) }, select: { employee_id: true, code: true } })).map((row) => [row.employee_id.toString(), row.code]))
  const employees = []
  for (const employee of await reportsRepository.selectEmployees(organizationId)) {
    employees.push({
      ...employee,
      code: codes.get(employee.id) ?? null,
      paid_in_month: fromCents(inMonth.get(employee.id)?.paid ?? 0),
      paid_in_year: fromCents(inYear.get(employee.id)?.paid ?? 0),
      last_paid: ever.get(employee.id)?.last_paid ?? null,
      salary_paid_for_month: (await reportsRepository.selectSalaryEntry(prisma, organizationId, salaryReference(employee.id, month))) !== null,
    })
  }
  return { month, employees }
}

// "Pay salary": one money-out entry for the employee's salary of one month. A second salary for the same employee
// and month is refused unless the admin says it is meant (a second part, a correction).
export async function paySalary(organizationId: string, input: z.infer<typeof paySalaryBody>, userId: string) {
  const employee = (await reportsRepository.selectEmployees(organizationId)).find((row) => row.id === input.employee_id)
  if (!employee) throw new HttpError(400, 'Employee does not exist')
  const amountValue = roundCents(input.amount ?? Number(employee.monthly_salary))
  if (!(amountValue > 0)) throw new HttpError(400, `${employee.full_name} has no monthly salary set. Type the amount`)
  let categoryId = input.category_id
  if (!categoryId) {
    const staff = await reportsRepository.selectStaffCategories(organizationId)
    if (staff.length !== 1) throw new HttpError(400, 'Choose the category for salaries')
    categoryId = staff[0]
  }
  const reference = salaryReference(employee.id, input.month)
  const id = await prisma.$transaction(async (tx) => {
    if (!input.confirm_again && (await reportsRepository.selectSalaryEntry(tx, organizationId, reference))) {
      throw new HttpError(409, `${employee.full_name} already has a salary payment for ${input.month}`)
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
        description: `Salary ${input.month} - ${employee.full_name}`.slice(0, 500),
        external_ref: reference,
        client_id: null,
        supplier_id: null,
        employee_id: employee.id,
        counterparty_name: null,
      },
      userId
    )
  })
  return loadEntry(organizationId, id)
}

// ---- overview: where the money is, whose it is, and what is waiting ----

export async function overview(organizationId: string) {
  const accounts = await accountsRepository.selectAccounts(organizationId)
  const centsOf = (value: string) => Math.round(Number(value) * 100)
  const money = accounts.filter((account) => account.kind === 'money')
  const moneyTotal = sumOf(money.map((account) => centsOf(account.balance)))
  // money in transit belongs with the money accounts: a minus there is clients' money still in a company account
  const inTransit = sumOf(accounts.filter((account) => account.kind === 'clearing').map((account) => centsOf(account.balance)))
  const companyTotal = sumOf(money.filter((account) => account.project_id === null).map((account) => centsOf(account.balance)))
  // stated on the accounts themselves when the admin (or the imported books) states it, else worked out from the lines
  const clientsInCompany = (await reportsRepository.selectClientsMoneyKept(organizationId)) ?? sumOf((await reportsRepository.selectMoneyThrough(organizationId, null)).map((row) => row.cents))
  const held = sumOf(accounts.filter((account) => account.kind === 'project').map((account) => centsOf(account.balance)))
  const today = new Date().toISOString().slice(0, 10)
  const month = today.slice(0, 7)
  const thisMonth = await profitAndLoss(organizationId, monthRange(month))
  const thisYear = await profitAndLoss(organizationId, { from: `${today.slice(0, 4)}-01-01`, to: today })
  const collect = await toCollect(organizationId)
  const summary = (report: Awaited<ReturnType<typeof profitAndLoss>>) => ({
    income: report.income_total,
    costs: report.costs_total,
    result_before_partners: report.result_before_partners,
    paid_to_partners: report.partners.paid,
    result_after_partners: report.result_after_partners,
  })
  return {
    money_accounts: money.map((account) => ({ id: account.id, code: account.code, name: account.name, money_type: account.money_type, balance: account.balance, is_active: account.is_active, project_id: account.project_id })),
    // the company's own accounts and the projects' accounts (client money) each have their total; they are never added
    company_accounts_total: fromCents(companyTotal),
    // clients' money on its way to a project's own account, and what is left: the company's own money in its own
    // accounts
    clients_money_in_company_accounts: fromCents(clientsInCompany),
    own_money_in_company_accounts: fromCents(companyTotal - clientsInCompany),
    project_accounts_total: fromCents(sumOf(money.filter((account) => account.project_id !== null).map((account) => centsOf(account.balance)))),
    // client money held for site work sits inside the accounts above but is not the company's
    client_money_held: fromCents(held),
    company_money: fromCents(moneyTotal + inTransit - held),
    month,
    this_month: summary(thisMonth),
    this_year: summary(thisYear),
    to_collect: collect.total_to_collect,
    payments_to_post: (await entriesRepository.selectPaymentsToPost(organizationId)).length,
    statement_lines_not_in_books: await reportsRepository.countUnmatchedStatementLines(organizationId),
  }
}
