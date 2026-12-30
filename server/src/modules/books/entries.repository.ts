import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { cents, dateInput, dateOnly, type Db, fromCents, idText, LIVE_ENTRY, moneyText, sourceTypeOf } from './books.shared'

const ENTRY_INCLUDE = {
  category: { select: { name: true } },
  open_item: { select: { external_ref: true } },
  voucher: { select: { id: true, voucher_type: true, voucher_number: true, cancelled_at: true } },
  // a receipt made later for this line (it recorded no money)
  voucher_links: { where: { voucher: { cancelled_at: null } }, select: { voucher: { select: { id: true, voucher_type: true, voucher_number: true } } }, take: 1 },
  correction: { select: { id: true, undone_at: true } },
  // the fees charged on this line that are entries of their own (the lines an import brought in)
  children: { where: { kind: 'fee_adjust', fee_amount: { gt: 0 }, reversal_of_id: null, reversed_at: null }, select: { id: true, fee_amount: true, fee_percent: true } },
  lines: { include: { account: { select: { code: true, name: true, kind: true } } }, orderBy: { id: 'asc' } },
} satisfies Prisma.books_entriesInclude

type EntryRow = Prisma.books_entriesGetPayload<{ include: typeof ENTRY_INCLUDE }>

// The names an entry refers to (project, client, supplier, employee, invoice), fetched once for a whole list
async function namesFor(organizationId: string, rows: EntryRow[], db: Db = prisma) {
  const org = BigInt(organizationId)
  const ids = (pick: (row: EntryRow) => bigint | null) => [...new Set(rows.map(pick).filter((id): id is bigint => id !== null))]
  const [projects, clients, suppliers, employees, invoices] = await Promise.all([
    db.projects.findMany({ where: { organization_id: org, id: { in: ids((r) => r.project_id) } }, select: { id: true, name: true } }),
    db.clients.findMany({ where: { organization_id: org, id: { in: ids((r) => r.client_id) } }, select: { id: true, name: true } }),
    db.suppliers.findMany({ where: { organization_id: org, id: { in: ids((r) => r.supplier_id) } }, select: { id: true, name: true } }),
    db.employees.findMany({ where: { organization_id: org, id: { in: ids((r) => r.employee_id) } }, select: { id: true, full_name: true } }),
    db.invoices.findMany({ where: { organization_id: org, id: { in: ids((r) => r.invoice_id) } }, select: { id: true, invoice_number: true } }),
  ])
  const map = <T extends { id: bigint }>(list: T[], name: (row: T) => string) => new Map(list.map((row) => [row.id.toString(), name(row)]))
  return {
    projects: map(projects, (r) => r.name),
    clients: map(clients, (r) => r.name),
    suppliers: map(suppliers, (r) => r.name),
    employees: map(employees, (r) => r.full_name),
    invoices: map(invoices, (r) => r.invoice_number),
  }
}

function mapEntry(row: EntryRow, names: Awaited<ReturnType<typeof namesFor>>) {
  const lookup = (map: Map<string, string>, id: bigint | null) => (id === null ? null : map.get(id.toString()) ?? null)
  const who =
    // the name written on the line itself comes first: a line reads as it was entered
    row.counterparty_name ?? lookup(names.clients, row.client_id) ?? lookup(names.suppliers, row.supplier_id) ?? lookup(names.employees, row.employee_id)
  return {
    id: row.id.toString(),
    entry_date: dateOnly(row.entry_date),
    kind: row.kind,
    amount: moneyText(row.amount),
    description: row.description,
    category_id: idText(row.category_id),
    category_name: row.category?.name ?? null,
    project_id: idText(row.project_id),
    project_name: lookup(names.projects, row.project_id),
    client_id: idText(row.client_id),
    supplier_id: idText(row.supplier_id),
    employee_id: idText(row.employee_id),
    counterparty_name: row.counterparty_name,
    who,
    invoice_id: idText(row.invoice_id),
    invoice_number: lookup(names.invoices, row.invoice_id),
    open_item_id: idText(row.open_item_id),
    open_item_ref: row.open_item?.external_ref ?? null,
    payment_id: idText(row.payment_id),
    parent_entry_id: idText(row.parent_entry_id),
    corrects_entry_id: idText(row.corrects_entry_id),
    partner_id: idText(row.partner_id),
    fee_percent: row.fee_percent === null ? null : row.fee_percent.toFixed(2),
    fee_amount: row.fee_amount === null ? null : moneyText(row.fee_amount),
    // the fee charged on a site cost, wherever it is written: on the line itself, or as fee entries that point to it
    fee_charged: row.kind !== 'money_out' ? null : row.fee_amount !== null ? moneyText(row.fee_amount) : row.children.length > 0 ? fromCents(row.children.reduce((sum, child) => sum + cents(child.fee_amount ?? 0), 0)) : null,
    // how the imported books named the line and whether it is of their closed year or typed after (null: made in Books)
    source_label: row.source_label,
    source_part: row.source_part,
    // the type the imported books gave the line itself (the import writes it after the rows it read)
    source_type: sourceTypeOf(row),
    // the imported books' own id of the line: several entries with one id are one line there
    source_line: row.source_line,
    // the construction division chosen for the line: null (never chosen), '' (set to none) or its two digits
    division: row.division,
    // a correction replaced the line first entered: this is the corrected version
    edited: row.correction !== null && row.correction.undone_at === null,
    correction_id: row.correction !== null && row.correction.undone_at === null ? row.correction.id.toString() : null,
    external_ref: row.external_ref,
    reversal_of_id: idText(row.reversal_of_id),
    reversed_at: row.reversed_at,
    reverse_reason: row.reverse_reason,
    imported: row.import_batch_id !== null,
    created_at: row.created_at,
    voucher: row.voucher
      ? { id: row.voucher.id.toString(), voucher_type: row.voucher.voucher_type, voucher_number: row.voucher.voucher_number, cancelled: row.voucher.cancelled_at !== null, recorded_money: true }
      : row.voucher_links[0]
        ? { id: row.voucher_links[0].voucher.id.toString(), voucher_type: row.voucher_links[0].voucher.voucher_type, voucher_number: row.voucher_links[0].voucher.voucher_number, cancelled: false, recorded_money: false }
        : null,
    lines: row.lines.map((line) => ({
      id: line.id.toString(),
      account_id: line.account_id.toString(),
      account_code: line.account.code,
      account_name: line.account.name,
      account_kind: line.account.kind,
      debit: moneyText(line.debit),
      credit: moneyText(line.credit),
      project_id: idText(line.project_id),
    })),
  }
}

export type EntryFilters = {
  from: string | null
  to: string | null
  account_id: string | null
  project_id: string | null
  kind: string | null
  category_id?: string | null
  supplier_id?: string | null
  employee_id?: string | null
  scope?: 'company' | null
  q?: string | null
  limit: number
}

function entriesWhere(organizationId: string, filters: Omit<EntryFilters, 'limit'>): Prisma.books_entriesWhereInput {
  // A corrected line shows once, as its corrected version: the line first entered, the reversal that cancelled it,
  // and a correction that was undone again stay in the ledger but are left out of the lists.
  const superseded: Prisma.books_entriesWhereInput = { OR: [{ corrected_by: { isNot: null } }, { correction: { is: { undone_at: { not: null } } } }] }
  const where: Prisma.books_entriesWhereInput = { organization_id: BigInt(organizationId), NOT: [superseded, { reversal_of: { is: superseded } }] }
  if (filters.from || filters.to) {
    where.entry_date = { ...(filters.from ? { gte: dateInput(filters.from) } : {}), ...(filters.to ? { lte: dateInput(filters.to) } : {}) }
  }
  if (filters.project_id) where.project_id = BigInt(filters.project_id)
  if (filters.kind) where.kind = filters.kind
  if (filters.account_id) where.lines = { some: { account_id: BigInt(filters.account_id) } }
  else if (filters.scope === 'company') where.lines = { some: { account: { kind: 'money', project_id: null } } }
  if (filters.category_id) where.category_id = BigInt(filters.category_id)
  if (filters.supplier_id) where.supplier_id = BigInt(filters.supplier_id)
  if (filters.employee_id) where.employee_id = BigInt(filters.employee_id)
  if (filters.q) {
    const contains = { contains: filters.q, mode: 'insensitive' as const }
    where.OR = [{ description: contains }, { counterparty_name: contains }, { external_ref: contains }]
  }
  return where
}

export async function selectEntries(organizationId: string, filters: EntryFilters) {
  const rows = await prisma.books_entries.findMany({ where: entriesWhere(organizationId, filters), include: ENTRY_INCLUDE, orderBy: [{ entry_date: 'desc' }, { id: 'desc' }], take: filters.limit })
  const names = await namesFor(organizationId, rows)
  return rows.map((row) => mapEntry(row, names))
}

// One page of a money list, with the totals of EVERY line the filters keep (not of the page). A line the import
// marked as shown on another account too (a mirror) is left out: the same money is in the list once, on its other
// account. Reversed lines and their reversals are listed (struck through) and never counted.
export async function selectEntriesPage(organizationId: string, filters: Omit<EntryFilters, 'limit'>, page: { offset: number; limit: number; order?: 'asc' | 'desc'; liveOnly?: boolean }) {
  const every = entriesWhere(organizationId, filters)
  const where: Prisma.books_entriesWhereInput = { ...every, is_mirror: false, ...(page.liveOnly ? LIVE_ENTRY : {}) }
  const order = page.order ?? 'desc'
  const [rows, count, live, mirrors] = await Promise.all([
    prisma.books_entries.findMany({ where, include: ENTRY_INCLUDE, orderBy: [{ entry_date: order }, { id: order }], skip: page.offset, take: page.limit }),
    prisma.books_entries.count({ where }),
    prisma.books_entries.aggregate({ where: { ...where, ...LIVE_ENTRY }, _sum: { amount: true }, _count: { _all: true } }),
    prisma.books_entries.count({ where: { ...every, is_mirror: true, ...LIVE_ENTRY } }),
  ])
  const names = await namesFor(organizationId, rows)
  return { entries: rows.map((row) => mapEntry(row, names)), count, lines: live._count._all, total: cents(live._sum.amount ?? 0), mirrors_hidden: mirrors }
}

export async function selectEntry(organizationId: string, id: string, db: Db = prisma) {
  const row = await db.books_entries.findFirst({ where: { id: BigInt(id), organization_id: BigInt(organizationId) }, include: ENTRY_INCLUDE })
  if (!row) return null
  return mapEntry(row, await namesFor(organizationId, [row], db))
}

export async function selectEntryRow(organizationId: string, id: string, db: Db = prisma) {
  return db.books_entries.findFirst({ where: { id: BigInt(id), organization_id: BigInt(organizationId) }, include: { category: true } })
}

// ---- payments ----

// Payments saved outside Books (the Payments and Receipts pages) that are not in the books yet. Payments dated on or
// before the lock-through date are the imported history and never listed. One dated inside a locked month is listed
// as locked: it can only be posted once that month is unlocked.
export async function selectPaymentsToPost(organizationId: string) {
  const rows = await prisma.$queryRaw<
    { id: bigint; payment_date: Date; amount: Prisma.Decimal; reason: string; method: string | null; project_id: bigint; project_name: string; client_name: string; invoice_number: string | null; locked: boolean }[]
  >`
    SELECT payments.id, payments.payment_date, payments.amount, payments.reason, payments.method, payments.project_id,
           projects.name AS project_name, clients.name AS client_name, invoices.invoice_number,
           books_date_is_locked(payments.organization_id, payments.payment_date) AS locked
    FROM payments
    JOIN organizations ON organizations.id = payments.organization_id
    JOIN projects ON projects.id = payments.project_id
    JOIN clients ON clients.id = projects.client_id
    LEFT JOIN invoices ON invoices.id = payments.invoice_id
    WHERE payments.organization_id = ${BigInt(organizationId)}
      AND payments.cancelled_at IS NULL
      AND (organizations.books_locked_through IS NULL OR payments.payment_date > organizations.books_locked_through)
      AND NOT EXISTS (
        SELECT 1 FROM books_entries
        WHERE books_entries.organization_id = payments.organization_id AND books_entries.payment_id = payments.id
          AND books_entries.reversal_of_id IS NULL AND books_entries.reversed_at IS NULL)
    ORDER BY payments.payment_date, payments.id`
  return rows.map((row) => ({
    id: row.id.toString(),
    payment_date: dateOnly(row.payment_date),
    amount: moneyText(row.amount),
    reason: row.reason,
    method: row.method,
    project_id: row.project_id.toString(),
    project_name: row.project_name,
    client_name: row.client_name,
    invoice_number: row.invoice_number,
    locked: row.locked,
  }))
}

// FOR UPDATE: two admins posting the same payment at once can't both pass the "not in the books yet" check
export async function lockPaymentForPosting(tx: Prisma.TransactionClient, organizationId: string, paymentId: string) {
  const rows = await tx.$queryRaw<
    { id: bigint; project_id: bigint; invoice_id: bigint | null; amount: Prisma.Decimal; payment_date: Date; reason: string; reference: string | null; cancelled_at: Date | null; client_id: bigint }[]
  >`
    SELECT payments.id, payments.project_id, payments.invoice_id, payments.amount, payments.payment_date, payments.reason,
           payments.reference, payments.cancelled_at, projects.client_id
    FROM payments JOIN projects ON projects.id = payments.project_id
    WHERE payments.id = ${BigInt(paymentId)} AND payments.organization_id = ${BigInt(organizationId)}
    FOR UPDATE OF payments`
  const row = rows[0]
  if (!row) return null
  return {
    id: row.id.toString(),
    project_id: row.project_id.toString(),
    invoice_id: idText(row.invoice_id),
    amount: Number(row.amount),
    payment_date: dateOnly(row.payment_date),
    reason: row.reason,
    reference: row.reference,
    cancelled: row.cancelled_at !== null,
    client_id: row.client_id.toString(),
  }
}

export async function selectLiveEntryForPayment(tx: Db, organizationId: string, paymentId: string) {
  return tx.books_entries.findFirst({
    where: { organization_id: BigInt(organizationId), payment_id: BigInt(paymentId), ...LIVE_ENTRY },
    select: { id: true, entry_date: true },
  })
}

// ---- what an entry may point to ----

export async function selectBelongs(tx: Db, organizationId: string, ids: { client_id?: string | null; supplier_id?: string | null; employee_id?: string | null; invoice_id?: string | null }) {
  const org = BigInt(organizationId)
  if (ids.client_id && (await tx.clients.count({ where: { organization_id: org, id: BigInt(ids.client_id) } })) === 0) return 'Client does not exist'
  if (ids.supplier_id && (await tx.suppliers.count({ where: { organization_id: org, id: BigInt(ids.supplier_id) } })) === 0) return 'Supplier does not exist'
  if (ids.employee_id && (await tx.employees.count({ where: { organization_id: org, id: BigInt(ids.employee_id) } })) === 0) return 'Employee does not exist'
  if (ids.invoice_id && (await tx.invoices.count({ where: { organization_id: org, id: BigInt(ids.invoice_id) } })) === 0) return 'Invoice does not exist'
  return null
}

// What is still to collect on a carried-in open invoice: its amount, less every live entry that collected some of it
export async function lockOpenItemRemaining(tx: Prisma.TransactionClient, organizationId: string, openItemId: string) {
  const rows = await tx.$queryRaw<{ amount_open: Prisma.Decimal; cancelled_at: Date | null }[]>`
    SELECT amount_open, cancelled_at FROM books_open_items WHERE id = ${BigInt(openItemId)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  const item = rows[0]
  if (!item) return null
  const collected = await tx.books_entries.aggregate({
    where: { organization_id: BigInt(organizationId), open_item_id: BigInt(openItemId), ...LIVE_ENTRY },
    _sum: { amount: true },
  })
  return { cancelled: item.cancelled_at !== null, remaining: fromCents(cents(item.amount_open) - cents(collected._sum.amount ?? 0)) }
}

export const DUPLICATE_DAYS = 3

export async function selectPossibleDuplicates(organizationId: string, accountId: string, amount: number, date: string) {
  const day = dateInput(date).getTime()
  const value = fromCents(cents(amount))
  const rows = await prisma.books_entries.findMany({
    where: {
      organization_id: BigInt(organizationId),
      ...LIVE_ENTRY,
      entry_date: { gte: new Date(day - DUPLICATE_DAYS * 86400000), lte: new Date(day + DUPLICATE_DAYS * 86400000) },
      lines: { some: { account_id: BigInt(accountId), OR: [{ debit: value }, { credit: value }] } },
    },
    include: ENTRY_INCLUDE,
    orderBy: [{ entry_date: 'desc' }, { id: 'desc' }],
    take: 10,
  })
  const names = await namesFor(organizationId, rows)
  return rows.map((row) => mapEntry(row, names))
}
