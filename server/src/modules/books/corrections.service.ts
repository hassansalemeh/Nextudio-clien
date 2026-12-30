import type { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import { cents, dateInput, dateOnly, moneyText, roundCents, sourceTypeOf } from './books.shared'
import type { correctionBody } from './books.schemas'
import { divisionToStore } from './divisions.service'
import { createMoneyInWithinTransaction, createMoneyOutWithinTransaction, loadEntry } from './entries.service'
import * as entriesRepository from './entries.repository'
import { isDateLocked, postEntry, reverseEntry } from './posting'
import { moveVouchers } from './vouchers.repository'
import * as paymentsRepository from '../payments/payments.repository'

// Correcting a money in or money out line. The line first entered is never overwritten: it is reversed, the
// corrected version is posted as a new entry, and books_corrections links the two. Every balance, fee and report
// adds up entries, so they all use the corrected version without knowing a correction happened. Undo does the same
// in the other direction: the corrected version is reversed and the first values are posted again.

type Correction = z.infer<typeof correctionBody>
type Values = {
  entry_date: string
  money_account_id: string
  category_id: string
  amount: number
  project_id: string | null
  description: string
  external_ref: string | null
  client_id: string | null
  supplier_id: string | null
  employee_id: string | null
  counterparty_name: string | null
  invoice_id: string | null
  open_item_id: string | null
  partner_id: string | null
  // money out: the construction division kept on the line (null: none was chosen)
  division: string | null
}

const CORRECTABLE = ['entry_date', 'money_account_id', 'category_id', 'amount', 'project_id', 'description', 'client_id', 'supplier_id', 'employee_id', 'counterparty_name'] as const

async function loadForCorrection(tx: Prisma.TransactionClient, organizationId: string, entryId: string) {
  const locked = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM books_entries WHERE id = ${BigInt(entryId)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  if (locked.length === 0) throw new HttpError(404, 'Entry not found')
  return tx.books_entries.findUniqueOrThrow({
    where: { id: BigInt(entryId) },
    include: { lines: { include: { account: { select: { kind: true } } }, orderBy: { id: 'asc' } }, voucher: { select: { cancelled_at: true, voucher_number: true } }, voucher_links: { where: { voucher: { cancelled_at: null } }, select: { voucher: { select: { voucher_number: true } } }, take: 1 }, category: true, corrected_by: true },
  })
}
type Loaded = Awaited<ReturnType<typeof loadForCorrection>>

function valuesOf(entry: Loaded): Values {
  // the account the money came into (the debit of money in) or went out of (the credit of money out)
  const moneyLine = entry.lines.find((line) => line.account.kind === 'money' && (entry.kind === 'money_in' ? Number(line.debit) > 0 : Number(line.credit) > 0))
  if (!moneyLine || entry.category_id === null) throw new HttpError(400, 'This line cannot be corrected. Reverse it and enter it again')
  const id = (value: bigint | null) => (value === null ? null : value.toString())
  return {
    entry_date: dateOnly(entry.entry_date),
    money_account_id: moneyLine.account_id.toString(),
    category_id: entry.category_id.toString(),
    amount: Number(entry.amount),
    project_id: id(entry.project_id),
    description: entry.description,
    external_ref: entry.external_ref,
    client_id: id(entry.client_id),
    supplier_id: id(entry.supplier_id),
    employee_id: id(entry.employee_id),
    counterparty_name: entry.counterparty_name,
    invoice_id: id(entry.invoice_id),
    open_item_id: id(entry.open_item_id),
    // a line that belongs to one partner stays with that partner
    partner_id: id(entry.partner_id),
    division: entry.division,
  }
}

// Reverses `entry` and posts `values` in its place. Statement lines matched to the old line follow to the new one
// when the amount is the same; otherwise they go back to "not in the books". The signed papers of the old line
// (its voucher, or a receipt made for it afterwards) follow to the new line: they are never left on a reversed line.
// The fee of a site cost typed in Books: an edited site cost is charged again at the rate its project has today,
// also when its fee had been taken off before (as the admin's demo does). noFee: this edit is the taking off of the
// fee. keepRate: the line is put back as it was (a correction undone), at the rate it had.
async function replace(tx: Prisma.TransactionClient, organizationId: string, entry: Loaded, values: Values, userId: string, reason: string, { noFee = false, keepRate = false }: { noFee?: boolean; keepRate?: boolean } = {}) {
  const org = BigInt(organizationId)
  const matched = await tx.books_statement_lines.findMany({ where: { organization_id: org, matched_line_id: { in: entry.lines.map((line) => line.id) } }, select: { id: true } })
  // the fees charged on this site cost as entries of their own (the lines an import brought in): reversed with it below
  const feeEntries = entry.kind !== 'money_out' ? [] : await tx.books_entries.findMany({ where: { organization_id: org, parent_entry_id: entry.id, kind: 'fee_adjust', reversal_of_id: null, reversed_at: null }, include: { lines: true }, orderBy: { id: 'asc' } })
  await reverseEntry(tx, organizationId, entry.id.toString(), userId, reason, { keepVouchers: true })
  const sameProject = values.project_id === (entry.project_id?.toString() ?? null)
  // the corrected version of an imported line is still that line of the imported books; it reads as they named it
  // for as long as its type is the same
  const sameType = values.category_id === (entry.category_id?.toString() ?? null)
  const source = entry.source_part === null ? {} : { source_part: entry.source_part, source_line: entry.source_line, source_counted: entry.source_counted, ...(sameType ? { source_label: entry.source_label, source_type: sourceTypeOf(entry) } : {}) }
  // a site cost of the imported books whose fee is a line of its own: that line is charged again below, on the
  // corrected amount, so the corrected site cost is charged none inside its own entry (it would be charged twice)
  const feeApart = feeEntries.length > 0 && sameType
  const newId =
    entry.kind === 'money_in'
      ? await createMoneyInWithinTransaction(tx, organizationId, values, userId, { reusePaymentId: entry.payment_id?.toString() ?? null, source })
      : await createMoneyOutWithinTransaction(tx, organizationId, values, userId, { feeApart, ...(noFee ? { feePercent: 0 } : keepRate && sameProject && entry.category?.to_project_account ? { feePercent: Number(entry.fee_percent ?? 0) } : {}), source })
  // a site cost that is still a site cost is charged its fee again, on the corrected amount
  if (feeApart) await chargeFeesAgain(tx, organizationId, entry, feeEntries, values, newId, userId)
  if (matched.length > 0 && cents(values.amount) === cents(entry.amount)) {
    const moneyLine = await tx.books_entry_lines.findFirst({ where: { entry_id: BigInt(newId), account_id: BigInt(values.money_account_id) }, select: { id: true } })
    if (moneyLine) await tx.books_statement_lines.updateMany({ where: { id: { in: matched.map((line) => line.id) } }, data: { status: 'matched', matched_line_id: moneyLine.id } })
  }
  await moveVouchers(tx, organizationId, entry.id, newId)
  return newId
}

// A fee line also recorded a payment (the Payments page, and what its invoice shows as paid and due). Corrected in
// Books, the payment is corrected with it in the same step: the amount, the date, the project and the words. What
// the payment was before is kept in payment_revisions. A payment Control gave a receipt for stays as it was signed.
async function correctPaymentOfLine(tx: Prisma.TransactionClient, organizationId: string, paymentId: string, values: Values) {
  const current = await paymentsRepository.selectPaymentRowForUpdate(tx, organizationId, paymentId)
  if (!current || current.row.cancelled_at) return
  const receipt = await paymentsRepository.selectActiveReceiptForPayment(tx, paymentId)
  if (receipt) throw new HttpError(400, `This line recorded a payment that has receipt ${receipt.receipt_number}. Cancel that receipt to correct it`)
  if (values.project_id === null) throw new HttpError(400, 'A line that recorded a payment needs a project')
  const amount = roundCents(values.amount)
  if (values.invoice_id !== null) {
    const invoice = await paymentsRepository.selectInvoiceForPaymentCheck(tx, organizationId, values.invoice_id, values.project_id)
    if (!invoice) throw new HttpError(400, 'That invoice does not belong to this project')
    const due = roundCents(Number(invoice.total) - Number(await paymentsRepository.selectOtherPaymentsTotalForInvoice(tx, values.invoice_id, paymentId)))
    if (amount > due) throw new HttpError(400, `This payment is more than the amount due on the invoice (${due.toFixed(2)})`)
  }
  await paymentsRepository.insertPaymentRevision(tx, paymentId, current.row)
  await paymentsRepository.updatePayment(tx, organizationId, paymentId, {
    project_id: values.project_id,
    invoice_id: values.invoice_id,
    payment_date: values.entry_date,
    amount,
    reason: values.description.slice(0, 200),
    method: (current.row.method as string | null) ?? null,
    reference: (current.row.reference as string | null) ?? null,
  })
}

type FeeEntry = Prisma.books_entriesGetPayload<{ include: { lines: true } }>

// The fee entries of a corrected site cost, posted again for its new version: the same accounts and the same rate
// (the rate of the project whose account now pays, when the account changed), on the corrected amount. A site cost
// moved to one of Nextudio's own accounts is charged no fee.
async function chargeFeesAgain(tx: Prisma.TransactionClient, organizationId: string, entry: Loaded, feeEntries: FeeEntry[], values: Values, newId: string, userId: string) {
  const org = BigInt(organizationId)
  const place = await tx.books_accounts.findFirst({ where: { organization_id: org, id: BigInt(values.money_account_id) }, select: { project_id: true } })
  if (!place || place.project_id === null) return
  const moved = values.money_account_id !== valuesOf(entry).money_account_id
  const projectRate = moved ? Number((await tx.projects.findFirst({ where: { organization_id: org, id: place.project_id }, select: { nextudio_share_percent: true } }))?.nextudio_share_percent ?? 0) : null
  const paidTo =
    values.supplier_id !== null
      ? ((await tx.suppliers.findFirst({ where: { organization_id: org, id: BigInt(values.supplier_id) }, select: { name: true } }))?.name ?? '')
      : values.employee_id !== null
        ? ((await tx.employees.findFirst({ where: { organization_id: org, id: BigInt(values.employee_id) }, select: { full_name: true } }))?.full_name ?? '')
        : (values.counterparty_name ?? '')
  const words = (amount: number) => `$${amount.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}`
  for (const fee of feeEntries) {
    const rate = projectRate ?? (fee.fee_percent !== null ? Number(fee.fee_percent) : Number(entry.amount) > 0 ? Math.round((Number(fee.fee_amount ?? 0) * 10000) / Number(entry.amount)) / 100 : 0)
    const amount = roundCents((values.amount * rate) / 100)
    if (amount <= 0) continue
    // the sentence the fee carries names the rate, the cost and who was paid: said again for the corrected line
    const description = /^[\d.]+% on site cost /.test(fee.description) ? `${rate}% on site cost ${words(values.amount)}${paidTo ? ` paid to ${paidTo}` : ''}`.slice(0, 500) : fee.description
    await postEntry(
      tx,
      organizationId,
      {
        entry_date: values.entry_date,
        kind: 'fee_adjust',
        amount,
        description,
        project_id: values.project_id,
        client_id: fee.client_id?.toString() ?? null,
        counterparty_name: fee.counterparty_name,
        parent_entry_id: newId,
        fee_percent: rate,
        fee_amount: amount,
        source_part: fee.source_part,
        source_line: fee.source_line,
        source_label: fee.source_label,
        source_counted: fee.source_counted,
        source_type: sourceTypeOf(fee),
        created_by: userId,
      },
      fee.lines.map((line) => (Number(line.debit) > 0 ? { account_id: line.account_id.toString(), debit: amount, project_id: values.project_id } : { account_id: line.account_id.toString(), credit: amount, project_id: values.project_id }))
    )
  }
}

function assertCorrectable(entry: Loaded) {
  if (entry.kind !== 'money_in' && entry.kind !== 'money_out') throw new HttpError(400, 'Only money in and money out lines can be corrected. Reverse a transfer and enter it again')
  if (entry.reversal_of_id !== null || entry.reversed_at !== null) throw new HttpError(400, 'This line is reversed and cannot be corrected')
}

export async function correctEntry(organizationId: string, entryId: string, input: Correction, userId: string) {
  const newId = await prisma.$transaction(async (tx) => {
    const entry = await loadForCorrection(tx, organizationId, entryId)
    assertCorrectable(entry)
    const before = valuesOf(entry)
    const after: Values = { ...before }
    for (const field of CORRECTABLE) if (input[field] !== undefined) (after as Record<string, unknown>)[field] = input[field]
    const who = ['client_id', 'supplier_id', 'employee_id', 'counterparty_name'] as const
    // choosing who it was paid to (or by) replaces whoever was there before
    if (who.some((field) => input[field] !== undefined)) for (const field of who) if (input[field] === undefined) after[field] = null
    const changes: Record<string, { from: unknown; to: unknown }> = {}
    for (const field of CORRECTABLE) {
      const same = field === 'amount' ? cents(before.amount) === cents(after.amount) : before[field] === after[field]
      if (!same) changes[field] = { from: before[field], to: after[field] }
    }
    // the construction division chosen in the form of a money-out line: kept on the corrected line. On a line of
    // the imported closed books "none" is kept too; on any other line "none" is the same as never chosen.
    if (entry.kind === 'money_out' && input.division !== undefined) {
      const place = await tx.books_accounts.findFirst({ where: { organization_id: BigInt(organizationId), id: BigInt(after.money_account_id) }, select: { by_division: true } })
      // only an account that sorts its site costs by division keeps one (the same rule as a new line)
      const chosen = divisionToStore(input.division, { by_division: place?.by_division ?? null }, entry.source_part === 'history')
      if (chosen !== before.division) {
        after.division = chosen
        changes.division = { from: before.division, to: chosen }
      }
    }
    // the fee charged on a site cost taken off on its own: the site cost stays, charged no fee
    if (input.remove_fee && Number(entry.fee_amount ?? 0) > 0) changes.fee_amount = { from: moneyText(entry.fee_amount!), to: '0.00' }
    if (Object.keys(changes).length === 0) throw new HttpError(400, 'Nothing was changed')
    // a line of the imported closed books stays in the account it was written in
    if (changes.money_account_id && entry.source_part === 'history') throw new HttpError(400, 'The account of this line stays the same')
    if (entry.payment_id !== null) {
      if (changes.category_id) {
        const category = await tx.books_categories.findFirst({ where: { organization_id: BigInt(organizationId), id: BigInt(after.category_id) }, select: { records_payment: true } })
        if (!category?.records_payment) throw new HttpError(400, 'This line recorded a payment, so its type can only change to another fee type')
      }
    }
    const replacementId = await replace(tx, organizationId, entry, after, userId, 'Corrected', { noFee: Boolean(changes.fee_amount) })
    // the payment the line recorded is corrected with it
    if (entry.payment_id !== null && (changes.amount || changes.entry_date || changes.project_id || changes.description)) await correctPaymentOfLine(tx, organizationId, entry.payment_id.toString(), after)
    await tx.books_corrections.create({
      data: { organization_id: BigInt(organizationId), original_entry_id: entry.id, replacement_entry_id: BigInt(replacementId), changes: changes as Prisma.InputJsonObject, created_by: BigInt(userId) },
    })
    return replacementId
  })
  return (await entriesRepository.selectEntry(organizationId, newId))!
}

export async function undoCorrection(organizationId: string, correctionId: string, userId: string) {
  const restoredId = await prisma.$transaction(async (tx) => {
    const correction = await tx.books_corrections.findFirst({ where: { id: BigInt(correctionId), organization_id: BigInt(organizationId) } })
    if (!correction) throw new HttpError(404, 'Correction not found')
    if (correction.undone_at !== null) throw new HttpError(400, 'This correction was already undone')
    const replacement = await loadForCorrection(tx, organizationId, correction.replacement_entry_id.toString())
    if (replacement.corrected_by) throw new HttpError(400, 'This line was corrected again since. Undo the later correction first')
    assertCorrectable(replacement)
    const original = await loadForCorrection(tx, organizationId, correction.original_entry_id.toString())
    const restored = await replace(tx, organizationId, { ...replacement, fee_percent: original.fee_percent }, valuesOf(original), userId, 'Correction undone', { keepRate: true })
    if (replacement.payment_id !== null) await correctPaymentOfLine(tx, organizationId, replacement.payment_id.toString(), valuesOf(original))
    await tx.books_corrections.update({ where: { id: correction.id }, data: { undone_at: new Date(), undone_by: BigInt(userId), restored_entry_id: BigInt(restored) } })
    return restored
  })
  return (await entriesRepository.selectEntry(organizationId, restoredId))!
}

// Every correction whose line (as first entered or as corrected) is dated in the range, newest first
export async function listCorrections(organizationId: string, range: { from: string | null; to: string | null }) {
  const dated: Prisma.books_entriesWhereInput = { entry_date: { ...(range.from ? { gte: dateInput(range.from) } : {}), ...(range.to ? { lte: dateInput(range.to) } : {}) } }
  const rows = await prisma.books_corrections.findMany({
    where: { organization_id: BigInt(organizationId), ...(range.from || range.to ? { OR: [{ original: dated }, { replacement: dated }] } : {}) },
    include: {
      original: { select: { entry_date: true, kind: true, amount: true, description: true } },
      replacement: { select: { entry_date: true, amount: true, description: true, reversed_at: true, corrected_by: { select: { id: true } } } },
    },
    orderBy: { id: 'desc' },
  })
  return rows.map((row) => ({
    id: row.id.toString(),
    kind: row.original.kind,
    original_entry_id: row.original_entry_id.toString(),
    replacement_entry_id: row.replacement_entry_id.toString(),
    before: { entry_date: dateOnly(row.original.entry_date), amount: moneyText(row.original.amount), description: row.original.description },
    after: { entry_date: dateOnly(row.replacement.entry_date), amount: moneyText(row.replacement.amount), description: row.replacement.description },
    changes: row.changes,
    corrected_at: row.created_at,
    undone: row.undone_at !== null,
    // Undo is offered while the corrected version is still the live one
    can_undo: row.undone_at === null && row.replacement.reversed_at === null && row.replacement.corrected_by === null,
  }))
}

// A mistake in a locked month. The locked line is never touched: a correction entry is posted in the open month,
// on the same accounts, for the difference (more: the same sides; less: the sides swapped), and it points back to
// the line it corrects.
export async function correctionEntry(organizationId: string, entryId: string, input: { entry_date: string; difference: number; description: string }, userId: string) {
  const id = await prisma.$transaction(async (tx) => {
    const original = await tx.books_entries.findFirst({ where: { organization_id: BigInt(organizationId), id: BigInt(entryId) }, include: { lines: { orderBy: { id: 'asc' } } } })
    if (!original) throw new HttpError(404, 'Entry not found')
    if (original.reversal_of_id !== null || original.reversed_at !== null) throw new HttpError(400, 'This line is reversed, so there is nothing to correct')
    if (!(await isDateLocked(tx, organizationId, dateOnly(original.entry_date)))) throw new HttpError(400, 'This line is in the open period: correct or reverse the line itself')
    const difference = roundCents(input.difference)
    const ratio = Math.abs(difference) / Number(original.amount)
    if (!(Number(original.amount) > 0)) throw new HttpError(400, 'This line has no amount to correct')
    const more = difference > 0
    const lines = original.lines.map((line) => {
      const debit = roundCents(Number(line.debit) * ratio)
      const credit = roundCents(Number(line.credit) * ratio)
      return { account_id: line.account_id.toString(), ...(more ? { debit, credit } : { debit: credit, credit: debit }), project_id: line.project_id?.toString() ?? null }
    })
    const idText = (value: bigint | null) => (value === null ? null : value.toString())
    return postEntry(
      tx,
      organizationId,
      {
        entry_date: input.entry_date,
        kind: 'correction',
        amount: Math.abs(difference),
        description: input.description,
        category_id: idText(original.category_id),
        project_id: idText(original.project_id),
        client_id: idText(original.client_id),
        supplier_id: idText(original.supplier_id),
        employee_id: idText(original.employee_id),
        counterparty_name: original.counterparty_name,
        partner_id: idText(original.partner_id),
        corrects_entry_id: original.id.toString(),
        created_by: userId,
      },
      lines.filter((line) => (line.debit ?? 0) > 0 || (line.credit ?? 0) > 0)
    )
  })
  return loadEntry(organizationId, id)
}
