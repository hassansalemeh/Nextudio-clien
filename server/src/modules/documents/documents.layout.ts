import fs from 'fs'
import path from 'path'
import { DIRECTION, DocumentLabels, DocumentLanguage, labelsFor } from '../../shared/i18n/documentLabels'

// The Nextudio logo, embedded so it prints on every page of the PDF
const LOGO_DATA_URI = `data:image/webp;base64,${fs.readFileSync(path.resolve(__dirname, '../../../assets/nextudio-logo.webp')).toString('base64')}`

// ---- Company details printed on every page (from Nextudio's existing quotations and invoices) ----
// The company's own name/address are never translated - a company name/address isn't the kind of
// "fixed label" the Document Language controls, any more than the admin's own written text is.
const COMPANY = {
  name: 'Nextudio.co',
  addressLines: ['Hazmieh | Said Freiha str.', 'Ferekh Bldg. | First floor', 'Beirut, Beyrouth', 'Lebanon'],
  phone: '+961 5 453306',
  mobile: '+ 961 3 898 658 | +961 3 077605 | +961 70 653 987',
  website: 'www.nextudio.co',
}

const UNIT_LABELS: Record<string, string> = { sqm: 'sqm', lm: 'lm', ls: 'ls', pc: 'pc', m3: 'm³', sheet: 'sheet' }

// The Arabic-capable font family installed in the Railway/Docker image (see Dockerfile). Listed first
// only for Arabic documents, so English/French keep using the Latin font as before.
const ARABIC_FONT_FAMILY = 'Noto Naskh Arabic'

function fontStack(language: DocumentLanguage) {
  return language === 'ar' ? `'${ARABIC_FONT_FAMILY}', 'Segoe UI', Arial, sans-serif` : `'Segoe UI', Arial, sans-serif`
}

export const escapeHtml = (value: unknown) =>
  String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// The only formatting an estimate/invoice section supports: **bold** spans, written by the admin in the
// editor's Bold toolbar button. Every other character is still escaped - this never allows raw HTML through,
// it only ever wraps escaped text in a literal <b> tag we write ourselves.
export const formatText = (value: unknown) =>
  String(value ?? '')
    .split(/(\*\*[^*]+?\*\*)/g)
    .map((part) => {
      const bold = /^\*\*([^*]+?)\*\*$/.exec(part)
      return bold ? `<b>${escapeHtml(bold[1])}</b>` : escapeHtml(part)
    })
    .join('')

// A letter's body: blank-line-separated blocks become paragraphs; a block where every line starts with
// "- " or "* " becomes a bullet list instead; a single newline within a paragraph becomes a <br> (so a
// deliberate short line break still shows, without turning it into a separate paragraph). Every line still
// runs through formatText(), so **bold** spans work inside both paragraphs and bullets.
const formatBody = (value: unknown) =>
  String(value ?? '')
    .split(/\n\s*\n/)
    .filter((block) => block.trim() !== '')
    .map((block) => {
      const lines = block.split('\n').map((line) => line.trim()).filter(Boolean)
      const isList = lines.length > 0 && lines.every((line) => /^[-*]\s+/.test(line))
      if (isList) {
        return `<ul>${lines.map((line) => `<li>${formatText(line.replace(/^[-*]\s+/, ''))}</li>`).join('')}</ul>`
      }
      return `<p>${block
        .split('\n')
        .map((line) => formatText(line))
        .join('<br>')}</p>`
    })
    .join('')

const money = (amount: number | string, currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(amount))

const longDate = (isoDate: string | null, language: DocumentLanguage) =>
  isoDate
    ? new Date(`${isoDate}T00:00:00Z`).toLocaleDateString(language === 'ar' ? 'ar' : language === 'fr' ? 'fr-FR' : 'en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: 'UTC',
      })
    : ''

const plainNumber = (value: string | number) => String(Number(value))

export type DocItem = { name: string; description: string | null; quantity: string; unit: string; unit_price: string; amount: string; is_free: boolean }

// A Professional Services Invoice's contract / Acceptance & Signatures block. Never set for an Estimate
// or a Client Funds invoice - those always pass `contract: null` and the section is left out entirely.
export type ContractData = {
  terms: string | null
  clientRepName: string | null
  clientRepTitle: string | null
  nextudioRepName: string | null
  nextudioRepTitle: string | null
}

// A receipt's two hand-signature blocks: the signer who issued it, and the signer who received the money
// (never the client - see receipts.service's received_by_admin). Each signature image is a data URI,
// looked up by signer id; null if that signer never uploaded one, in which case the line stays blank.
export type ReceiptSignOff = {
  adminName: string
  receiverName: string
  adminSignatureDataUri: string | null
  receiverSignatureDataUri: string | null
}

export type DocumentData = {
  kind: 'quotation' | 'invoice' | 'receipt' | 'letter'
  // Only set for `kind: 'invoice'`; distinguishes a Professional Services invoice from a Client Funds one
  // (filenames, and which invoices ever carry a contract) without inferring it from translated text.
  invoiceType?: 'professional_services' | 'client_funds'
  language: DocumentLanguage
  heading: string
  subtitle: string
  number: string
  numberLabel: string
  dateLabel: string
  date: string
  secondDateLabel: string
  secondDate: string | null
  currency: string
  billTo: { name: string; contact: string | null; phone: string | null; email: string | null; address: string | null }
  projectLocation: string | null
  introduction: string | null
  items: DocItem[]
  // Itemized: subtotal comes from the line amounts. Lump Sum: subtotal is the lump sum fee, and items are
  // printed as titled scope sections without quantity/unit/unit price/amount columns.
  pricingMethod: 'itemized' | 'lump_sum'
  subtotal: string
  discount: string
  discountType: string
  discountValue: string
  // The company's own details, when it has saved them in its settings; without them the block above is printed
  company?: { name: string; addressLines: string[]; phone: string | null; mobile: string | null; website: string | null; footer: string | null; bankDetails: string | null }
  // VAT on the ticked lines, after the discount; the company's VAT number is printed only with it
  vat?: string
  vatRate?: number
  vatNumber?: string | null
  total: string
  sections: { key: 'paymentTerms' | 'timeline' | 'notes' | 'exclusions'; text: string }[]
  payments: { payment_date: string; amount: string; method: string | null }[]
  amountDue: number | null
  contract: ContractData | null
  // Only set for `kind: 'receipt'`
  reason?: string
  signOff?: ReceiptSignOff | null
  // Only set for `kind: 'receipt'`: the receipt (and its payment) were cancelled after being issued
  cancelled?: boolean
  // Only set for `kind: 'receipt'`: the organization's PAID stamp image, shown only when the receipt
  // opts in (show_paid_stamp) and one has been uploaded
  paidStampDataUri?: string | null
  // Only set for `kind: 'receipt'`: the organization's company stamp image, shown only when the receipt
  // opts in (show_company_stamp) and one has been uploaded - stamped over the "Issued By" block
  companyStampDataUri?: string | null
  // Only set for `kind: 'letter'`. Unlike a receipt, a letter has only the issuing admin's signature -
  // there's no second party to sign (the recipient may not even be a real, known person: it can be
  // "To Whom It May Concern").
  body?: string
  adminSignOff?: string | null
}

// ---- Layout: modelled on Nextudio's real quotation / invoice PDFs ----

export const headerHtml = (doc: DocumentData) => {
  const t = labelsFor(doc.language)
  const dir = DIRECTION[doc.language]
  const company = doc.company ?? { ...COMPANY, website: COMPANY.website as string | null }
  return `
<div dir="${dir}" style="width:100%;font-family:${fontStack(doc.language)};padding:0 12mm;box-sizing:border-box;">
  <table style="width:100%;border-collapse:collapse;"><tr>
    <td style="vertical-align:top;width:45%;">
      <img src="${LOGO_DATA_URI}" style="height:46px;margin-top:4px;" />
    </td>
    <td style="vertical-align:top;text-align:${dir === 'rtl' ? 'left' : 'right'};">
      <div style="font-size:30px;font-weight:300;letter-spacing:0.5px;line-height:1;text-transform:uppercase;">${escapeHtml(doc.heading)}</div>
      <div style="font-size:9px;color:#888;text-transform:uppercase;margin:3px 0 8px;">${escapeHtml(doc.subtitle)}</div>
      <div style="font-size:8.5px;line-height:1.35;color:#111;">
        <b>${escapeHtml(company.name)}</b><br>
        ${company.addressLines.map(escapeHtml).join('<br>')}<br>
        <span style="display:inline-block;height:4px;"></span><br>
        ${company.phone ? `${escapeHtml(t.phone)}: <bdi dir="ltr">${escapeHtml(company.phone)}</bdi><br>` : ''}
        ${company.mobile ? `${escapeHtml(t.mobile)}: <bdi dir="ltr">${escapeHtml(company.mobile)}</bdi><br>` : ''}
        ${escapeHtml(company.website ?? '')}
      </div>
    </td>
  </tr></table>
  <div style="border-bottom:1px solid #ddd;margin-top:6px;"></div>
</div>`
}

export const footerHtml = (doc: DocumentData) => {
  const t = labelsFor(doc.language)
  const word = doc.kind === 'quotation' ? t.quotation : doc.kind === 'receipt' ? t.receipt : doc.kind === 'letter' ? t.letter : t.invoice
  return `
<div dir="${DIRECTION[doc.language]}" style="width:100%;text-align:center;font-family:${fontStack(doc.language)};font-size:8.5px;color:#888;">
  ${escapeHtml(t.footerPage)} <span class="pageNumber"></span> ${escapeHtml(t.footerOf)} <span class="totalPages"></span> ${escapeHtml(t.footerFor)} ${escapeHtml(word)} #${escapeHtml(doc.number)}
</div>`
}

// The shared <style> rules for every document kind (quotation/invoice/receipt) - kept in one place so a
// receipt, which reuses the .meta/.bill-to/.notes/.signatures classes rather than inventing new ones,
// never drifts out of sync with the quotation/invoice look.
const styleBlock = (language: DocumentLanguage) => `
    @page { size: A4; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ${fontStack(language)}; font-size: 10px; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .meta { display: flex; justify-content: space-between; margin: 2px 0 14px; }
    .bill-to .label { color: #999; font-size: 10px; margin-bottom: 3px; letter-spacing: 0.5px; text-transform: uppercase; }
    .bill-to .name { font-weight: 700; font-size: 11px; }
    .bill-to div { line-height: 1.5; }
    .meta-table { border-collapse: collapse; }
    .meta-table td { padding: 2px 0 2px 10px; vertical-align: top; }
    .m-label { text-align: right; font-weight: 700; white-space: nowrap; }
    .m-value { min-width: 120px; max-width: 200px; overflow-wrap: anywhere; }
    .band td { background: #f1f2f3; font-weight: 700; padding: 4px 8px; }
    .band .m-label { padding-right: 8px; }
    table.items { width: 100%; border-collapse: collapse; }
    table.items thead { display: table-header-group; }
    table.items thead th { background: #000; color: #fff; padding: 8px 8px; font-size: 10px; text-align: right; }
    table.items thead th:first-child { text-align: left; }
    table.items thead th.c { text-align: center; }
    table.items td { padding: 8px 8px; vertical-align: top; }
    table.items tr { page-break-inside: auto; }
    .svc { width: 46%; }
    .svc-name { font-weight: 700; }
    .svc-desc { white-space: pre-wrap; margin-top: 1px; line-height: 1.4; overflow-wrap: anywhere; }
    .scopes { margin: 4px 0; }
    .scope-item { padding: 10px 2px; border-bottom: 1px solid #e5e6e8; page-break-inside: avoid; }
    .scope-item:last-child { border-bottom: none; }
    .scope-name { font-weight: 700; font-size: 10.5px; }
    .free-tag { display: inline-block; font-weight: 700; font-size: 8px; text-transform: uppercase; letter-spacing: 0.5px; color: #555; background: #f1f2f3; border-radius: 3px; padding: 1px 5px; vertical-align: middle; }
    .scope-desc { white-space: pre-wrap; margin-top: 3px; line-height: 1.5; color: #333; overflow-wrap: anywhere; }
    .num-center { text-align: center; white-space: nowrap; }
    .num-right { text-align: right; white-space: nowrap; }
    .totals { margin-top: 14px; border-top: 2px solid #e5e6e8; padding-top: 8px; display: flex; justify-content: flex-end; page-break-inside: avoid; }
    .totals table { border-collapse: collapse; }
    .totals td { padding: 3px 0 3px 30px; }
    .t-label { text-align: right; }
    .t-value { text-align: right; min-width: 90px; }
    .t-grand td { padding-top: 7px; padding-bottom: 7px; border-top: 2px solid #e5e6e8; font-size: 11px; }
    .intro { margin: 4px 0 18px; font-size: 10.5px; line-height: 1.6; color: #222; white-space: pre-wrap; overflow-wrap: anywhere; }
    .notes { margin-top: 20px; color: #555; font-size: 10px; line-height: 1.55; }
    .notes h4 { margin: 0 0 6px; font-size: 10.5px; color: #444; break-after: avoid; page-break-after: avoid; }
    .notes .text { white-space: pre-wrap; overflow-wrap: anywhere; }
    .thanks { margin-top: 34px; text-align: center; color: #888; font-size: 10px; }
    .signatures { margin-top: 30px; padding-top: 14px; border-top: 2px solid #e5e6e8; page-break-inside: avoid; }
    .signatures h4 { margin: 0 0 8px; font-size: 11.5px; color: #111; break-after: avoid; page-break-after: avoid; }
    .acceptance-text { font-size: 9.5px; line-height: 1.6; color: #333; white-space: pre-wrap; overflow-wrap: anywhere; margin-bottom: 20px; }
    .sig-grid { display: flex; gap: 26px; }
    .sig-block { flex: 1; min-width: 0; }
    .sig-party { font-weight: 700; font-size: 10.5px; padding-bottom: 5px; margin-bottom: 4px; border-bottom: 1px solid #ccc; }
    .sig-row { display: flex; align-items: flex-end; gap: 6px; margin-top: 15px; padding-bottom: 4px; border-bottom: 1px solid #999; font-size: 9.5px; min-height: 12px; }
    .sig-row-label { white-space: nowrap; color: #555; }
    .sig-row-value { flex: 1; overflow-wrap: anywhere; }
    .sig-row-blank { margin-top: 24px; padding-bottom: 26px; }
    .sig-slot { min-height: 40px; display: flex; align-items: center; }
    .sig-image { max-height: 38px; max-width: 100%; display: block; }
    .sig-grid.single { max-width: 45%; }
    .paid-stamp { display: flex; justify-content: flex-end; margin: -6px 0 10px; }
    .paid-stamp img { height: 64px; opacity: 0.8; transform: rotate(-8deg); }
    /* Beside the issuer's signature image, inside the same .sig-slot row - confined to that row, so it
       can never reach the party label, the printed name, or the "Signature:" line above/below it. A
       slight negative margin lets it lap the signature's edge like a real stamp would. */
    .company-stamp { width: 130px; height: auto; opacity: 0.9; transform: rotate(-8deg); margin-left: -18px; pointer-events: none; }
    .letter-to { margin: 4px 0 18px; font-size: 10.5px; }
    .letter-body { font-size: 10.5px; line-height: 1.6; color: #222; }
    .letter-body p { margin: 0 0 12px; overflow-wrap: anywhere; }
    .letter-body ul { margin: 0 0 12px 20px; padding: 0; }
    .letter-body li { margin-bottom: 4px; overflow-wrap: anywhere; }
    .cancelled-mark {
      position: fixed; top: 45%; left: 50%; transform: translate(-50%, -50%) rotate(-25deg);
      font-size: 64px; font-weight: 800; letter-spacing: 6px; text-transform: uppercase;
      color: rgba(190, 20, 20, 0.35); border: 6px solid rgba(190, 20, 20, 0.35);
      padding: 8px 36px; z-index: 1000; pointer-events: none;
    }
`

// A receipt's body: no items/totals table (a receipt records one amount, not a priced scope of work) -
// just who paid, how much, why, and the two signature blocks. Reuses the same .meta/.bill-to/.notes/
// .signatures classes as quotation/invoice so it looks like part of the same document family.
function receiptBodyHtml(doc: DocumentData, t: DocumentLabels, dir: 'ltr' | 'rtl') {
  const { currency, language } = doc
  return `<!doctype html><html dir="${dir}" lang="${language}"><head><meta charset="utf-8"><style>${styleBlock(language)}</style></head><body>
    ${doc.cancelled ? '<div class="cancelled-mark">CANCELLED</div>' : ''}
    <div class="meta">
      <div class="bill-to">
        <div class="label">${escapeHtml(t.receivedFrom)}</div>
        <div class="name">${escapeHtml(doc.billTo.name)}</div>
        ${doc.billTo.email ? `<div>${escapeHtml(doc.billTo.email)}</div>` : ''}
      </div>
      <table class="meta-table">
        <tr><td class="m-label">${escapeHtml(doc.numberLabel)}:</td><td class="m-value">${escapeHtml(doc.number)}</td></tr>
        <tr><td class="m-label">${escapeHtml(doc.dateLabel)}:</td><td class="m-value">${escapeHtml(longDate(doc.date, language))}</td></tr>
        <tr class="band"><td class="m-label">${escapeHtml(t.amountReceived)} (${escapeHtml(currency)}):</td><td class="m-value">${money(doc.total, currency)}</td></tr>
      </table>
    </div>
    ${doc.paidStampDataUri ? `<div class="paid-stamp"><img src="${doc.paidStampDataUri}" alt="" /></div>` : ''}
    <div class="notes"><h4>${escapeHtml(t.reasonForPayment)}</h4><div class="text">${formatText(doc.reason ?? '')}</div></div>
    <div class="thanks">${escapeHtml(t.thankYou)}</div>
    ${doc.company?.footer ? `<div class="notes"><div class="text">${formatText(doc.company.footer)}</div></div>` : ''}
    ${receiptSignatureSectionHtml(doc)}
  </body></html>`
}

// A letter's body: no meta "bill to" box, no totals - just who it's addressed to, the letter number/date,
// the subject (shown in the header, like a quotation's subtitle), the free-text body, and a single
// signature block (the issuing admin only - a letter has no second party to sign).
function letterBodyHtml(doc: DocumentData, t: DocumentLabels, dir: 'ltr' | 'rtl') {
  const { language } = doc
  return `<!doctype html><html dir="${dir}" lang="${language}"><head><meta charset="utf-8"><style>${styleBlock(language)}</style></head><body>
    <div class="letter-to">${escapeHtml(t.to)}: <b>${escapeHtml(doc.billTo.name)}</b></div>
    <table class="meta-table">
      <tr><td class="m-label">${escapeHtml(doc.numberLabel)}:</td><td class="m-value">${escapeHtml(doc.number)}</td></tr>
      <tr><td class="m-label">${escapeHtml(doc.dateLabel)}:</td><td class="m-value">${escapeHtml(longDate(doc.date, language))}</td></tr>
    </table>
    <div class="letter-body">${formatBody(doc.body ?? '')}</div>
    ${letterSignOffHtml(doc)}
  </body></html>`
}

export function bodyHtml(doc: DocumentData) {
  const { currency, language } = doc
  const t = labelsFor(language)
  const dir = DIRECTION[language]
  if (doc.kind === 'receipt') return receiptBodyHtml(doc, t, dir)
  if (doc.kind === 'letter') return letterBodyHtml(doc, t, dir)
  const isLumpSum = doc.pricingMethod === 'lump_sum'
  const subtotalLabel = isLumpSum ? t.lumpSumFee : t.subtotal

  const rows = doc.items
    .map(
      (item) => `
      <tr>
        <td class="svc"><div class="svc-name">${escapeHtml(item.name)}</div>${
          item.description ? `<div class="svc-desc">${escapeHtml(item.description)}</div>` : ''
        }</td>
        <td class="num-center">${plainNumber(item.quantity)}</td>
        <td class="num-center">${escapeHtml(UNIT_LABELS[item.unit] ?? item.unit)}</td>
        <td class="num-right">${item.is_free ? escapeHtml(t.free) : money(item.unit_price, currency)}</td>
        <td class="num-right">${item.is_free ? escapeHtml(t.free) : money(item.amount, currency)}</td>
      </tr>`
    )
    .join('')

  // Lump Sum: scope sections (title + description) only - no per-item pricing columns beside them.
  // A free item still carries no price in this mode, but gets a small "Free" tag beside its name.
  const scopeSections = doc.items
    .map(
      (item) => `
      <div class="scope-item">
        <div class="scope-name">${escapeHtml(item.name)}${item.is_free ? ` <span class="free-tag">${escapeHtml(t.free)}</span>` : ''}</div>
        ${item.description ? `<div class="scope-desc">${escapeHtml(item.description)}</div>` : ''}
      </div>`
    )
    .join('')

  const itemsHtml = isLumpSum
    ? `<div class="scopes">${scopeSections}</div>`
    : `<table class="items">
        <thead><tr><th>${escapeHtml(t.services)}</th><th class="c">${escapeHtml(t.quantity)}</th><th class="c">${escapeHtml(t.unit)}</th><th>${escapeHtml(t.unitPrice)}</th><th>${escapeHtml(t.amount)}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`

  const hasDiscount = Number(doc.discount) > 0
  const discountLabel = doc.discountType === 'percent' ? `${plainNumber(doc.discountValue)}% ${t.discount}` : t.discount

  const hasVat = Number(doc.vat ?? 0) > 0
  const vatRows = hasVat
    ? `<tr><td class="t-label">${escapeHtml(t.vat)}${doc.vatRate ? ` ${plainNumber(String(doc.vatRate))}%` : ''}:</td><td class="t-value">${money(doc.vat as string, currency)}</td></tr>${doc.vatNumber ? `<tr><td class="t-label">${escapeHtml(t.vatNumber)}:</td><td class="t-value">${escapeHtml(doc.vatNumber)}</td></tr>` : ''}`
    : ''

  const totals =
    doc.kind === 'quotation'
      ? `
      ${hasDiscount || isLumpSum || hasVat ? `<tr><td class="t-label">${escapeHtml(subtotalLabel)}:</td><td class="t-value">${money(doc.subtotal, currency)}</td></tr>` : ''}
      ${hasDiscount ? `<tr><td class="t-label">${escapeHtml(discountLabel)}:</td><td class="t-value">(${money(doc.discount, currency)})</td></tr>` : ''}
      ${vatRows}
      <tr class="t-grand"><td class="t-label"><b>${escapeHtml(t.grandTotal)} (${escapeHtml(currency)}):</b></td><td class="t-value"><b>${money(doc.total, currency)}</b></td></tr>`
      : `
      <tr><td class="t-label"><b>${escapeHtml(subtotalLabel)}:</b></td><td class="t-value">${money(doc.subtotal, currency)}</td></tr>
      ${hasDiscount ? `<tr><td class="t-label">${escapeHtml(discountLabel)}:</td><td class="t-value">(${money(doc.discount, currency)})</td></tr>` : ''}
      ${vatRows}
      <tr class="t-grand"><td class="t-label"><b>${escapeHtml(t.total)}:</b></td><td class="t-value">${money(doc.total, currency)}</td></tr>
      ${doc.payments
        .map((p) => {
          const methodText = p.method ? ` ${t.using} ${escapeHtml(t.methods[p.method as keyof typeof t.methods] ?? p.method)}` : ''
          return `<tr><td class="t-label">${escapeHtml(t.paymentOn)} ${escapeHtml(longDate(p.payment_date, language))}${methodText}:</td><td class="t-value">${money(p.amount, currency)}</td></tr>`
        })
        .join('')}
      <tr class="t-grand"><td class="t-label"><b>${escapeHtml(t.amountDue)} (${escapeHtml(currency)}):</b></td><td class="t-value"><b>${money(doc.amountDue ?? 0, currency)}</b></td></tr>`

  const highlight =
    doc.kind === 'quotation'
      ? `<tr class="band"><td class="m-label">${escapeHtml(t.grandTotal)} (${escapeHtml(currency)}):</td><td class="m-value">${money(doc.total, currency)}</td></tr>`
      : `<tr class="band"><td class="m-label">${escapeHtml(t.amountDue)} (${escapeHtml(currency)}):</td><td class="m-value">${money(doc.amountDue ?? 0, currency)}</td></tr>`

  const signatures = signatureSectionHtml(doc)

  return `<!doctype html><html dir="${dir}" lang="${language}"><head><meta charset="utf-8"><style>${styleBlock(language)}</style></head><body>
    <div class="meta">
      <div class="bill-to">
        <div class="label">${escapeHtml(t.billTo)}</div>
        <div class="name">${escapeHtml(doc.billTo.name)}</div>
        ${doc.billTo.contact ? `<div>${escapeHtml(doc.billTo.contact)}</div>` : ''}
        ${doc.billTo.address ? `<div>${escapeHtml(doc.billTo.address)}</div>` : ''}
        ${doc.billTo.phone ? `<div style="margin-top:8px;"><bdi dir="ltr">${escapeHtml(doc.billTo.phone)}</bdi></div>` : ''}
        ${doc.billTo.email ? `<div>${escapeHtml(doc.billTo.email)}</div>` : ''}
      </div>
      <table class="meta-table">
        <tr><td class="m-label">${escapeHtml(doc.numberLabel)}:</td><td class="m-value">${escapeHtml(doc.number)}</td></tr>
        <tr><td class="m-label">${escapeHtml(doc.dateLabel)}:</td><td class="m-value">${escapeHtml(longDate(doc.date, language))}</td></tr>
        ${doc.secondDate ? `<tr><td class="m-label">${escapeHtml(doc.secondDateLabel)}:</td><td class="m-value">${escapeHtml(longDate(doc.secondDate, language))}</td></tr>` : ''}
        ${doc.projectLocation ? `<tr><td class="m-label">${escapeHtml(t.projectLocation)}:</td><td class="m-value">${escapeHtml(doc.projectLocation)}</td></tr>` : ''}
        ${highlight}
      </table>
    </div>
    ${doc.introduction ? `<div class="intro">${formatText(doc.introduction)}</div>` : ''}
    ${itemsHtml}
    <div class="totals"><table>${totals}</table></div>
    ${doc.sections.map((section) => `<div class="notes"><h4>${escapeHtml(t[section.key])}</h4><div class="text">${formatText(section.text)}</div></div>`).join('')}
    ${doc.kind === 'invoice' && doc.company?.bankDetails ? `<div class="notes"><div class="text">${formatText(doc.company.bankDetails)}</div></div>` : ''}
    <div class="thanks">${escapeHtml(t.thankYou)}</div>
    ${doc.company?.footer ? `<div class="notes"><div class="text">${formatText(doc.company.footer)}</div></div>` : ''}
    ${signatures}
  </body></html>`
}

// The Professional Services Invoice's Acceptance & Signatures block. Never rendered for an Estimate or
// a Client Funds invoice (doc.contract is null for both). Both signature blocks are kept in one
// page-break-avoiding container so they aren't split across pages, with generous blank rows for
// handwritten signatures - no electronic signing is implemented.
function signatureSectionHtml(doc: DocumentData) {
  if (!doc.contract) return ''
  const t = labelsFor(doc.language)
  const c = doc.contract

  const block = (party: string, companyName: string, repName: string | null, repTitle: string | null) => `
      <div class="sig-block">
        <div class="sig-party">${escapeHtml(party)}</div>
        <div class="sig-row"><span class="sig-row-label">${escapeHtml(t.companyName)}:</span><span class="sig-row-value">${escapeHtml(companyName)}</span></div>
        <div class="sig-row"><span class="sig-row-label">${escapeHtml(t.authorizedRepresentative)}:</span><span class="sig-row-value">${escapeHtml(repName ?? '')}</span></div>
        <div class="sig-row"><span class="sig-row-label">${escapeHtml(t.titlePosition)}:</span><span class="sig-row-value">${escapeHtml(repTitle ?? '')}</span></div>
        <div class="sig-row sig-row-blank"><span class="sig-row-label">${escapeHtml(t.signature)}:</span><span class="sig-row-value"></span></div>
        <div class="sig-row"><span class="sig-row-label">${escapeHtml(t.signatureDate)}:</span><span class="sig-row-value"></span></div>
      </div>`

  return `
    <div class="signatures">
      <h4>${escapeHtml(t.acceptanceSignatures)}</h4>
      <div class="acceptance-text">${escapeHtml(c.terms && c.terms.trim() ? c.terms : t.acceptanceParagraph)}</div>
      <div class="sig-grid">
        ${block(t.client, doc.billTo.name, c.clientRepName, c.clientRepTitle)}
        ${block(t.nextudioParty, 'Nextudio Architects', c.nextudioRepName, c.nextudioRepTitle)}
      </div>
    </div>`
}

// The Receipt's own two-party sign-off: the signer who issued it, and the signer who received the money
// (never the client's name - see receipts.service's received_by_admin). No acceptance paragraph (a
// receipt isn't a contract) - just each name, their stored signature image (if one was ever uploaded for
// them) or a blank line, and a date line. The company stamp, if any, sits inside the "Issued By" block's
// .sig-slot, beside the signature image - never in the "Received By" block, and confined to that one
// row so it can never reach the party label, the printed name, or the "Signature:" line.
function receiptSignatureSectionHtml(doc: DocumentData) {
  if (!doc.signOff) return ''
  const t = labelsFor(doc.language)
  const s = doc.signOff

  const block = (party: string, name: string, signatureDataUri: string | null, companyStampDataUri?: string | null) => `
      <div class="sig-block">
        <div class="sig-party">${escapeHtml(party)}</div>
        <div class="sig-row"><span class="sig-row-value">${escapeHtml(name)}</span></div>
        <div class="sig-slot">
          ${signatureDataUri ? `<img class="sig-image" src="${signatureDataUri}" alt="" />` : ''}
          ${companyStampDataUri ? `<img class="company-stamp" src="${companyStampDataUri}" alt="" />` : ''}
        </div>
        <div class="sig-row sig-row-blank"><span class="sig-row-label">${escapeHtml(t.signature)}:</span><span class="sig-row-value"></span></div>
        <div class="sig-row"><span class="sig-row-label">${escapeHtml(t.signatureDate)}:</span><span class="sig-row-value"></span></div>
      </div>`

  return `
    <div class="signatures">
      <div class="sig-grid">
        ${block(t.issuedBy, s.adminName, s.adminSignatureDataUri, doc.companyStampDataUri)}
        ${block(t.receivedBy, s.receiverName, s.receiverSignatureDataUri)}
      </div>
    </div>`
}

// A letter's single sign-off: just the issuing admin, since there's no second party to sign (the
// recipient may not even be a known, real person - it can be "To Whom It May Concern"). Reuses the same
// .sig-block/.sig-slot markup as the receipt, narrowed to about half width via .sig-grid.single so one
// signature block doesn't stretch across the full page.
function letterSignOffHtml(doc: DocumentData) {
  if (!doc.adminSignOff) return ''
  const t = labelsFor(doc.language)

  return `
    <div class="signatures">
      <div class="sig-grid single">
        <div class="sig-block">
          <div class="sig-party">${escapeHtml(t.issuedBy)}</div>
          <div class="sig-row"><span class="sig-row-value">${escapeHtml(doc.adminSignOff)}</span></div>
          <div class="sig-slot"></div>
          <div class="sig-row sig-row-blank"><span class="sig-row-label">${escapeHtml(t.signature)}:</span><span class="sig-row-value"></span></div>
          <div class="sig-row"><span class="sig-row-label">${escapeHtml(t.signatureDate)}:</span><span class="sig-row-value"></span></div>
        </div>
      </div>
    </div>`
}
