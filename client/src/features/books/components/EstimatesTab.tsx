import { Fragment } from 'react'
import { useNavigate } from 'react-router-dom'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksDelete, booksGet, booksPost, booksPut } from '../api'
import styles from '../Books.module.css'
import paper from '../Papers.module.css'
import { money } from '../format'
import type { EstimateList, EstimateRow } from '../papers'
import type { BooksData } from '../types'
import { usePapers } from '../usePapers'
import PaperEditor from './PaperEditor'
import { PaperView } from './PaperView'

// the states of an estimate, in the order the picker shows them
const STATES: [string, string][] = [
  ['draft', 'Draft'],
  ['pending', 'Sent'],
  ['accepted', 'Accepted'],
  ['rejected', 'Declined'],
  ['approved', 'Invoiced'],
]
const isOpen = (estimate: EstimateRow) => estimate.status === 'draft' || estimate.status === 'pending'

// Estimates: quotes for clients, written here with the same editor as invoices. An estimate is not in the books
// until it is turned into an invoice.
function EstimatesTab({ data }: { data: BooksData }) {
  const navigate = useNavigate()
  const list = useLoadData(() => booksGet<EstimateList>('/papers/estimates', 'Could not load the estimates.'), [], 'Could not load the estimates.')
  const papers = usePapers('estimate')

  if (!list.data || !papers.company || !papers.defaults.data) {
    const error = list.error || papers.defaults.error
    return <><h1>Estimates</h1>{error ? <p className="error-message">{error}</p> : <PageLoader label="Loading estimates..." />}</>
  }

  const estimates = list.data.estimates
  const open = estimates.filter(isOpen)
  const number = list.data.next_number
  // "ABC_26_001" -> "ABC_26_xxx"
  const pattern = number.replace(/\d+$/, (digits) => 'x'.repeat(digits.length))
  const { company, preview } = papers

  async function setStatus(estimate: EstimateRow, status: string) {
    try {
      await booksPut(`/papers/estimates/${estimate.id}/status`, { status }, 'Could not save the status.')
      await list.reload()
    } catch (err) {
      papers.say(getErrorMessage(err, 'Could not save the status.'), true)
    }
  }

  async function toInvoice(estimate: EstimateRow) {
    try {
      const made = await booksPost<{ invoice_id: string; invoice_number: string; estimate_number: string }>(`/papers/estimates/${estimate.id}/to-invoice`, { today: localDateString() }, 'try again')
      // the new invoice opens on the Invoices page, with every invoice listed
      navigate('/books/to-collect', { state: { message: `Estimate ${made.estimate_number} is now invoice ${made.invoice_number}. Use Edit to change the due date or anything else.`, preview: made.invoice_id } })
    } catch (err) {
      papers.say('Could not convert: ' + getErrorMessage(err, 'try again'), true)
    }
  }

  async function remove(estimate: EstimateRow) {
    try {
      await booksDelete(`/papers/estimates/${estimate.id}`, 'Could not delete the estimate.')
      if (preview?.id === estimate.id) papers.setPreview(null)
      if (papers.editing?.id === estimate.id) await papers.startAgain('')
      papers.say('')
      await Promise.all([list.reload(), papers.defaults.reload()])
    } catch (err) {
      papers.say(getErrorMessage(err, 'Could not delete the estimate.'), true)
    }
  }

  return (
    <>
      <h1>Estimates</h1>
      <p className={styles.sub}>Quotes for clients{pattern && `, numbered ${pattern}`}. An estimate is not in the books: nothing is owed and nothing counts as income until you turn it into an invoice.</p>

      <dl className="dashboard-metrics">
        <div><dt>Open estimates</dt><dd>{open.length}<span>Draft or sent</span></dd></div>
        <div><dt>Value of open estimates</dt><dd>{money(open.reduce((sum, estimate) => sum + Number(estimate.total), 0))}<span>Not counted as income</span></dd></div>
        <div><dt>Next estimate number</dt><dd>{number}<span>The year in the number follows the estimate date</span></dd></div>
      </dl>

      <PaperEditor
        key={`${papers.editing?.id ?? 'new'}-${papers.version}`}
        kind="estimate"
        data={data}
        editing={papers.editing}
        defaults={papers.defaults.data}
        company={company}
        customers={papers.customers.data ?? []}
        notice={papers.notice}
        onSaved={async (paper, message) => {
          await Promise.all([list.reload(), papers.customers.reload()])
          await papers.startAgain(message)
          await papers.showPreview(paper.id)
        }}
        onCancel={() => papers.startAgain('')}
        onCustomersChanged={() => papers.customers.reload()}
        onSignature={() => papers.defaults.reload()}
      />

      <div className="card">
        <span className={'stat-note' + (papers.message.error ? ' ' + styles.msgError : '')} role="status" data-list-message>
          {papers.message.link && <><a className="btn-sm btn-primary" href={papers.message.link} target="_blank" rel="noopener noreferrer">Open WhatsApp</a>{' '}</>}
          {papers.message.text}
        </span>
        <div className={styles.scroll}>
          <table className={'data-table ' + styles.lines}>
            <thead><tr><th>Estimate</th><th>Project / client</th><th>Date</th><th className="num">Total</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {estimates.map((estimate) => (
                <Fragment key={estimate.id}>
                  <tr data-estimate={estimate.number}>
                    <td><b>{estimate.number}</b></td>
                    <td>{estimate.project_name ?? ''}<div className="stat-note">{estimate.client}</div></td>
                    <td>{estimate.date}</td>
                    <td className="num">{money(estimate.total)}</td>
                    <td>
                      <select aria-label={`Status of ${estimate.number}`} value={estimate.status} onChange={(e) => { e.target.blur(); void setStatus(estimate, e.target.value) }}>
                        {STATES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                      {estimate.invoice_number && <div className="stat-note">Became invoice {estimate.invoice_number}</div>}
                    </td>
                    <td>
                      <span className={styles.inlineActions}>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => papers.togglePreview(estimate.id)}>{preview?.id === estimate.id ? 'Hide' : 'Preview'}</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => papers.savePdf(estimate.id, estimate.number, estimate.project_name)}>PDF</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => papers.saveJpeg(estimate.id, estimate.number, estimate.project_name)}>JPEG</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => papers.whatsapp(estimate.id, estimate.number, estimate.project_name, estimate.phone)}>WhatsApp</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => papers.edit(estimate.id)}>Edit</button>
                        {!estimate.invoice_number && <button type="button" className="btn-sm btn-primary" onClick={() => toInvoice(estimate)}>Turn into invoice</button>}
                        <button type="button" className="btn-sm btn-ghost" onClick={() => remove(estimate)}>Delete</button>
                      </span>
                    </td>
                  </tr>
                  {preview?.id === estimate.id && <tr><td colSpan={6}><div className={paper.ivStp}><PaperView doc={preview.doc} company={company} /></div></td></tr>}
                </Fragment>
              ))}
              {estimates.length === 0 && <tr><td colSpan={6} className="stat-note">No estimates yet. Fill in the form above to make the first one.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}

export default EstimatesTab
