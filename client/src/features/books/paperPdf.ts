import { ACCEPT_TEXT, dLong, dMedium, dText, labelsOf, lineAmount, m2, qText, SECTIONS } from './papers'
import type { FeeDoc, PaperCompany, PaperDoc } from './papers'

// The PDF and the JPEG of an invoice, an estimate or a fee invoice. One drawing for both: the PDF library draws it
// on A4 pages, and for a JPEG the same drawing is painted on a canvas.

type Align = { align?: 'left' | 'right' | 'center' }
interface Pen {
  addImage(src: string, format: string, x: number, y: number, w: number, h: number): unknown
  setTextColor(...color: number[]): unknown
  setFillColor(...color: number[]): unknown
  setDrawColor(...color: number[]): unknown
  setFont(name: string, style?: string): unknown
  setFontSize(size: number): unknown
  setLineWidth(width: number): unknown
  text(text: string | string[], x: number, y: number, options?: Align): unknown
  splitTextToSize(text: string, width: number): string[]
  getTextWidth(text: string): number
  line(x1: number, y1: number, x2: number, y2: number): unknown
  rect(x: number, y: number, w: number, h: number, style?: string): unknown
  addPage(): unknown
  getNumberOfPages(): number
  setPage(page: number): unknown
}

// ---- the logo, as a PNG the PDF library can place ----

const LOGO_URL = '/nextudio-logo.webp'
// the logo is drawn 60 mm wide; its height follows the picture
const LOGO_WIDTH = 60
let logo: Promise<{ src: string; height: number }> | null = null

export function loadLogo() {
  logo ??= new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d')!.drawImage(image, 0, 0)
      resolve({ src: canvas.toDataURL('image/png'), height: Math.round(((LOGO_WIDTH * image.naturalHeight) / image.naturalWidth) * 10) / 10 })
    }
    image.onerror = () => {
      logo = null
      reject(new Error('Could not load the logo.'))
    }
    image.src = LOGO_URL
  })
  return logo
}

// ---- the same drawing painted on a canvas, for a JPEG ----

type Op =
  | { t: 'x'; s: string; x: number; y: number; a: CanvasTextAlign; f: string; c: string }
  | { t: 'l'; x1: number; y1: number; x2: number; y2: number; c: string; w: number }
  | { t: 'r'; x: number; y: number; w: number; h: number; st: string; fc: string; dc: string; lw: number }
  | { t: 'i'; src: string; x: number; y: number; w: number; h: number }

class CanvasPen implements Pen {
  private k = 7
  private pages: Op[][] = [[]]
  private cur = 0
  private fs = 16
  private fw = 'normal'
  private tc = '#111'
  private fc = '#000'
  private dc = '#000'
  private lw = 0.2
  private mc = document.createElement('canvas').getContext('2d')!

  private op(o: Op) {
    this.pages[this.cur].push(o)
  }
  private col(a: number[]) {
    return a.length >= 3 ? `rgb(${a[0]},${a[1]},${a[2]})` : `rgb(${a[0]},${a[0]},${a[0]})`
  }
  private font(px: number) {
    return `${this.fw === 'bold' ? 'bold ' : ''}${px}px Helvetica, Arial, sans-serif`
  }
  private mm() {
    return (this.fs * 25.4) / 72
  }
  setFont(_name: string, style?: string) {
    this.fw = style || 'normal'
  }
  setFontSize(size: number) {
    this.fs = size
  }
  setLineWidth(width: number) {
    this.lw = width
  }
  setTextColor(...a: number[]) {
    this.tc = this.col(a)
  }
  setFillColor(...a: number[]) {
    this.fc = this.col(a)
  }
  setDrawColor(...a: number[]) {
    this.dc = this.col(a)
  }
  addPage() {
    this.pages.push([])
    this.cur = this.pages.length - 1
  }
  getNumberOfPages() {
    return this.pages.length
  }
  setPage(page: number) {
    this.cur = page - 1
  }
  getTextWidth(text: string) {
    this.mc.font = this.font(100)
    return (this.mc.measureText(String(text)).width / 100) * this.mm()
  }
  splitTextToSize(text: string, width: number) {
    const out: string[] = []
    for (const para of String(text ?? '').split('\n')) {
      let line = ''
      for (const word of para.split(' ')) {
        const tried = line ? line + ' ' + word : word
        if (line && this.getTextWidth(tried) > width) {
          out.push(line)
          line = word
        } else line = tried
      }
      out.push(line)
    }
    return out
  }
  text(text: string | string[], x: number, y: number, options: Align = {}) {
    const lines = Array.isArray(text) ? text : [String(text)]
    const lineHeight = this.mm() * 1.15
    lines.forEach((s, i) => this.op({ t: 'x', s, x, y: y + i * lineHeight, a: options.align || 'left', f: this.font(this.mm() * this.k), c: this.tc }))
  }
  line(x1: number, y1: number, x2: number, y2: number) {
    this.op({ t: 'l', x1, y1, x2, y2, c: this.dc, w: this.lw })
  }
  rect(x: number, y: number, w: number, h: number, style?: string) {
    this.op({ t: 'r', x, y, w, h, st: style || 'S', fc: this.fc, dc: this.dc, lw: this.lw })
  }
  addImage(src: string, _format: string, x: number, y: number, w: number, h: number) {
    this.op({ t: 'i', src, x, y, w, h })
  }
  async output(): Promise<Blob> {
    const k = this.k
    const W = 210 * k
    const H = 297 * k
    const gap = 24
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H * this.pages.length + gap * (this.pages.length - 1)
    const c = canvas.getContext('2d')!
    c.fillStyle = '#d9d9d9'
    c.fillRect(0, 0, canvas.width, canvas.height)
    const images: Record<string, HTMLImageElement | null> = {}
    for (const page of this.pages)
      for (const o of page)
        if (o.t === 'i' && !(o.src in images))
          images[o.src] = await new Promise<HTMLImageElement | null>((ok) => {
            const image = new Image()
            image.onload = () => ok(image)
            image.onerror = () => ok(null)
            image.src = o.src
          })
    this.pages.forEach((page, n) => {
      const oy = n * (H + gap)
      c.fillStyle = '#fff'
      c.fillRect(0, oy, W, H)
      for (const o of page) {
        if (o.t === 'x') {
          c.font = o.f
          c.fillStyle = o.c
          c.textAlign = o.a
          c.textBaseline = 'alphabetic'
          c.fillText(o.s, o.x * k, oy + o.y * k)
        } else if (o.t === 'l') {
          c.strokeStyle = o.c
          c.lineWidth = Math.max(1, o.w * k)
          c.beginPath()
          c.moveTo(o.x1 * k, oy + o.y1 * k)
          c.lineTo(o.x2 * k, oy + o.y2 * k)
          c.stroke()
        } else if (o.t === 'r') {
          if (/F/.test(o.st)) {
            c.fillStyle = o.fc
            c.fillRect(o.x * k, oy + o.y * k, o.w * k, o.h * k)
          }
          if (/S|D/.test(o.st)) {
            c.strokeStyle = o.dc
            c.lineWidth = Math.max(1, o.lw * k)
            c.strokeRect(o.x * k, oy + o.y * k, o.w * k, o.h * k)
          }
        } else {
          const image = images[o.src]
          if (image) c.drawImage(image, o.x * k, oy + o.y * k, o.w * k, o.h * k)
        }
      }
    })
    return new Promise<Blob>((ok, no) => canvas.toBlob((blob) => (blob ? ok(blob) : no(new Error('Could not make the image.'))), 'image/jpeg', 0.92))
  }
}

// ---- the invoice or estimate ----

const W = 210
const M = 14

function drawPaper(d: Pen, D: PaperDoc, CO: PaperCompany, logoImage: { src: string; height: number }) {
  const hasVat = D.vat > 0
  const L = labelsOf(D)
  const vatLabel = `VAT ${CO.vatRate}%`
  let y: number
  d.addImage(logoImage.src, 'PNG', M, 16, LOGO_WIDTH, logoImage.height)
  d.setTextColor(17)
  d.setFont('helvetica', 'normal')
  d.setFontSize(22)
  d.text(L.title, W - M, 22, { align: 'right' })
  d.setFontSize(9.5)
  if (D.summary) {
    d.setTextColor(130)
    d.text(d.splitTextToSize(String(D.summary), 95), W - M, 28, { align: 'right' })
    d.setTextColor(17)
  }
  y = 37
  d.setFont('helvetica', 'bold')
  d.text(CO.name, W - M, y, { align: 'right' })
  d.setFont('helvetica', 'normal')
  for (const line of CO.lines) {
    y += 4.6
    d.text(line, W - M, y, { align: 'right' })
  }
  y += 8
  for (const line of [CO.phone, CO.mobile, CO.web]) {
    d.text(line, W - M, y, { align: 'right' })
    y += 4.6
  }
  y += 2
  d.setDrawColor(210)
  d.setLineWidth(0.3)
  d.line(0, y, W, y)
  y += 8
  const top = y
  d.setTextColor(150)
  d.text('Bill to', M, y)
  d.setTextColor(17)
  d.setFont('helvetica', 'bold')
  d.text(String(D.client || ''), M, y + 5)
  d.setFont('helvetica', 'normal')
  if (D.email) d.text(String(D.email), M, y + 10)
  const mx = W - 62
  const meta: [string, string][] = [[L.number, D.number], ...(D.po ? ([['P.O./S.O. Number:', D.po]] as [string, string][]) : []), [L.date, dText(D.date)], ...(D.due ? ([[L.due, dText(D.due)]] as [string, string][]) : []), ...(hasVat ? ([['VAT Number:', CO.vatNumber]] as [string, string][]) : [])]
  for (const [k, v] of meta) {
    d.setFont('helvetica', 'bold')
    d.text(k, mx, y, { align: 'right' })
    d.setFont('helvetica', 'normal')
    d.text(String(v), mx + 3, y)
    y += 5.4
  }
  d.setFillColor(240, 240, 240)
  d.rect(mx - 38, y - 4, W - M - mx + 38, 6.2, 'F')
  d.setFont('helvetica', 'bold')
  d.text(L.amount, mx, y, { align: 'right' })
  d.text(m2(D.open), mx + 3, y)
  y = Math.max(y, top + 14) + 10
  if (D.intro) {
    d.setFontSize(9.5)
    d.setTextColor(17)
    for (const t of d.splitTextToSize(String(D.intro), W - 2 * M)) {
      d.text(t, M, y)
      y += 4.6
    }
    y += 6
  }
  const cQ = W - M - 62
  const cP = W - M - 30
  const bar = () => {
    d.setFillColor(0, 0, 0)
    d.rect(0, y - 5.5, W, 9, 'F')
    d.setTextColor(255)
    d.setFont('helvetica', 'bold')
    d.setFontSize(9.5)
    d.text('Services', M, y)
    d.text('Quantity', cQ, y, { align: 'right' })
    d.text('Unit Price', cP, y, { align: 'right' })
    d.text('Amount', W - M, y, { align: 'right' })
    d.setTextColor(17)
    d.setFont('helvetica', 'normal')
    y += 9
  }
  bar()
  for (const it of D.items) {
    d.setFontSize(9.5)
    const S = d.splitTextToSize(String(it.service || ''), cQ - M - 22)
    d.setFontSize(8.8)
    const T = it.description ? d.splitTextToSize(String(it.description), cQ - M - 22) : []
    const need = 4.4 * S.length + 4 * T.length + (it.vat ? 4 : 0) + 3
    if (y + Math.min(need, 40) > 262) {
      d.addPage()
      y = 20
      bar()
    }
    d.setFontSize(9.5)
    d.setFont('helvetica', 'bold')
    if (S.length && S[0]) d.text(S, M, y)
    d.setFont('helvetica', 'normal')
    d.text(qText(it.quantity), cQ, y, { align: 'right' })
    d.text(m2(it.unit_price), cP, y, { align: 'right' })
    d.text(m2(lineAmount(it)), W - M, y, { align: 'right' })
    let yy = y + (S[0] ? 4.4 * S.length : 0)
    d.setFontSize(8.8)
    d.setTextColor(90)
    for (const t of T) {
      if (yy > 272) {
        d.addPage()
        yy = 20
      }
      d.text(t, M, yy)
      yy += 4
    }
    if (it.vat) {
      d.text(vatLabel, M, yy)
      yy += 4
    }
    d.setTextColor(17)
    y = Math.max(yy, y + 4.4) + 2.5
    d.setDrawColor(230)
    d.setLineWidth(0.4)
    d.line(M, y - 3.5, W - M, y - 3.5)
  }
  const rows: [string, string, number?][] = [
    ...(D.discountAmount || hasVat ? ([['Subtotal:', m2(D.subtotal)]] as [string, string][]) : []),
    ...(D.discountAmount && D.discount ? ([[(D.discount.name || 'Discount') + (D.discount.type === '%' ? ' (' + qText(D.discount.amount) + '%)' : '') + ':', '(' + m2(D.discountAmount) + ')']] as [string, string][]) : []),
    ...(hasVat ? ([[vatLabel + ':', m2(D.vat)]] as [string, string][]) : []),
    ...(D.estimate ? [] : ([['Total:', m2(D.total), 1]] as [string, string, number][])),
    ...(D.paid ? ([['Payments received:', '(' + m2(D.paid) + ')']] as [string, string][]) : []),
    ...(D.writtenOff ? ([['Written off:', '(' + m2(D.writtenOff) + ')']] as [string, string][]) : []),
    [L.amount, m2(D.open), 2],
  ]
  if (y + rows.length * 6.4 > 268) {
    d.addPage()
    y = 24
  }
  y += 5
  d.setFontSize(9.5)
  const sx = W - 50
  for (const [k, v, bold] of rows) {
    if (bold === 2) {
      d.setFillColor(240, 240, 240)
      d.rect(W / 2 - 10, y - 4.4, W / 2 + 10 - M, 6.6, 'F')
    }
    d.setFont('helvetica', 'bold')
    d.text(d.splitTextToSize(k, 80), sx, y, { align: 'right' })
    d.setFont('helvetica', bold ? 'bold' : 'normal')
    d.text(v, W - M, y, { align: 'right' })
    y += 6.4
  }
  const section = (title: string, words: string) => {
    y += 5
    d.setFontSize(9.5)
    d.setTextColor(17)
    const T = d.splitTextToSize(String(words), W - 2 * M)
    if (y + 12 > 272) {
      d.addPage()
      y = 24
    }
    d.setFont('helvetica', 'bold')
    d.setFontSize(11)
    d.text(title, M, y)
    y += 6
    d.setFontSize(9.5)
    d.setFont('helvetica', 'normal')
    for (const t of T) {
      if (y > 274) {
        d.addPage()
        y = 20
      }
      d.text(t, M, y)
      y += 4.6
    }
  }
  for (const [key, title] of SECTIONS) if (D[key]) section(title, D[key])
  if (D.memo) {
    y += 4
    d.setFontSize(8.8)
    const T = d.splitTextToSize(String(D.memo), W - 2 * M)
    if (y + 10 > 272) {
      d.addPage()
      y = 24
    }
    d.setFont('helvetica', 'bold')
    d.text('Notes / Terms', M, y)
    y += 5
    d.setFont('helvetica', 'normal')
    for (const t of T) {
      if (y > 272) {
        d.addPage()
        y = 20
      }
      d.text(t, M, y)
      y += 4
    }
  }
  // the footer goes on the last page of the invoice itself, before the page of signatures
  let footerPage = 0
  if (D.accept) {
    footerPage = d.getNumberOfPages()
    d.addPage()
    d.addImage(logoImage.src, 'PNG', M, 16, LOGO_WIDTH, logoImage.height)
    d.setTextColor(17)
    d.setFont('helvetica', 'normal')
    d.setFontSize(22)
    d.text(L.title, W - M, 22, { align: 'right' })
    if (D.summary) {
      d.setFontSize(9.5)
      d.setTextColor(130)
      d.text(d.splitTextToSize(String(D.summary), 95), W - M, 28, { align: 'right' })
    }
    d.setDrawColor(210)
    d.setLineWidth(0.3)
    d.line(0, 38, W, 38)
    y = 50
    d.setTextColor(17)
    d.setFont('helvetica', 'bold')
    d.setFontSize(13)
    d.text('Acceptance & Signatures', M, y)
    y += 6
    d.setFont('helvetica', 'normal')
    d.setFontSize(9)
    d.setTextColor(90)
    for (const t of d.splitTextToSize(ACCEPT_TEXT, W - 2 * M)) {
      d.text(t, M, y)
      y += 4.4
    }
    y += 8
    const cw = (W - 2 * M - 12) / 2
    const columns: [number, string, string, string, string, string][] = [
      [M, 'Client', D.client, D.crep, D.ctitle, ''],
      [M + cw + 12, 'Nextudio', 'Nextudio Architects', D.nrep, D.ntitle, D.signature],
    ]
    for (const [x, title, name, representative, position, signature] of columns) {
      let yy = y
      d.setTextColor(17)
      d.setFont('helvetica', 'bold')
      d.setFontSize(10.5)
      d.text(title, x, yy)
      d.setDrawColor(200)
      d.setLineWidth(0.3)
      d.line(x, yy + 2, x + cw, yy + 2)
      yy += 12
      d.setFontSize(9)
      const fields: [string, string, number][] = [
        ['Client / Company Name:', name, 10],
        ['Authorized Representative:', representative, 10],
        ['Title / Position:', position, 10],
        ['Signature:', '', 22],
        ['Date:', '', 10],
      ]
      for (const [label, value, height] of fields) {
        d.setFont('helvetica', 'normal')
        d.setTextColor(110)
        d.text(label, x, yy)
        d.setTextColor(17)
        if (value) d.text(String(value), x + d.getTextWidth(label) + 2, yy)
        if (label === 'Signature:' && signature) {
          try {
            d.addImage(signature, /^data:image\/jpe?g/.test(signature) ? 'JPEG' : 'PNG', x + 22, yy - 6, 40, 16)
          } catch {
            // a picture the PDF cannot place is left out; the paper is still made
          }
        }
        yy += height - 8
        d.line(x, yy + 2, x + cw, yy + 2)
        yy += 8
      }
    }
  }
  const pageCount = d.getNumberOfPages()
  for (let p = 1; p <= pageCount; p++) {
    d.setPage(p)
    d.setFontSize(9)
    d.setTextColor(130)
    d.setFont('helvetica', 'normal')
    if (p === (footerPage || pageCount) && D.footer) d.text(String(D.footer), W / 2, 282, { align: 'center' })
    if (pageCount > 1) d.text('Page ' + p + ' of ' + pageCount, W - M, 290, { align: 'right' })
  }
}

// ---- the fee invoice of a project account ----

function drawFeePaper(d: Pen, f: FeeDoc, CO: PaperCompany, logoImage: { src: string; height: number }) {
  let y: number
  d.addImage(logoImage.src, 'PNG', M, 16, LOGO_WIDTH, logoImage.height)
  d.setTextColor(17)
  d.setFont('helvetica', 'normal')
  d.setFontSize(22)
  d.text('INVOICE', W - M, 22, { align: 'right' })
  d.setFontSize(9.5)
  d.setTextColor(130)
  d.text('Contracting fees · ' + f.account, W - M, 28, { align: 'right' })
  d.setTextColor(17)
  y = 37
  d.setFont('helvetica', 'bold')
  d.text(CO.name, W - M, y, { align: 'right' })
  d.setFont('helvetica', 'normal')
  for (const line of CO.lines) {
    y += 4.6
    d.text(line, W - M, y, { align: 'right' })
  }
  y += 8
  for (const line of [CO.phone, CO.mobile, CO.web]) {
    d.text(line, W - M, y, { align: 'right' })
    y += 4.6
  }
  y += 2
  d.setDrawColor(210)
  d.setLineWidth(0.3)
  d.line(0, y, W, y)
  y += 8
  const top = y
  d.setTextColor(150)
  d.text('BILL TO', M, y)
  d.setTextColor(17)
  d.setFont('helvetica', 'bold')
  d.text(String(f.client || f.account), M, y + 5)
  d.setFont('helvetica', 'normal')
  d.text(f.account + (f.percent ? ' · fee rate ' + f.percent + '%' : ''), M, y + 10)
  const mx = W - 62
  const meta: [string, string][] = [
    ['Invoice Number:', f.number],
    ['Period:', dMedium(f.from) + ' to ' + dMedium(f.to)],
    ['Invoice Date:', dLong(f.today)],
  ]
  for (const [k, v] of meta) {
    d.setFont('helvetica', 'bold')
    d.text(k, mx, y, { align: 'right' })
    d.setFont('helvetica', 'normal')
    d.text(v, mx + 3, y)
    y += 5.4
  }
  d.setFillColor(240, 240, 240)
  d.rect(mx - 36, y - 4, W - M - mx + 36, 6.2, 'F')
  d.setFont('helvetica', 'bold')
  d.text('Amount Due (USD):', mx, y, { align: 'right' })
  d.text(m2(f.due), mx + 3, y)
  y = Math.max(y, top + 12) + 8
  const bar = () => {
    d.setFillColor(0, 0, 0)
    d.rect(0, y - 5.5, W, 9, 'F')
    d.setTextColor(255)
    d.setFont('helvetica', 'bold')
    d.setFontSize(9)
    d.text('Date', M, y)
    d.text('Description', M + 24, y)
    d.text('Fee', W - M, y, { align: 'right' })
    d.setTextColor(17)
    d.setFont('helvetica', 'normal')
    y += 8
  }
  bar()
  for (const line of f.lines) {
    const T = d.splitTextToSize(line.description + (line.taken ? ' (already taken)' : ''), W - M - 40 - M - 24)
    const h = 4.2 * Math.max(T.length, 1)
    if (y + h > 272) {
      d.addPage()
      y = 20
      bar()
    }
    d.text(dMedium(line.date), M, y)
    d.text(T, M + 24, y)
    d.text(m2(line.amount), W - M, y, { align: 'right' })
    y += h + 1.5
    d.setDrawColor(230)
    d.line(M, y - 3.5, W - M, y - 3.5)
  }
  if (!f.lines.length) {
    d.text('No fees in these dates.', M + 24, y)
    y += 6
  }
  if (y > 235) {
    d.addPage()
    y = 24
  }
  y += 6
  const sx = W - 60
  d.setFontSize(9.5)
  const rows: [string, number, number?][] = [
    ['Fees before this period:', f.before],
    ['Fees this period:', f.now],
    ['Total fees to date:', f.total],
    ['Already paid to Nextudio:', f.moved],
    ...(f.discount ? ([['Discount:', -f.discount]] as [string, number][]) : []),
    ['Amount due (USD):', f.due, 1],
  ]
  for (const [k, v, bold] of rows) {
    if (bold) {
      d.setDrawColor(225)
      d.setLineWidth(0.6)
      d.line(W / 2, y - 4, W - M, y - 4)
      y += 2
    }
    d.setFont('helvetica', 'bold')
    d.text(k, sx, y, { align: 'right' })
    d.setFont('helvetica', bold ? 'bold' : 'normal')
    d.text(v < 0 ? '(' + m2(-v) + ')' : m2(v), W - M, y, { align: 'right' })
    y += 5.6
  }
  d.setFontSize(9)
  d.setTextColor(130)
  d.setFont('helvetica', 'normal')
  d.text('Paid from the project account to Nextudio. Thank you for your cooperation.', W / 2, 280, { align: 'center' })
}

// ---- making the files ----

type Draw = (pen: Pen, logoImage: { src: string; height: number }) => void

async function asPdf(draw: Draw): Promise<Blob> {
  const [{ jsPDF }, logoImage] = await Promise.all([import('jspdf'), loadLogo()])
  const pdf = new jsPDF({ unit: 'mm', format: 'a4' })
  draw(pdf as unknown as Pen, logoImage)
  return pdf.output('blob')
}

async function asJpeg(draw: Draw): Promise<Blob> {
  const pen = new CanvasPen()
  draw(pen, await loadLogo())
  return pen.output()
}

export const paperPdf = (doc: PaperDoc, company: PaperCompany) => asPdf((pen, logoImage) => drawPaper(pen, doc, company, logoImage))
export const paperJpeg = (doc: PaperDoc, company: PaperCompany) => asJpeg((pen, logoImage) => drawPaper(pen, doc, company, logoImage))
export const feePaperPdf = (doc: FeeDoc, company: PaperCompany) => asPdf((pen, logoImage) => drawFeePaper(pen, doc, company, logoImage))

// The browser saves the file under that name
export function saveFile(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

// "0 3 123 456" -> "9613123456": a phone number as WhatsApp wants it (a local number gets the country's code)
export function whatsappNumber(phone: string | null | undefined) {
  let p = String(phone || '').replace(/[^\d+]/g, '')
  if (p.startsWith('+')) p = p.slice(1)
  else if (p.startsWith('00')) p = p.slice(2)
  else if (p.startsWith('0')) p = '961' + p.slice(1)
  else if (p && p.length <= 8) p = '961' + p
  return p
}

// What the screen says after "WhatsApp": a sentence, and the link that opens the chat when there is one
export type ShareResult = { text: string; link?: string }

// Sends a JPEG to WhatsApp. On a phone the share menu opens. On a computer the picture is copied (or saved when it
// cannot be copied) and WhatsApp opens on the customer's number, for the picture to be pasted in the chat.
export async function sendJpeg(blob: Blob, filename: string, phone: string | null | undefined, text: string): Promise<ShareResult> {
  const file = new File([blob], filename, { type: 'image/jpeg' })
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], text })
      return { text: 'Sent to the share menu: pick WhatsApp and the chat.' }
    }
  } catch (err) {
    if ((err as { name?: string } | null)?.name === 'AbortError') return { text: 'Not sent.' }
  }
  let copied = false
  try {
    if (window.ClipboardItem && navigator.clipboard?.write) {
      const png = await new Promise<Blob | null>((ok) => {
        const image = new Image()
        image.onload = () => {
          const canvas = document.createElement('canvas')
          canvas.width = image.width
          canvas.height = image.height
          canvas.getContext('2d')!.drawImage(image, 0, 0)
          canvas.toBlob(ok, 'image/png')
        }
        image.onerror = () => ok(null)
        image.src = URL.createObjectURL(blob)
      })
      if (png) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
        copied = true
      }
    }
  } catch {
    // the browser would not copy a picture: it is saved as a file instead
  }
  let saved = false
  if (!copied) {
    try {
      saveFile(filename, blob)
      saved = true
    } catch {
      // nothing to do: the sentence below says so
    }
  }
  const link = 'https://wa.me/' + whatsappNumber(phone) + '?text=' + encodeURIComponent(text)
  if (copied) {
    try {
      window.open(link, '_blank', 'noopener')
    } catch {
      // a blocked pop-up: the link is on the screen
    }
  }
  return { link, text: copied ? 'The image is ready: in the WhatsApp chat press Ctrl+V, then send.' : saved ? 'JPEG saved (' + filename + '). In the WhatsApp chat, attach it, then send.' : "Couldn't make the image here." }
}
