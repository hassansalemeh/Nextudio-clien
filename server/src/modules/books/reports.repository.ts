import { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { cents, dateInput, dateOnly, type Db, moneyText } from './books.shared'

// Every Books report is a sum over books_entry_lines. A reversal sits on the same date as the entry it cancels, so
// adding up every line gives the right figure for any period; the reports that split money in from money out
// (partners, project money) look only at live entries, so a cancelled mistake shows as nothing, not as two movements.

type Range = { from: string | null; to: string | null }

const rangeSql = (range: Range) => Prisma.sql`
  ${range.from ? Prisma.sql`AND e.entry_date >= ${dateInput(range.from)}` : Prisma.empty}
  ${range.to ? Prisma.sql`AND e.entry_date <= ${dateInput(range.to)}` : Prisma.empty}`
const LIVE_SQL = Prisma.sql`AND e.reversal_of_id IS NULL AND e.reversed_at IS NULL`

export async function selectAccountList(organizationId: string, db: Db = prisma) {
  const rows = await db.books_accounts.findMany({
    where: { organization_id: BigInt(organizationId) },
    select: { id: true, code: true, name: true, kind: true, report_group: true, project_id: true, money_type: true, note: true, clients_money_kept: true },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
  })
  return rows.map((row) => ({ ...row, id: row.id.toString(), project_id: row.project_id === null ? null : row.project_id.toString(), clients_money_kept: row.clients_money_kept === null ? null : cents(row.clients_money_kept) }))
}

// Debit and credit totals per account, in whole cents
export async function selectSumsByAccount(organizationId: string, range: Range, liveOnly = false) {
  const rows = await prisma.$queryRaw<{ account_id: bigint; debit: Prisma.Decimal; credit: Prisma.Decimal }[]>`
    SELECT l.account_id, sum(l.debit) AS debit, sum(l.credit) AS credit
    FROM books_entry_lines l JOIN books_entries e ON e.id = l.entry_id
    WHERE l.organization_id = ${BigInt(organizationId)} ${rangeSql(range)} ${liveOnly ? LIVE_SQL : Prisma.empty}
    GROUP BY l.account_id`
  return new Map(rows.map((row) => [row.account_id.toString(), { debit: cents(row.debit), credit: cents(row.credit) }]))
}

// What each money account held at the end of the books that were imported: their opening balance and their own
// lines, without what was typed afterwards. With the last day of those books (null: nothing was imported).
export async function selectImportedClosings(organizationId: string) {
  const rows = await prisma.$queryRaw<{ account_id: bigint; closing: Prisma.Decimal; last_day: Date | null }[]>`
    SELECT l.account_id, sum(l.debit - l.credit) AS closing, max(e.entry_date) FILTER (WHERE e.source_part = 'history') AS last_day
    FROM books_entry_lines l JOIN books_entries e ON e.id = l.entry_id JOIN books_accounts a ON a.id = l.account_id
    WHERE l.organization_id = ${BigInt(organizationId)} AND a.kind = 'money' AND (e.source_part = 'history' OR e.kind = 'opening')
    GROUP BY l.account_id`
  const lastDay = rows.map((row) => (row.last_day ? dateOnly(row.last_day) : '')).sort().pop() || null
  return { last_day: lastDay, closings: new Map(rows.map((row) => [row.account_id.toString(), cents(row.closing)])) }
}

// Live lines that carry a project, summed per project, kind of account, profit-and-loss heading and kind of entry
export async function selectSumsByProject(organizationId: string, range: Range) {
  const rows = await prisma.$queryRaw<{ project_id: bigint; kind: string; report_group: string | null; entry_kind: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[]>`
    SELECT l.project_id, a.kind, a.report_group, e.kind AS entry_kind, sum(l.debit) AS debit, sum(l.credit) AS credit
    FROM books_entry_lines l
    JOIN books_entries e ON e.id = l.entry_id
    JOIN books_accounts a ON a.id = l.account_id
    WHERE l.organization_id = ${BigInt(organizationId)} AND l.project_id IS NOT NULL ${LIVE_SQL} ${rangeSql(range)}
    GROUP BY l.project_id, a.kind, a.report_group, e.kind`
  return rows.map((row) => ({ project_id: row.project_id.toString(), kind: row.kind, report_group: row.report_group, entry_kind: row.entry_kind, debit: cents(row.debit), credit: cents(row.credit) }))
}

// The company's money per project, apart for the locked history an import brought in and for what was entered
// since. cash: what came into the company's own accounts, counted as the dashboard counts it (a line of the imported
// books as those books counted it, else Books' own rule); project_id is null for money that names no project.
// accounts: the lines on income accounts and on the "paid for clients / paid back" account, without the lines the
// imported books did not count as the company's money in. Live entries only.
export async function selectCompanyMoneyByProject(organizationId: string, range: Range) {
  const clearing = Prisma.sql`EXISTS (SELECT 1 FROM books_entry_lines t JOIN books_accounts ta ON ta.id = t.account_id WHERE t.entry_id = e.id AND ta.kind = 'clearing')`
  const fromProject = Prisma.sql`EXISTS (SELECT 1 FROM books_entry_lines q JOIN books_accounts qa ON qa.id = q.account_id WHERE q.entry_id = e.id AND qa.kind = 'money' AND qa.project_id IS NOT NULL)`
  const cash = await prisma.$queryRaw<{ project_id: bigint | null; imported: boolean; cash_in: Prisma.Decimal }[]>`
    SELECT e.project_id, coalesce(e.source_part = 'history', false) AS imported, sum(abs(x.net)) AS cash_in
    FROM (
      SELECT l.entry_id, sum(l.debit - l.credit) AS net
      FROM books_entry_lines l JOIN books_accounts a ON a.id = l.account_id
      WHERE l.organization_id = ${BigInt(organizationId)} AND a.kind = 'money' AND a.project_id IS NULL
      GROUP BY l.entry_id
    ) x
    JOIN books_entries e ON e.id = x.entry_id
    WHERE x.net <> 0 AND e.kind NOT IN ('opening', 'correction') ${LIVE_SQL} ${rangeSql(range)}
      AND (e.source_counted = 'in' OR (e.source_counted IS NULL AND x.net > 0 AND (
        (e.kind IN ('money_in', 'fee_from_site') AND NOT ${clearing}) OR (e.kind IN ('transfer', 'fee_move') AND ${fromProject}))))
    GROUP BY 1, 2`
  const accounts = await prisma.$queryRaw<{ project_id: bigint; imported: boolean; account_id: bigint; kind: string; entry_kind: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[]>`
    SELECT l.project_id, coalesce(e.source_part = 'history', false) AS imported, l.account_id, a.kind, e.kind AS entry_kind, sum(l.debit) AS debit, sum(l.credit) AS credit
    FROM books_entry_lines l
    JOIN books_entries e ON e.id = l.entry_id
    JOIN books_accounts a ON a.id = l.account_id
    WHERE l.organization_id = ${BigInt(organizationId)} AND l.project_id IS NOT NULL AND a.kind IN ('income', 'pass_through') ${LIVE_SQL} ${rangeSql(range)}
      AND e.source_counted IS DISTINCT FROM 'none'
    GROUP BY 1, 2, 3, 4, 5`
  return {
    cash: cash.map((row) => ({ project_id: row.project_id === null ? null : row.project_id.toString(), imported: row.imported, cents: cents(row.cash_in) })),
    accounts: accounts.map((row) => ({ project_id: row.project_id.toString(), imported: row.imported, account_id: row.account_id.toString(), kind: row.kind, entry_kind: row.entry_kind, debit: cents(row.debit), credit: cents(row.credit) })),
  }
}

// Clients' money inside the company's own accounts, per project, up to a day: what came into a company account
// through the money in transit account (money on its way to a project's own account), less what was passed on.
// It is worked out from the lines, never typed. Live entries only; openings, correction entries and the moves that
// name the project's account in the same entry (they are counted on their own) are left out.
export async function selectMoneyThrough(organizationId: string, to: string | null) {
  const rows = await prisma.$queryRaw<{ project_id: bigint | null; project_name: string | null; net: Prisma.Decimal }[]>`
    SELECT e.project_id, p.name AS project_name, sum(x.net) AS net
    FROM (
      SELECT l.entry_id, sum(l.debit - l.credit) AS net
      FROM books_entry_lines l JOIN books_accounts a ON a.id = l.account_id
      WHERE l.organization_id = ${BigInt(organizationId)} AND a.kind = 'money' AND a.project_id IS NULL
      GROUP BY l.entry_id
    ) x
    JOIN books_entries e ON e.id = x.entry_id
    LEFT JOIN projects p ON p.id = e.project_id
    WHERE x.net <> 0 AND e.kind NOT IN ('opening', 'correction')
      AND EXISTS (SELECT 1 FROM books_entry_lines t JOIN books_accounts ta ON ta.id = t.account_id WHERE t.entry_id = e.id AND ta.kind = 'clearing')
      AND NOT (e.kind IN ('transfer', 'fee_move') AND EXISTS (SELECT 1 FROM books_entry_lines q JOIN books_accounts qa ON qa.id = q.account_id WHERE q.entry_id = e.id AND qa.kind = 'money' AND qa.project_id IS NOT NULL))
      ${LIVE_SQL} ${to ? Prisma.sql`AND e.entry_date <= ${dateInput(to)}` : Prisma.empty}
    GROUP BY e.project_id, p.name
    HAVING sum(x.net) <> 0
    ORDER BY p.name NULLS LAST`
  return rows.map((row) => ({ project_id: row.project_id === null ? null : row.project_id.toString(), project_name: row.project_name, cents: cents(row.net) }))
}

// Opening balances entered between two dates, per account (debit less credit, whole cents). Live entries only.
export async function selectOpeningEntriesByAccount(organizationId: string, range: Range) {
  const rows = await prisma.$queryRaw<{ account_id: bigint; net: Prisma.Decimal }[]>`
    SELECT l.account_id, sum(l.debit - l.credit) AS net
    FROM books_entry_lines l JOIN books_entries e ON e.id = l.entry_id
    WHERE l.organization_id = ${BigInt(organizationId)} AND e.kind = 'opening' ${LIVE_SQL} ${rangeSql(range)}
    GROUP BY l.account_id`
  return new Map(rows.map((row) => [row.account_id.toString(), cents(row.net)]))
}

// Clients' money in the company's own accounts as the admin states it on the accounts themselves (the imported
// books state it): null when no account states any, and then it is worked out from the lines.
export async function selectClientsMoneyKept(organizationId: string) {
  const rows = await prisma.books_accounts.findMany({ where: { organization_id: BigInt(organizationId), kind: 'money', project_id: null, clients_money_kept: { not: null } }, select: { clients_money_kept: true } })
  return rows.length === 0 ? null : rows.reduce((sum, row) => sum + cents(row.clients_money_kept ?? 0), 0)
}

// Client money of a project that is not in the project's own account but still in one of the company's accounts, as
// the project's account states it. label: the short name the books use for the project in a sentence.
export async function selectKeptElsewhere(organizationId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.books_accounts.findMany({
    where: { organization_id: org, kind: 'money', project_id: { not: null }, kept_elsewhere: { not: null } },
    select: { id: true, name: true, project_id: true, kept_elsewhere: true, kept_label: true, kept_in_account_id: true },
    orderBy: { id: 'asc' },
  })
  const holders = new Map((await prisma.books_accounts.findMany({ where: { organization_id: org, id: { in: rows.map((row) => row.kept_in_account_id!) } }, select: { id: true, name: true } })).map((row) => [row.id.toString(), row.name]))
  return rows.map((row) => ({
    account_id: row.id.toString(),
    project_id: row.project_id!.toString(),
    name: row.name,
    label: row.kept_label ?? row.name,
    cents: cents(row.kept_elsewhere ?? 0),
    in_account_id: row.kept_in_account_id!.toString(),
    in_account_name: holders.get(row.kept_in_account_id!.toString()) ?? '',
  }))
}

// Every account that has a line, with the name its latest line gives it. A money in or money out line typed into
// the imported books after their year names the account on its other side itself (without what it says in brackets
// at its end); any other line leaves the account its own name. By code.
export async function selectLedgerAccounts(organizationId: string) {
  const rows = await prisma.$queryRaw<{ id: bigint; code: string; name: string; kind: string; entry_kind: string; source_part: string | null; source_label: string | null; category: string | null }[]>`
    SELECT DISTINCT ON (a.id) a.id, a.code, a.name, a.kind, e.kind AS entry_kind, e.source_part, e.source_label, c.name AS category
    FROM books_entry_lines l
    JOIN books_accounts a ON a.id = l.account_id
    JOIN books_entries e ON e.id = l.entry_id
    LEFT JOIN books_categories c ON c.id = e.category_id
    WHERE l.organization_id = ${BigInt(organizationId)}
    ORDER BY a.id, e.entry_date DESC, e.id DESC, l.id DESC`
  return rows
    .map((row) => {
      const typed = row.source_part === 'typed' && (row.entry_kind === 'money_in' || row.entry_kind === 'money_out') && row.kind !== 'money'
      const given = typed ? (row.source_label ?? row.category)?.replace(/\s*\(.*\)$/, '') : null
      return { id: row.id.toString(), code: row.code, name: given || row.name }
    })
    .sort((x, y) => (x.code < y.code ? -1 : x.code > y.code ? 1 : 0))
}

// The accounts that keep the statement sheet of the imported books (their ids)
export async function selectAccountsWithSheet(organizationId: string) {
  const rows = await prisma.books_account_sheets.findMany({ where: { organization_id: BigInt(organizationId) }, select: { account_id: true } })
  return new Set(rows.map((row) => row.account_id.toString()))
}

// The statement sheet of one account, as the imported books had it: rows of cells (null: none is kept)
export async function selectAccountSheet(organizationId: string, accountId: string) {
  const row = await prisma.books_account_sheets.findUnique({ where: { organization_id_account_id: { organization_id: BigInt(organizationId), account_id: BigInt(accountId) } }, select: { rows: true } })
  return row ? (row.rows as (string | number | null)[][]) : null
}

// One of the admin's own notes that the screens show inside their sentences (null: none)
export async function selectScreenNote(organizationId: string, key: string) {
  return (await prisma.books_screen_notes.findUnique({ where: { organization_id_key: { organization_id: BigInt(organizationId), key } }, select: { text: true } }))?.text ?? null
}

// The first day a fee was charged on a site cost (null: never)
export async function selectFirstFeeDay(organizationId: string) {
  const first = await prisma.books_entries.aggregate({ where: { organization_id: BigInt(organizationId), fee_amount: { not: null }, reversal_of_id: null, reversed_at: null }, _min: { entry_date: true } })
  return first._min.entry_date === null ? null : dateOnly(first._min.entry_date)
}

// The projects' own accounts that paid the company otherwise than as a fee in the dates: a transfer out of the
// account that is not a fee (the imported books name such a line "Transfer out: ...", and say so when it is a fee).
// The accounts' ids.
export async function selectProjectAccountsThatPaid(organizationId: string, range: Range) {
  const rows = await prisma.$queryRaw<{ id: bigint }[]>`
    SELECT DISTINCT a.id
    FROM books_entry_lines l
    JOIN books_accounts a ON a.id = l.account_id
    JOIN books_entries e ON e.id = l.entry_id
    WHERE l.organization_id = ${BigInt(organizationId)} AND a.kind = 'money' AND a.project_id IS NOT NULL AND l.credit > 0
      AND e.reversal_of_id IS NULL AND e.reversed_at IS NULL
      AND ((e.source_counted = 'moved' AND e.source_label ILIKE 'Transfer out%' AND e.source_label NOT ILIKE '%fee%') OR (e.source_counted IS NULL AND e.kind = 'transfer'))
      ${range.from ? Prisma.sql`AND e.entry_date >= ${dateInput(range.from)}` : Prisma.empty}
      ${range.to ? Prisma.sql`AND e.entry_date <= ${dateInput(range.to)}` : Prisma.empty}
    ORDER BY a.id`
  return rows.map((row) => row.id.toString())
}

// The projects that have a line with someone on it (a client, a supplier, an employee or a typed name): the
// "Project" pickers of the people screens list these, as the imported books do. The projects' ids.
export async function selectProjectsWithPeople(organizationId: string) {
  const rows = await prisma.books_entries.findMany({
    where: {
      organization_id: BigInt(organizationId),
      is_mirror: false,
      reversal_of_id: null,
      reversed_at: null,
      project_id: { not: null },
      OR: [{ client_id: { not: null } }, { supplier_id: { not: null } }, { employee_id: { not: null } }, { partner_id: { not: null } }, { counterparty_name: { not: null } }],
    },
    distinct: ['project_id'],
    select: { project_id: true },
  })
  return rows.map((row) => row.project_id!.toString())
}

// The small corrections of a month's money in and money out that the imported books state, per month (YYYY-MM)
export async function selectMonthCorrections(organizationId: string) {
  const rows = await prisma.books_month_corrections.findMany({ where: { organization_id: BigInt(organizationId) }, select: { month: true, money_in: true, money_out: true } })
  return new Map(rows.map((row) => [row.month.toISOString().slice(0, 7), { in: cents(row.money_in), out: cents(row.money_out) }]))
}

export async function selectProjects(organizationId: string, ids: string[]) {
  if (ids.length === 0) return []
  const rows = await prisma.projects.findMany({
    where: { organization_id: BigInt(organizationId), id: { in: ids.map((id) => BigInt(id)) } },
    select: { id: true, name: true, nextudio_share_percent: true, clients_projects_client_idToclients: { select: { name: true } } },
    orderBy: { name: 'asc' },
  })
  return rows.map((row) => ({ id: row.id.toString(), name: row.name, client_name: row.clients_projects_client_idToclients?.name ?? null, fee_percent: row.nextudio_share_percent.toFixed(2) }))
}

// Every line of one account between two dates, oldest first, with what its entry says
export async function selectAccountLines(organizationId: string, accountId: string, range: Range) {
  const rows = await prisma.books_entry_lines.findMany({
    where: {
      organization_id: BigInt(organizationId),
      account_id: BigInt(accountId),
      entry: { entry_date: { ...(range.from ? { gte: dateInput(range.from) } : {}), ...(range.to ? { lte: dateInput(range.to) } : {}) } },
    },
    include: {
      entry: {
        select: {
          id: true, entry_date: true, kind: true, description: true, external_ref: true, counterparty_name: true, reversal_of_id: true, reversed_at: true, source_label: true, source_part: true, import_source: true, fee_amount: true,
          project_id: true, client_id: true, supplier_id: true, employee_id: true,
          category: { select: { name: true } }, voucher: { select: { voucher_number: true } }, children: { select: { fee_amount: true, reversed_at: true, reversal_of_id: true } },
        },
      },
    },
    orderBy: [{ entry: { entry_date: 'asc' } }, { entry_id: 'asc' }, { id: 'asc' }],
  })
  // the names behind the lines: the project, and who paid or was paid
  const org = BigInt(organizationId)
  // the account on the other side of each entry: of its other lines, the one with the largest amount
  const otherLines = await prisma.books_entry_lines.findMany({
    where: { organization_id: org, entry_id: { in: [...new Set(rows.map((row) => row.entry_id))] }, account_id: { not: BigInt(accountId) } },
    select: { entry_id: true, debit: true, credit: true, account: { select: { code: true, name: true, kind: true, project_id: true } } },
    orderBy: { id: 'asc' },
  })
  const otherSide = new Map<string, { size: number; account: (typeof otherLines)[number]['account'] }>()
  for (const line of otherLines) {
    const size = Math.abs(cents(line.debit) - cents(line.credit))
    const best = otherSide.get(line.entry_id.toString())
    if (!best || size > best.size) otherSide.set(line.entry_id.toString(), { size, account: line.account })
  }
  const idsOf = (pick: (row: (typeof rows)[number]) => bigint | null) => [...new Set(rows.map(pick).filter((id): id is bigint => id !== null))]
  const [projects, clients, suppliers, employees] = await Promise.all([
    prisma.projects.findMany({ where: { organization_id: org, id: { in: idsOf((row) => row.entry.project_id) } }, select: { id: true, name: true } }),
    prisma.clients.findMany({ where: { organization_id: org, id: { in: idsOf((row) => row.entry.client_id) } }, select: { id: true, name: true } }),
    prisma.suppliers.findMany({ where: { organization_id: org, id: { in: idsOf((row) => row.entry.supplier_id) } }, select: { id: true, name: true } }),
    prisma.employees.findMany({ where: { organization_id: org, id: { in: idsOf((row) => row.entry.employee_id) } }, select: { id: true, full_name: true } }),
  ])
  const named = <T extends { id: bigint }>(list: T[], name: (row: T) => string) => new Map(list.map((row) => [row.id.toString(), name(row)]))
  const names = { projects: named(projects, (row) => row.name), clients: named(clients, (row) => row.name), suppliers: named(suppliers, (row) => row.name), employees: named(employees, (row) => row.full_name) }
  const nameOf = (map: Map<string, string>, id: bigint | null) => (id === null ? null : (map.get(id.toString()) ?? null))
  return rows.map((row) => ({
    project_name: nameOf(names.projects, row.entry.project_id),
    other_account: ((other) => (other ? { code: other.code, name: other.name, kind: other.kind, of_project: other.project_id !== null } : null))(otherSide.get(row.entry_id.toString())?.account),
    // 'history': a line of the imported year; 'typed': a line typed into those books afterwards; empty: made here
    source_part: row.entry.source_part,
    // the name the imported books gave the line (empty for a line made here)
    source_label: row.entry.source_label,
    // the type an imported line had in the books it came from (its label above is the name the dashboard counts it under)
    source_type: row.entry.source_part !== null ? (row.entry.import_source?.match(/^[^:]*: (.+)$/s)?.[1] ?? null) : null,
    project_id: row.entry.project_id === null ? null : row.entry.project_id.toString(),
    party: nameOf(names.clients, row.entry.client_id) ?? nameOf(names.suppliers, row.entry.supplier_id) ?? nameOf(names.employees, row.entry.employee_id) ?? row.entry.counterparty_name,
    // how the line is named: its category, or the name the imported books gave it
    type: row.entry.category?.name ?? row.entry.source_label ?? null,
    // the fee charged on a site cost, wherever it is written (whole cents; 0: none)
    fee_charged: row.entry.kind !== 'money_out' ? 0 : row.entry.fee_amount !== null ? cents(row.entry.fee_amount) : row.entry.children.filter((child) => child.reversed_at === null && child.reversal_of_id === null).reduce((sum, child) => sum + cents(child.fee_amount ?? 0), 0),
    line_id: row.id.toString(),
    entry_id: row.entry.id.toString(),
    entry_date: dateOnly(row.entry.entry_date),
    kind: row.entry.kind,
    description: row.entry.description,
    category_name: row.entry.category?.name ?? null,
    reference: row.entry.voucher?.voucher_number ?? row.entry.external_ref,
    who: row.entry.counterparty_name,
    reversed: row.entry.reversed_at !== null,
    is_reversal: row.entry.reversal_of_id !== null,
    debit: cents(row.debit),
    credit: cents(row.credit),
  }))
}

// ---- to collect ----

export async function selectInvoicesToCollect(organizationId: string) {
  const rows = await prisma.$queryRaw<{ id: bigint; invoice_number: string; previous_number: string | null; title: string; invoice_date: Date; due_date: Date | null; total: Prisma.Decimal; paid: Prisma.Decimal; client_name: string | null; project_id: bigint | null; project_name: string | null; invoice_type: string; is_retention: boolean; paid_before: Prisma.Decimal; written_off: Prisma.Decimal }[]>`
    SELECT i.id, i.invoice_number, i.previous_number, i.title, i.invoice_date, i.due_date, i.total, i.invoice_type, i.is_retention, i.paid_before, i.written_off, c.name AS client_name, i.project_id, p.name AS project_name,
           coalesce((SELECT sum(amount) FROM payments WHERE payments.invoice_id = i.id AND payments.cancelled_at IS NULL), 0) AS paid
    FROM invoices i
    JOIN clients c ON c.id = i.client_id
    LEFT JOIN projects p ON p.id = i.project_id
    WHERE i.organization_id = ${BigInt(organizationId)}
    ORDER BY i.invoice_date, i.id`
  return rows.map((row) => ({
    id: row.id.toString(),
    invoice_number: row.invoice_number,
    previous_number: row.previous_number,
    title: row.title,
    invoice_date: dateOnly(row.invoice_date),
    due_date: row.due_date === null ? null : dateOnly(row.due_date),
    client_name: row.client_name,
    project_id: row.project_id === null ? null : row.project_id.toString(),
    project_name: row.project_name,
    total: cents(row.total),
    // payments recorded in the app, plus what was paid before it
    paid: cents(row.paid) + cents(row.paid_before),
    written_off: cents(row.written_off),
    kind: (row.is_retention ? 'retention' : row.invoice_type === 'client_funds' ? 'site_works' : 'normal') as 'normal' | 'retention' | 'site_works',
  }))
}

export async function selectOpenItems(organizationId: string) {
  const org = BigInt(organizationId)
  const rows = await prisma.books_open_items.findMany({ where: { organization_id: org }, orderBy: [{ as_of: 'asc' }, { id: 'asc' }] })
  const collected = await prisma.books_entries.groupBy({
    by: ['open_item_id'],
    where: { organization_id: org, open_item_id: { not: null }, reversal_of_id: null, reversed_at: null },
    _sum: { amount: true },
  })
  const collectedOf = new Map(collected.map((row) => [row.open_item_id!.toString(), cents(row._sum.amount ?? 0)]))
  const pick = (ids: (bigint | null)[]) => [...new Set(ids.filter((id): id is bigint => id !== null))]
  const [clients, projects] = await Promise.all([
    prisma.clients.findMany({ where: { organization_id: org, id: { in: pick(rows.map((r) => r.client_id)) } }, select: { id: true, name: true } }),
    prisma.projects.findMany({ where: { organization_id: org, id: { in: pick(rows.map((r) => r.project_id)) } }, select: { id: true, name: true } }),
  ])
  const nameOf = (list: { id: bigint; name: string }[], id: bigint | null) => (id === null ? null : list.find((row) => row.id === id)?.name ?? null)
  return rows.map((row) => ({
    id: row.id.toString(),
    external_ref: row.external_ref,
    description: row.description,
    as_of: dateOnly(row.as_of),
    client_id: row.client_id === null ? null : row.client_id.toString(),
    client_name: nameOf(clients, row.client_id),
    project_id: row.project_id === null ? null : row.project_id.toString(),
    project_name: nameOf(projects, row.project_id),
    amount_open: cents(row.amount_open),
    collected: collectedOf.get(row.id.toString()) ?? 0,
    cancelled: row.cancelled_at !== null,
    cancel_reason: row.cancel_reason,
    imported: row.import_batch_id !== null,
  }))
}

export async function insertOpenItem(organizationId: string, input: { description: string; external_ref: string; amount_open: number; as_of: string; client_id: string | null; project_id: string | null }) {
  const row = await prisma.books_open_items.create({
    data: {
      organization_id: BigInt(organizationId),
      description: input.description,
      external_ref: input.external_ref,
      amount_open: input.amount_open,
      as_of: dateInput(input.as_of),
      client_id: input.client_id === null ? null : BigInt(input.client_id),
      project_id: input.project_id === null ? null : BigInt(input.project_id),
    },
    select: { id: true },
  })
  return row.id.toString()
}

// cancelled_at = now() is the database server's clock
export async function updateOpenItemCancelled(organizationId: string, id: string, userId: string, reason: string) {
  return prisma.$executeRaw`
    UPDATE books_open_items SET cancelled_at = now(), cancelled_by = ${BigInt(userId)}, cancel_reason = ${reason}
    WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)} AND cancelled_at IS NULL`
}

// ---- suppliers and employees ----

// What Books paid each supplier or employee (live money-out entries), with how many payments and the last date.
// A line the import marked as shown on another account too is left out: that money is counted on its other account.
export async function selectPaidTotals(organizationId: string, who: 'supplier_id' | 'employee_id', range: Range, projectId: string | null = null) {
  const rows = await prisma.books_entries.groupBy({
    by: [who],
    where: {
      organization_id: BigInt(organizationId),
      kind: 'money_out',
      // money the import shows on two accounts counts once
      is_mirror: false,
      reversal_of_id: null,
      reversed_at: null,
      [who]: { not: null },
      ...(projectId ? { project_id: BigInt(projectId) } : {}),
      entry_date: { ...(range.from ? { gte: dateInput(range.from) } : {}), ...(range.to ? { lte: dateInput(range.to) } : {}) },
    },
    _sum: { amount: true },
    _count: { _all: true },
    _max: { entry_date: true },
  })
  return new Map(
    rows.map((row) => [
      (row[who] as bigint).toString(),
      { paid: cents(row._sum.amount ?? 0), payments: row._count._all, last_paid: row._max.entry_date ? dateOnly(row._max.entry_date) : null },
    ])
  )
}

// The names of the projects each supplier was paid for in these dates
export async function selectSupplierProjects(organizationId: string, range: Range) {
  const org = BigInt(organizationId)
  const paid = await prisma.books_entries.findMany({
    where: {
      organization_id: org,
      kind: 'money_out',
      is_mirror: false,
      reversal_of_id: null,
      reversed_at: null,
      supplier_id: { not: null },
      project_id: { not: null },
      entry_date: { ...(range.from ? { gte: dateInput(range.from) } : {}), ...(range.to ? { lte: dateInput(range.to) } : {}) },
    },
    distinct: ['supplier_id', 'project_id'],
    select: { supplier_id: true, project_id: true },
  })
  const names = new Map((await prisma.projects.findMany({ where: { organization_id: org }, select: { id: true, name: true } })).map((row) => [row.id.toString(), row.name]))
  const projects = new Map<string, string[]>()
  for (const row of paid) {
    const name = names.get(row.project_id!.toString())
    if (name) projects.set(row.supplier_id!.toString(), [...(projects.get(row.supplier_id!.toString()) ?? []), name])
  }
  return projects
}

export async function selectSuppliers(organizationId: string) {
  const rows = await prisma.suppliers.findMany({ where: { organization_id: BigInt(organizationId) }, select: { id: true, name: true, trade: true, phone: true, notes: true, is_active: true }, orderBy: { name: 'asc' } })
  return rows.map((row) => ({ ...row, id: row.id.toString() }))
}

export async function insertSupplier(organizationId: string, input: { name: string; trade: string | null; phone: string | null; notes?: string | null }) {
  const row = await prisma.suppliers.create({ data: { organization_id: BigInt(organizationId), ...input }, select: { id: true } })
  return row.id.toString()
}

export async function selectEmployees(organizationId: string) {
  const rows = await prisma.employees.findMany({
    where: { organization_id: BigInt(organizationId) },
    select: { id: true, full_name: true, position: true, monthly_salary: true, is_active: true, kind: true },
    orderBy: { full_name: 'asc' },
  })
  return rows.map((row) => ({ id: row.id.toString(), full_name: row.full_name, position: row.position, monthly_salary: moneyText(row.monthly_salary), is_active: row.is_active, kind: row.kind }))
}

export async function selectSalaryEntry(db: Db, organizationId: string, reference: string) {
  return db.books_entries.findFirst({ where: { organization_id: BigInt(organizationId), external_ref: reference, reversal_of_id: null, reversed_at: null }, select: { id: true } })
}

// The one active money-out category that posts to a staff-cost account, if there is exactly one
export async function selectStaffCategories(organizationId: string) {
  const rows = await prisma.books_categories.findMany({
    where: { organization_id: BigInt(organizationId), direction: 'out', is_active: true, account: { kind: 'expense', report_group: 'staff' } },
    select: { id: true },
  })
  return rows.map((row) => row.id.toString())
}

export async function countUnmatchedStatementLines(organizationId: string) {
  return prisma.books_statement_lines.count({ where: { organization_id: BigInt(organizationId), status: 'unmatched' } })
}
