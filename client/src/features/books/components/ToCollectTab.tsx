import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import CancelWithReasonDialog from '../../../shared/components/CancelWithReasonDialog'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { fetchNextClientFundsInvoiceNumber } from '../../invoices/api'
import { booksGet, booksPost } from '../api'
import styles from '../Books.module.css'
import { dayShort, money, monthName } from '../format'
import type { BooksData, CompanyDetails, FeeInvoice, ProjectFees, ToCollect } from '../types'

type Invoice = ToCollect['invoices'][number]

const cents = (value: string | number) => Math.round(Number(value) * 100)
// an amount on a document: always with its cents
const exact = (value: string | number) => (cents(value) / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const isOpen = (value: string) => Number(value) > 0.004
// "2026-12-24" -> "December 24, 2026"
const dayLong = (day: string) => `${monthName(day).split(' ')[0]} ${Number(day.slice(8, 10))}, ${day.slice(0, 4)}`

// The fee invoice of a project account: the automatic fees on its site costs that are not invoiced yet, shown as
// the invoice they will make. "Make it official" freezes them under a number; "Pay it" moves the money from the
// project account to Nextudio.
function FeeInvoiceCard({ data }: { data: BooksData }) {
  const toast = useToast()
  const today = localDateString()
  const accounts = data.accounts.filter((account) => account.kind === 'money' && account.project_id !== null && account.is_active).sort((a, b) => Number(a.id) - Number(b.id))
  const accountKey = accounts.map((account) => account.project_id).join(',')
  const all = useLoadData(
    async () => {
      const ids = [...new Set(accounts.map((account) => String(account.project_id)))]
      const loaded = await Promise.all(ids.map((id) => booksGet<ProjectFees>(`/projects/${id}/fees`, 'Could not load the fees.')))
      return new Map(loaded.map((row) => [String(row.project_id), row]))
    },
    [accountKey],
    'Could not load the fees.'
  )
  const company = useLoadData(() => booksGet<CompanyDetails>('/company', 'Could not load the company details.'), [], 'Could not load the company details.')
  const [accountId, setAccountId] = useState('')
  const [to, setTo] = useState('')
  const [discount, setDiscount] = useState('')
  const [round5, setRound5] = useState(false)
  const [payTo, setPayTo] = useState('')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState({ text: '', error: false })
  const [cancelling, setCancelling] = useState<FeeInvoice | null>(null)

  // only the project accounts that charge a fee, or that still have fees or fee invoices
  const charging = accounts.filter((account) => {
    const fees = all.data?.get(String(account.project_id))
    return fees !== undefined && (Number(fees.fee_percent) > 0 || fees.invoices.length > 0 || cents(fees.outstanding) !== 0)
  })
  const account = charging.find((candidate) => candidate.id === accountId) ?? charging[0]
  const fees = account ? all.data?.get(String(account.project_id)) : undefined
  if (!account || !fees) return null

  const projectId = String(account.project_id)
  const project = data.projects.find((candidate) => String(candidate.id) === projectId)
  const lines = fees.preview.lines.filter((line) => !to || line.entry_date <= to)
  const period = lines.reduce((sum, line) => sum + cents(line.fee_amount), 0)
  const leftOut = cents(fees.preview.total) - period
  const discountCents = round5 ? period - Math.floor(period / 500) * 500 : Math.max(0, cents(discount || 0))
  const before = cents(fees.invoiced_before)
  const due = cents(fees.outstanding) - leftOut - discountCents
  const waiting = fees.invoices.filter((invoice) => invoice.status === 'official')
  const nextudioAccounts = data.accounts.filter((candidate) => candidate.kind === 'money' && candidate.is_active && candidate.project_id === null)
  const firstDay = lines.reduce((first, line) => (line.entry_date < first ? line.entry_date : first), lines[0]?.entry_date ?? today)

  async function run(key: string, action: () => Promise<unknown>, done: string) {
    setBusy(key)
    setMessage({ text: '', error: false })
    try {
      await action()
      await Promise.all([all.reload(), data.reload()])
      setMessage({ text: done, error: false })
      toast.success(done)
    } catch (err) {
      setMessage({ text: getErrorMessage(err, 'Could not save.'), error: true })
    } finally {
      setBusy('')
    }
  }

  const makeOfficial = () =>
    run(
      'official',
      async () => {
        await booksPost(`/projects/${projectId}/fee-invoices`, { issued_on: today, through: to || null, discount_kind: round5 ? 'round5' : discountCents > 0 ? 'amount' : 'none', discount_amount: !round5 && discountCents > 0 ? discountCents / 100 : null }, 'Could not make the fee invoice official.')
        setDiscount('')
        setRound5(false)
      },
      'Fee invoice made official. Press Pay it to move the money to Nextudio.'
    )
  const pay = (invoice: FeeInvoice) =>
    payTo
      ? run(`pay-${invoice.id}`, () => booksPost(`/fee-invoices/${invoice.id}/pay`, { entry_date: today, from_account_id: account.id, to_account_id: payTo }, 'Could not pay the fee invoice.'), `Fee invoice ${invoice.invoice_number} paid: ${exact(invoice.total)} moved from ${account.name} to Nextudio.`)
      : setMessage({ text: 'Choose the Nextudio account the fees are paid into.', error: true })

  return (
    <div className="card" data-fee-invoice>
      <h2>Contracting fee invoice</h2>
      <p className="stat-note">During the month, preview it any time. At month end press Make it official, then Pay it to move the money from the project account to Nextudio. Pick a project and a date. The invoice adds up the automatic fees on every site cost, and it is cumulative: it shows the fees before this period, this period, the total to date, what was already paid to Nextudio, and what is due now. The preview updates live.</p>
      <div className={styles.form}>
        <label>
          Project account
          <select value={account.id} onChange={(e) => { setAccountId(e.target.value); setMessage({ text: '', error: false }) }}>
            {charging.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name} ({Number(all.data?.get(String(candidate.project_id))?.fee_percent ?? 0)}%)</option>)}
          </select>
        </label>
        <label>To<input type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} /></label>
        <label>Discount (USD)<input type="number" min="0" step="0.01" placeholder="0.00" value={round5 ? (discountCents / 100).toFixed(2) : discount} onChange={(e) => { setRound5(false); setDiscount(e.target.value) }} /></label>
        <button type="button" className="btn-primary btn-ghost" aria-pressed={round5} onClick={() => setRound5(!round5)}>Round down to $5</button>
        {waiting.length > 0 && (
          <label>
            Paid into (Nextudio account)
            <select value={payTo} onChange={(e) => setPayTo(e.target.value)}>
              <option value="">Choose an account</option>
              {nextudioAccounts.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
            </select>
          </label>
        )}
      </div>
      <div className={styles.actions}>
        <button type="button" className="btn-primary" disabled={busy !== '' || lines.length === 0 || due <= 0} onClick={makeOfficial}>{busy === 'official' && <Spinner />} Make it official</button>
        {waiting.map((invoice) => (
          <button key={invoice.id} type="button" className="btn-primary" disabled={busy !== ''} onClick={() => pay(invoice)}>{busy === `pay-${invoice.id}` && <Spinner />} Pay it: move {exact(invoice.total)} from {account.name} to Nextudio</button>
        ))}
      </div>
      <p className={styles.msg + (message.error ? ' ' + styles.msgError : '')} role="status">{message.text}</p>

      <div className={styles.sheet}>
        <div className={styles.sheetHead}>
          <div>
            <h3>INVOICE</h3>
            <div>{fees.fees_count_as === 'design' ? 'Design fees' : 'Contracting fees'} · {account.name}</div>
            {company.data?.name && <p className="stat-note"><b>{company.data.name}</b>{[company.data.address, company.data.phone, company.data.mobile, company.data.website].filter(Boolean).map((line, index) => <span key={index}><br />{line}</span>)}</p>}
          </div>
          <dl>
            <dt>Period:</dt><dd>{dayShort(firstDay)} to {dayShort(to || today)}</dd>
            <dt>Invoice Date:</dt><dd>{dayLong(today)}</dd>
            <dt>Amount Due (USD):</dt><dd><b>{exact(due / 100)}</b></dd>
          </dl>
        </div>
        <p><span className="stat-note">BILL TO</span><br /><b>{project?.client_name ?? account.name}</b><br />{account.name}{Number(fees.fee_percent) > 0 && ` · fee rate ${Number(fees.fee_percent)}% on site costs`}</p>
        <div className={styles.scroll}>
          <table className={'data-table ' + styles.lines}>
            <thead><tr><th>Date</th><th>Description</th><th className="num">Fee</th></tr></thead>
            <tbody>
              {lines.map((line) => <tr key={line.entry_id}><td>{line.entry_date}</td><td className={styles.wrap}>{line.description}</td><td className="num">{exact(line.fee_amount)}</td></tr>)}
              {lines.length === 0 && <tr><td colSpan={3} className="empty-state">No fees in these dates.</td></tr>}
            </tbody>
          </table>
        </div>
        <dl className={styles.sheetTotals}>
          <dt>Fees before this period:</dt><dd>{exact(before / 100)}</dd>
          <dt>Fees this period:</dt><dd>{exact(period / 100)}</dd>
          <dt>Total fees to date:</dt><dd><b>{exact(to ? (before + period) / 100 : fees.charged)}</b></dd>
          <dt>Already paid to Nextudio:</dt><dd>{exact(fees.collected)}</dd>
          {cents(fees.discounted) + discountCents > 0 && <><dt>Discount:</dt><dd>({exact((cents(fees.discounted) + discountCents) / 100)})</dd></>}
          <dt className={styles.due}>Amount due (USD):</dt><dd className={styles.due}>{exact(due / 100)}</dd>
        </dl>
        <p className="stat-note">Paid from the project account to Nextudio. Thank you for your cooperation.</p>
      </div>

      {fees.invoices.length > 0 && (
        <div className={styles.scroll}>
          <table className={'data-table ' + styles.lines}>
            <thead><tr><th>Official fee invoice</th><th>Date</th><th className="num">Fees</th><th className="num">Discount</th><th className="num">Total</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {fees.invoices.map((invoice) => (
                <tr key={invoice.id}>
                  <td><b>{invoice.invoice_number}</b></td>
                  <td>{invoice.issued_on}</td>
                  <td className="num">{money(invoice.charged_total)}</td>
                  <td className="num">{Number(invoice.discount_amount) !== 0 ? money(invoice.discount_amount) : ''}</td>
                  <td className="num">{money(invoice.total)}</td>
                  <td>{invoice.status === 'paid' ? 'Paid' : invoice.status === 'cancelled' ? 'Cancelled' : 'Official, not paid'}</td>
                  <td>{invoice.status === 'official' && <button type="button" className="btn-sm btn-ghost" disabled={busy !== ''} onClick={() => setCancelling(invoice)}>Cancel</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {cancelling && (
        <CancelWithReasonDialog
          title={`Cancel fee invoice ${cancelling.invoice_number}`}
          message="Its site costs go back to the live preview, to be invoiced again."
          confirmLabel="Cancel the fee invoice"
          onConfirm={async (reason) => {
            await booksPost(`/fee-invoices/${cancelling.id}/cancel`, { reason }, 'Could not cancel the fee invoice.')
            setCancelling(null)
            await Promise.all([all.reload(), data.reload()])
            toast.success('Fee invoice cancelled.')
          }}
          onClose={() => setCancelling(null)}
        />
      )}
    </div>
  )
}

// Invoices: what is still to collect, the next invoice number, every invoice with what was paid and what remains,
// and the fee invoice of each project account. A payment is recorded on the Money in page.
function ToCollectTab({ data }: { data: BooksData }) {
  const today = localDateString()
  const collect = useLoadData(() => booksGet<ToCollect>('/to-collect', 'Could not load the invoices.'), [], 'Could not load the invoices.')
  const next = useLoadData(fetchNextClientFundsInvoiceNumber, [], 'Could not load the next invoice number.')
  const [showAll, setShowAll] = useState(false)
  const navigate = useNavigate()

  if (collect.loading && !collect.data) return <><h1>Invoices</h1><PageLoader label="Loading invoices..." /></>
  if (!collect.data) return <><h1>Invoices</h1><p className="error-message">{collect.error}</p></>

  const number = next.data?.invoice_number ?? ''
  // "ABC_26_277" -> "ABC_26_xxx"
  const pattern = number.replace(/\d+$/, (digits) => 'x'.repeat(digits.length))
  const invoices = collect.data.invoices
  const shown = invoices.filter((invoice) => showAll || isOpen(invoice.to_collect))
  const openItems = collect.data.open_items.filter((item) => !item.cancelled && (showAll || isOpen(item.to_collect)))
  const siteProjects = [...new Set(invoices.filter((invoice) => invoice.kind === 'site_works' && isOpen(invoice.to_collect)).map((invoice) => invoice.project_name).filter(Boolean))]

  const row = (invoice: Invoice) => (
    <tr key={invoice.id}>
      <td><b>{invoice.invoice_number}</b>{invoice.previous_number && <div className="stat-note">{/^\d+$/.test(invoice.previous_number) ? `Wave ${invoice.previous_number}` : `Was ${invoice.previous_number}`}</div>}</td>
      <td>{invoice.project_name ?? ''}<div className="stat-note">{[invoice.client_name, invoice.kind === 'retention' ? 'Retention' : null].filter(Boolean).join(' · ')}</div></td>
      <td>{invoice.invoice_date}</td>
      <td className="num">{money(invoice.total)}</td>
      <td className="num">{money(invoice.paid)}</td>
      <td className="num">{isOpen(invoice.to_collect) ? money(invoice.to_collect) : 'Paid'}</td>
      <td>
        {invoice.kind !== 'retention' && (
          <span className={styles.inlineActions}>
            <button type="button" className="btn-sm btn-ghost" onClick={() => navigate(`/invoices/${invoice.id}/preview`)}>Preview</button>
            <button type="button" className="btn-sm btn-ghost" onClick={() => navigate(`/invoices/${invoice.id}`)}>Edit</button>
            {isOpen(invoice.to_collect) && <button type="button" className="btn-sm btn-primary" onClick={() => navigate(`/books/money-in?invoice=${invoice.id}`)}>Record payment</button>}
          </span>
        )}
      </td>
    </tr>
  )
  const group = (title: string, rows: Invoice[], extra: React.ReactNode = null) => (rows.length === 0 && !extra ? null : <><tr><td colSpan={7}><b>{title}</b></td></tr>{rows.map(row)}{extra}</>)

  return (
    <>
      <h1>Invoices</h1>
      <p className={styles.sub}>Every invoice{pattern && `, numbered ${pattern} in ${today.slice(0, 4)}`}. Wave invoices keep their Wave number. Link a payment on the Money in page to close an invoice.</p>

      <dl className="dashboard-metrics">
        <div className={styles.kpiMain}><dt>Still to collect</dt><dd>{money(collect.data.total_to_collect)}<span>Open invoices and retention</span></dd></div>
        <div><dt>Site works contracts, still to come</dt><dd>{money(collect.data.site_works_to_collect)}<span>{siteProjects.length > 0 ? `${siteProjects.join(' and ')} contracts (site money, not fees)` : 'Site money, not fees'}</span></dd></div>
        <div><dt>Next invoice number</dt><dd>{number}<span>The year in the number follows the invoice date</span></dd></div>
      </dl>

      <div className="card">
        <h2>New invoice</h2>
        <p className="stat-note">Invoices are written in Control, with their services, terms and signatures. The button opens its editor; the invoice then shows in the list below.</p>
        <div className={styles.actions}><Link className="btn-primary" to="/invoices/new">New invoice</Link></div>
      </div>

      <div className="card">
        <div className={styles.inlineActions}>
          <button type="button" className="btn-sm btn-ghost" aria-pressed={!showAll} onClick={() => setShowAll(false)}>Open only</button>
          <button type="button" className="btn-sm btn-ghost" aria-pressed={showAll} onClick={() => setShowAll(true)}>All invoices ({invoices.length})</button>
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
              <tr className={styles.totalRow}><td>Still to collect</td><td></td><td></td><td></td><td></td><td className="num">{money(collect.data.total_to_collect)}</td><td></td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <FeeInvoiceCard data={data} />
    </>
  )
}

export default ToCollectTab
