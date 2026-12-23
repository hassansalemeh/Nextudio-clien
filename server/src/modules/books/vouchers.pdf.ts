import { escapeHtml } from '../documents/documents.layout'
import type { CompanyDetails } from './fees.repository'
import type { Voucher } from './vouchers.repository'

// The printed voucher: one A4 page, plain HTML that Chromium turns into a PDF.
// The company block and the footer are the company's details from Books settings, as on the invoice.
export function voucherHtml(data: { voucher: Voucher; companyName: string; company?: CompanyDetails; otherPartySignature: string | null; companySignature: string | null }): string {
  const { voucher, company } = data
  const contact = [company?.address, [company?.phone, company?.mobile].filter(Boolean).join('  |  '), company?.website].filter((line): line is string => Boolean(line))
  const payment = voucher.voucher_type === 'payment'
  const row = (label: string, value: string | null) => (value ? `<tr><td class="label">${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>` : '')
  const signature = (title: string, name: string | null, image: string | null) => `
    <div class="sign">
      <div class="box">${image ? `<img src="${image}" alt="">` : ''}</div>
      <div class="who">${escapeHtml(name ?? '')}</div>
      <div class="role">${escapeHtml(title)}</div>
    </div>`
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { font-family: Arial, Helvetica, sans-serif; font-size: 12px; color: #222; margin: 0; }
  h1 { font-size: 24px; font-weight: 300; letter-spacing: 0.5px; text-transform: uppercase; margin: 0; }
  .top { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #222; padding-bottom: 10px; }
  .company { font-size: 16px; font-weight: bold; }
  .contact { color: #555; font-size: 11px; white-space: pre-line; margin: 2px 0 8px; }
  .footer { margin-top: 40px; padding-top: 8px; border-top: 1px solid #ddd; color: #777; font-size: 11px; text-align: center; white-space: pre-line; }
  .number { font-size: 14px; text-align: right; }
  .cancelled { color: #b00020; font-weight: bold; border: 2px solid #b00020; padding: 4px 10px; display: inline-block; margin-top: 10px; }
  table { border-collapse: collapse; width: 100%; }
  .facts { margin: 16px 0; }
  .facts td { padding: 3px 0; vertical-align: top; }
  .label { color: #777; width: 130px; }
  .items th { text-align: left; border-bottom: 1px solid #222; padding: 6px 4px; font-size: 11px; text-transform: uppercase; color: #555; }
  .items td { border-bottom: 1px solid #ddd; padding: 6px 4px; }
  .items .amount { text-align: right; white-space: nowrap; }
  .total td { border-bottom: none; font-weight: bold; font-size: 14px; padding-top: 10px; }
  .signs { display: flex; justify-content: space-between; margin-top: 50px; page-break-inside: avoid; }
  .sign { width: 44%; text-align: center; }
  .box { height: 90px; border-bottom: 1px solid #222; display: flex; align-items: flex-end; justify-content: center; }
  .box img { max-height: 86px; max-width: 100%; }
  .who { margin-top: 6px; font-weight: bold; }
  .role { color: #777; font-size: 11px; }
</style></head><body>
  <div class="top">
    <div><div class="company">${escapeHtml(data.companyName)}</div>${contact.length > 0 ? `<div class="contact">${escapeHtml(contact.join('\n'))}</div>` : ''}<h1>${payment ? 'Payment voucher' : 'Receipt voucher'}</h1></div>
    <div class="number"><b>${escapeHtml(voucher.voucher_number)}</b><br>${escapeHtml(voucher.entry_date)}</div>
  </div>
  ${voucher.cancelled ? `<div class="cancelled">CANCELLED${voucher.cancel_reason ? `: ${escapeHtml(voucher.cancel_reason)}` : ''}</div>` : ''}
  <table class="facts">
    ${row(payment ? 'Paid to' : 'Received from', voucher.party_name)}
    ${row('Phone', voucher.party_phone)}
    ${row('For', voucher.service)}
    ${row('Project', voucher.project_name)}
    ${row(payment ? 'Paid from' : 'Received in', voucher.money_account_name)}
  </table>
  <table class="items">
    <tr><th>Description</th><th class="amount">Amount (USD)</th></tr>
    ${voucher.items.map((item) => `<tr><td>${escapeHtml(item.description)}</td><td class="amount">${escapeHtml(item.amount)}</td></tr>`).join('')}
    <tr class="total"><td>Total</td><td class="amount">$${escapeHtml(voucher.amount)}</td></tr>
  </table>
  <div class="signs">
    ${signature(payment ? 'Received by' : 'Paid by', voucher.other_party_signed_by, data.otherPartySignature)}
    ${signature(`For ${data.companyName}`, voucher.company_signed_by, data.companySignature)}
  </div>
  ${company?.footer ? `<div class="footer">${escapeHtml(company.footer)}</div>` : ''}
</body></html>`
}
