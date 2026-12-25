import { Fragment, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksDelete, booksGet } from '../api'
import styles from '../Books.module.css'
import paper from '../Papers.module.css'
import { listOf, money } from '../format'
import type { InvoiceList, InvoiceRow } from '../papers'
import type { BooksData } from '../types'
import { usePapers } from '../usePapers'
import FeeInvoiceCard from './FeeInvoiceCard'
import PaperEditor from './PaperEditor'
import { PaperView } from './PaperView'

const isOpen = (value: string) => Number(value) > 0.004
// "ABC_26_277" -> "ABC_26_xxx"
const patternOf = (number: string) => number.replace(/\d+$/, (digits) => 'x'.repeat(digits.length))
// how a project is called for short: the part after "Name: ", or the name without its last word
const partOf = (name: string) => (name.includes(': ') ? name.slice(name.indexOf(': ') + 2) : name)
const shortOf = (name: string) => (name.trim().includes(' ') ? name.trim().slice(0, name.trim().lastIndexOf(' ')) : name.trim())

// The sentences of the page that name invoices, projects and numbers: all of it read from the invoices themselves
function wordsOf(invoices: InvoiceRow[], number: string, year: string) {
  const pattern = patternOf(number)
  const nextYear = String(Number(year) + 1)
  // the year inside the number, when the number carries it
  const later = pattern.includes(year.slice(2)) ? pattern.replace(year.slice(2), nextYear.slice(2)) : ''
  // an invoice of the imported books that kept its old number: an open one of this year, of a part of a project
  const kept = invoices.filter((invoice) => invoice.wave_ref && /^\d+$/.test(invoice.wave_ref) && invoice.invoice_number.endsWith(invoice.wave_ref) && invoice.invoice_date.startsWith(year) && isOpen(invoice.to_collect) && invoice.project_name)
  const example = kept.find((invoice) => invoice.project_name!.includes(': ')) ?? kept[0]
  // the old numbers that came in, the highest of them, and the last number missing below it
  const old = invoices.map((invoice) => invoice.wave_ref).filter((ref): ref is string => !!ref && /^\d+$/.test(ref)).map(Number)
  const highest = old.length > 0 ? Math.max(...old) : 0
  const lowest = old.length > 0 ? Math.min(...old) : 0
  let missing = 0
  for (let n = highest - 1; n > lowest && !missing; n--) if (!old.includes(n)) missing = n
  const retention = [...new Set(invoices.filter((invoice) => invoice.kind === 'retention' && invoice.project_name).map((invoice) => invoice.project_name!))]
  const siteWorks = [...new Set(invoices.filter((invoice) => invoice.kind === 'site_works' && invoice.project_name).map((invoice) => shortOf(invoice.project_name!)))]
  return {
    sub: `Every invoice${pattern ? `, numbered ${pattern} in ${year}${later ? ` and ${later} in ${nextYear}` : ''}` : ''}. Wave invoices keep their Wave number${example ? ` (${partOf(example.project_name!)}, Wave ${example.wave_ref}, is ${example.invoice_number})` : ''}. Link a payment on the Money in page to close an invoice.`,
    collect: retention.length > 0 ? `Open invoices and ${listOf(retention)} retention` : 'Open invoices',
    siteWorks: siteWorks.length > 0 ? `${listOf(siteWorks)} contracts (site money, not fees)` : 'Site money, not fees',
    loaded: highest > 0 ? `All Wave invoices up to number ${highest} are loaded with their Wave lines, notes and discounts${missing ? ` (Wave ${missing} was deleted in Wave)` : ''}.` : '',
  }
}

// Invoices: what is still to collect, the next invoice number, the editor of a new invoice, every invoice with what
// was paid and what remains, and the fee invoice of each project account. A payment is recorded on the Money in page.
function ToCollectTab({ data }: { data: BooksData }) {
  const navigate = useNavigate()
  // an estimate just turned into an invoice arrives here with its sentence and the invoice to show
  const arrived = useLocation().state as { message?: string; preview?: string } | null
  const list = useLoadData(() => booksGet<InvoiceList>('/papers/invoices', 'Could not load the invoices.'), [], 'Could not load the invoices.')
  const papers = usePapers('invoice')
  const [showAll, setShowAll] = useState(!!arrived?.preview)
  // goes up when the invoices change, so that the fee invoice card loads again
  const [feeVersion, setFeeVersion] = useState(0)
  const ready = papers.company !== null
  const { say, showPreview } = papers

  useEffect(() => {
    if (!ready || !arrived?.preview) return
    void showPreview(arrived.preview).then(() => say(arrived.message ?? ''))
    // once, when the page opens from the Estimates page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])

  if (!list.data || !papers.company || !papers.defaults.data) {
    const error = list.error || papers.defaults.error
    return <><h1>Invoices</h1>{error ? <p className="error-message">{error}</p> : <PageLoader label="Loading invoices..." />}</>
  }

  const { company, preview } = papers
  const number = list.data.next_number
  const invoices = list.data.invoices
  const words = wordsOf(invoices, number, data.year)
  const shown = invoices.filter((invoice) => showAll || isOpen(invoice.to_collect))
  const openItems = list.data.open_items.filter((item) => !item.cancelled && (showAll || isOpen(item.to_collect)))

  async function reloadAll() {
    await Promise.all([list.reload(), papers.defaults.reload(), data.reload()])
    setFeeVersion((current) => current + 1)
  }

  async function remove(invoice: InvoiceRow) {
    try {
      await booksDelete(`/papers/invoices/${invoice.id}`, 'Could not delete the invoice.')
      if (preview?.id === invoice.id) papers.setPreview(null)
      if (papers.editing?.id === invoice.id) await papers.startAgain('')
      papers.say('')
      await reloadAll()
    } catch (err) {
      papers.say(getErrorMessage(err, 'Could not delete the invoice.'), true)
    }
  }

  const row = (invoice: InvoiceRow) => (
    <Fragment key={invoice.id}>
      <tr data-invoice={invoice.invoice_number}>
        <td><b>{invoice.invoice_number}</b>{invoice.wave_ref && !/^NEX/.test(invoice.wave_ref) && <div className="stat-note">Wave {invoice.wave_ref}</div>}</td>
        <td>{invoice.project_name ?? ''}<div className="stat-note">{invoice.client_label ?? ''}{invoice.note ? ' · ' + invoice.note : ''}</div></td>
        <td>{invoice.date_label}</td>
        <td className="num">{money(invoice.total)}</td>
        <td className="num">{money(invoice.paid)}</td>
        <td className="num">{isOpen(invoice.to_collect) ? money(invoice.to_collect) : 'Paid'}</td>
        <td>
          {invoice.kind !== 'retention' && (
            <span className={styles.inlineActions}>
              <button type="button" className="btn-sm btn-ghost" onClick={() => papers.togglePreview(invoice.id)}>{preview?.id === invoice.id ? 'Hide' : 'Preview'}</button>
              <button type="button" className="btn-sm btn-ghost" onClick={() => papers.savePdf(invoice.id, invoice.invoice_number, invoice.project_name)}>PDF</button>
              <button type="button" className="btn-sm btn-ghost" onClick={() => papers.saveJpeg(invoice.id, invoice.invoice_number, invoice.project_name)}>JPEG</button>
              <button type="button" className="btn-sm btn-ghost" onClick={() => papers.whatsapp(invoice.id, invoice.invoice_number, invoice.project_name, invoice.phone)}>WhatsApp</button>
              <button type="button" className="btn-sm btn-ghost" onClick={() => papers.edit(invoice.id)}>Edit</button>
              {isOpen(invoice.to_collect) && !invoice.is_fee && <button type="button" className="btn-sm btn-primary" onClick={() => navigate(`/books/money-in?invoice=${invoice.id}`)}>Record payment</button>}
              {invoice.can_delete && <button type="button" className="btn-sm btn-ghost" onClick={() => remove(invoice)}>Delete</button>}
            </span>
          )}
        </td>
      </tr>
      {preview?.id === invoice.id && <tr><td colSpan={7}><div className={paper.ivStp}><PaperView doc={preview.doc} company={company} /></div></td></tr>}
    </Fragment>
  )
  const group = (title: string, rows: InvoiceRow[], extra: React.ReactNode = null) => (rows.length === 0 && !extra ? null : <><tr className={paper.ivGroup}><td colSpan={7}><b>{title}</b></td></tr>{rows.map(row)}{extra}</>)

  return (
    <>
      <h1>Invoices</h1>
      <p className={styles.sub}>{words.sub}</p>

      <dl className="dashboard-metrics">
        <div className={styles.kpiMain}><dt>Still to collect</dt><dd>{money(list.data.total_to_collect)}<span>{words.collect}</span></dd></div>
        <div><dt>Site works contracts, still to come</dt><dd>{money(list.data.site_works_to_collect)}<span>{words.siteWorks}</span></dd></div>
        <div><dt>Next invoice number</dt><dd>{number}<span>The year in the number follows the invoice date</span></dd></div>
      </dl>

      <PaperEditor
        key={`${papers.editing?.id ?? 'new'}-${papers.version}`}
        kind="invoice"
        data={data}
        editing={papers.editing}
        defaults={papers.defaults.data}
        company={company}
        customers={papers.customers.data ?? []}
        notice={papers.notice}
        onSaved={async (paper, message) => {
          await Promise.all([reloadAll(), papers.customers.reload()])
          await papers.startAgain(message)
          await papers.showPreview(paper.id)
        }}
        onCancel={() => papers.startAgain('')}
        onCustomersChanged={() => papers.customers.reload()}
        onSignature={() => papers.defaults.reload()}
      />

      <div className="card">
        <div className={paper.ivBar}>
          <button type="button" className="btn-sm btn-ghost" data-plain aria-pressed={!showAll} onClick={() => setShowAll(false)}>Open only</button>
          <button type="button" className="btn-sm btn-ghost" data-plain aria-pressed={showAll} onClick={() => setShowAll(true)}>All invoices ({invoices.length})</button>
          <span className={'stat-note' + (papers.message.error ? ' ' + styles.msgError : '')} role="status" data-list-message>
            {papers.message.link && <><a className="btn-sm btn-primary" href={papers.message.link} target="_blank" rel="noopener noreferrer">Open WhatsApp</a>{' '}</>}
            {papers.message.text}
          </span>
        </div>
        <div className={styles.scroll}>
          <table className={'data-table ' + styles.lines}>
            <thead><tr><th>Invoice</th><th>Project / client</th><th>Date</th><th className="num">Total</th><th className="num">Paid</th><th className="num">Remaining</th><th></th></tr></thead>
            <tbody>
              {group(
                'Invoices',
                shown.filter((invoice) => invoice.kind !== 'site_works'),
                openItems.length > 0 ? openItems.map((item) => (
                  <tr key={'open-' + item.id}>
                    <td><b>{item.external_ref}</b><div className="stat-note">{item.description}</div></td>
                    <td>{item.project_name ?? ''}<div className="stat-note">{item.client_name ?? ''}</div></td>
                    <td>{item.as_of}</td>
                    <td className="num">{money(item.amount_open)}</td>
                    <td className="num">{money(item.collected)}</td>
                    <td className="num">{isOpen(item.to_collect) ? money(item.to_collect) : 'Paid'}</td>
                    <td>{isOpen(item.to_collect) && <button type="button" className="btn-sm btn-primary" onClick={() => navigate('/books/money-in')}>Record payment</button>}</td>
                  </tr>
                )) : null
              )}
              {group('Site works contracts (client site money)', shown.filter((invoice) => invoice.kind === 'site_works'))}
              <tr className={styles.totalRow}><td>Still to collect</td><td></td><td></td><td></td><td></td><td className="num">{money(list.data.total_to_collect)}</td><td></td></tr>
            </tbody>
          </table>
        </div>
        {words.loaded && <p className="stat-note">{words.loaded}</p>}
      </div>

      <FeeInvoiceCard data={data} company={company} version={feeVersion} onOfficial={async () => { await Promise.all([list.reload(), papers.defaults.reload()]) }} />
    </>
  )
}

export default ToCollectTab
