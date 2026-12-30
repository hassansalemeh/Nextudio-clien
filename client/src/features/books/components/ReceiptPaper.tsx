import type { CompanyDetails } from '../types'
import paper from './ReceiptPaper.module.css'

export type PaperData = {
  // 'in': a receipt; 'out': a payment voucher, or a transfer voucher when it is for a move between accounts
  kind: 'in' | 'out'
  transfer: boolean
  number: string
  date: string
  project: string
  party: string
  phone: string
  service: string
  // how the money moved, in words ("cash", "bank transfer (…)")
  way: string
  items: { description: string; amount: number }[]
  total: number
  signerName: string
  cancelled?: boolean
}

const cash = (value: number) => `$${(Number(value) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const longDay = (day: string) => {
  const date = new Date(`${day}T00:00:00`)
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}
const paperTitle = (data: { kind: 'in' | 'out'; transfer: boolean }) => (data.kind === 'in' ? 'RECEIPT' : data.transfer ? 'TRANSFER VOUCHER' : 'PAYMENT VOUCHER')

// The receipt as it reads: the same sheet the PDF and the JPEG print. The company block is the company's details.
function ReceiptPaper({ data, company, otherSignature, companySignature }: { data: PaperData; company: CompanyDetails | null; otherSignature: string | null; companySignature: string | null }) {
  const inn = data.kind === 'in'
  const address = (company?.address ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
  const contact = [company?.phone, company?.mobile, company?.website].filter(Boolean)
  return (
    <div className={paper.rcp} data-receipt-paper>
      <div className={paper.rh}>
        <div className={paper.lg}><img src="/nextudio-logo.webp" alt="Nextudio architects" /></div>
        <div className={paper.rt}>
          <h3>{paperTitle(data)}</h3>
          <div className={paper.pj}>{data.project}</div>
          <div className={paper.co}><b>{company?.name ?? ''}</b>{'\n'}{address.join('\n')}{'\n\n'}{contact.join('\n')}</div>
        </div>
      </div>
      <div className={paper.mid}>
        <div className={paper.to}><span>{inn ? 'RECEIVED FROM' : 'PAID TO'}</span><b>{data.party || '—'}</b>{data.phone && <><br />{data.phone}</>}</div>
        <dl className={paper.meta}>
          <dt>{inn ? 'Receipt' : 'Voucher'} Number:</dt><dd>{data.number}</dd>
          <dt>{inn ? 'Receipt' : 'Payment'} Date:</dt><dd>{longDay(data.date)}</dd>
          <dt>Service:</dt><dd>{data.service}</dd>
          <dt className={paper.hl}>Amount {inn ? 'Received' : 'Paid'} (USD):</dt><dd className={paper.hl}><b>{cash(data.total)}</b></dd>
        </dl>
      </div>
      <table>
        <tbody>
          <tr><th>Description</th><th className={paper.n}>Amount</th></tr>
          {data.items.map((item, index) => <tr key={index}><td><b>{data.service}</b><br />{item.description}</td><td className={paper.n}>{cash(item.amount)}</td></tr>)}
        </tbody>
      </table>
      <div className={paper.sum}>
        <b>Total:</b><span>{cash(data.total)}</span>
        <span>{inn ? 'Payment' : 'Paid'} on {longDay(data.date)} using {data.way}:</span><span>{cash(data.total)}</span>
        <b className={paper.big}>Amount {inn ? 'Received' : 'Paid'} (USD):</b><b className={paper.big}>{cash(data.total)}</b>
      </div>
      {data.cancelled && <div className={paper.cancelled}>CANCELLED</div>}
      <div className={paper.sg}>
        <div>{otherSignature ? <img src={otherSignature} alt="Signature" /> : <span className={paper.ln} />}<span>{inn ? 'Paid by' : 'Received by'}: {data.signerName || data.party}</span></div>
        <div>{companySignature ? <img src={companySignature} alt="Nextudio signature" /> : <span className={paper.ln} />}<span>For Nextudio</span></div>
      </div>
      <div className={paper.ft}>Thank you for your cooperation</div>
    </div>
  )
}

export default ReceiptPaper
