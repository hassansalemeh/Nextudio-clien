import fs from 'fs'
import path from 'path'
import { escapeHtml } from '../documents/documents.layout'
import type { CompanyDetails } from './fees.repository'
import type { Voucher } from './vouchers.repository'

// The logo, embedded so that it prints and shows in the picture
const LOGO = `data:image/webp;base64,${fs.readFileSync(path.resolve(__dirname, '../../../assets/nextudio-logo.webp')).toString('base64')}`

const cash = (value: string | number) => `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
// "2026-12-24" -> "December 24, 2026"
const longDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

// The title of the paper: a receipt for money in, a voucher for money out, a transfer voucher for a move
export const voucherTitle = (voucher: { voucher_type: string; is_transfer: boolean }) => (voucher.voucher_type === 'receipt' ? 'RECEIPT' : voucher.is_transfer ? 'TRANSFER VOUCHER' : 'PAYMENT VOUCHER')

// How the money moved, in words: cash from the safe, the name of another cash box, a bank transfer, the card
export function payWay(voucher: Pick<Voucher, 'money_account_name' | 'money_account_type' | 'money_account_is_safe'>) {
  const name = voucher.money_account_name ?? ''
  if (voucher.money_account_type === 'cash') return voucher.money_account_is_safe ? 'cash' : `cash (${name.toLowerCase()})`
  if (voucher.money_account_type === 'bank') return `bank transfer (${name})`
  if (voucher.money_account_type === 'card') return 'internet card'
  return name || 'cash'
}

// The printed receipt or voucher: one A4 sheet, plain HTML that Chromium turns into a PDF or a picture. The sheet
// lays itself out edge to edge (the grey rule and the black table heading run across the whole page). The company
// block is the company's details from Books settings, as on the invoice.
export function voucherHtml(data: { voucher: Voucher; companyName: string; company?: CompanyDetails; otherPartySignature: string | null; companySignature: string | null }): string {
  const { voucher, company } = data
  const receipt = voucher.voucher_type === 'receipt'
  const lines = (text: string | null | undefined) => (text ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
  const address = lines(company?.address)
  const contact = [company?.phone, company?.mobile, company?.website].filter((line): line is string => Boolean(line))
  const service = voucher.service ?? ''
  const total = cash(voucher.amount)
  const signedOn = new Date(voucher.created_at).toLocaleString('en-GB')
  const sign = (image: string | null) => (image ? `<img src="${image}" alt="">` : '')
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { width: 210mm; height: 297mm; position: relative; font-family: Helvetica, Arial, sans-serif; font-size: 9.5pt; color: #111; overflow: hidden; background: #fff; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; padding: 16mm 14mm 0; }
  .head img { width: 60mm; height: auto; display: block; }
  .right { text-align: right; }
  h1 { font-size: 26pt; font-weight: normal; margin: -2mm 0 0; line-height: 1; white-space: nowrap; }
  .project { color: #828282; margin-top: 2mm; min-height: 4.6mm; }
  .company { margin-top: 5mm; line-height: 4.6mm; }
  .company .gap { height: 3.4mm; }
  .rule { border-top: 0.3mm solid #d2d2d2; margin-top: 2mm; }
  .mid { display: flex; justify-content: space-between; padding: 6mm 14mm 0; }
  .to span { color: #969696; display: block; margin-bottom: 1.4mm; }
  .to b { display: block; margin-bottom: 1.4mm; }
  .meta { border-collapse: collapse; }
  .meta td { padding: 0.9mm 0; vertical-align: top; }
  .meta td:first-child { text-align: right; font-weight: bold; padding-right: 3mm; white-space: nowrap; padding-left: 4mm; }
  .meta td:last-child { width: 48mm; }
  .meta tr.hl td { background: #f0f0f0; font-weight: bold; }
  table.items { width: 100%; border-collapse: collapse; margin-top: 8mm; }
  .items th { background: #000; color: #fff; text-align: left; padding: 2.4mm 14mm; font-weight: bold; }
  .items td { padding: 3.4mm 14mm 3mm; vertical-align: top; border-bottom: 0.6mm solid #e1e1e1; white-space: pre-wrap; }
  .items .n { text-align: right; white-space: nowrap; }
  .sum { margin: 6mm 14mm 0 auto; width: 110mm; display: grid; grid-template-columns: 1fr auto; column-gap: 8mm; row-gap: 3mm; text-align: right; }
  .sum .line { grid-column: 1 / -1; border-top: 0.2mm solid #e1e1e1; margin-left: 19mm; }
  .signs { display: flex; justify-content: space-between; padding: 14mm 14mm 0; }
  .signs > div { width: 60mm; font-size: 8.5pt; color: #5a5a5a; }
  .signs > div:last-child { text-align: right; }
  .signs .box { height: 18.9mm; border-bottom: 0.2mm solid #787878; margin-bottom: 2mm; display: flex; align-items: flex-end; justify-content: center; }
  .signs img { max-width: 60mm; max-height: 18.9mm; display: block; }
  .foot { position: absolute; left: 0; right: 0; top: 271.5mm; text-align: center; color: #828282; }
  .foot small { display: block; font-size: 7.5pt; margin-top: 2.6mm; }
  .cancelled { position: absolute; top: 120mm; left: 0; right: 0; text-align: center; font-size: 42pt; font-weight: bold; color: rgba(176, 0, 32, 0.28); transform: rotate(-18deg); }
</style></head><body>
  <div class="head">
    <img src="${LOGO}" alt="">
    <div class="right">
      <h1>${voucherTitle(voucher)}</h1>
      <div class="project">${escapeHtml(voucher.project_name ?? '')}</div>
      <div class="company"><b>${escapeHtml(data.companyName)}</b><br>${address.map(escapeHtml).join('<br>')}<div class="gap"></div>${contact.map(escapeHtml).join('<br>')}</div>
    </div>
  </div>
  <div class="rule"></div>
  <div class="mid">
    <div class="to"><span>${receipt ? 'RECEIVED FROM' : 'PAID TO'}</span><b>${escapeHtml(voucher.party_name || '-')}</b>${voucher.party_phone ? escapeHtml(voucher.party_phone) : ''}</div>
    <table class="meta">
      <tr><td>${receipt ? 'Receipt' : 'Voucher'} Number:</td><td>${escapeHtml(voucher.voucher_number)}</td></tr>
      <tr><td>${receipt ? 'Receipt' : 'Payment'} Date:</td><td>${escapeHtml(longDay(voucher.entry_date))}</td></tr>
      <tr><td>Service:</td><td>${escapeHtml(service || '-')}</td></tr>
      <tr class="hl"><td>Amount ${receipt ? 'Received' : 'Paid'} (USD):</td><td>${total}</td></tr>
    </table>
  </div>
  <table class="items">
    <tr><th>Description</th><th class="n">Amount</th></tr>
    ${voucher.items.map((item) => `<tr><td><b>${escapeHtml(service)}</b>\n${escapeHtml(item.description)}</td><td class="n">${cash(item.amount)}</td></tr>`).join('')}
  </table>
  <div class="sum">
    <b>Total:</b><span>${total}</span>
    <span>${receipt ? 'Payment' : 'Paid'} on ${escapeHtml(longDay(voucher.entry_date))} using ${escapeHtml(payWay(voucher))}:</span><span>${total}</span>
    <div class="line"></div>
    <b>Amount ${receipt ? 'Received' : 'Paid'} (USD):</b><b>${total}</b>
  </div>
  <div class="signs">
    <div><div class="box">${sign(data.otherPartySignature)}</div>${receipt ? 'Paid by' : 'Received by'}: ${escapeHtml(voucher.other_party_signed_by ?? voucher.party_name)}</div>
    <div><div class="box">${sign(data.companySignature)}</div>For Nextudio</div>
  </div>
  ${voucher.cancelled ? '<div class="cancelled">CANCELLED</div>' : ''}
  <div class="foot">Thank you for your cooperation<small>Signed digitally on ${escapeHtml(signedOn)} · ${escapeHtml(voucher.voucher_number)}</small></div>
</body></html>`
}
