import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

type Db = typeof prisma | Prisma.TransactionClient

const money = (value: Prisma.Decimal) => value.toFixed(2)
const dateOnly = (value: Date) => value.toISOString().slice(0, 10)

export type SiteMoneyKind = 'client_in' | 'to_company' | 'from_company' | 'other_in' | 'other_out'

type TotalsRow = {
  project_id: bigint
  client_in: Prisma.Decimal
  to_company: Prisma.Decimal
  from_company: Prisma.Decimal
  other_in: Prisma.Decimal
  other_out: Prisma.Decimal
  suppliers_paid: Prisma.Decimal
  costs_paid: Prisma.Decimal
}

// The money of every site (or of one), cancelled entries never counted. See the migration for what
// counts as paid in, paid out and the company's share.
export async function selectSiteMoneyTotals(organizationId: string, projectId: string | null = null) {
  const org = BigInt(organizationId)
  const only = projectId === null ? null : BigInt(projectId)
  const rows = await prisma.$queryRaw<TotalsRow[]>`
    SELECT p.id AS project_id,
           coalesce(m.client_in, 0)::numeric(14,2) AS client_in,
           coalesce(m.to_company, 0)::numeric(14,2) AS to_company,
           coalesce(m.from_company, 0)::numeric(14,2) AS from_company,
           coalesce(m.other_in, 0)::numeric(14,2) AS other_in,
           coalesce(m.other_out, 0)::numeric(14,2) AS other_out,
           coalesce(sp.paid, 0)::numeric(14,2) AS suppliers_paid,
           coalesce(c.paid, 0)::numeric(14,2) AS costs_paid
    FROM projects p
    LEFT JOIN (
      SELECT project_id,
             sum(amount) FILTER (WHERE kind = 'client_in') AS client_in,
             sum(amount) FILTER (WHERE kind = 'to_company') AS to_company,
             sum(amount) FILTER (WHERE kind = 'from_company') AS from_company,
             sum(amount) FILTER (WHERE kind = 'other_in') AS other_in,
             sum(amount) FILTER (WHERE kind = 'other_out') AS other_out
      FROM site_money_entries WHERE organization_id = ${org} AND cancelled_at IS NULL GROUP BY project_id
    ) m ON m.project_id = p.id
    LEFT JOIN (
      SELECT project_id, sum(amount) AS paid FROM supplier_payments
      WHERE organization_id = ${org} AND project_id IS NOT NULL AND cancelled_at IS NULL GROUP BY project_id
    ) sp ON sp.project_id = p.id
    LEFT JOIN (
      SELECT project_id, sum(amount) AS paid FROM site_expenses
      WHERE organization_id = ${org} AND supplier_id IS NULL AND cancelled_at IS NULL GROUP BY project_id
    ) c ON c.project_id = p.id
    WHERE p.organization_id = ${org} AND p.is_construction_site AND (${only}::bigint IS NULL OR p.id = ${only})`
  return rows.map((row) => {
    const paidIn = row.client_in.plus(row.from_company).plus(row.other_in)
    const paidOut = row.suppliers_paid.plus(row.costs_paid).plus(row.other_out)
    return {
      project_id: row.project_id.toString(),
      client_paid: money(row.client_in),
      // everything that came in: the client's money, plus anything the company or anyone else put in
      paid_in: money(paidIn),
      // what actually went out to suppliers and on costs
      paid_out: money(paidOut),
      // the company's share, less anything it put back
      company_share: money(row.to_company.minus(row.from_company)),
      left: money(paidIn.minus(paidOut).minus(row.to_company)),
    }
  })
}

type EntryRow = { id: bigint; kind: SiteMoneyKind; amount: Prisma.Decimal; entry_date: Date; note: string | null; cancelled_at: Date | null; cancel_reason: string | null; place_name: string | null }

export async function selectSiteMoneyEntries(organizationId: string, projectId: string) {
  const rows = await prisma.$queryRaw<EntryRow[]>`
    SELECT m.id, m.kind, m.amount, m.entry_date, m.note, m.cancelled_at, m.cancel_reason, b.name AS place_name
    FROM site_money_entries m
    LEFT JOIN account_book_entries e ON e.site_money_entry_id = m.id
    LEFT JOIN account_books b ON b.id = e.book_id
    WHERE m.organization_id = ${BigInt(organizationId)} AND m.project_id = ${BigInt(projectId)}
    ORDER BY m.entry_date, m.created_at, m.id`
  return rows.map((row) => ({
    id: row.id.toString(),
    kind: row.kind,
    amount: money(row.amount),
    date: dateOnly(row.entry_date),
    note: row.note,
    // for the company share: the place it went into, when that was recorded
    place_name: row.place_name,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
  }))
}

export async function insertSiteMoneyEntry(
  tx: Prisma.TransactionClient,
  organizationId: string,
  projectId: string,
  input: { kind: SiteMoneyKind; amount: number; entry_date: string; note: string | null },
  userId: string
) {
  const rows = await tx.$queryRaw<{ id: bigint }[]>`
    INSERT INTO site_money_entries (organization_id, project_id, kind, amount, entry_date, note, created_by_user_id)
    VALUES (${BigInt(organizationId)}, ${BigInt(projectId)}, ${input.kind}, ${input.amount}, ${input.entry_date}::date, ${input.note}, ${BigInt(userId)})
    RETURNING id`
  return rows[0].id.toString()
}

// The company's share going into one of its own places: one entry there, tied to the site entry
export async function insertShareIntoPlace(
  tx: Prisma.TransactionClient,
  organizationId: string,
  placeId: string,
  siteMoneyEntryId: string,
  input: { amount: number; entry_date: string; description: string; category: string },
  userId: string
) {
  await tx.$executeRaw`
    INSERT INTO account_book_entries (organization_id, book_id, direction, amount, entry_date, description, category, created_by_user_id, site_money_entry_id)
    VALUES (${BigInt(organizationId)}, ${BigInt(placeId)}, 'in', ${input.amount}, ${input.entry_date}::date, ${input.description}, ${input.category},
            ${BigInt(userId)}, ${BigInt(siteMoneyEntryId)})`
}

export async function updateShareInPlaceCancelled(tx: Prisma.TransactionClient, siteMoneyEntryId: string, userId: string, reason: string) {
  await tx.$executeRaw`
    UPDATE account_book_entries SET cancelled_at = now(), cancelled_by = ${BigInt(userId)}, cancel_reason = ${reason}
    WHERE site_money_entry_id = ${BigInt(siteMoneyEntryId)} AND cancelled_at IS NULL`
}

// The places the company keeps its own money, for the "where did it go?" choice
export async function selectPlaces(organizationId: string) {
  const rows = await prisma.$queryRaw<{ id: bigint; name: string }[]>`
    SELECT id, name FROM account_books WHERE organization_id = ${BigInt(organizationId)} AND kind = 'company' AND is_active ORDER BY lower(name)`
  return rows.map((row) => ({ id: row.id.toString(), name: row.name }))
}

// FOR UPDATE: two people cancelling the same entry at once must not both pass the "already cancelled?" check
export async function selectSiteMoneyEntryForUpdate(tx: Prisma.TransactionClient, organizationId: string, entryId: string) {
  const rows = await tx.$queryRaw<{ cancelled_at: Date | null }[]>`
    SELECT cancelled_at FROM site_money_entries WHERE id = ${BigInt(entryId)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  return rows[0] ?? null
}

export async function updateSiteMoneyEntryCancelled(tx: Prisma.TransactionClient, entryId: string, userId: string, reason: string) {
  await tx.$executeRaw`
    UPDATE site_money_entries SET cancelled_at = now(), cancelled_by = ${BigInt(userId)}, cancel_reason = ${reason}
    WHERE id = ${BigInt(entryId)}`
}

type ReceiptRow = {
  id: bigint
  expense_date: Date
  amount: Prisma.Decimal
  supplier_id: bigint | null
  supplier_name: string | null
  reference: string | null
  note: string | null
  cancelled_at: Date | null
  cancel_reason: string | null
  has_file: boolean
}

// Every receipt filed under one division of one site, newest first
export async function selectDivisionReceipts(organizationId: string, projectId: string, divisionId: string) {
  const rows = await prisma.$queryRaw<ReceiptRow[]>`
    SELECT e.id, e.expense_date, e.amount, e.supplier_id, s.name AS supplier_name, e.reference, e.note, e.cancelled_at, e.cancel_reason,
           EXISTS (SELECT 1 FROM site_expense_files f WHERE f.site_expense_id = e.id) AS has_file
    FROM site_expenses e LEFT JOIN suppliers s ON s.id = e.supplier_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.project_id = ${BigInt(projectId)} AND e.division_id = ${BigInt(divisionId)}
    ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC`
  return rows.map((row) => ({
    id: row.id.toString(),
    date: dateOnly(row.expense_date),
    amount: money(row.amount),
    supplier_id: row.supplier_id === null ? null : row.supplier_id.toString(),
    supplier_name: row.supplier_name,
    reference: row.reference,
    note: row.note,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
    has_file: row.has_file,
  }))
}

export async function selectSite(db: Db, organizationId: string, projectId: string) {
  const rows = await db.$queryRaw<{ id: bigint; name: string; client_name: string; is_construction_site: boolean }[]>`
    SELECT p.id, p.name, c.name AS client_name, p.is_construction_site
    FROM projects p JOIN clients c ON c.id = p.client_id
    WHERE p.id = ${BigInt(projectId)} AND p.organization_id = ${BigInt(organizationId)}`
  const row = rows[0]
  return row && row.is_construction_site ? { id: row.id.toString(), name: row.name, client_name: row.client_name } : null
}

export async function selectCompanyName(organizationId: string) {
  const rows = await prisma.$queryRaw<{ name: string }[]>`SELECT name FROM organizations WHERE id = ${BigInt(organizationId)}`
  return rows[0]?.name ?? 'The company'
}

// The sites a supplier has bills on: where a payment to them can come out of
export async function selectSupplierSites(organizationId: string, supplierId: string) {
  const rows = await prisma.$queryRaw<{ id: bigint; name: string }[]>`
    SELECT DISTINCT p.id, p.name FROM site_expenses e JOIN projects p ON p.id = e.project_id
    WHERE e.organization_id = ${BigInt(organizationId)} AND e.supplier_id = ${BigInt(supplierId)} AND e.cancelled_at IS NULL
    ORDER BY p.name`
  return rows.map((row) => ({ id: row.id.toString(), name: row.name }))
}
