import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import PageLoader from '../../../shared/components/PageLoader'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { approveEstimate, deleteEstimate, fetchEstimates, fetchNextEstimateNumber } from '../../estimates/api'
import { ESTIMATE_STATUS_LABELS } from '../../estimates/constants'
import type { EstimateListItem } from '../../estimates/types'
import styles from '../Books.module.css'
import { dayName, money } from '../format'

const isOpen = (estimate: EstimateListItem) => estimate.status === 'draft' || estimate.status === 'pending'

// Estimates: quotes for clients. They are written in Control (its editor is not repeated here); this page counts
// the open ones, shows the next number, and lists them with what can be done to each.
function EstimatesTab() {
  const toast = useToast()
  const confirm = useConfirm()
  const list = useLoadData(fetchEstimates, [], 'Could not load the estimates.')
  const next = useLoadData(fetchNextEstimateNumber, [], 'Could not load the next estimate number.')
  const [busy, setBusy] = useState('')
  const navigate = useNavigate()

  async function run(estimate: EstimateListItem, action: () => Promise<unknown>, done: string, failed: string) {
    setBusy(estimate.id)
    try {
      await action()
      toast.success(done)
      await Promise.all([list.reload(), next.reload()])
    } catch (err) {
      toast.error(getErrorMessage(err, failed))
    } finally {
      setBusy('')
    }
  }

  const toInvoice = async (estimate: EstimateListItem) =>
    (await confirm({ title: 'Turn into invoice?', message: `${estimate.estimate_number} becomes an invoice: its invoice and its project are created.`, confirmLabel: 'Turn into invoice' })) &&
    run(estimate, () => approveEstimate(estimate.id), `${estimate.estimate_number} was turned into an invoice.`, 'Could not turn the estimate into an invoice.')
  const remove = async (estimate: EstimateListItem) =>
    (await confirm({ title: 'Delete this estimate?', message: `${estimate.estimate_number} is deleted for good.`, confirmLabel: 'Delete' })) &&
    run(estimate, () => deleteEstimate(estimate.id), `${estimate.estimate_number} deleted.`, 'Could not delete the estimate.')

  const estimates = list.data ?? []
  const open = estimates.filter(isOpen)
  const openValue = open.reduce((sum, estimate) => sum + Math.round(Number(estimate.total) * 100), 0) / 100
  const number = next.data?.estimate_number ?? ''
  // "ABC_26_014" -> "ABC_26_xxx"
  const pattern = number.replace(/\d+$/, (digits) => 'x'.repeat(digits.length))

  return (
    <>
      <h1>Estimates</h1>
      <p className={styles.sub}>Quotes for clients{pattern && `, numbered ${pattern}`}. An estimate is not in the books: nothing is owed and nothing counts as income until you turn it into an invoice.</p>

      <dl className="dashboard-metrics">
        <div><dt>Open estimates</dt><dd>{open.length}<span>Draft or sent</span></dd></div>
        <div><dt>Value of open estimates</dt><dd>{money(openValue)}<span>Not counted as income</span></dd></div>
        <div><dt>Next estimate number</dt><dd>{number}<span>The year in the number follows the estimate date</span></dd></div>
      </dl>

      <div className="card">
        <h2>New estimate</h2>
        <p className="stat-note">Estimates are written in Control, with their services, terms and signatures page. The button opens its editor; the estimate then shows in the list below.</p>
        <div className={styles.actions}><Link className="btn-primary" to="/estimates/new">New estimate</Link></div>
      </div>

      <div className="card">
        {list.loading && !list.data ? <PageLoader label="Loading the estimates..." /> : !list.data ? <p className="error-message">{list.error}</p> : (
          <div className={styles.scroll}>
            <table className={'data-table ' + styles.lines}>
              <thead><tr><th>Estimate</th><th>Project / client</th><th>Date</th><th className="num">Total</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {estimates.map((estimate) => (
                  <tr key={estimate.id}>
                    <td><b>{estimate.estimate_number}</b></td>
                    <td className={styles.wrap}>{estimate.summary || estimate.title}{estimate.client_name && <div className="stat-note">{estimate.client_name}</div>}</td>
                    <td>{dayName(estimate.estimate_date)}</td>
                    <td className="num">{money(estimate.total)}{estimate.currency !== 'USD' ? ` ${estimate.currency}` : ''}</td>
                    <td>{ESTIMATE_STATUS_LABELS[estimate.status] ?? estimate.status}</td>
                    <td>
                      <span className={styles.inlineActions}>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => navigate(`/estimates/${estimate.id}/preview`)}>Preview</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => navigate(`/estimates/${estimate.id}`)}>Edit</button>
                        {estimate.status !== 'approved' && estimate.status !== 'rejected' && <button type="button" className="btn-sm btn-ghost" disabled={busy === estimate.id} onClick={() => toInvoice(estimate)}>Turn into invoice</button>}
                        {estimate.status !== 'approved' && <button type="button" className="btn-sm btn-ghost" disabled={busy === estimate.id} onClick={() => remove(estimate)}>Delete</button>}
                      </span>
                    </td>
                  </tr>
                ))}
                {estimates.length === 0 && <tr><td colSpan={6} className="empty-state">No estimates yet. Press New estimate to make the first one.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}

export default EstimatesTab
