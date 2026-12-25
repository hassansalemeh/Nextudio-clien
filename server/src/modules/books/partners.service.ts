import type { z } from 'zod'
import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import { cents, dateInput, dateOnly, fromCents } from './books.shared'
import type { partnerBody } from './books.schemas'
import { selectScreenNote } from './reports.repository'

// Partners. Their lines post to the partners accounts of the chart (money from partners, salaries, commissions,
// drawings...). There is no joint account: a statement per partner is worked out from those lines, plus any other
// money line that names one partner (a cost of another category paid to a partner).
//   - a line marked with one partner is fully that partner's;
//   - a line with no partner is for all of them, split equally: every partner but the last gets the amount divided
//     by the number of partners, cut to whole cents, and the last one gets the rest (for two partners: half each,
//     the odd cent to the second).

type Range = { from: string | null; to: string | null }
type Db = Prisma.TransactionClient

export async function selectPartners(organizationId: string, db: Db = prisma) {
  const rows = await db.books_partners.findMany({ where: { organization_id: BigInt(organizationId) }, orderBy: [{ position: 'asc' }, { id: 'asc' }] })
  return rows.map((row) => ({ id: row.id.toString(), name: row.name, code: row.code, position: row.position, is_active: row.is_active }))
}

// One amount (whole cents, signed) shared out between `count` partners
export function splitCents(amountCents: number, count: number): number[] {
  if (count <= 0) return []
  const sign = Math.sign(amountCents)
  const each = Math.floor(Math.abs(amountCents) / count)
  const shares = Array.from({ length: count }, () => sign * each)
  shares[count - 1] = amountCents - sign * each * (count - 1)
  return shares
}

type Line = { entry_id: string; date: string; description: string; type: string; project_id: string | null; partner_id: string | null; net: number }

// Every live line on a partners account: positive = money the partners put in, negative = money paid to them
async function selectPartnerLines(organizationId: string, to: string | null, db: Db): Promise<Line[]> {
  const rows = await db.$queryRaw<{ entry_date: Date; entry_id: bigint; description: string; category: string | null; account: string; project_id: bigint | null; partner_id: bigint | null; net: Prisma.Decimal }[]>`
    SELECT e.entry_date, e.id AS entry_id, e.description, c.name AS category, a.name AS account, e.project_id, e.partner_id, sum(l.credit - l.debit) AS net
    FROM books_entry_lines l
    JOIN books_accounts a ON a.id = l.account_id
    JOIN books_entries e ON e.id = l.entry_id
    LEFT JOIN books_categories c ON c.id = e.category_id
    WHERE l.organization_id = ${BigInt(organizationId)} AND a.kind = 'partners' AND e.kind <> 'transfer' AND e.reversal_of_id IS NULL AND e.reversed_at IS NULL
      ${to ? Prisma.sql`AND e.entry_date <= ${dateInput(to)}` : Prisma.empty}
    GROUP BY e.id, e.entry_date, e.description, c.name, a.name, e.project_id, e.partner_id
    UNION ALL
    SELECT e.entry_date, e.id AS entry_id, e.description, c.name AS category, 'Paid to a partner' AS account, e.project_id, e.partner_id, CASE WHEN e.kind = 'money_in' THEN e.amount ELSE -e.amount END AS net
    FROM books_entries e
    LEFT JOIN books_categories c ON c.id = e.category_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND (e.partner_id IS NOT NULL OR e.for_partners) AND e.kind IN ('money_in', 'money_out') AND e.reversal_of_id IS NULL AND e.reversed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM books_entry_lines l JOIN books_accounts a ON a.id = l.account_id WHERE l.entry_id = e.id AND a.kind = 'partners')
      ${to ? Prisma.sql`AND e.entry_date <= ${dateInput(to)}` : Prisma.empty}
    ORDER BY 1, 2`
  return rows.map((row) => ({ entry_id: row.entry_id.toString(), date: dateOnly(row.entry_date), description: row.description, type: row.category ?? row.account, project_id: row.project_id?.toString() ?? null, partner_id: row.partner_id?.toString() ?? null, net: cents(row.net) }))
}

export type PartnerStatement = {
  partner: { id: string; name: string; code: string | null }
  opening: number
  put_in: number
  paid: number
  closing: number
  // whole: the whole amount of a line shared between the partners (amount is this partner's share of it)
  lines: { entry_id: string; date: string; description: string; type: string; project_id: string | null; shared: boolean; amount: number; whole: number; balance: number }[]
}

// The statement of every partner over the dates (amounts in whole cents; a positive balance is money the partner
// put in and has not taken back)
// projectId: only the lines of that project (null: every line)
export async function partnerStatements(organizationId: string, range: Range, db: Db = prisma, projectId: string | null = null): Promise<PartnerStatement[]> {
  const partners = await selectPartners(organizationId, db)
  const lines = (await selectPartnerLines(organizationId, range.to, db)).filter((line) => projectId === null || line.project_id === projectId)
  const statements: PartnerStatement[] = partners.map((partner) => ({ partner: { id: partner.id, name: partner.name, code: partner.code }, opening: 0, put_in: 0, paid: 0, closing: 0, lines: [] }))
  for (const line of lines) {
    const own = statements.findIndex((statement) => statement.partner.id === line.partner_id)
    const shares = own >= 0 ? statements.map((_, index) => (index === own ? line.net : 0)) : splitCents(line.net, statements.length)
    shares.forEach((share, index) => {
      if (share === 0) return
      const statement = statements[index]
      statement.closing += share
      if (range.from && line.date < range.from) {
        statement.opening += share
        return
      }
      if (share > 0) statement.put_in += share
      else statement.paid -= share
      statement.lines.push({ entry_id: line.entry_id, date: line.date, description: line.description, type: line.type, project_id: line.project_id, shared: own < 0, amount: share, whole: line.net, balance: statement.closing })
    })
  }
  return statements
}

export async function listPartners(organizationId: string, range: Range & { project_id?: string | null }) {
  const partners = await selectPartners(organizationId)
  const statements = await partnerStatements(organizationId, range, prisma, range.project_id ?? null)
  const sum = (read: (statement: PartnerStatement) => number) => fromCents(statements.reduce((total, statement) => total + read(statement), 0))
  return {
    from: range.from,
    to: range.to,
    partners: statements.map((statement, index) => ({
      id: statement.partner.id,
      name: statement.partner.name,
      code: statement.partner.code,
      is_active: partners[index].is_active,
      opening: fromCents(statement.opening),
      put_in: fromCents(statement.put_in),
      paid: fromCents(statement.paid),
      balance: fromCents(statement.closing),
      // how many lines the statement has in these dates
      lines: statement.lines.length,
    })),
    totals: { put_in: sum((s) => s.put_in), paid: sum((s) => s.paid), balance: sum((s) => s.closing) },
    // what the lines booked for all partners at once are, in the admin's own words (null: no note)
    shared_note: await selectScreenNote(organizationId, 'partners shared lines'),
  }
}

export async function createPartner(organizationId: string, input: z.infer<typeof partnerBody>) {
  const org = BigInt(organizationId)
  const last = await prisma.books_partners.aggregate({ where: { organization_id: org }, _max: { position: true } })
  const row = await prisma.books_partners.create({ data: { organization_id: org, name: input.name, code: input.code, is_active: input.is_active, position: (last._max.position ?? 0) + 1 }, select: { id: true } })
  return { id: row.id.toString(), ...input }
}

// The order of the partners decides who takes the odd cent of a shared line, so it never changes here
export async function updatePartner(organizationId: string, id: string, input: z.infer<typeof partnerBody>) {
  const changed = await prisma.books_partners.updateMany({ where: { organization_id: BigInt(organizationId), id: BigInt(id) }, data: { name: input.name, code: input.code, is_active: input.is_active } })
  if (changed.count === 0) throw new HttpError(404, 'Partner not found')
  return { id, ...input }
}
