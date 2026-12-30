import { Fragment } from 'react'
import styles from '../Books.module.css'
import paper from '../Papers.module.css'
import { dayShort } from '../format'
import { ACCEPT_TEXT, dLong, dText, labelsOf, lineAmount, m2, qText, SECTIONS } from '../papers'
import type { FeeDoc, PaperCompany, PaperDoc } from '../papers'

const LOGO = '/nextudio-logo.webp'

// text typed on several lines keeps its lines
const Lines = ({ text }: { text: string }) => <>{text.split('\n').map((line, index) => <Fragment key={index}>{index > 0 && <br />}{line}</Fragment>)}</>

function CompanyBlock({ company }: { company: PaperCompany }) {
  return (
    <div className={paper.ivCo}>
      <b>{company.name}</b>
      {company.lines.map((line, index) => <Fragment key={index}><br />{line}</Fragment>)}
      <br /><br />{company.phone}<br />{company.mobile}<br />{company.web}
    </div>
  )
}

function Acceptance({ doc }: { doc: PaperDoc }) {
  const column = (title: string, name: string, representative: string, position: string, signature: string) => (
    <div className={paper.ivAccCol}>
      <b>{title}</b>
      <div className={paper.ivAccLine}><span>Client / Company Name:</span> {name}</div>
      <div className={paper.ivAccLine}><span>Authorized Representative:</span> {representative}</div>
      <div className={paper.ivAccLine}><span>Title / Position:</span> {position}</div>
      <div className={paper.ivAccLine + ' ' + paper.ivAccSig}><span>Signature:</span>{signature && <img src={signature} alt="Signature" />}</div>
      <div className={paper.ivAccLine}><span>Date:</span></div>
    </div>
  )
  return (
    <div className={paper.ivAcc}>
      <h4>Acceptance &amp; Signatures</h4>
      <p>{ACCEPT_TEXT}</p>
      <div className={paper.ivAccGrid}>
        {column('Client', doc.client, doc.crep, doc.ctitle, '')}
        {column('Nextudio', 'Nextudio Architects', doc.nrep, doc.ntitle, doc.signature)}
      </div>
    </div>
  )
}

// An invoice or an estimate as it is printed
export function PaperView({ doc, company }: { doc: PaperDoc; company: PaperCompany }) {
  const hasVat = doc.vat > 0
  const L = labelsOf(doc)
  return (
    <div className={paper.ivPaper} data-paper={doc.number}>
      <div className={paper.ivHead}>
        <div className={paper.ivLogo}><img src={LOGO} alt="Nextudio architects" /></div>
        <div className={paper.ivRight}>
          <h3>{L.title}</h3>
          {doc.summary && <div className={paper.ivSummary}>{doc.summary}</div>}
          <CompanyBlock company={company} />
        </div>
      </div>
      <div className={paper.ivMid}>
        <div className={paper.ivTo}><span>Bill to</span><b>{doc.client}</b>{doc.email && <><br />{doc.email}</>}</div>
        <dl className={paper.ivMeta}>
          <dt>{L.number}</dt><dd>{doc.number}</dd>
          {doc.po && <><dt>P.O./S.O. Number:</dt><dd>{doc.po}</dd></>}
          <dt>{L.date}</dt><dd>{dText(doc.date)}</dd>
          {doc.due && <><dt>{L.due}</dt><dd>{dText(doc.due)}</dd></>}
          {hasVat && <><dt>VAT Number:</dt><dd>{company.vatNumber}</dd></>}
          <dt className={paper.ivHl}>{L.amount}</dt><dd className={paper.ivHl}><b>{m2(doc.open)}</b></dd>
        </dl>
      </div>
      {doc.intro && <div className={paper.ivNote}><div><Lines text={doc.intro} /></div></div>}
      <div className={styles.scroll}>
        <table>
          <tbody>
            <tr><th>Services</th><th className={paper.ivN}>Quantity</th><th className={paper.ivN}>Unit Price</th><th className={paper.ivN}>Amount</th></tr>
            {doc.items.map((item, index) => (
              <tr key={index}>
                <td className={paper.ivSv}>
                  <b>{item.service}</b>
                  {item.description && <div><Lines text={item.description} /></div>}
                  {item.vat && <div className={paper.ivVt}>VAT {company.vatRate}%</div>}
                </td>
                <td className={paper.ivN}>{qText(item.quantity)}</td>
                <td className={paper.ivN}>{m2(item.unit_price)}</td>
                <td className={paper.ivN}>{m2(lineAmount(item))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className={paper.ivMeta + ' ' + paper.ivTots}>
        {(doc.discountAmount > 0 || hasVat) && <><dt>Subtotal:</dt><dd>{m2(doc.subtotal)}</dd></>}
        {doc.discountAmount > 0 && doc.discount && <><dt>{doc.discount.name || 'Discount'}{doc.discount.type === '%' ? ` (${qText(doc.discount.amount)}%)` : ''}:</dt><dd>({m2(doc.discountAmount)})</dd></>}
        {hasVat && <><dt>VAT {company.vatRate}%:</dt><dd>{m2(doc.vat)}</dd></>}
        {!doc.estimate && <><dt>Total:</dt><dd><b>{m2(doc.total)}</b></dd></>}
        {doc.paid > 0 && <><dt>Payments received:</dt><dd>({m2(doc.paid)})</dd></>}
        {doc.writtenOff > 0 && <><dt>Written off:</dt><dd>({m2(doc.writtenOff)})</dd></>}
        <dt className={paper.ivHl}>{L.amount}</dt><dd className={paper.ivHl}><b>{m2(doc.open)}</b></dd>
      </dl>
      {SECTIONS.filter(([key]) => doc[key]).map(([key, title]) => <div key={key} className={paper.ivNote}><b>{title}</b><div><Lines text={doc[key]} /></div></div>)}
      {doc.memo && <div className={paper.ivNote}><b>Notes / Terms</b><div><Lines text={doc.memo} /></div></div>}
      {doc.footer && <div className={paper.ivFoot}>{doc.footer}</div>}
      {doc.accept && <Acceptance doc={doc} />}
    </div>
  )
}

// The fee invoice of a project account as it is printed
export function FeePaperView({ doc, company }: { doc: FeeDoc; company: PaperCompany }) {
  return (
    <div className={paper.ivPaper} data-fee-paper>
      <div className={paper.ivHead}>
        <div className={paper.ivLogo}><img src={LOGO} alt="Nextudio architects" /></div>
        <div className={paper.ivRight}>
          <h3>INVOICE</h3>
          <div className={paper.ivSummary}>Contracting fees · {doc.account}</div>
          <CompanyBlock company={company} />
        </div>
      </div>
      <div className={paper.ivMid}>
        <div className={paper.ivTo}><span>BILL TO</span><b>{doc.client || doc.account}</b><br />{doc.account}{doc.percent ? ` · fee rate ${doc.percent}% on site costs` : ''}</div>
        <dl className={paper.ivMeta}>
          <dt>Invoice Number:</dt><dd>{doc.number}</dd>
          <dt>Period:</dt><dd>{dayShort(doc.from)} to {dayShort(doc.to)}</dd>
          <dt>Invoice Date:</dt><dd>{dLong(doc.today)}</dd>
          <dt className={paper.ivHl}>Amount Due (USD):</dt><dd className={paper.ivHl}><b>{m2(doc.due)}</b></dd>
        </dl>
      </div>
      <div className={styles.scroll}>
        <table>
          <tbody>
            <tr><th>Date</th><th>Description</th><th className={paper.ivN}>Fee</th></tr>
            {doc.lines.map((line, index) => <tr key={index}><td>{line.date}</td><td className={paper.ivWide}>{line.description}{line.taken && <> <span className={paper.ivMu}>(already taken)</span></>}</td><td className={paper.ivN}>{m2(line.amount)}</td></tr>)}
            {doc.lines.length === 0 && <tr><td colSpan={3} className={paper.ivMu}>No fees in these dates.</td></tr>}
          </tbody>
        </table>
      </div>
      <dl className={paper.ivMeta + ' ' + paper.ivFeeTots}>
        <dt>Fees before this period:</dt><dd>{m2(doc.before)}</dd>
        <dt>Fees this period:</dt><dd>{m2(doc.now)}</dd>
        <dt>Total fees to date:</dt><dd><b>{m2(doc.total)}</b></dd>
        <dt>Already paid to Nextudio:</dt><dd>{m2(doc.moved)}</dd>
        {doc.discount > 0 && <><dt>Discount:</dt><dd>({m2(doc.discount)})</dd></>}
        <dt className={paper.ivHl}>Amount due (USD):</dt><dd className={paper.ivHl}><b>{m2(doc.due)}</b></dd>
      </dl>
      <div className={paper.ivFoot}>Paid from the project account to Nextudio. Thank you for your cooperation.</div>
    </div>
  )
}
