import type { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import { createPaymentWithinTransaction } from '../payments/payments.service'
import * as paymentsRepository from '../payments/payments.repository'
import { clientMoneyAccount } from './accounts.service'
import * as accountsRepository from './accounts.repository'
import { cents, fromCents, MONEY_TYPE_TO_PAYMENT_METHOD, roundCents } from './books.shared'
import type { entriesPageQuery, feeFromSiteBody, feeMoveBody, moneyInBody, moneyOutBody, transferBody } from './books.schemas'
import { divisionToStore } from './divisions.service'
import * as entriesRepository from './entries.repository'
import * as feesRepository from './fees.repository'
import type { EntryFilters } from './entries.repository'
import { assertDateNotInFuture, postEntry, reverseEntry } from './posting'
import type { PostingLine } from './posting'

// Turns what the admin typed on a Books screen (money in, money out, a transfer, a fee taken from site money) into
// one balanced entry. postEntry() is what actually writes it.

// partner_id is optional for the callers inside Books (salaries, vouchers, statement lines)
type MoneyIn = Omit<z.infer<typeof moneyInBody>, 'partner_id'> & { partner_id?: string | null }
type MoneyOut = Omit<z.infer<typeof moneyOutBody>, 'partner_id'> & { partner_id?: string | null }
// How the imported books read a line: the corrected version of an imported line keeps it (see corrections.service)
export type SourceFacts = { source_part?: string | null; source_line?: string | null; source_label?: string | null; source_counted?: string | null; source_type?: string | null }
type FeeMove = z.infer<typeof feeMoveBody>
type Transfer = z.infer<typeof transferBody>
type FeeFromSite = z.infer<typeof feeFromSiteBody>

async function moneyAccount(tx: Prisma.TransactionClient, organizationId: string, id: string, label = 'account') {
  const account = await accountsRepository.selectAccountRow(organizationId, id, tx)
  if (!account) throw new HttpError(400, `The ${label} does not exist`)
  if (account.kind !== 'money') throw new HttpError(400, `The ${label} must be a money account (the safe, Whish, a bank, a card or a project's account)`)
  return account
}

async function category(tx: Prisma.TransactionClient, organizationId: string, id: string, direction: 'in' | 'out') {
  const row = await accountsRepository.selectCategoryRow(organizationId, id, tx)
  if (!row) throw new HttpError(400, 'Category does not exist')
  if (!row.is_active) throw new HttpError(400, `The category "${row.name}" is switched off`)
  if (row.direction !== direction) throw new HttpError(400, `"${row.name}" is a money-${row.direction} category`)
  return row
}

// A partners line can belong to one partner. The posting still goes to the category's own partners account; the
// statement per partner is worked out from the lines (see partners.service).
async function partnerOf(tx: Prisma.TransactionClient, organizationId: string, cat: { name: string; account: { kind: string } | null }, partnerId: string) {
  if (cat.account?.kind !== 'partners') throw new HttpError(400, `"${cat.name}" is not a partners category, so no partner can be chosen`)
  const partner = await tx.books_partners.findFirst({ where: { organization_id: BigInt(organizationId), id: BigInt(partnerId) } })
  if (!partner) throw new HttpError(400, 'That partner does not exist')
  return partner
}

// Client site money and site costs belong to a project. Paid into or out of a project's own account, the project
// is that account's; a project's account never carries another project's money.
function siteProject(cat: { name: string; to_project_account: boolean }, place: { name: string; project_id: bigint | null }, projectId: string | null) {
  if (!cat.to_project_account || place.project_id === null) return projectId
  if (projectId !== null && projectId !== place.project_id.toString()) throw new HttpError(400, `${place.name} is another project's account`)
  return place.project_id.toString()
}

async function checkWho(tx: Prisma.TransactionClient, organizationId: string, ids: { client_id?: string | null; supplier_id?: string | null; employee_id?: string | null; invoice_id?: string | null }) {
  const problem = await entriesRepository.selectBelongs(tx, organizationId, ids)
  if (problem) throw new HttpError(400, problem)
}

async function projectOf(tx: Prisma.TransactionClient, organizationId: string, projectId: string) {
  const project = await accountsRepository.selectProject(organizationId, projectId, tx)
  if (!project) throw new HttpError(400, 'Project does not exist')
  return project
}

// A fee category that records a payment: the money is also saved through the existing payments service (so the
// invoice's paid/due, the project page and the dashboard see it), and the entry points to that payment.
async function recordPayment(
  tx: Prisma.TransactionClient,
  organizationId: string,
  input: { project_id: string; invoice_id: string | null; date: string; amount: number; reason: string; method: string | null; reference: string | null }
) {
  return createPaymentWithinTransaction(tx, organizationId, {
    project_id: input.project_id,
    invoice_id: input.invoice_id,
    payment_date: input.date,
    amount: input.amount,
    reason: input.reason.slice(0, 200),
    method: input.method as 'cash' | 'bank_transfer' | 'cheque' | 'card' | 'other' | null,
    reference: input.reference,
  })
}

export async function listEntries(organizationId: string, filters: EntryFilters) {
  return entriesRepository.selectEntries(organizationId, filters)
}

// One page of a money list. The totals are of every line the filters keep. Under the money-out list goes the fee
// summary of the same dates and project, as the admin's demo shows it:
//   payments + the fees charged on them; fees taken straight from site money; what was collected (earned fees
//   moved, never more than was charged, plus the fees taken); and what is charged and not collected yet.
// Site costs are paid from a project's own account, so the summary is left out when the list is narrowed to the
// company's accounts, to a type, to one supplier or employee, or by a search.
export async function listEntriesPage(organizationId: string, query: z.infer<typeof entriesPageQuery>) {
  const { limit, offset, order, live_only: liveOnly, ...filters } = query
  const page = await entriesRepository.selectEntriesPage(organizationId, filters, { offset, limit, order, liveOnly: liveOnly === '1' })
  let feeSummary: Record<'payments' | 'fees_on_payments' | 'payments_and_fees' | 'taken_from_site' | 'fees_charged' | 'collected' | 'not_collected', string> | null = null
  if (filters.kind === 'money_out' && !filters.category_id && !filters.q && !filters.supplier_id && !filters.employee_id && filters.scope !== 'company') {
    let projectId = filters.project_id
    let applies = true
    if (filters.account_id) {
      const account = await accountsRepository.selectAccountRow(organizationId, filters.account_id)
      const own = account?.kind === 'money' ? (account.project_id?.toString() ?? null) : null
      if (!account || (account.kind !== 'project' && own === null) || (own !== null && projectId !== null && projectId !== own)) applies = false
      else projectId = own ?? projectId
    }
    const fees = applies ? await feesRepository.selectFeeSummary(organizationId, filters, projectId) : null
    if (fees && fees.charged > 0) {
      const moved = Math.min(fees.charged, fees.moved)
      feeSummary = {
        payments: fromCents(page.total),
        fees_on_payments: fromCents(fees.charged),
        payments_and_fees: fromCents(page.total + fees.charged),
        taken_from_site: fromCents(fees.taken),
        fees_charged: fromCents(fees.charged + fees.taken),
        collected: fromCents(moved + fees.taken),
        not_collected: fromCents(fees.charged - moved),
      }
    }
  }
  return { ...page, total: fromCents(page.total), offset, limit, fee_summary: feeSummary }
}

export async function loadEntry(organizationId: string, id: string) {
  const entry = await entriesRepository.selectEntry(organizationId, id)
  if (!entry) throw new HttpError(404, 'Entry not found')
  return entry
}

// reusePaymentId: a correction of a line that already recorded a payment keeps that payment instead of saving another
export async function createMoneyInWithinTransaction(tx: Prisma.TransactionClient, organizationId: string, input: MoneyIn, userId: string, { reusePaymentId = null, source = {} }: { reusePaymentId?: string | null; source?: SourceFacts } = {}) {
  await assertDateNotInFuture(tx, input.entry_date)
  const place = await moneyAccount(tx, organizationId, input.money_account_id)
  const cat = await category(tx, organizationId, input.category_id, 'in')
  input = { ...input, project_id: siteProject(cat, place, input.project_id) }
  if ((cat.needs_project || cat.to_project_account) && !input.project_id) throw new HttpError(400, `"${cat.name}" needs a project`)
  if (input.invoice_id && !cat.records_payment) throw new HttpError(400, 'Only a fee category can pay an invoice')
  await checkWho(tx, organizationId, input)
  const project = input.project_id ? await projectOf(tx, organizationId, input.project_id) : null
  const amountValue = roundCents(input.amount)

  if (input.open_item_id) {
    const open = await entriesRepository.lockOpenItemRemaining(tx, organizationId, input.open_item_id)
    if (!open || open.cancelled) throw new HttpError(400, 'That open invoice does not exist')
    if (cents(amountValue) > cents(open.remaining)) throw new HttpError(400, `This is more than is still to collect on that invoice (${open.remaining})`)
  }

  const partner = input.partner_id ? await partnerOf(tx, organizationId, cat, input.partner_id) : null
  const otherSide = cat.to_project_account ? await clientMoneyAccount(tx, organizationId) : cat.account_id!.toString()
  const payment_id = reusePaymentId
    ? reusePaymentId
    : cat.records_payment
    ? await recordPayment(tx, organizationId, {
        project_id: input.project_id!,
        invoice_id: input.invoice_id,
        date: input.entry_date,
        amount: amountValue,
        reason: input.description,
        method: MONEY_TYPE_TO_PAYMENT_METHOD[place.money_type ?? ''] ?? null,
        reference: input.external_ref,
      })
    : null

  return postEntry(
    tx,
    organizationId,
    {
      ...source,
      entry_date: input.entry_date,
      kind: 'money_in',
      amount: amountValue,
      description: input.description,
      category_id: input.category_id,
      project_id: input.project_id,
      client_id: input.client_id ?? (project && cat.needs_project ? project.client_id.toString() : null),
      supplier_id: input.supplier_id,
      employee_id: input.employee_id,
      counterparty_name: input.counterparty_name ?? partner?.name ?? null,
      partner_id: partner ? partner.id.toString() : null,
      invoice_id: input.invoice_id,
      open_item_id: input.open_item_id,
      payment_id,
      external_ref: input.external_ref,
      created_by: userId,
    },
    [
      { account_id: place.id.toString(), debit: amountValue },
      { account_id: otherSide, credit: amountValue, project_id: input.project_id },
    ]
  )
}

export async function createMoneyIn(organizationId: string, input: MoneyIn, userId: string) {
  const id = await prisma.$transaction((tx) => createMoneyInWithinTransaction(tx, organizationId, input, userId))
  return loadEntry(organizationId, id)
}

// A site cost (money out against the client's money) is charged the project's fee rate there and then: rate x
// cost, rounded to cents. The fee is income when charged, taken out of what is held for the client; the cash itself
// stays in the project's account until "Move earned fees" moves it.
// feePercent: a fee taken off on its own (0), or a correction undone, which keeps the rate the line had. Without it
// the site cost is charged at the rate its project has today.
// feeApart: the fee of this site cost is kept as lines of its own (a site cost of the imported books, corrected):
// none is charged inside the entry, and the entry says nothing about a fee.
export async function createMoneyOutWithinTransaction(tx: Prisma.TransactionClient, organizationId: string, input: MoneyOut, userId: string, { feePercent, feeApart = false, source = {} }: { feePercent?: number; feeApart?: boolean; source?: SourceFacts } = {}) {
  await assertDateNotInFuture(tx, input.entry_date)
  const place = await moneyAccount(tx, organizationId, input.money_account_id)
  const cat = await category(tx, organizationId, input.category_id, 'out')
  input = { ...input, project_id: siteProject(cat, place, input.project_id) }
  if ((cat.needs_project || cat.to_project_account) && !input.project_id) throw new HttpError(400, `"${cat.name}" needs a project`)
  await checkWho(tx, organizationId, input)
  const project = input.project_id ? await projectOf(tx, organizationId, input.project_id) : null
  const amountValue = roundCents(input.amount)
  const partner = input.partner_id ? await partnerOf(tx, organizationId, cat, input.partner_id) : null
  const otherSide = cat.to_project_account ? await clientMoneyAccount(tx, organizationId) : cat.account_id!.toString()
  const lines: PostingLine[] = [
    { account_id: otherSide, debit: amountValue, project_id: input.project_id },
    { account_id: place.id.toString(), credit: amountValue },
  ]
  const ownFee = cat.to_project_account && !feeApart
  const rate = ownFee ? (feePercent ?? Number(project!.nextudio_share_percent)) : 0
  const feeAmount = rate > 0 ? roundCents((amountValue * rate) / 100) : 0
  if (feeAmount > 0) {
    const feeCategory = await feesRepository.selectFeeCategory(organizationId, input.project_id!, tx)
    if (!feeCategory?.account || feeCategory.account.kind !== 'income') {
      throw new HttpError(400, `${project!.name} is charged a ${rate}% fee on site costs, and the fee is income when charged: choose the fee categories on the Fees page first`)
    }
    lines.push({ account_id: otherSide, debit: feeAmount, project_id: input.project_id })
    lines.push({ account_id: feeCategory.account.id.toString(), credit: feeAmount, project_id: input.project_id })
  }

  return postEntry(
    tx,
    organizationId,
    {
      ...source,
      entry_date: input.entry_date,
      kind: 'money_out',
      amount: amountValue,
      description: input.description,
      category_id: input.category_id,
      project_id: input.project_id,
      client_id: input.client_id,
      supplier_id: input.supplier_id,
      employee_id: input.employee_id,
      counterparty_name: input.counterparty_name ?? partner?.name ?? null,
      partner_id: partner ? partner.id.toString() : null,
      fee_percent: ownFee ? rate : null,
      fee_amount: ownFee ? feeAmount : null,
      external_ref: input.external_ref,
      division: divisionToStore(input.division, place, source.source_part === 'history'),
      created_by: userId,
    },
    lines
  )
}

export async function createMoneyOut(organizationId: string, input: MoneyOut, userId: string) {
  const id = await prisma.$transaction((tx) => createMoneyOutWithinTransaction(tx, organizationId, input, userId))
  return loadEntry(organizationId, id)
}

// Money moving between two money accounts (the company's own, or a project's). Never income, never a cost. It
// passes through the "money in transit" account when the chart has one, as the accountant's ledger does; the
// balances are the same either way.
async function transferLines(tx: Prisma.TransactionClient, organizationId: string, from: { id: bigint; project_id: bigint | null }, to: { id: bigint; project_id: bigint | null }, amountValue: number): Promise<PostingLine[]> {
  const transit = await tx.books_accounts.findFirst({ where: { organization_id: BigInt(organizationId), kind: 'clearing', is_active: true }, select: { id: true } })
  const receive = { account_id: to.id.toString(), debit: amountValue, project_id: idOf(to.project_id) }
  const send = { account_id: from.id.toString(), credit: amountValue, project_id: idOf(from.project_id) }
  if (!transit) return [receive, send]
  return [receive, { account_id: transit.id.toString(), credit: amountValue }, { account_id: transit.id.toString(), debit: amountValue }, send]
}

export async function createTransferWithinTransaction(tx: Prisma.TransactionClient, organizationId: string, input: Transfer, userId: string) {
  if (input.from_account_id === input.to_account_id) throw new HttpError(400, 'Choose two different accounts')
  await assertDateNotInFuture(tx, input.entry_date)
  const from = await moneyAccount(tx, organizationId, input.from_account_id, 'account the money leaves')
  const to = await moneyAccount(tx, organizationId, input.to_account_id, 'account the money arrives in')
  const amountValue = roundCents(input.amount)
  return postEntry(
    tx,
    organizationId,
    { entry_date: input.entry_date, kind: 'transfer', amount: amountValue, description: input.description, external_ref: input.external_ref, created_by: userId },
    await transferLines(tx, organizationId, from, to, amountValue)
  )
}

export async function createTransfer(organizationId: string, input: Transfer, userId: string) {
  const id = await prisma.$transaction((tx) => createTransferWithinTransaction(tx, organizationId, input, userId))
  return loadEntry(organizationId, id)
}

// "Move earned fees": fees already charged (and already income) are moved, as cash, from the project's account to
// one of the company's own accounts. Not income a second time.
export async function createFeeMoveWithinTransaction(tx: Prisma.TransactionClient, organizationId: string, input: FeeMove, userId: string) {
  if (input.from_account_id === input.to_account_id) throw new HttpError(400, 'Choose two different accounts')
  await assertDateNotInFuture(tx, input.entry_date)
  const project = await projectOf(tx, organizationId, input.project_id)
  const from = await moneyAccount(tx, organizationId, input.from_account_id, 'account the fee is moved from')
  const to = await moneyAccount(tx, organizationId, input.to_account_id, 'account the fee is moved to')
  if (from.project_id !== null && from.project_id.toString() !== input.project_id) throw new HttpError(400, `${from.name} is another project's account`)
  if (to.project_id !== null) throw new HttpError(400, "Earned fees move to one of the company's own accounts")
  const amountValue = roundCents(input.amount)
  return postEntry(
    tx,
    organizationId,
    {
      entry_date: input.entry_date,
      kind: 'fee_move',
      amount: amountValue,
      description: input.description ?? `Earned fees moved: ${project.name}`.slice(0, 500),
      project_id: input.project_id,
      client_id: project.client_id.toString(),
      external_ref: input.external_ref,
      created_by: userId,
    },
    await transferLines(tx, organizationId, from, to, amountValue)
  )
}

export async function createFeeMove(organizationId: string, input: FeeMove, userId: string) {
  const id = await prisma.$transaction((tx) => createFeeMoveWithinTransaction(tx, organizationId, input, userId))
  return loadEntry(organizationId, id)
}

const idOf = (value: bigint | null) => (value === null ? null : value.toString())

// Live entries that look like the one about to be saved: the same account, the same amount, at most 3 days apart
export async function possibleDuplicates(organizationId: string, query: { account_id: string; entry_date: string; amount: number }) {
  return entriesRepository.selectPossibleDuplicates(organizationId, query.account_id, roundCents(query.amount), query.entry_date)
}

// A fee taken from site money that was not charged before: it moves out of the client's money held for the project
// and becomes the company's income now. If the cash also physically moved (from the project's account to the safe,
// say), that is two more lines in the same entry, not income. (A fee already charged on site costs is moved with
// "Move earned fees" instead.)
export async function createFeeFromSiteWithinTransaction(tx: Prisma.TransactionClient, organizationId: string, input: FeeFromSite, userId: string) {
  await assertDateNotInFuture(tx, input.entry_date)
  const project = await projectOf(tx, organizationId, input.project_id)
  const categoryId = input.category_id ?? (await feesRepository.selectFeeCategory(organizationId, input.project_id, tx))?.id.toString() ?? null
  if (!categoryId) throw new HttpError(400, 'Choose the fee categories in Settings first, or pick a category')
  const cat = await category(tx, organizationId, categoryId, 'in')
  const feeAccount = cat.account_id === null ? null : await accountsRepository.selectAccountRow(organizationId, cat.account_id.toString(), tx)
  if (!feeAccount || feeAccount.kind !== 'income') throw new HttpError(400, 'A fee taken from site money must use a fee category that posts to an income account')
  if (input.invoice_id && !cat.records_payment) throw new HttpError(400, 'Only a fee category that records payments can pay an invoice')
  await checkWho(tx, organizationId, { invoice_id: input.invoice_id })

  if (input.parent_entry_id) {
    const parent = await entriesRepository.selectEntryRow(organizationId, input.parent_entry_id, tx)
    if (!parent || parent.kind !== 'money_in' || !parent.category?.to_project_account || String(parent.project_id) !== input.project_id) {
      throw new HttpError(400, "The fee must come from one of this project's client site payments")
    }
  }

  const amountValue = roundCents(input.amount)
  const held = await clientMoneyAccount(tx, organizationId)
  const lines: PostingLine[] = [
    { account_id: held, debit: amountValue, project_id: input.project_id },
    { account_id: feeAccount.id.toString(), credit: amountValue, project_id: input.project_id },
  ]
  let method: string | null = null
  if (input.from_account_id || input.to_account_id) {
    if (!input.from_account_id || !input.to_account_id) throw new HttpError(400, 'Say both where the cash was and where it went, or neither')
    if (input.from_account_id === input.to_account_id) throw new HttpError(400, 'Choose two different accounts for the cash')
    const from = await moneyAccount(tx, organizationId, input.from_account_id, 'account the cash came from')
    const to = await moneyAccount(tx, organizationId, input.to_account_id, 'account the cash went to')
    lines.push({ account_id: to.id.toString(), debit: amountValue })
    lines.push({ account_id: from.id.toString(), credit: amountValue })
    method = MONEY_TYPE_TO_PAYMENT_METHOD[to.money_type ?? ''] ?? null
  }

  const payment_id = cat.records_payment
    ? await recordPayment(tx, organizationId, {
        project_id: input.project_id,
        invoice_id: input.invoice_id,
        date: input.entry_date,
        amount: amountValue,
        reason: input.description,
        method,
        reference: input.external_ref,
      })
    : null

  return postEntry(
    tx,
    organizationId,
    {
      entry_date: input.entry_date,
      kind: 'fee_from_site',
      amount: amountValue,
      description: input.description,
      category_id: categoryId,
      project_id: input.project_id,
      client_id: project.client_id.toString(),
      invoice_id: input.invoice_id,
      payment_id,
      parent_entry_id: input.parent_entry_id,
      fee_percent: input.fee_percent,
      external_ref: input.external_ref,
      created_by: userId,
    },
    lines
  )
}

export async function createFeeFromSite(organizationId: string, input: FeeFromSite, userId: string) {
  const id = await prisma.$transaction((tx) => createFeeFromSiteWithinTransaction(tx, organizationId, input, userId))
  return loadEntry(organizationId, id)
}

// Reversing an entry never touches the payment it recorded: the payment goes back on the "not yet in the books"
// list, to be posted again correctly (or cancelled on the Payments page, if the money itself was wrong).
// cancelPayment: the line is deleted for good (Delete on a money list), so the payment a fee line recorded is
// cancelled with it and its invoice is open again. Without it the payment stays and waits to be posted again.
export async function reverse(organizationId: string, id: string, userId: string, reason: string, { cancelPayment = false }: { cancelPayment?: boolean } = {}) {
  await prisma.$transaction(async (tx) => {
    const entry = cancelPayment ? await tx.books_entries.findFirst({ where: { id: BigInt(id), organization_id: BigInt(organizationId) }, select: { payment_id: true } }) : null
    await reverseEntry(tx, organizationId, id, userId, reason)
    if (!entry?.payment_id) return
    const paymentId = entry.payment_id.toString()
    const payment = await paymentsRepository.lockPaymentForCancel(tx, organizationId, paymentId)
    if (!payment || payment.cancelled_at) return
    const receipt = await paymentsRepository.selectActiveReceiptForPayment(tx, paymentId)
    if (receipt) throw new HttpError(400, `This line recorded a payment that has receipt ${receipt.receipt_number}. Cancel that receipt instead`)
    await paymentsRepository.updatePaymentCancelled(tx, paymentId, userId, reason)
  })
  return loadEntry(organizationId, id)
}

export async function listPaymentsToPost(organizationId: string) {
  return entriesRepository.selectPaymentsToPost(organizationId)
}

// One payment saved outside Books, put in the books with the account it arrived in and the fee category it is
export async function postPayment(organizationId: string, paymentId: string, input: { money_account_id: string; category_id: string }, userId: string) {
  const id = await prisma.$transaction(async (tx) => {
    const payment = await entriesRepository.lockPaymentForPosting(tx, organizationId, paymentId)
    if (!payment) throw new HttpError(404, 'Payment not found')
    if (payment.cancelled) throw new HttpError(400, 'This payment is cancelled')
    if (await entriesRepository.selectLiveEntryForPayment(tx, organizationId, paymentId)) throw new HttpError(400, 'This payment is already in the books')
    const place = await moneyAccount(tx, organizationId, input.money_account_id)
    const cat = await category(tx, organizationId, input.category_id, 'in')
    if (cat.to_project_account || cat.account_id === null) throw new HttpError(400, 'A payment is a fee: choose a fee category')
    return postEntry(
      tx,
      organizationId,
      {
        entry_date: payment.payment_date,
        kind: 'money_in',
        amount: payment.amount,
        description: payment.reason,
        category_id: input.category_id,
        project_id: payment.project_id,
        client_id: payment.client_id,
        invoice_id: payment.invoice_id,
        payment_id: payment.id,
        external_ref: payment.reference,
        created_by: userId,
      },
      [
        { account_id: place.id.toString(), debit: payment.amount },
        { account_id: cat.account_id.toString(), credit: payment.amount, project_id: payment.project_id },
      ]
    )
  })
  return loadEntry(organizationId, id)
}

