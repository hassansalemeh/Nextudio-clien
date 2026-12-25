import type { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import * as accountsRepository from './accounts.repository'
import { cents, dateOnly, fromCents } from './books.shared'
import type { statementAddBody, statementFileBody, statementUploadBody } from './books.schemas'
import { createMoneyInWithinTransaction, createMoneyOutWithinTransaction, createTransferWithinTransaction } from './entries.service'
import { assertDateOpen } from './posting'
import { gridPreview, guessMapping, mappingTitles, matchLines, MATCH_DAYS, parseLines, readGrid } from './statements.parse'
import type { Grid, Mapping } from './statements.parse'
import * as statementsRepository from './statements.repository'

// Bank and Whish statements: upload the file, say which column is which, and the lines are matched against the
// books. What is left over is either on the statement but not in the books (add it in one click, or set it
// aside) or in the books but not on the statement.

const MAX_FILE_BYTES = 3 * 1024 * 1024

function fileFrom(base64: string): Buffer {
  const file = Buffer.from(base64, 'base64')
  if (file.length === 0) throw new HttpError(400, 'The file is empty')
  if (file.length > MAX_FILE_BYTES) throw new HttpError(400, 'The largest a statement file can be is 3 MB')
  return file
}

async function statementAccount(organizationId: string, accountId: string) {
  const account = await accountsRepository.selectAccountRow(organizationId, accountId)
  if (!account) throw new HttpError(400, 'Account does not exist')
  if (account.kind !== 'money') throw new HttpError(400, 'A statement belongs to a money account (a bank, Whish, a card)')
  return account
}

const shiftDay = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)

// The columns used last time for this account, if this file has the same titles in the same places
async function rememberedMapping(organizationId: string, accountId: string, grid: Grid): Promise<Mapping | null> {
  const saved = await statementsRepository.selectMapping(organizationId, accountId)
  if (!saved || saved.mapping.header_row > grid.length) return null
  if (JSON.stringify(mappingTitles(grid, saved.mapping)) !== JSON.stringify(saved.titles)) return null
  const m = saved.mapping
  // the same shape the guess has (the database hands a stored mapping back with its keys in its own order)
  return { header_row: m.header_row, date: m.date, description: m.description, amount_mode: m.amount_mode, amount: m.amount, money_in: m.money_in, money_out: m.money_out, flip_sign: m.flip_sign, date_format: m.date_format }
}

// Shows the top of the file and a suggested column mapping. Saves nothing.
export async function previewStatement(organizationId: string, input: z.infer<typeof statementFileBody>) {
  await statementAccount(organizationId, input.account_id)
  const grid = await readGrid(fileFrom(input.file_base64))
  const remembered = await rememberedMapping(organizationId, input.account_id, grid)
  const mapping = remembered ?? guessMapping(grid)
  let found: { lines: number; skipped: number; first: unknown[] } | null = null
  if (mapping) {
    try {
      const parsed = parseLines(grid, mapping)
      found = { lines: parsed.lines.length, skipped: parsed.skipped, first: parsed.lines.slice(0, 5).map((line) => ({ ...line, amount: line.amount.toFixed(2) })) }
    } catch {
      found = null
    }
  }
  return { rows: gridPreview(grid), total_rows: grid.length, mapping, remembered: remembered !== null, found }
}

// Matches every unmatched line of one statement against the free lines of its account. Returns how many matched.
async function autoMatch(tx: Prisma.TransactionClient, organizationId: string, statementId: string): Promise<number> {
  const statement = await statementsRepository.selectStatementRow(organizationId, statementId, tx)
  if (!statement) throw new HttpError(404, 'Statement not found')
  const lines = (await statementsRepository.selectStatementLines(organizationId, statementId, tx)).filter((line) => line.status === 'unmatched')
  if (lines.length === 0) return 0
  const bookLines = await statementsRepository.selectFreeBookLines(
    tx,
    organizationId,
    statement.account_id,
    shiftDay(dateOnly(statement.period_from), -MATCH_DAYS),
    shiftDay(dateOnly(statement.period_to), MATCH_DAYS)
  )
  const matches = matchLines(
    lines.map((line) => ({ id: line.id, position: line.position, date: line.line_date, cents: cents(line.amount) })),
    bookLines
  )
  for (const [lineId, bookLineId] of matches) await statementsRepository.updateLineStatus(tx, lineId, 'matched', bookLineId)
  return matches.size
}

export async function uploadStatement(organizationId: string, input: z.infer<typeof statementUploadBody>, userId: string) {
  await statementAccount(organizationId, input.account_id)
  const grid = await readGrid(fileFrom(input.file_base64))
  const { lines } = parseLines(grid, input.mapping)
  const dates = lines.map((line) => line.line_date).sort()
  const id = await prisma.$transaction(async (tx) => {
    let overlap = await statementsRepository.selectOverlappingStatement(tx, organizationId, input.account_id, dates[0], dates[dates.length - 1])
    // uploading the statement again replaces the one saved for the same days (never one with a line in a locked period)
    while (overlap && input.replace) {
      const old = await statementsRepository.selectStatementLines(organizationId, overlap.id.toString(), tx)
      for (const date of new Set(old.map((line) => line.line_date))) await assertDateOpen(tx, organizationId, date)
      await statementsRepository.deleteStatement(tx, organizationId, overlap.id.toString())
      overlap = await statementsRepository.selectOverlappingStatement(tx, organizationId, input.account_id, dates[0], dates[dates.length - 1])
    }
    if (overlap) {
      throw new HttpError(400, `"${overlap.file_name}" already covers ${dateOnly(overlap.period_from)} to ${dateOnly(overlap.period_to)} for this account. Delete it first to upload these dates again`)
    }
    const statementId = await statementsRepository.insertStatement(tx, organizationId, input.account_id, input.file_name, lines, userId)
    await statementsRepository.upsertMapping(tx, organizationId, input.account_id, { mapping: input.mapping, titles: mappingTitles(grid, input.mapping) })
    await autoMatch(tx, organizationId, statementId)
    return statementId
  })
  return loadStatement(organizationId, id)
}

export async function listStatements(organizationId: string, accountId: string | null) {
  return statementsRepository.selectStatements(organizationId, accountId)
}

export async function loadStatement(organizationId: string, id: string) {
  const statement = await statementsRepository.selectStatementRow(organizationId, id)
  if (!statement) throw new HttpError(404, 'Statement not found')
  const lines = await statementsRepository.selectStatementLines(organizationId, id)
  const free = await statementsRepository.selectFreeBookLines(prisma, organizationId, statement.account_id, dateOnly(statement.period_from), dateOnly(statement.period_to))
  const sum = (status: string[]) => fromCents(lines.filter((line) => status.includes(line.status)).reduce((total, line) => total + cents(line.amount), 0))
  return {
    id: statement.id.toString(),
    account_id: statement.account_id.toString(),
    account_code: statement.account.code,
    account_name: statement.account.name,
    file_name: statement.file_name,
    period_from: dateOnly(statement.period_from),
    period_to: dateOnly(statement.period_to),
    uploaded_at: statement.uploaded_at,
    lines,
    // on the statement, not in the books
    not_in_books: lines.filter((line) => line.status === 'unmatched'),
    // in the books (this account, these dates), not on the statement
    not_on_statement: free.map((line) => ({ entry_line_id: line.id, entry_id: line.entry_id, entry_date: line.date, amount: fromCents(line.cents), description: line.description, kind: line.kind })),
    totals: { statement: sum(['unmatched', 'matched', 'added', 'ignored']), matched: sum(['matched', 'added']), not_in_books: sum(['unmatched']), ignored: sum(['ignored']) },
  }
}

export async function rematchStatement(organizationId: string, id: string) {
  await prisma.$transaction((tx) => autoMatch(tx, organizationId, id))
  return loadStatement(organizationId, id)
}

// One statement line, held for the length of the transaction, whose date must still be open
async function openLine(tx: Prisma.TransactionClient, organizationId: string, statementId: string, lineId: string) {
  const statement = await statementsRepository.selectStatementRow(organizationId, statementId, tx)
  if (!statement) throw new HttpError(404, 'Statement not found')
  await tx.$queryRaw`SELECT id FROM books_statement_lines WHERE id = ${BigInt(lineId)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  const line = await statementsRepository.selectStatementLine(tx, organizationId, statementId, lineId)
  if (!line) throw new HttpError(404, 'Statement line not found')
  await assertDateOpen(tx, organizationId, dateOnly(line.line_date))
  return { statement, line }
}

// Matching by hand: the same account and the same amount are still required; only the 3-day rule is waived
export async function matchLine(organizationId: string, statementId: string, lineId: string, entryLineId: string) {
  await prisma.$transaction(async (tx) => {
    const { statement, line } = await openLine(tx, organizationId, statementId, lineId)
    if (line.status !== 'unmatched') throw new HttpError(400, 'This statement line is already dealt with')
    const bookLine = await statementsRepository.selectBookLine(tx, organizationId, entryLineId)
    if (!bookLine || bookLine.account_id !== statement.account_id) throw new HttpError(400, "That line is not on this statement's account")
    if (bookLine.entry.reversal_of_id !== null || bookLine.entry.reversed_at !== null) throw new HttpError(400, 'That entry was reversed')
    if (bookLine.statement_lines.length > 0) throw new HttpError(400, 'That line is already matched to a statement line')
    if (cents(bookLine.debit) - cents(bookLine.credit) !== cents(line.amount)) throw new HttpError(400, 'The amounts are not the same')
    await statementsRepository.updateLineStatus(tx, line.id, 'matched', bookLine.id)
  })
  return loadStatement(organizationId, statementId)
}

export async function setLineStatus(organizationId: string, statementId: string, lineId: string, action: 'unmatch' | 'ignore' | 'unignore') {
  await prisma.$transaction(async (tx) => {
    const { line } = await openLine(tx, organizationId, statementId, lineId)
    if (action === 'unmatch' && line.status !== 'matched' && line.status !== 'added') throw new HttpError(400, 'This statement line is not matched')
    if (action === 'ignore' && line.status !== 'unmatched') throw new HttpError(400, 'Only a line that is not in the books can be set aside')
    if (action === 'unignore' && line.status !== 'ignored') throw new HttpError(400, 'This statement line is not set aside')
    await statementsRepository.updateLineStatus(tx, line.id, action === 'ignore' ? 'ignored' : 'unmatched', null)
  })
  return loadStatement(organizationId, statementId)
}

// "On the statement but not in the books": puts it in the books with the statement's own date and amount, as money
// in or out by category, or as a transfer to or from another of the company's money accounts.
export async function addLine(organizationId: string, statementId: string, lineId: string, input: z.infer<typeof statementAddBody>, userId: string) {
  if (!input.category_id === !input.transfer_account_id) throw new HttpError(400, 'Choose a category, or the other account of a transfer')
  await prisma.$transaction(async (tx) => {
    const { statement, line } = await openLine(tx, organizationId, statementId, lineId)
    if (line.status !== 'unmatched') throw new HttpError(400, 'This statement line is already dealt with')
    const amountCents = cents(line.amount)
    const date = dateOnly(line.line_date)
    const account = statement.account_id.toString()
    const description = (input.description ?? line.description) || 'From the statement'
    let entryId: string
    if (input.transfer_account_id) {
      entryId = await createTransferWithinTransaction(
        tx,
        organizationId,
        {
          entry_date: date,
          from_account_id: amountCents > 0 ? input.transfer_account_id : account,
          to_account_id: amountCents > 0 ? account : input.transfer_account_id,
          amount: Math.abs(amountCents) / 100,
          description,
          external_ref: null,
        },
        userId
      )
    } else {
      const common = {
        entry_date: date,
        money_account_id: account,
        category_id: input.category_id!,
        amount: Math.abs(amountCents) / 100,
        project_id: input.project_id,
        description,
        external_ref: null,
        client_id: input.client_id,
        supplier_id: input.supplier_id,
        employee_id: input.employee_id,
        counterparty_name: input.counterparty_name,
      }
      entryId =
        amountCents > 0
          ? await createMoneyInWithinTransaction(tx, organizationId, { ...common, invoice_id: input.invoice_id, open_item_id: input.open_item_id }, userId)
          : await createMoneyOutWithinTransaction(tx, organizationId, common, userId)
    }
    const bookLine = await statementsRepository.selectEntryLineOnAccount(tx, entryId, statement.account_id)
    await statementsRepository.updateLineStatus(tx, line.id, 'added', bookLine.id)
  })
  return loadStatement(organizationId, statementId)
}

// Deleting a statement takes away the file's lines and their matches, never anything in the books (entries added
// from it stay). Refused once any of its dates is locked: the statement is what the month was closed against.
export async function deleteStatement(organizationId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    const statement = await statementsRepository.selectStatementRow(organizationId, id, tx)
    if (!statement) throw new HttpError(404, 'Statement not found')
    const lines = await statementsRepository.selectStatementLines(organizationId, id, tx)
    for (const date of new Set(lines.map((line) => line.line_date))) await assertDateOpen(tx, organizationId, date)
    await statementsRepository.deleteStatement(tx, organizationId, id)
  })
}
