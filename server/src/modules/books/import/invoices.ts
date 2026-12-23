import { Prisma } from '../../../generated/prisma/client'
import { dateInput } from '../books.shared'
import type { CheckRow } from './checks'
import { type ExportData, key, usd } from './workbook'

// The invoices of the export, loaded into the app's own invoices table (never a second table):
// - the "Invoices" sheet says which invoices exist, their kind, total, what was paid, written off and still open;
// - the "Wave invoices" and "Wave invoice lines" sheets give the lines, discount, VAT, due date and terms.
// Nothing is posted: the money of these invoices is already in the imported ledger. What was paid is kept on the
// invoice as "paid before the app", so open = total - paid before - written off, exactly the export's own figure.
// An invoice whose number the company already has is left as it is.

type Tx = Prisma.TransactionClient
type ExportInvoice = ExportData['invoices'][number]

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
const round2 = (value: number) => (Math.sign(value) * Math.round(Math.abs(value) * 100 + 1e-7)) / 100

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

export async function loadInvoices(
  tx: Tx,
  organizationId: string,
  data: ExportData,
  options: { lockedThrough: string; createMissing: boolean; allowPending?: boolean },
  projectIds: Map<string, string | null>,
  problems: string[],
  notes: string[]
) {
  if (data.invoices.length === 0) return 0
  const org = BigInt(organizationId)
  const numbers = invoiceNumbers(data.invoices)
  const repeated = numbers.filter((number, index) => number !== data.invoices[index].number).length
  // Two different invoices under one number: which of them gets a new number is the admin's decision, and the import
  // never renumbers an invoice by itself. Only the demo on a throw-away database loads them, with "(2)".
  const shared = [...new Set(numbers.map((number, index) => (number !== data.invoices[index].number ? data.invoices[index].number : null)).filter((number): number is string => number !== null))]
  if (repeated > 0 && !options.allowPending) problems.push(`${shared.length} invoice number(s) are used by two different invoices in the export (${shared.join(', ')}): PENDING the admin's decision on which one gets a new number. The import does not renumber either`)
  else if (repeated > 0) notes.push(`PENDING: ${repeated} invoice(s) share a number with another one in the export (${shared.join(', ')}): here they are loaded with "(2)" after the number; the real import waits for the admin's decision`)

  const existing = new Set((await tx.invoices.findMany({ where: { organization_id: org, invoice_number: { in: numbers } }, select: { invoice_number: true } })).map((row) => row.invoice_number))
  const clients = await tx.clients.findMany({ where: { organization_id: org }, select: { id: true, name: true } })
  const projects = await tx.projects.findMany({ where: { organization_id: org }, select: { id: true, client_id: true, location: true } })

  let loaded = 0
  let summarized = 0
  let datesGuessed = 0
  const missingClients = new Set<string>()
  for (const [index, invoice] of data.invoices.entries()) {
    const number = numbers[index]
    if (existing.has(number)) continue
    const { wave, lines } = waveOf(data, invoice)

    const projectId = invoice.project ? (projectIds.get(invoice.project) ?? null) : null
    const project = projectId === null ? undefined : projects.find((row) => row.id.toString() === projectId)
    if (invoice.kind === 'site_works' && !project) {
      problems.push(`Invoices row ${invoice.row}: a site-works invoice needs a project of the app`)
      continue
    }
    // the client: by name, else the project's own client, else added only when asked
    let clientId = clients.find((row) => key(row.name) === key(invoice.client))?.id ?? project?.client_id
    if (clientId === undefined && options.createMissing && invoice.client !== '') {
      const created = await tx.clients.create({ data: { organization_id: org, name: invoice.client }, select: { id: true, name: true } })
      clients.push(created)
      clientId = created.id
    }
    if (clientId === undefined) {
      missingClients.add(invoice.client)
      continue
    }

    // the date: the invoice's own, else its Wave row's, else the first day of the year it names, else the lock date
    let date = [invoice.date, wave?.date ?? ''].find(isDate)
    if (!date) {
      datesGuessed++
      date = /^\d{4}$/.test(invoice.date) ? `${invoice.date}-01-01` : options.lockedThrough
    }

    // The lines are kept when they add up to the invoice exactly; otherwise one line carries the total
    const items = lines.map((line) => ({ name: line.service || 'Item', description: line.description || null, quantity: round2(line.quantity), unit_price: round2(line.price), vat: line.vat, cents: line.cents }))
    const linesAgree =
      wave !== undefined &&
      items.length > 0 &&
      items.every((item) => Math.round(item.quantity * item.unit_price * 100) === item.cents) &&
      items.reduce((sum, item) => sum + item.cents, 0) === wave.subtotal &&
      wave.subtotal - wave.discount + wave.vat === invoice.total &&
      wave.discount >= 0 &&
      wave.vat >= 0
    if (!linesAgree) summarized++
    const header = linesAgree ? { subtotal: wave.subtotal, discount: wave.discount, vat: wave.vat } : { subtotal: invoice.total, discount: 0, vat: 0 }

    const created = await tx.invoices.create({
      data: {
        organization_id: org,
        invoice_number: number,
        client_id: clientId,
        project_id: projectId === null ? null : BigInt(projectId),
        invoice_type: invoice.kind === 'site_works' ? 'client_funds' : 'professional_services',
        is_retention: invoice.kind === 'retention',
        title: wave?.subject || 'Invoice',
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
      select: { id: true },
    })
    const rows = linesAgree ? items : [{ name: wave?.subject || 'Invoice', description: null, quantity: 1, unit_price: invoice.total / 100, vat: false }]
    await tx.invoice_items.createMany({
      data: rows.map((item, position) => ({ invoice_id: created.id, position, name: item.name, description: item.description, quantity: item.quantity, unit: 'ls', unit_price: item.unit_price, vat: item.vat })),
    })
    loaded++
  }

  if (missingClients.size > 0) {
    problems.push(`${missingClients.size} client(s) of the export's invoices are not in the app: ${[...missingClients].map((name) => `"${name}"`).join(', ')}. Add them, or run with --create-missing-projects`)
  }
  if (existing.size > 0) notes.push(`${existing.size} invoice(s) of the export were already in the app under the same number and were left as they are`)
  if (summarized > 0) notes.push(`${summarized} invoice(s) have no lines in the export, or lines that do not add up to the invoice: each was loaded with one line for its total`)
  if (datesGuessed > 0) notes.push(`${datesGuessed} invoice(s) have no full date in the export: the first day of the year they name, or the lock date, was used`)
  return loaded
}

// What the export says is still open on each invoice, against what the app's invoices say from the imported
// facts alone (total - paid before - written off), so a payment recorded later never makes this differ.
export async function invoiceChecks(db: Tx, organizationId: string, data: ExportData): Promise<CheckRow[]> {
  if (data.invoices.length === 0) return []
  const numbers = invoiceNumbers(data.invoices)
  const rows = await db.invoices.findMany({
    where: { organization_id: BigInt(organizationId), invoice_number: { in: numbers } },
    select: { invoice_number: true, total: true, paid_before: true, written_off: true },
  })
  const cents = (value: Prisma.Decimal) => Math.round(Number(value) * 100)
  const open = new Map(rows.map((row) => [key(row.invoice_number), Math.max(cents(row.total) - cents(row.paid_before) - cents(row.written_off), 0)]))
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
