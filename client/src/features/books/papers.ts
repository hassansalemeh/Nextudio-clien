import type { CompanyDetails } from './types'

// Invoices and estimates as the Books screens write and print them. One shape for both: the paper.

export type PaperLine = { service: string; description: string; quantity: number; unit_price: number; vat: boolean }
export type PaperDiscount = { name: string; amount: number; type: '$' | '%' } | null

// A paper as the server keeps it
export type Paper = {
  id: string
  kind: 'invoice' | 'estimate'
  number: string
  summary: string
  client: string
  email: string
  phone: string
  po: string
  date: string
  due: string
  project_id: string | null
  project_name: string | null
  items: PaperLine[]
  discount: PaperDiscount
  subtotal: number
  discount_amount: number
  vat: number
  total: number
  paid: number
  written_off: number
  open: number
  memo: string
  footer: string
  intro: string
  pterms: string
  tline: string
  notes: string
  excl: string
  accept: boolean
  crep: string
  ctitle: string
  nrep: string
  ntitle: string
  signature: string | null
  status: string | null
  invoice_number: string | null
}

export type PaperDefaults = { number: string; memo: string; footer: string; nrep: string; ntitle: string; signer: string; signature: string | null; vat_rate: number; vat_number: string }

export type InvoiceRow = {
  id: string
  invoice_number: string
  invoice_date: string
  client_name: string | null
  project_id: string | null
  project_name: string | null
  total: string
  paid: string
  written_off: string
  to_collect: string
  kind: 'normal' | 'retention' | 'site_works'
  wave_ref: string | null
  client_label: string | null
  note: string | null
  date_label: string
  phone: string | null
  is_fee: boolean
  can_delete: boolean
}
export type OpenItemRow = { id: string; external_ref: string; description: string; project_name: string | null; client_name: string | null; as_of: string; amount_open: string; collected: string; to_collect: string; cancelled: boolean }
export type InvoiceList = { invoices: InvoiceRow[]; open_items: OpenItemRow[]; total_to_collect: string; site_works_to_collect: string; next_number: string }

export type EstimateRow = { id: string; number: string; date: string; total: string; status: string; project_name: string | null; client: string; phone: string; invoice_number: string | null }
export type EstimateList = { next_number: string; estimates: EstimateRow[] }

// The company as its papers print it
export type PaperCompany = { name: string; lines: string[]; phone: string; mobile: string; web: string; vatNumber: string; vatRate: number }
export const companyOf = (details: (CompanyDetails & { vat_rate?: number }) | null | undefined, vatRate = 11): PaperCompany => ({
  name: details?.name ?? '',
  lines: (details?.address ?? '').split('\n').filter((line) => line.trim() !== ''),
  phone: details?.phone ?? '',
  mobile: details?.mobile ?? '',
  web: details?.website ?? '',
  vatNumber: details?.vat_number ?? '',
  vatRate: details?.vat_rate ?? vatRate,
})

// What the paper shows: the words, the lines and the amounts worked out from them
export type PaperDoc = {
  estimate: boolean
  number: string
  summary: string
  client: string
  email: string
  po: string
  date: string
  due: string
  items: PaperLine[]
  discount: PaperDiscount
  subtotal: number
  discountAmount: number
  vat: number
  total: number
  paid: number
  writtenOff: number
  open: number
  memo: string
  footer: string
  intro: string
  pterms: string
  tline: string
  notes: string
  excl: string
  accept: boolean
  crep: string
  ctitle: string
  nrep: string
  ntitle: string
  signature: string
}

export const r2 = (value: number) => Math.round(value * 100) / 100
export const lineAmount = (item: { quantity: number | string; unit_price: number | string }) => r2((Number(item.quantity) || 0) * (Number(item.unit_price) || 0))

// The totals of a paper: the discount comes off before VAT, and VAT is only on the lines that carry it
export function paperCalc(items: PaperLine[], discount: PaperDiscount, vatRate: number) {
  const subtotal = r2(items.reduce((sum, item) => sum + lineAmount(item), 0))
  const discountAmount = discount && discount.amount ? (discount.type === '%' ? r2((subtotal * discount.amount) / 100) : r2(discount.amount)) : 0
  const taxable = items.filter((item) => item.vat).reduce((sum, item) => sum + lineAmount(item), 0)
  const vat = r2((taxable * (subtotal ? 1 - discountAmount / subtotal : 1) * vatRate) / 100)
  return { subtotal, discountAmount, vat, total: r2(subtotal - discountAmount + vat) }
}

// The paper of a saved invoice or estimate. Its total is the sum of its own lines; what is still open comes from
// the books, and what was paid is the rest.
export function docOfPaper(paper: Paper, vatRate: number): PaperDoc {
  const calc = paperCalc(paper.items, paper.discount, vatRate)
  const open = Math.max(0, r2(paper.open))
  return {
    estimate: paper.kind === 'estimate',
    number: paper.number,
    summary: paper.summary,
    client: paper.client,
    email: paper.email,
    po: paper.po,
    date: paper.date,
    due: paper.due,
    items: paper.items,
    discount: paper.discount,
    ...calc,
    paid: paper.kind === 'estimate' ? 0 : r2(Math.max(0, calc.total - paper.written_off - open)),
    writtenOff: paper.written_off,
    open: paper.kind === 'estimate' ? calc.total : open,
    memo: paper.memo,
    footer: paper.footer,
    intro: paper.intro,
    pterms: paper.pterms,
    tline: paper.tline,
    notes: paper.notes,
    excl: paper.excl,
    accept: paper.accept,
    crep: paper.crep,
    ctitle: paper.ctitle,
    nrep: paper.nrep,
    ntitle: paper.ntitle,
    signature: paper.signature ?? '',
  }
}

// The words of the paper that differ between an invoice and an estimate
export const labelsOf = (doc: { estimate: boolean }) =>
  doc.estimate
    ? { title: 'ESTIMATE', number: 'Estimate Number:', date: 'Estimate Date:', due: 'Valid Until:', amount: 'Total (USD):' }
    : { title: 'INVOICE', number: 'Invoice Number:', date: 'Invoice Date:', due: 'Payment Due:', amount: 'Amount Due (USD):' }

export const SECTIONS: [keyof Pick<PaperDoc, 'pterms' | 'tline' | 'notes' | 'excl'>, string][] = [
  ['pterms', 'Payment Terms'],
  ['tline', 'Timeline'],
  ['notes', 'Notes'],
  ['excl', 'Exclusions'],
]

export const ACCEPT_TEXT = 'By signing below, both parties acknowledge and accept the scope of services, professional fees, payment terms and other conditions contained in this document.'

// "$1,234.50": an amount on a paper, always with its cents
export const m2 = (value: number | string) => '$' + (Number(value) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const isDay = (value: string) => /^\d{4}-\d\d-\d\d$/.test(value)
// "2026-12-24" -> "December 24, 2026"
export const dLong = (day: string) => {
  const date = new Date(day + 'T00:00:00')
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}
export const dText = (day: string) => (isDay(day) ? dLong(day) : day)
// "2026-12-24" -> "Dec 24, 2026"
export const dMedium = (day: string) => {
  const date = new Date(day + 'T00:00:00')
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
// a quantity: "2", "1.5"
export const qText = (quantity: number | string) => String(Number(quantity) === Math.round(Number(quantity)) ? Number(quantity) : Number(Number(quantity).toFixed(4)))
// the name of a saved file: letters, digits and spaces only
export const fileWords = (value: string) => value.replace(/[^\w ]+/g, '')

// The fee invoice of a project account, as the card previews it and the PDF prints it
export type FeeDoc = {
  number: string
  account: string
  client: string
  percent: number
  from: string
  to: string
  today: string
  lines: { date: string; description: string; amount: number; taken: boolean }[]
  before: number
  now: number
  total: number
  moved: number
  discount: number
  due: number
}
