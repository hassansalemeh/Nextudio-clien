import type { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import { cents, dateInput, dateOnly, moneyText, roundCents } from './books.shared'
import type { correctionBody } from './books.schemas'
import { createMoneyInWithinTransaction, createMoneyOutWithinTransaction, loadEntry } from './entries.service'
import * as entriesRepository from './entries.repository'
import { isDateLocked, postEntry, reverseEntry } from './posting'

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
}

const CORRECTABLE = ['entry_date', 'category_id', 'amount', 'project_id', 'description', 'client_id', 'supplier_id', 'employee_id', 'counterparty_name'] as const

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
  }
}

// Reverses `entry` and posts `values` in its place. Statement lines matched to the old line follow to the new one
// when the amount is the same; otherwise they go back to "not in the books".
async function replace(tx: Prisma.TransactionClient, organizationId: string, entry: Loaded, values: Values, userId: string, reason: string) {
  const org = BigInt(organizationId)
  const matched = await tx.books_statement_lines.findMany({ where: { organization_id: org, matched_line_id: { in: entry.lines.map((line) => line.id) } }, select: { id: true } })
  await reverseEntry(tx, organizationId, entry.id.toString(), userId, reason)
  const sameProject = values.project_id === (entry.project_id?.toString() ?? null)
  const newId =
    entry.kind === 'money_in'
      ? await createMoneyInWithinTransaction(tx, organizationId, values, userId, { reusePaymentId: entry.payment_id?.toString() ?? null })
      : await createMoneyOutWithinTransaction(tx, organizationId, values, userId, sameProject && entry.category?.to_project_account ? { feePercent: Number(entry.fee_percent ?? 0) } : {})
  if (matched.length > 0 && cents(values.amount) === cents(entry.amount)) {
    const moneyLine = await tx.books_entry_lines.findFirst({ where: { entry_id: BigInt(newId), account_id: BigInt(values.money_account_id) }, select: { id: true } })
    if (moneyLine) await tx.books_statement_lines.updateMany({ where: { id: { in: matched.map((line) => line.id) } }, data: { status: 'matched', matched_line_id: moneyLine.id } })
  }
  return newId
}

function assertCorrectable(entry: Loaded) {
  if (entry.kind !== 'money_in' && entry.kind !== 'money_out') throw new HttpError(400, 'Only money in and money out lines can be corrected. Reverse a transfer and enter it again')
  if (entry.reversal_of_id !== null || entry.reversed_at !== null) throw new HttpError(400, 'This line is reversed and cannot be corrected')
  if (entry.voucher && entry.voucher.cancelled_at === null) throw new HttpError(400, `This line has the signed voucher ${entry.voucher.voucher_number}. Cancel the voucher and enter it again`)
  if (entry.voucher_links[0]) throw new HttpError(400, `Receipt ${entry.voucher_links[0].voucher.voucher_number} was made for this line. Cancel the receipt first, then correct the line`)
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
    if (Object.keys(changes).length === 0) throw new HttpError(400, 'Nothing was changed')
    if (entry.payment_id !== null) {
      // the payment saved on the Payments page keeps its own amount, date and project
      if (changes.amount || changes.entry_date || changes.project_id) {
        throw new HttpError(400, 'This line recorded a payment: its amount, date and project cannot be corrected here. Cancel the payment on the Payments page and enter it again')
      }
      if (changes.category_id) {
        const category = await tx.books_categories.findFirst({ where: { organization_id: BigInt(organizationId), id: BigInt(after.category_id) }, select: { records_payment: true } })
        if (!category?.records_payment) throw new HttpError(400, 'This line recorded a payment, so its type can only change to another fee type')
      }
    }
    const replacementId = await replace(tx, organizationId, entry, after, userId, 'Corrected')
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
    const restored = await replace(tx, organizationId, { ...replacement, fee_percent: original.fee_percent }, valuesOf(original), userId, 'Correction undone')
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
