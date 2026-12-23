import { useState } from 'react'
import CancelWithReasonDialog from '../../../shared/components/CancelWithReasonDialog'
import EmptyState from '../../../shared/components/EmptyState'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, booksPost, booksPut } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import { PROJECT_TYPE_LABELS } from '../types'
import type { BooksData, FeeInvoice, FeeSettings, ProjectFees, ProjectSetting, ProjectType } from '../types'

// Fees on site costs. Every site cost is charged the project's rate when it is entered; the fee stays in the
// project account until it is taken. Here: the rate, the running fee invoice (preview, make official, pay),
// and the company's fee settings.
function FeesTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const [projectId, setProjectId] = useState('')
  const [fees, setFees] = useState<ProjectFees | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [rate, setRate] = useState('')
  const [countAs, setCountAs] = useState<'contracting' | 'design'>('contracting')
  const [projectType, setProjectType] = useState<ProjectType | ''>('')
  const [typeFilter, setTypeFilter] = useState<ProjectType | ''>('')
  const types = useLoadData(() => booksGet<ProjectSetting[]>('/project-settings'), [], 'Could not load the project types.')
  const typeOf = new Map((types.data ?? []).map((row) => [row.project_id, row.project_type]))
  const [issuedOn, setIssuedOn] = useState(localDateString())
  const [discountKind, setDiscountKind] = useState<'none' | 'amount' | 'round5'>('none')
  const [discount, setDiscount] = useState('')
  const [payDate, setPayDate] = useState(localDateString())
  const [payFrom, setPayFrom] = useState('')
  const [payTo, setPayTo] = useState('')
  const [moveAmount, setMoveAmount] = useState('')
  const [busy, setBusy] = useState('')
  const [cancelling, setCancelling] = useState<FeeInvoice | null>(null)
  const settings = useLoadData(() => booksGet<FeeSettings>('/settings'), [], 'Could not load the fee settings.')

  function show(result: ProjectFees) {
    setFees(result)
    setRate(String(Number(result.fee_percent)))
    setCountAs(result.fees_count_as)
    setProjectType(result.project_type ?? '')
  }

  async function choose(id: string) {
    setProjectId(id)
    setFees(null)
    setError('')
    if (!id) return
    setLoading(true)
    try {
      show(await booksGet<ProjectFees>(`/projects/${id}/fees`))
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load the fees.'))
    } finally {
      setLoading(false)
    }
  }

  async function run(key: string, action: () => Promise<unknown>, done: string) {
    setBusy(key)
    try {
      await action()
      show(await booksGet<ProjectFees>(`/projects/${projectId}/fees`))
      await data.reload()
      toast.success(done)
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not save.'))
    } finally {
      setBusy('')
    }
  }

  const saveRate = () => run('rate', () => booksPut(`/projects/${projectId}/fee-settings`, { fee_percent: Number(rate) || 0, fees_count_as: countAs, project_type: projectType || null }).then(() => types.reload()), 'Saved. The fee rate applies to site costs entered from now on.')
  const makeOfficial = () =>
    run('official', () => booksPost(`/projects/${projectId}/fee-invoices`, { issued_on: issuedOn, discount_kind: discountKind, discount_amount: discountKind === 'amount' ? Number(discount) : null }), 'Fee invoice made official.')
  const pay = (invoice: FeeInvoice) =>
    payFrom && payTo
      ? run(`pay-${invoice.id}`, () => booksPost(`/fee-invoices/${invoice.id}/pay`, { entry_date: payDate, from_account_id: payFrom, to_account_id: payTo }), `Fee invoice ${invoice.invoice_number} paid: the earned fees were moved to the company.`)
      : toast.error("Choose the project's account the fees are moved from, and the company account they go to.")
  const moveFees = () =>
    payFrom && payTo && Number(moveAmount) > 0
      ? run('move', () => booksPost('/fee-moves', { entry_date: payDate, project_id: projectId, from_account_id: payFrom, to_account_id: payTo, amount: Number(moveAmount) }).then(() => setMoveAmount('')), 'Earned fees moved to the company.')
      : toast.error('Choose the two accounts and enter the amount to move.')

  async function saveSettings(next: FeeSettings) {
    try {
      settings.setData(await booksPut<FeeSettings>('/settings', next, 'Could not save the fee settings.'))
      toast.success('Fee settings saved.')
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not save the fee settings.'))
    }
  }

  const feeCategories = data.categories.filter((c) => c.direction === 'in' && c.is_active && c.account_kind === 'income')
  const places = data.accounts.filter((a) => a.kind === 'money' && a.is_active)
  const previewTotal = fees ? Number(fees.preview.total) : 0
  const discountValue = discountKind === 'round5' && fees ? previewTotal - Number(fees.preview.rounded_down_to_5) : discountKind === 'amount' ? Number(discount) || 0 : 0

  return (
    <>
      <div className="card">
        <h2>Fees on site costs</h2>
        <p className="empty-state">Every site cost is charged the project's fee rate when it is entered (rate x cost, rounded to cents). The fee is income from that moment. It is charged, not collected: the cash stays in the project's account until "Move earned fees" moves it to the company (paying a fee invoice does exactly that).</p>
        <div className={styles.toolbar}>
          <label>
            Type
            <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as ProjectType | '')}>
              <option value="">All types</option>
              {Object.entries(PROJECT_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label>
            Project
            <select value={projectId} onChange={(e) => choose(e.target.value)}>
              <option value="">Select a project</option>
              {data.projects.filter((p) => !typeFilter || typeOf.get(String(p.id)) === typeFilter || String(p.id) === projectId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        </div>
        {error && <p className="error-message">{error}</p>}
        {loading && <PageLoader label="Loading..." />}
      </div>

      {fees && (
        <>
          <div className="card">
            <h2>{fees.project_name}</h2>
            <div className="form-grid">
              <label className="form-field">Fee rate (%)<input type="number" min="0" max="100" step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} /></label>
              <label className="form-field">
                Type
                <select value={projectType} onChange={(e) => setProjectType(e.target.value as ProjectType | '')}>
                  <option value="">Not said</option>
                  {Object.entries(PROJECT_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="form-field">
                Its fees count as
                <select value={countAs} onChange={(e) => setCountAs(e.target.value as 'contracting' | 'design')}>
                  <option value="contracting">Contracting fees</option>
                  <option value="design">Design fees</option>
                </select>
              </label>
            </div>
            <div className="edit-actions"><button type="button" className="btn-sm btn-ghost" disabled={busy === 'rate'} onClick={saveRate}>{busy === 'rate' && <Spinner />} Save</button></div>
            <table className="data-table">
              <thead><tr><th className="num">Charged</th><th className="num">Discounts</th><th className="num">Moved to the company</th><th className="num">Fee due</th></tr></thead>
              <tbody>
                <tr>
                  <td data-label="Charged" className="num">{money(fees.charged)}</td>
                  <td data-label="Discounts" className="num">{money(fees.discounted)}</td>
                  <td data-label="Moved to the company" className="num">{money(fees.collected)}</td>
                  <td data-label="Fee due" className="num"><strong>{money(fees.outstanding)}</strong></td>
                </tr>
              </tbody>
            </table>
            <p className="stat-note">Fee due = fees charged - discounts - earned fees already moved to the company.</p>
            <div className={styles.toolbar}>
              <label>Move earned fees: date<input type="date" value={payDate} max={localDateString()} onChange={(e) => setPayDate(e.target.value)} /></label>
              <label>From (the project's account)<select value={payFrom} onChange={(e) => setPayFrom(e.target.value)}><option value="">Select an account</option>{places.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
              <label>To (a company account)<select value={payTo} onChange={(e) => setPayTo(e.target.value)}><option value="">Select an account</option>{places.filter((a) => a.project_id === null).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
              <label>Amount<input type="number" min="0" step="0.01" value={moveAmount} onChange={(e) => setMoveAmount(e.target.value)} /></label>
              <button type="button" className="btn-sm btn-ghost" disabled={busy === 'move'} onClick={moveFees}>{busy === 'move' && <Spinner />} Move earned fees</button>
            </div>
          </div>

          <div className="card">
            <h2>Fee invoice: live preview</h2>
            {fees.preview.lines.length === 0 ? <EmptyState message="No charged site cost is waiting for a fee invoice." /> : (
              <>
                <table className="data-table">
                  <thead><tr><th>Date</th><th>Site cost</th><th className="num">Amount</th><th className="num">Rate</th><th className="num">Fee</th></tr></thead>
                  <tbody>
                    {fees.preview.lines.map((line) => (
                      <tr key={line.entry_id}>
                        <td data-label="Date">{line.entry_date}</td>
                        <td data-label="Site cost">{line.description}</td>
                        <td data-label="Amount" className="num">{money(line.base_amount)}</td>
                        <td data-label="Rate" className="num">{Number(line.fee_percent)}%</td>
                        <td data-label="Fee" className="num">{money(line.fee_amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="stat-note">Fees charged: {money(previewTotal)}{discountValue > 0 && ` · discount ${money(discountValue)}`} · <strong>to invoice: {money(previewTotal - discountValue)}</strong></p>
                <div className="form-grid">
                  <label className="form-field">Date<input type="date" value={issuedOn} max={localDateString()} onChange={(e) => setIssuedOn(e.target.value)} /></label>
                  <label className="form-field">
                    Discount
                    <select value={discountKind} onChange={(e) => setDiscountKind(e.target.value as 'none' | 'amount' | 'round5')}>
                      <option value="none">No discount</option>
                      <option value="round5">Round down to the nearest 5</option>
                      <option value="amount">An amount</option>
                    </select>
                  </label>
                  {discountKind === 'amount' && <label className="form-field">Discount amount<input type="number" min="0" step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} /></label>}
                </div>
                <div className="edit-actions"><button type="button" className="btn-primary" disabled={busy === 'official'} onClick={makeOfficial}>{busy === 'official' && <Spinner />} Make it official</button></div>
              </>
            )}
          </div>

          <div className="card">
            <h2>Fee invoices</h2>
            {fees.invoices.length === 0 ? <EmptyState message="No fee invoice has been made official yet." /> : (
              <>
                <div className="form-grid">
                  <label className="form-field">Paid on<input type="date" value={payDate} max={localDateString()} onChange={(e) => setPayDate(e.target.value)} /></label>
                  <label className="form-field">
                    Moved from (the project's account)
                    <select value={payFrom} onChange={(e) => setPayFrom(e.target.value)}>
                      <option value="">Select an account</option>
                      {places.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </label>
                  <label className="form-field">
                    To (a company account)
                    <select value={payTo} onChange={(e) => setPayTo(e.target.value)}>
                      <option value="">Select an account</option>
                      {places.filter((a) => a.project_id === null).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </label>
                </div>
                <table className="data-table">
                  <thead><tr><th>Number</th><th>Date</th><th className="num">Charged</th><th className="num">Discount</th><th className="num">Total</th><th>Status</th><th></th></tr></thead>
                  <tbody>
                    {fees.invoices.map((invoice) => (
                      <tr key={invoice.id} className={invoice.status === 'cancelled' ? 'row-cancelled' : undefined}>
                        <td data-label="Number">{invoice.invoice_number}</td>
                        <td data-label="Date">{invoice.issued_on}</td>
                        <td data-label="Charged" className="num">{money(invoice.charged_total)}</td>
                        <td data-label="Discount" className="num">{money(invoice.discount_amount)}</td>
                        <td data-label="Total" className="num">{money(invoice.total)}</td>
                        <td data-label="Status"><span className={`status-badge ${invoice.status === 'paid' ? 'status-paid' : invoice.status === 'cancelled' ? 'status-rejected' : 'status-draft'}`}>{invoice.status === 'paid' ? 'Paid' : invoice.status === 'cancelled' ? 'Cancelled' : 'Official, not paid'}</span></td>
                        <td data-label="Actions">
                          {invoice.status === 'official' && (
                            <>
                              <button type="button" className="btn-sm btn-ghost" disabled={busy === `pay-${invoice.id}`} onClick={() => pay(invoice)}>{busy === `pay-${invoice.id}` && <Spinner />} Pay it</button>
                              <button type="button" className="btn-sm btn-ghost-danger" onClick={() => setCancelling(invoice)}>Cancel</button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </>
      )}

      {settings.data && (
        <div className="card">
          <h2>Fee and voucher settings</h2>
          <div className="form-grid">
            <label className="form-field">
              Contracting fees post to
              <select value={settings.data.contracting_fee_category_id ?? ''} onChange={(e) => saveSettings({ ...settings.data!, contracting_fee_category_id: e.target.value || null })}>
                <option value="">Choose a fee category</option>
                {feeCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label className="form-field">
              Design fees post to
              <select value={settings.data.design_fee_category_id ?? ''} onChange={(e) => saveSettings({ ...settings.data!, design_fee_category_id: e.target.value || null })}>
                <option value="">Choose a fee category</option>
                {feeCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          </div>
          <div className="form-grid">
            <label className="form-field">Receipt voucher numbers start with<input key={settings.data.receipt_voucher_prefix} defaultValue={settings.data.receipt_voucher_prefix} maxLength={20} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== settings.data!.receipt_voucher_prefix && saveSettings({ ...settings.data!, receipt_voucher_prefix: e.target.value.trim() })} /></label>
            <label className="form-field">Payment voucher numbers start with<input key={settings.data.payment_voucher_prefix} defaultValue={settings.data.payment_voucher_prefix} maxLength={20} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== settings.data!.payment_voucher_prefix && saveSettings({ ...settings.data!, payment_voucher_prefix: e.target.value.trim() })} /></label>
          </div>
          <p className="stat-note">A fee is income when it is charged. A design-type project's fees post to the design fee category, every other project's to the contracting fee category. Receipt vouchers and payment vouchers are numbered apart (PREFIX-0001).</p>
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
            show(await booksGet<ProjectFees>(`/projects/${projectId}/fees`))
            toast.success('Fee invoice cancelled.')
          }}
          onClose={() => setCancelling(null)}
        />
      )}
    </>
  )
}

export default FeesTab
