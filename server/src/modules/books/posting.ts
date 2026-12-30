import type { Prisma } from '../../generated/prisma/client'
import { HttpError } from '../../shared'
import { bigIdOrNull, cents, dateInput, dateOnly, fromCents } from './books.shared'

// The only place Books entries and their lines are written. Whatever kind of money event it is (money in, money
// out, a transfer, a fee taken from site money, an imported line), it arrives here as one header plus its lines,
// and is refused unless the lines balance, every account is this company's and switched on, and the date is open.
// The database checks the same things again by itself (see the books migration).

export type EntryKind = 'money_in' | 'money_out' | 'transfer' | 'fee_from_site' | 'fee_adjust' | 'fee_move' | 'correction' | 'opening'

export type PostingLine = { account_id: string; debit?: number; credit?: number; project_id?: string | null }

export type EntryHeader = {
  entry_date: string
  kind: EntryKind
  amount: number
  description: string
  category_id?: string | null
  project_id?: string | null
  client_id?: string | null
  supplier_id?: string | null
  employee_id?: string | null
  counterparty_name?: string | null
  invoice_id?: string | null
  open_item_id?: string | null
  payment_id?: string | null
  parent_entry_id?: string | null
  corrects_entry_id?: string | null
  partner_id?: string | null
  // counts on the partners' statements although no line is on a partners account (an imported line)
  for_partners?: boolean
  // an imported line the source showed on two accounts: left out of the money lists and of people's statements
  is_mirror?: boolean
  fee_percent?: number | null
  fee_amount?: number | null
  external_ref?: string | null
  import_batch_id?: string | null
  import_source?: string | null
  // the type the imported books gave the line, kept on its corrected version (see sourceTypeOf)
  source_type?: string | null
  // how the imported books themselves read the line (see the migration): set by the import only
  source_label?: string | null
  source_counted?: string | null
  source_part?: string | null
  source_line?: string | null
  // the construction division chosen for a payment (see divisions.ts): null when none was chosen
  division?: string | null
  created_by: string | null
}

export async function isDateLocked(tx: Prisma.TransactionClient, organizationId: string, date: string) {
  const rows = await tx.$queryRaw<{ locked: boolean }[]>`SELECT books_date_is_locked(${BigInt(organizationId)}, ${date}::date) AS locked`
  return rows[0].locked
}

export async function assertDateOpen(tx: Prisma.TransactionClient, organizationId: string, date: string) {
  if (await isDateLocked(tx, organizationId, date)) {
    throw new HttpError(409, `${date} is in a locked period, so nothing dated then can change`)
  }
}

// current_date is the database server's clock (a day of tolerance for time zones), as for payments
export async function assertDateNotInFuture(tx: Prisma.TransactionClient, date: string) {
  const rows = await tx.$queryRaw<{ ok: boolean }[]>`SELECT ${date}::date <= current_date + 1 AS ok`
  if (!rows[0].ok) throw new HttpError(400, 'The date cannot be in the future')
}

export async function postEntry(
  tx: Prisma.TransactionClient,
  organizationId: string,
  header: EntryHeader,
  lines: PostingLine[],
  { loadingLockedHistory = false }: { loadingLockedHistory?: boolean } = {}
): Promise<string> {
  if (lines.length < 2) throw new HttpError(400, 'An entry needs at least two lines')
  const prepared = lines.map((line) => {
    const debit = cents(line.debit ?? 0)
    const credit = cents(line.credit ?? 0)
    if (debit < 0 || credit < 0 || (debit > 0) === (credit > 0)) throw new HttpError(400, 'Every line needs either a debit or a credit')
    return { account_id: line.account_id, debit, credit, project_id: line.project_id ?? null }
  })
  const totalDebit = prepared.reduce((sum, line) => sum + line.debit, 0)
  const totalCredit = prepared.reduce((sum, line) => sum + line.credit, 0)
  if (totalDebit !== totalCredit) throw new HttpError(400, `The entry does not balance (debits ${fromCents(totalDebit)}, credits ${fromCents(totalCredit)})`)
  if (cents(header.amount) <= 0) throw new HttpError(400, 'The amount must be greater than 0')

  const accountIds = [...new Set(prepared.map((line) => line.account_id))]
  const accounts = await tx.books_accounts.findMany({
    where: { organization_id: BigInt(organizationId), id: { in: accountIds.map((id) => BigInt(id)) } },
    select: { id: true, code: true, is_active: true },
  })
  if (accounts.length !== accountIds.length) throw new HttpError(400, 'One of the accounts does not exist')
  const inactive = accounts.find((account) => !account.is_active)
  if (inactive) throw new HttpError(400, `Account ${inactive.code} is switched off`)

  if (!loadingLockedHistory) await assertDateOpen(tx, organizationId, header.entry_date)

  const org = BigInt(organizationId)
  const entry = await tx.books_entries.create({
    data: {
      organization_id: org,
      entry_date: dateInput(header.entry_date),
      kind: header.kind,
      amount: fromCents(cents(header.amount)),
      description: header.description,
      category_id: bigIdOrNull(header.category_id),
      project_id: bigIdOrNull(header.project_id),
      client_id: bigIdOrNull(header.client_id),
      supplier_id: bigIdOrNull(header.supplier_id),
      employee_id: bigIdOrNull(header.employee_id),
      counterparty_name: header.counterparty_name ?? null,
      invoice_id: bigIdOrNull(header.invoice_id),
      open_item_id: bigIdOrNull(header.open_item_id),
      payment_id: bigIdOrNull(header.payment_id),
      parent_entry_id: bigIdOrNull(header.parent_entry_id),
      corrects_entry_id: bigIdOrNull(header.corrects_entry_id),
      partner_id: bigIdOrNull(header.partner_id),
      for_partners: header.for_partners ?? false,
      is_mirror: header.is_mirror ?? false,
      fee_percent: header.fee_percent ?? null,
      fee_amount: header.fee_amount === null || header.fee_amount === undefined ? null : fromCents(cents(header.fee_amount)),
      external_ref: header.external_ref ?? null,
      import_batch_id: bigIdOrNull(header.import_batch_id),
      import_source: header.import_source ?? null,
      source_type: header.source_type ?? null,
      source_label: header.source_label ?? null,
      source_counted: header.source_counted ?? null,
      source_part: header.source_part ?? null,
      source_line: header.source_line ?? null,
      division: header.division ?? null,
      created_by: bigIdOrNull(header.created_by),
      lines: {
        create: prepared.map((line) => ({
          organization_id: org,
          account_id: BigInt(line.account_id),
          debit: fromCents(line.debit),
          credit: fromCents(line.credit),
          project_id: bigIdOrNull(line.project_id),
        })),
      },
    },
    select: { id: true },
  })
  return entry.id.toString()
}

// A mistake is never edited away: a reversing entry with every line swapped cancels it, on the same date (so that
// period's reports are right again), and the original is marked reversed. Its voucher, if any, is cancelled with it.
// keepVouchers: the line is being replaced by its corrected version, so its signed papers are not cancelled (the
// caller moves them to the new line in the same transaction; a paper never stays on a reversed line).
export async function reverseEntry(tx: Prisma.TransactionClient, organizationId: string, entryId: string, userId: string, reason: string, { keepVouchers = false }: { keepVouchers?: boolean } = {}): Promise<string> {
  const org = BigInt(organizationId)
  const locked = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM books_entries WHERE id = ${BigInt(entryId)} AND organization_id = ${org} FOR UPDATE`
  if (locked.length === 0) throw new HttpError(404, 'Entry not found')
  const original = await tx.books_entries.findUniqueOrThrow({
    where: { id: BigInt(entryId) },
    include: { lines: true, voucher: { select: { id: true, cancelled_at: true } } },
  })
  if (original.reversal_of_id !== null) throw new HttpError(400, 'This entry is itself a reversal and cannot be reversed')
  if (original.reversed_at !== null) throw new HttpError(400, 'This entry is already reversed')
  const onFeeInvoice = await tx.books_fee_invoice_entries.findUnique({ where: { entry_id: original.id }, select: { fee_invoice: { select: { invoice_number: true } } } })
  if (onFeeInvoice) throw new HttpError(400, `This site cost is on fee invoice ${onFeeInvoice.fee_invoice.invoice_number}. Cancel that fee invoice first`)
  await assertDateOpen(tx, organizationId, dateOnly(original.entry_date))
  // a move between accounts that came with the imported closed books is part of them: it is never undone here
  if (original.source_part === 'history' && ['transfer', 'fee_move', 'fee_from_site'].includes(original.kind)) {
    throw new HttpError(409, 'This transfer comes from the locked books, so it cannot be changed or reversed')
  }

  await tx.$executeRaw`UPDATE books_entries SET reversed_at = now(), reversed_by = ${BigInt(userId)}, reverse_reason = ${reason} WHERE id = ${original.id}`
  const reversal = await tx.books_entries.create({
    data: {
      organization_id: org,
      entry_date: original.entry_date,
      kind: original.kind,
      amount: original.amount,
      description: `Reversal: ${original.description}`.slice(0, 500),
      category_id: original.category_id,
      project_id: original.project_id,
      client_id: original.client_id,
      supplier_id: original.supplier_id,
      employee_id: original.employee_id,
      counterparty_name: original.counterparty_name,
      invoice_id: original.invoice_id,
      open_item_id: original.open_item_id,
      payment_id: original.payment_id,
      partner_id: original.partner_id,
      for_partners: original.for_partners,
      is_mirror: original.is_mirror,
      corrects_entry_id: original.corrects_entry_id,
      fee_percent: original.fee_percent,
      fee_amount: original.fee_amount,
      external_ref: original.external_ref,
      reversal_of_id: original.id,
      created_by: BigInt(userId),
      lines: {
        create: original.lines.map((line) => ({
          organization_id: org,
          account_id: line.account_id,
          debit: line.credit,
          credit: line.debit,
          project_id: line.project_id,
        })),
      },
    },
    select: { id: true },
  })
  // a statement line matched to the reversed entry is back to "not in the books"
  await tx.books_statement_lines.updateMany({
    where: { organization_id: org, matched_line_id: { in: original.lines.map((line) => line.id) } },
    data: { status: 'unmatched', matched_line_id: null },
  })
  // the fee charged on a site cost as an entry of its own (the lines an import brought in) goes with its site cost
  if (original.kind === 'money_out') {
    const fees = await tx.books_entries.findMany({ where: { organization_id: org, parent_entry_id: original.id, kind: 'fee_adjust', reversal_of_id: null, reversed_at: null }, select: { id: true } })
    for (const fee of fees) await reverseEntry(tx, organizationId, fee.id.toString(), userId, reason)
  }
  if (keepVouchers) return reversal.id.toString()
  if (original.voucher && original.voucher.cancelled_at === null) {
    await tx.$executeRaw`UPDATE books_vouchers SET cancelled_at = now(), cancelled_by = ${BigInt(userId)}, cancel_reason = ${reason} WHERE id = ${original.voucher.id}`
  }
  // a receipt made for this line afterwards is void with it
  await tx.$executeRaw`UPDATE books_vouchers SET cancelled_at = now(), cancelled_by = ${BigInt(userId)}, cancel_reason = ${reason}
    WHERE cancelled_at IS NULL AND id IN (SELECT voucher_id FROM books_voucher_entries WHERE entry_id = ${original.id})`
  return reversal.id.toString()
}
