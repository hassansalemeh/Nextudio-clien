import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { cents, dateInput, dateOnly, type Db, LIVE_ENTRY, moneyText } from './books.shared'
import type { Mapping, ParsedLine } from './statements.parse'

export async function selectStatements(organizationId: string, accountId: string | null) {
  const org = BigInt(organizationId)
  const rows = await prisma.books_statements.findMany({
    where: { organization_id: org, ...(accountId ? { account_id: BigInt(accountId) } : {}) },
    include: { account: { select: { code: true, name: true } } },
    orderBy: [{ period_from: 'desc' }, { id: 'desc' }],
  })
  const counts = await prisma.books_statement_lines.groupBy({
    by: ['statement_id', 'status'],
    where: { organization_id: org, statement_id: { in: rows.map((row) => row.id) } },
    _count: { _all: true },
  })
  return rows.map((row) => {
    const mine = counts.filter((c) => c.statement_id === row.id)
    const of = (status: string) => mine.find((c) => c.status === status)?._count._all ?? 0
    return {
      id: row.id.toString(),
      account_id: row.account_id.toString(),
      account_code: row.account.code,
      account_name: row.account.name,
      file_name: row.file_name,
      period_from: dateOnly(row.period_from),
      period_to: dateOnly(row.period_to),
      uploaded_at: row.uploaded_at,
      lines: mine.reduce((sum, c) => sum + c._count._all, 0),
      matched: of('matched') + of('added'),
      unmatched: of('unmatched'),
      ignored: of('ignored'),
    }
  })
}

export async function selectStatementRow(organizationId: string, id: string, db: Db = prisma) {
  return db.books_statements.findFirst({
    where: { organization_id: BigInt(organizationId), id: BigInt(id) },
    include: { account: { select: { code: true, name: true, kind: true } } },
  })
}

export async function selectStatementLines(organizationId: string, statementId: string, db: Db = prisma) {
  const rows = await db.books_statement_lines.findMany({
    where: { organization_id: BigInt(organizationId), statement_id: BigInt(statementId) },
    include: { matched_line: { select: { entry: { select: { id: true, entry_date: true, description: true, kind: true } } } } },
    orderBy: { position: 'asc' },
  })
  return rows.map((row) => ({
    id: row.id.toString(),
    position: row.position,
    line_date: dateOnly(row.line_date),
    amount: moneyText(row.amount),
    description: row.description,
    status: row.status,
    matched_line_id: row.matched_line_id === null ? null : row.matched_line_id.toString(),
    entry: row.matched_line
      ? { id: row.matched_line.entry.id.toString(), entry_date: dateOnly(row.matched_line.entry.entry_date), description: row.matched_line.entry.description, kind: row.matched_line.entry.kind }
      : null,
  }))
}

export async function selectStatementLine(tx: Db, organizationId: string, statementId: string, lineId: string) {
  return tx.books_statement_lines.findFirst({ where: { organization_id: BigInt(organizationId), statement_id: BigInt(statementId), id: BigInt(lineId) } })
}

// Lines in the books on one money account that still count (not reversed, not a reversal) and that no statement
// line is matched to yet, between two dates. The amount is signed the way a statement shows it: money in positive.
export async function selectFreeBookLines(db: Db, organizationId: string, accountId: string | bigint, from: string, to: string) {
  const rows = await db.books_entry_lines.findMany({
    where: {
      organization_id: BigInt(organizationId),
      account_id: BigInt(accountId),
      statement_lines: { none: {} },
      entry: { ...LIVE_ENTRY, entry_date: { gte: dateInput(from), lte: dateInput(to) } },
    },
    include: { entry: { select: { id: true, entry_date: true, description: true, kind: true } } },
    orderBy: [{ entry: { entry_date: 'asc' } }, { id: 'asc' }],
  })
  return rows.map((row) => ({
    id: row.id.toString(),
    entry_id: row.entry.id.toString(),
    date: dateOnly(row.entry.entry_date),
    cents: cents(row.debit) - cents(row.credit),
    description: row.entry.description,
    kind: row.entry.kind,
  }))
}

export async function selectBookLine(tx: Db, organizationId: string, lineId: string) {
  return tx.books_entry_lines.findFirst({
    where: { organization_id: BigInt(organizationId), id: BigInt(lineId) },
    include: { entry: { select: { entry_date: true, reversal_of_id: true, reversed_at: true } }, statement_lines: { select: { id: true } } },
  })
}

export async function selectEntryLineOnAccount(tx: Prisma.TransactionClient, entryId: string, accountId: bigint) {
  return tx.books_entry_lines.findFirstOrThrow({ where: { entry_id: BigInt(entryId), account_id: accountId }, select: { id: true } })
}

export async function selectOverlappingStatement(db: Db, organizationId: string, accountId: string, from: string, to: string) {
  return db.books_statements.findFirst({
    where: { organization_id: BigInt(organizationId), account_id: BigInt(accountId), period_from: { lte: dateInput(to) }, period_to: { gte: dateInput(from) } },
    select: { id: true, file_name: true, period_from: true, period_to: true },
  })
}

export async function insertStatement(tx: Prisma.TransactionClient, organizationId: string, accountId: string, fileName: string, lines: ParsedLine[], userId: string) {
  const org = BigInt(organizationId)
  const dates = lines.map((line) => line.line_date).sort()
  const statement = await tx.books_statements.create({
    data: { organization_id: org, account_id: BigInt(accountId), file_name: fileName, period_from: dateInput(dates[0]), period_to: dateInput(dates[dates.length - 1]), uploaded_by: BigInt(userId) },
    select: { id: true },
  })
  await tx.books_statement_lines.createMany({
    data: lines.map((line) => ({ organization_id: org, statement_id: statement.id, position: line.position, line_date: dateInput(line.line_date), amount: line.amount, description: line.description })),
  })
  return statement.id.toString()
}

export async function updateLineStatus(tx: Db, lineId: bigint | string, status: string, matchedLineId: string | bigint | null) {
  await tx.books_statement_lines.update({ where: { id: BigInt(lineId) }, data: { status, matched_line_id: matchedLineId === null ? null : BigInt(matchedLineId) } })
}

export async function deleteStatement(tx: Db, organizationId: string, id: string) {
  await tx.books_statements.deleteMany({ where: { organization_id: BigInt(organizationId), id: BigInt(id) } })
}

export async function selectMapping(organizationId: string, accountId: string) {
  const row = await prisma.books_statement_mappings.findUnique({ where: { organization_id_account_id: { organization_id: BigInt(organizationId), account_id: BigInt(accountId) } } })
  return (row?.mapping ?? null) as { mapping: Mapping; titles: string[] } | null
}

export async function upsertMapping(tx: Db, organizationId: string, accountId: string, value: { mapping: Mapping; titles: string[] }) {
  const key = { organization_id: BigInt(organizationId), account_id: BigInt(accountId) }
  await tx.books_statement_mappings.upsert({
    where: { organization_id_account_id: key },
    create: { ...key, mapping: value },
    update: { mapping: value, updated_at: new Date() },
  })
}
