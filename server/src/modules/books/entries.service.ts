import type { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { HttpError, roundMoney } from '../../shared'
import { createPaymentWithinTransaction } from '../payments/payments.service'
import { ensureProjectAccount } from './accounts.service'
import * as accountsRepository from './accounts.repository'
import { cents, MONEY_TYPE_TO_PAYMENT_METHOD } from './books.shared'
import type { feeFromSiteBody, moneyInBody, moneyOutBody, transferBody } from './books.schemas'
import * as entriesRepository from './entries.repository'
import type { EntryFilters } from './entries.repository'
import { assertDateNotInFuture, postEntry, reverseEntry } from './posting'
import type { PostingLine } from './posting'

// Turns what the admin typed on a Books screen (money in, money out, a transfer, a fee taken from site money) into
// one balanced entry. postEntry() is what actually writes it.

type MoneyIn = z.infer<typeof moneyInBody>
type MoneyOut = z.infer<typeof moneyOutBody>
type Transfer = z.infer<typeof transferBody>
type FeeFromSite = z.infer<typeof feeFromSiteBody>

async function moneyAccount(tx: Prisma.TransactionClient, organizationId: string, id: string, label = 'account') {
  const account = await accountsRepository.selectAccountRow(organizationId, id, tx)
  if (!account) throw new HttpError(400, `The ${label} does not exist`)
  if (account.kind !== 'money') throw new HttpError(400, `The ${label} must be a money account (the safe, Whish, a bank, a card or a site cash box)`)
  return account
}

async function category(tx: Prisma.TransactionClient, organizationId: string, id: string, direction: 'in' | 'out') {
  const row = await accountsRepository.selectCategoryRow(organizationId, id, tx)
  if (!row) throw new HttpError(400, 'Category does not exist')
  if (!row.is_active) throw new HttpError(400, `The category "${row.name}" is switched off`)
  if (row.direction !== direction) throw new HttpError(400, `"${row.name}" is a money-${row.direction} category`)
  return row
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

export async function loadEntry(organizationId: string, id: string) {
  const entry = await entriesRepository.selectEntry(organizationId, id)
  if (!entry) throw new HttpError(404, 'Entry not found')
  return entry
}

export async function createMoneyInWithinTransaction(tx: Prisma.TransactionClient, organizationId: string, input: MoneyIn, userId: string) {
  await assertDateNotInFuture(tx, input.entry_date)
  const place = await moneyAccount(tx, organizationId, input.money_account_id)
  const cat = await category(tx, organizationId, input.category_id, 'in')
  if ((cat.needs_project || cat.to_project_account) && !input.project_id) throw new HttpError(400, `"${cat.name}" needs a project`)
  if (input.invoice_id && !cat.records_payment) throw new HttpError(400, 'Only a fee category can pay an invoice')
  await checkWho(tx, organizationId, input)
  const project = input.project_id ? await projectOf(tx, organizationId, input.project_id) : null
  const amountValue = roundMoney(input.amount)

  if (input.open_item_id) {
    const open = await entriesRepository.lockOpenItemRemaining(tx, organizationId, input.open_item_id)
    if (!open || open.cancelled) throw new HttpError(400, 'That open invoice does not exist')
    if (cents(amountValue) > cents(open.remaining)) throw new HttpError(400, `This is more than is still to collect on that invoice (${open.remaining})`)
  }

  const otherSide = cat.to_project_account ? await ensureProjectAccount(tx, organizationId, input.project_id!) : cat.account_id!.toString()
  const payment_id = cat.records_payment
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
      entry_date: input.entry_date,
      kind: 'money_in',
      amount: amountValue,
      description: input.description,
      category_id: input.category_id,
      project_id: input.project_id,
      client_id: input.client_id ?? (project && cat.needs_project ? project.client_id.toString() : null),
      supplier_id: input.supplier_id,
      employee_id: input.employee_id,
      counterparty_name: input.counterparty_name,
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

export async function createMoneyOutWithinTransaction(tx: Prisma.TransactionClient, organizationId: string, input: MoneyOut, userId: string) {
  await assertDateNotInFuture(tx, input.entry_date)
  const place = await moneyAccount(tx, organizationId, input.money_account_id)
  const cat = await category(tx, organizationId, input.category_id, 'out')
  if ((cat.needs_project || cat.to_project_account) && !input.project_id) throw new HttpError(400, `"${cat.name}" needs a project`)
  await checkWho(tx, organizationId, input)
  if (input.project_id) await projectOf(tx, organizationId, input.project_id)
  const amountValue = roundMoney(input.amount)
  const otherSide = cat.to_project_account ? await ensureProjectAccount(tx, organizationId, input.project_id!) : cat.account_id!.toString()

  return postEntry(
    tx,
    organizationId,
    {
      entry_date: input.entry_date,
      kind: 'money_out',
      amount: amountValue,
      description: input.description,
      category_id: input.category_id,
      project_id: input.project_id,
      client_id: input.client_id,
      supplier_id: input.supplier_id,
      employee_id: input.employee_id,
      counterparty_name: input.counterparty_name,
      external_ref: input.external_ref,
      created_by: userId,
    },
    [
      { account_id: otherSide, debit: amountValue, project_id: input.project_id },
      { account_id: place.id.toString(), credit: amountValue },
    ]
  )
}

export async function createMoneyOut(organizationId: string, input: MoneyOut, userId: string) {
  const id = await prisma.$transaction((tx) => createMoneyOutWithinTransaction(tx, organizationId, input, userId))
  return loadEntry(organizationId, id)
}

// Money moving between two of the company's places, or client money moving between two project accounts. Never
// income, never a cost.
export async function createTransferWithinTransaction(tx: Prisma.TransactionClient, organizationId: string, input: Transfer, userId: string) {
  if (input.from_account_id === input.to_account_id) throw new HttpError(400, 'Choose two different accounts')
  await assertDateNotInFuture(tx, input.entry_date)
  const from = await accountsRepository.selectAccountRow(organizationId, input.from_account_id, tx)
  const to = await accountsRepository.selectAccountRow(organizationId, input.to_account_id, tx)
  if (!from || !to) throw new HttpError(400, 'Account does not exist')
  const bothPlaces = from.kind === 'money' && to.kind === 'money'
  const bothProjects = from.kind === 'project' && to.kind === 'project'
  if (!bothPlaces && !bothProjects) throw new HttpError(400, 'A transfer is between two money accounts, or between two project accounts')
  const amountValue = roundMoney(input.amount)
  return postEntry(
    tx,
    organizationId,
    { entry_date: input.entry_date, kind: 'transfer', amount: amountValue, description: input.description, external_ref: input.external_ref, created_by: userId },
    [
      { account_id: to.id.toString(), debit: amountValue, project_id: idOf(to.project_id) },
      { account_id: from.id.toString(), credit: amountValue, project_id: idOf(from.project_id) },
    ]
  )
}

export async function createTransfer(organizationId: string, input: Transfer, userId: string) {
  const id = await prisma.$transaction((tx) => createTransferWithinTransaction(tx, organizationId, input, userId))
  return loadEntry(organizationId, id)
}

const idOf = (value: bigint | null) => (value === null ? null : value.toString())

// What the project's fee rate suggests for one client site payment: never posted by itself, only shown for the
// admin to confirm (or change) as a "fee taken from site money".
export async function feeSuggestion(organizationId: string, projectId: string, siteAmount: number) {
  const project = await accountsRepository.selectProject(organizationId, projectId)
  if (!project) throw new HttpError(404, 'Project not found')
  const rate = Number(project.nextudio_share_percent)
  return { project_id: projectId, fee_percent: rate.toFixed(2), suggested_amount: rate > 0 ? roundMoney((siteAmount * rate) / 100).toFixed(2) : null }
}

// The fee moves out of the client's money held for the project and becomes the company's income. If the cash also
// physically moved (from a site cash box to the safe, say), that is two more lines in the same entry, not income.
export async function createFeeFromSiteWithinTransaction(tx: Prisma.TransactionClient, organizationId: string, input: FeeFromSite, userId: string) {
  await assertDateNotInFuture(tx, input.entry_date)
  const project = await projectOf(tx, organizationId, input.project_id)
  const cat = await category(tx, organizationId, input.category_id, 'in')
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

  const amountValue = roundMoney(input.amount)
  const projectAccount = await ensureProjectAccount(tx, organizationId, input.project_id)
  const lines: PostingLine[] = [
    { account_id: projectAccount, debit: amountValue, project_id: input.project_id },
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
      category_id: input.category_id,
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
export async function reverse(organizationId: string, id: string, userId: string, reason: string) {
  await prisma.$transaction((tx) => reverseEntry(tx, organizationId, id, userId, reason))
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

