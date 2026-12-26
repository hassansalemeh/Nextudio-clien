import { Prisma } from '../../../generated/prisma/client'
import { HttpError } from '../../../shared'
import { updatePaymentCancelled } from '../../payments/payments.repository'
import { updateReceiptCancelled } from '../../receipts/receipts.repository'
import { dateInput, dateOnly } from '../books.shared'
import { reverseBooksEntryForPayment } from '../payment-hook'
import type { CheckRow } from './checks'
import { csvRecords } from './projectMap'
import { type ExportData, key, usd } from './workbook'

// The invoices of the export, loaded into the app's own invoices table (never a second table):
// - the "Invoices" sheet says which invoices exist, their kind, total, what was paid, written off and still open;
// - the "Wave invoices" and "Wave invoice lines" sheets give the lines, discount, VAT, due date and terms.
// Nothing is posted: the money of these invoices is already in the imported ledger. What was paid is kept on the
// invoice as "paid before the app", so open = total - paid before - written off, exactly the export's own figure.
// An invoice whose number the company already has is left as it is.
//
// Two invoices of the export under one number: the import never chooses by itself which one keeps it. The admin's
// decision comes from the invoice numbers file (see parseInvoiceNumbers); the invoice that does not keep the number
// gets the next free number of the same series, worked out when the import runs, and keeps its previous number.
//
// An invoice of the export that the app already has under another number: the admin says so in the same file
// (its app_invoice column). The two are then ONE invoice, the app's own row, and the export's version wins: it takes
// the export's number, date, lines, total and what was paid, and keeps its own number as its previous number. Its
// links in the app (the estimate it came from, its project, its payments and receipts) stay. The app's payments on
// it stay too when together they are not more than what the export says was paid. When the export says nothing was
// paid, they are cancelled, never deleted, each with its receipt, and every one is listed before anything is loaded.

type Tx = Prisma.TransactionClient
type ExportInvoice = ExportData['invoices'][number]

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
const round2 = (value: number) => (Math.sign(value) * Math.round(Math.abs(value) * 100 + 1e-7)) / 100

// The invoice numbers file: a CSV kept with the admin's files, OUTSIDE the repository.
// Columns: invoice_no, wave_no, action, previous_number, note
// - invoice_no and wave_no name one invoice of the export's "Invoices" sheet (its "no" and "Wave no" columns).
// - action: keep (this invoice keeps the number) or renumber (it gets the next free number of the series).
// - previous_number: what a renumbered invoice keeps as its previous number (the shared number when left empty).
// - app_invoice (optional column): the number of the app's own invoice that is this same invoice.
export type InvoiceNumberRow = { line: number; number: string; waveNo: string; action: string; previous: string; appInvoice: string; note: string }
export type InvoiceNumberDecisions = { rows: InvoiceNumberRow[]; problems: string[] }

const NUMBER_COLUMNS = ['invoice_no', 'wave_no', 'action', 'previous_number', 'note']

export function parseInvoiceNumbers(text: string): InvoiceNumberDecisions {
  const records = csvRecords(text)
  const head = (records[0] ?? []).map((cell) => cell.trim().toLowerCase())
  const missing = NUMBER_COLUMNS.filter((column) => !head.includes(column))
  if (missing.length > 0) return { rows: [], problems: [`the invoice numbers file needs the columns ${NUMBER_COLUMNS.join(', ')} (missing: ${missing.join(', ')})`] }
  const cell = (cells: string[], column: string) => (cells[head.indexOf(column)] ?? '').trim()
  const rows = records.slice(1).map((cells, index) => ({ line: index + 2, number: cell(cells, 'invoice_no'), waveNo: cell(cells, 'wave_no'), action: cell(cells, 'action').toLowerCase(), previous: cell(cells, 'previous_number'), appInvoice: head.includes('app_invoice') ? cell(cells, 'app_invoice') : '', note: cell(cells, 'note') }))
  const problems: string[] = []
  const seen = new Set<string>()
  const apps = new Set<string>()
  for (const row of rows) {
    const label = `invoice numbers line ${row.line} ("${row.number}")`
    const waiting = /\b(ASK|PENDING)\b/.exec(row.note)?.[1]
    if (waiting) problems.push(`${label} still says ${waiting}: it waits for the admin's answer (then clear the note)`)
    else if (row.number === '') problems.push(`${label} has no invoice number`)
    else if (row.action !== 'keep' && row.action !== 'renumber') problems.push(`${label}: the action must be keep or renumber`)
    if (seen.has(`${key(row.number)}|${key(row.waveNo)}`)) problems.push(`${label}: this invoice is on two lines`)
    seen.add(`${key(row.number)}|${key(row.waveNo)}`)
    if (row.appInvoice !== '' && apps.has(key(row.appInvoice))) problems.push(`${label}: the app's invoice ${row.appInvoice} is named on two lines`)
    if (row.appInvoice !== '') apps.add(key(row.appInvoice))
  }
  return { rows, problems }
}

// The next free number after the highest one of the same series (the number without the counter at its end),
// with as many digits. `taken` holds the numbers already used, lower-cased. null when the number has no counter.
export function nextFreeNumber(number: string, taken: Set<string>): string | null {
  const match = /^(.*?)(\d+)$/.exec(number.trim())
  if (!match) return null
  const [, prefix, digits] = match
  let highest = 0
  for (const used of taken) {
    if (!used.startsWith(prefix.toLowerCase())) continue
    const counter = used.slice(prefix.length)
    if (/^\d+$/.test(counter)) highest = Math.max(highest, Number(counter))
  }
  return `${prefix}${String(highest + 1).padStart(digits.length, '0')}`
}

// The indexes of the invoices that share their number with another invoice of the export, number by number
function sharedNumbers(invoices: ExportInvoice[]) {
  const groups = new Map<string, number[]>()
  invoices.forEach((invoice, index) => groups.set(key(invoice.number), [...(groups.get(key(invoice.number)) ?? []), index]))
  return [...groups.values()].filter((indexes) => indexes.length > 1)
}

// The number each invoice of the export has in the app, read back from the app: its own, the new number of an
// invoice that was renumbered (found by its Wave number and its previous number), or "(2)" where the demo loaded
// two invoices under one number.
export async function loadedInvoiceNumbers(db: Tx, organizationId: string, data: ExportData): Promise<string[]> {
  const numbers = invoiceNumbers(data.invoices)
  const groups = sharedNumbers(data.invoices).filter((indexes) => new Set(indexes.map((index) => key(data.invoices[index].waveNo))).size === indexes.length)
  if (groups.length === 0) return numbers
  const rows = await db.invoices.findMany({
    where: { organization_id: BigInt(organizationId), OR: [{ invoice_number: { in: groups.map((indexes) => data.invoices[indexes[0]].number) } }, { previous_number: { not: null } }] },
    select: { invoice_number: true, previous_number: true, customer_ref: true },
  })
  for (const index of groups.flat()) {
    const invoice = data.invoices[index]
    const mine = rows.filter((row) => (row.customer_ref ?? '') === invoice.waveNo)
    const found = mine.find((row) => row.previous_number !== null) ?? mine.find((row) => key(row.invoice_number) === key(invoice.number))
    if (found) numbers[index] = found.invoice_number
  }
  return numbers
}

// The number each invoice is loaded under: its own, and "(2)", "(3)"... for a number the export uses twice
export function invoiceNumbers(invoices: ExportInvoice[]) {
  const seen = new Map<string, number>()
  return invoices.map((invoice) => {
    const count = (seen.get(key(invoice.number)) ?? 0) + 1
    seen.set(key(invoice.number), count)
    return count === 1 ? invoice.number : `${invoice.number} (${count})`
  })
}

// The Wave row (and its lines) of an invoice: by number and Wave number, or by number alone when the number is
// used once on both sheets (an invoice that shares its number never borrows the other one's detail)
function waveOf(data: ExportData, invoice: ExportInvoice) {
  const sameNumber = data.waveInvoices.filter((row) => key(row.number) === key(invoice.number))
  const wave = sameNumber.find((row) => key(row.waveNo) === key(invoice.waveNo)) ?? (sameNumber.length === 1 && data.invoices.filter((row) => key(row.number) === key(invoice.number)).length === 1 ? sameNumber[0] : undefined)
  if (!wave) return { wave: undefined, lines: [] }
  const lines = data.waveLines.filter((line) => key(line.number) === key(wave.number) && (sameNumber.length === 1 || key(line.waveNo) === key(wave.waveNo)))
  return { wave, lines: lines.sort((a, b) => a.line - b.line) }
}

// why the import cancels a payment of the app: the admin's own words
export const REPLACED_REASON = "Replaced by the admin's books"

// An invoice the app already had, now the one invoice of both
export type MergedInvoice = { appNumber: string; number: string; client: string; appTotal: number; total: number; paid: number; paymentsKept: number; paymentsKeptCents: number }
// A payment of the app that the import cancels (never deletes), with the receipt that goes with it
export type CancelledPayment = { id: string; date: string; amount: number; reason: string; method: string | null; invoice: string; appInvoice: string; client: string; receipt: string | null }
export type LoadedInvoices = { loaded: number; merged: MergedInvoice[]; cancelled: CancelledPayment[] }

export async function loadInvoices(
  tx: Tx,
  organizationId: string,
  data: ExportData,
  options: {
    lockedThrough: string
    createMissing: boolean
    allowPending?: boolean
    // the admin's decision for every number two invoices share
    decisions?: InvoiceNumberDecisions
    // with a client map: the app's client of a name of the export, and no other way to find or add a client
    clientIdOf?: (name: string) => bigint | undefined
    strictClients?: boolean
    // the app's user who cancels the app's payments that the export replaces (a cancelled payment names who did it)
    cancelledBy?: string | null
  },
  projectIds: Map<string, string | null>,
  problems: string[],
  notes: string[]
): Promise<LoadedInvoices> {
  const merged: MergedInvoice[] = []
  const cancelled: CancelledPayment[] = []
  if (data.invoices.length === 0) return { loaded: 0, merged, cancelled }
  const org = BigInt(organizationId)
  const numbers = invoiceNumbers(data.invoices)
  // Two different invoices under one number: which of them gets a new number is the admin's decision (the invoice
  // numbers file). Without a complete answer nothing is renumbered: the real import stops, and only the demo on a
  // throw-away database loads them, with "(2)".
  if (options.decisions && !options.allowPending) problems.push(...options.decisions.problems)
  const renumbered = new Map<number, string>()
  const unnamedPrevious = new Set<number>()
  const undecided: string[] = []
  for (const indexes of sharedNumbers(data.invoices)) {
    const number = data.invoices[indexes[0]].number
    const told = indexes.map((index) => (options.decisions?.rows ?? []).filter((row) => key(row.number) === key(number) && key(row.waveNo) === key(data.invoices[index].waveNo) && !/\b(ASK|PENDING)\b/.test(row.note)))
    const answered = told.every((rows) => rows.length === 1) && new Set(indexes.map((index) => key(data.invoices[index].waveNo))).size === indexes.length && told.filter((rows) => rows[0]?.action === 'keep').length === 1 && told.every((rows) => rows[0]?.action === 'keep' || rows[0]?.action === 'renumber')
    if (!answered) {
      undecided.push(number)
      continue
    }
    indexes.forEach((index, at) => {
      if (told[at][0].action === 'keep') numbers[index] = number
      else {
        renumbered.set(index, told[at][0].previous || number)
        if (!told[at][0].previous) unnamedPrevious.add(index)
      }
    })
  }
  if (undecided.length > 0 && !options.allowPending) problems.push(`${undecided.length} invoice number(s) are used by two different invoices in the export (${undecided.join(', ')}): PENDING the admin's decision on which one gets a new number (the invoice numbers file has no complete answer). The import does not renumber either by itself`)
  else if (undecided.length > 0) notes.push(`PENDING: ${undecided.length} invoice number(s) are shared by two invoices of the export (${undecided.join(', ')}): here the second is loaded with "(2)" after the number; the real import waits for the admin's decision`)

  // The invoices of the export that the app already has under another number (the admin's answer, in the invoice
  // numbers file): index of the export's invoice -> the app's own invoice
  const sameAs = new Map<number, { id: bigint; number: string; total: Prisma.Decimal; clientId: bigint; projectId: bigint | null }>()
  for (const row of (options.decisions?.rows ?? []).filter((row) => row.appInvoice !== '' && !/\b(ASK|PENDING)\b/.test(row.note))) {
    const label = `invoice numbers line ${row.line}`
    const named = [...data.invoices.keys()].filter((index) => key(data.invoices[index].number) === key(row.number) && (row.waveNo === '' || key(data.invoices[index].waveNo) === key(row.waveNo)))
    if (named.length !== 1) {
      problems.push(`${label}: ${named.length === 0 ? `the books have no invoice ${row.number}${row.waveNo === '' ? '' : ` with Wave number "${row.waveNo}"`}` : `the books have ${named.length} invoices ${row.number}: give the Wave number of the one meant`}`)
      continue
    }
    const app = await tx.invoices.findFirst({ where: { organization_id: org, invoice_number: { equals: row.appInvoice, mode: 'insensitive' } }, select: { id: true, invoice_number: true, total: true, client_id: true, project_id: true } })
    if (!app) {
      problems.push(`${label}: the app has no invoice ${row.appInvoice}`)
      continue
    }
    if (row.action === 'renumber' && data.invoices.some((invoice, index) => index !== named[0] && key(invoice.number) === key(app.invoice_number))) {
      problems.push(`${label}: the app's invoice ${app.invoice_number} gets a new number, but another invoice of the books has that number`)
      continue
    }
    sameAs.set(named[0], { id: app.id, number: app.invoice_number, total: app.total, clientId: app.client_id, projectId: app.project_id })
  }
  const mergedIds = [...sameAs.values()].map((app) => app.id)
  // the previous number of an app invoice that gets a new number is its own, unless the file names another
  for (const [index, app] of sameAs) if (unnamedPrevious.has(index)) renumbered.set(index, app.number)

  const existing = new Set((await tx.invoices.findMany({ where: { organization_id: org, invoice_number: { in: numbers }, id: { notIn: mergedIds } }, select: { invoice_number: true } })).map((row) => row.invoice_number))
  const clients = await tx.clients.findMany({ where: { organization_id: org }, select: { id: true, name: true } })
  const projects = await tx.projects.findMany({ where: { organization_id: org }, select: { id: true, client_id: true, location: true } })

  let loaded = 0
  let summarized = 0
  let differing = 0
  let datesGuessed = 0
  const missingClients = new Set<string>()
  // What the export says about one invoice, as the app keeps an invoice. null when it cannot be loaded (the reason
  // is then among the problems).
  const build = async (index: number) => {
    const invoice = data.invoices[index]
    const { wave, lines } = waveOf(data, invoice)

    const projectId = invoice.project ? (projectIds.get(invoice.project) ?? null) : null
    const project = projectId === null ? undefined : projects.find((row) => row.id.toString() === projectId)
    if (invoice.kind === 'site_works' && !project) {
      problems.push(`Invoices row ${invoice.row}: a site-works invoice needs a project of the app`)
      return null
    }
    // the client: through the client map when there is one; else by name, else the project's own client, else
    // added only when asked
    let clientId = invoice.client === '' ? project?.client_id : options.clientIdOf?.(invoice.client)
    if (clientId === undefined && !options.strictClients) clientId = clients.find((row) => key(row.name) === key(invoice.client))?.id ?? project?.client_id
    if (clientId === undefined && !options.strictClients && options.createMissing && invoice.client !== '') {
      const created = await tx.clients.create({ data: { organization_id: org, name: invoice.client }, select: { id: true, name: true } })
      clients.push(created)
      clientId = created.id
    }
    if (clientId === undefined) {
      missingClients.add(invoice.client)
      return null
    }

    // the date: the invoice's own, else its Wave row's, else the first day of the year it names, else the lock date
    let date = [invoice.date, wave?.date ?? ''].find(isDate)
    const dateGuessed = !date
    if (!date) {
      datesGuessed++
      date = /^\d{4}$/.test(invoice.date) ? `${invoice.date}-01-01` : options.lockedThrough
    }

    // The paper keeps its own lines, discount and VAT as the source wrote them, even when they do not add up to the
    // total the books count: the list and what is still to collect follow the books' total, the paper its lines.
    // An invoice without lines gets one line for its total.
    const items = lines.map((line) => ({ name: line.service, description: line.description || null, quantity: round2(line.quantity), unit_price: round2(line.price), vat: line.vat, cents: line.cents }))
    const hasPaper = wave !== undefined && items.length > 0 && wave.discount >= 0 && wave.vat >= 0
    const linesAgree =
      wave !== undefined &&
      items.length > 0 &&
      items.every((item) => Math.round(item.quantity * item.unit_price * 100) === item.cents) &&
      items.reduce((sum, item) => sum + item.cents, 0) === wave.subtotal &&
      wave.subtotal - wave.discount + wave.vat === invoice.total &&
      wave.discount >= 0 &&
      wave.vat >= 0
    if (!hasPaper) summarized++
    else if (!linesAgree) differing++
    const header = hasPaper ? { subtotal: wave.subtotal, discount: wave.discount, vat: wave.vat } : { subtotal: invoice.total, discount: 0, vat: 0 }

    return {
      invoice,
      clientId,
      fields: {
        client_id: clientId,
        project_id: projectId === null ? null : BigInt(projectId),
        invoice_type: invoice.kind === 'site_works' ? 'client_funds' : 'professional_services',
        is_retention: invoice.kind === 'retention',
        title: wave?.subject || 'Invoice',
        summary: wave?.subject || null,
        invoice_date: dateInput(date),
        due_date: wave && isDate(wave.due) ? dateInput(wave.due) : null,
        currency: 'USD',
        notes: wave?.notes || invoice.note || null,
        customer_ref: invoice.waveNo || null,
        subtotal: header.subtotal / 100,
        discount_type: 'fixed',
        discount_value: header.discount / 100,
        discount: header.discount / 100,
        vat: header.vat / 100,
        total: invoice.total / 100,
        paid_before: invoice.paid / 100,
        written_off: invoice.writtenOff / 100,
        client_name: wave?.billTo || invoice.client,
        client_email: wave?.email || null,
        project_location: project?.location ?? null,
      },
      rows: hasPaper ? items : [{ name: wave?.subject || 'Invoice', description: null, quantity: 1, unit_price: invoice.total / 100, vat: false }],
      // how the imported books show the invoice in their own list and on its paper, kept beside the invoice
      paper: {
        imported: true,
        wave_ref: invoice.waveNo || null,
        list_note: invoice.note || null,
        // a date that is not a full date (a year alone, or none) is shown as the source writes it
        date_label: isDate(invoice.date) ? null : invoice.date,
        // no date anywhere in the source: the paper prints what the source has, not the date the app had to pick
        date_guessed: dateGuessed,
        client_label: invoice.clientShown || null,
        memo: wave?.notes || null,
        discount_name: hasPaper && wave.discount > 0 ? wave.discountName || null : null,
      },
    }
  }
  type Built = NonNullable<Awaited<ReturnType<typeof build>>>
  const saveLines = async (invoiceId: bigint, built: Built) => {
    await tx.invoice_items.createMany({
      data: built.rows.map((item, position) => ({ invoice_id: invoiceId, position, name: item.name, description: item.description, quantity: item.quantity, unit: 'ls', unit_price: item.unit_price, vat: item.vat })),
    })
  }
  const create = async (index: number, number: string, previous: string | null) => {
    const built = await build(index)
    if (!built) return
    const created = await tx.invoices.create({ data: { organization_id: org, invoice_number: number, previous_number: previous, ...built.fields }, select: { id: true } })
    await saveLines(created.id, built)
    await tx.books_paper_details.create({ data: { organization_id: org, invoice_id: created.id, ...built.paper } })
    loaded++
  }

  // The app's own invoice becomes the export's version of it: one invoice, not two. Nothing of the app is deleted
  // but its lines, which the export's lines replace.
  const merge = async (index: number, number: string, previous: string | null) => {
    const app = sameAs.get(index)!
    const built = await build(index)
    if (!built) return
    const { invoice } = built
    const clientName = clients.find((row) => row.id === built.clientId)?.name ?? invoice.client
    const payments = await tx.payments.findMany({
      where: { organization_id: org, invoice_id: app.id, cancelled_at: null },
      select: { id: true, payment_date: true, amount: true, reason: true, method: true, receipts: { select: { id: true, receipt_number: true, cancelled_at: true } } },
      orderBy: [{ payment_date: 'asc' }, { id: 'asc' }],
    })
    const inApp = payments.reduce((sum, payment) => sum + Math.round(Number(payment.amount) * 100), 0)
    const label = `the app's invoice ${app.number} (${invoice.number} in the books)`
    let kept = payments
    if (inApp > invoice.paid && invoice.paid > 0) {
      problems.push(`${label}: the app has ${usd(inApp)} of payments on it and the books say ${usd(invoice.paid)} was paid. Which payment is cancelled is the admin's decision: cancel it in the app first`)
      return
    }
    if (inApp > invoice.paid) {
      // the books say nothing was paid: every payment of the app on it is cancelled, with its receipt, as the app
      // itself cancels a payment (the receipt first, then the payment's entry in Books if it has one, then the payment)
      kept = []
      for (const payment of payments) {
        const receipt = payment.receipts && payment.receipts.cancelled_at === null ? payment.receipts : null
        cancelled.push({ id: payment.id.toString(), date: dateOnly(payment.payment_date), amount: Number(payment.amount), reason: payment.reason, method: payment.method, invoice: number, appInvoice: app.number, client: clientName, receipt: receipt?.receipt_number ?? null })
        if (!options.cancelledBy) continue
        try {
          if (receipt) await updateReceiptCancelled(tx, receipt.id.toString(), options.cancelledBy, REPLACED_REASON)
          await reverseBooksEntryForPayment(tx, organizationId, payment.id.toString(), options.cancelledBy, REPLACED_REASON)
          await updatePaymentCancelled(tx, payment.id.toString(), options.cancelledBy, REPLACED_REASON)
        } catch (error) {
          if (!(error instanceof HttpError)) throw error
          problems.push(`${label}: its payment of ${usd(Math.round(Number(payment.amount) * 100))} on ${dateOnly(payment.payment_date)} cannot be cancelled: ${error.message}`)
        }
      }
    }
    const keptCents = kept.reduce((sum, payment) => sum + Math.round(Number(payment.amount) * 100), 0)
    await tx.invoices.update({
      where: { id: app.id },
      // what was paid: the app's own payments that stay, and the rest as "paid before the app"
      data: { invoice_number: number, previous_number: previous ?? app.number, ...built.fields, paid_before: (invoice.paid - keptCents) / 100 },
    })
    await tx.invoice_items.deleteMany({ where: { invoice_id: app.id } })
    await saveLines(app.id, built)
    await tx.books_paper_details.upsert({ where: { invoice_id: app.id }, create: { organization_id: org, invoice_id: app.id, ...built.paper }, update: built.paper })
    merged.push({ appNumber: app.number, number, client: clientName, appTotal: Math.round(Number(app.total) * 100), total: invoice.total, paid: invoice.paid, paymentsKept: kept.length, paymentsKeptCents: keptCents })
    if (app.clientId !== built.clientId) notes.push(`${label}: its client becomes "${clientName}", as the books say`)
    loaded++
  }

  // first the invoices the app already has under another number: each takes the number the books give it
  for (const index of sameAs.keys()) {
    if (renumbered.has(index)) continue
    if (existing.has(numbers[index])) problems.push(`Invoices row ${data.invoices[index].row}: the app's invoice ${sameAs.get(index)!.number} is this invoice, but the app has another invoice numbered ${numbers[index]}`)
    else await merge(index, numbers[index], null)
  }
  for (const index of data.invoices.keys()) if (!renumbered.has(index) && !sameAs.has(index) && !existing.has(numbers[index])) await create(index, numbers[index], null)

  // the invoices that do not keep their number, last: the next free number is worked out from every number the
  // company has by now, and from every number of the export
  let alreadyRenumbered = 0
  if (renumbered.size > 0) {
    const taken = new Set([...(await tx.invoices.findMany({ where: { organization_id: org }, select: { invoice_number: true } })).map((row) => row.invoice_number), ...data.invoices.map((invoice) => invoice.number)].map(key))
    for (const [index, previous] of renumbered) {
      const invoice = data.invoices[index]
      if (await tx.invoices.findFirst({ where: { organization_id: org, previous_number: previous, customer_ref: invoice.waveNo || null }, select: { id: true } })) {
        alreadyRenumbered++
        continue
      }
      const next = nextFreeNumber(invoice.number, taken)
      if (next === null) {
        problems.push(`Invoices row ${invoice.row}: the number has no counter at its end, so the next free number cannot be worked out`)
        continue
      }
      taken.add(key(next))
      if (sameAs.has(index)) await merge(index, next, previous)
      else await create(index, next, previous)
      notes.push(`by the admin's decision the invoice ${previous} (Invoices row ${invoice.row}) is loaded as ${next}, the next free number; its previous number is kept on it`)
    }
  }

  if (missingClients.size > 0 && options.strictClients) {
    problems.push(`${missingClients.size} client name(s) of the export's invoices are not in the client map: ${[...missingClients].map((name) => `"${name}"`).join(', ')}. Add a line for each`)
  } else if (missingClients.size > 0) {
    problems.push(`${missingClients.size} client(s) of the export's invoices are not in the app: ${[...missingClients].map((name) => `"${name}"`).join(', ')}. Add them, or run with --create-missing-projects`)
  }
  if (alreadyRenumbered > 0) notes.push(`${alreadyRenumbered} renumbered invoice(s) were already in the app and were left as they are`)
  if (existing.size > 0) notes.push(`${existing.size} invoice(s) of the export were already in the app under the same number and were left as they are`)
  if (summarized > 0) notes.push(`${summarized} invoice(s) have no lines in the export: each was loaded with one line for its total`)
  if (differing > 0) notes.push(`${differing} invoice(s) have lines that do not add up to the total the books count: the paper keeps its lines, the books their total`)
  if (datesGuessed > 0) notes.push(`${datesGuessed} invoice(s) have no full date in the export: the first day of the year they name, or the lock date, was used`)
  for (const row of merged) {
    notes.push(`the app's invoice ${row.appNumber} and the books' ${row.number} are one invoice: it keeps its place in the app and takes the books' number, date, lines and total (${usd(row.total)}${row.appTotal === row.total ? '' : `, the app said ${usd(row.appTotal)}`}); paid ${usd(row.paid)}${row.paymentsKept > 0 ? `, of which ${row.paymentsKept} payment(s) of the app (${usd(row.paymentsKeptCents)}) stay` : ''}`)
  }
  if (cancelled.length > 0 && !options.cancelledBy) problems.push(`${cancelled.length} payment(s) of the app are to be cancelled (listed below): name the app's user who cancels them with --cancelled-by <login email>`)
  return { loaded, merged, cancelled }
}

// What the export says is still open on each invoice, against what the app's invoices say from the imported
// facts alone (total - paid before - written off - the app's own payments that were already there at the import,
// on an invoice the app had before), so a payment recorded later never makes this differ.
export async function invoiceChecks(db: Tx, organizationId: string, data: ExportData, importedAt: Date): Promise<CheckRow[]> {
  if (data.invoices.length === 0) return []
  const numbers = await loadedInvoiceNumbers(db, organizationId, data)
  const rows = await db.invoices.findMany({
    where: { organization_id: BigInt(organizationId), invoice_number: { in: numbers } },
    select: { invoice_number: true, total: true, paid_before: true, written_off: true, payments: { where: { cancelled_at: null, created_at: { lt: importedAt } }, select: { amount: true } } },
  })
  const cents = (value: Prisma.Decimal) => Math.round(Number(value) * 100)
  const open = new Map(rows.map((row) => [key(row.invoice_number), Math.max(cents(row.total) - cents(row.paid_before) - cents(row.written_off) - row.payments.reduce((sum, payment) => sum + cents(payment.amount), 0), 0)]))
  const total = new Map(rows.map((row) => [key(row.invoice_number), cents(row.total)]))
  const differences = (label: string, books: Map<string, number>, wanted: (invoice: ExportInvoice) => number) =>
    data.invoices
      .map((invoice, index) => ({ row: invoice.row, number: numbers[index], cents: wanted(invoice) }))
      .filter((invoice) => (books.get(key(invoice.number)) ?? -1) !== invoice.cents)
      .map((invoice) => `Invoices row ${invoice.row}: the export says ${label} ${usd(invoice.cents)}, the app says ${books.has(key(invoice.number)) ? usd(books.get(key(invoice.number))!) : 'no such invoice'}`)
  const check = (name: string, label: string, books: Map<string, number>, wanted: (invoice: ExportInvoice) => number): CheckRow => {
    const list = differences(label, books, wanted)
    return { check: name, workbook: `${data.invoices.length} agree`, books: `${data.invoices.length - list.length} agree`, ok: list.length === 0, required: true, differences: list }
  }
  const wantedOpen = data.invoices.reduce((sum, invoice) => sum + invoice.open, 0)
  const booksOpen = numbers.reduce((sum, number) => sum + (open.get(key(number)) ?? 0), 0)
  return [
    check('total of each invoice', 'a total of', total, (invoice) => invoice.total),
    check('still to collect on each invoice', 'still open', open, (invoice) => invoice.open),
    { check: 'still to collect on all invoices', workbook: usd(wantedOpen), books: usd(booksOpen), ok: wantedOpen === booksOpen, required: true },
  ]
}
