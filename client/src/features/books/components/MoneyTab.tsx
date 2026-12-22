import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksGet, booksPost } from '../api'
import { money } from '../format'
import type { BooksData, Entry, PaymentToPost } from '../types'
import EntriesTable from './EntriesTable'
import EntryForm from './EntryForm'
import FeeFromSiteForm from './FeeFromSiteForm'

// Money in or money out: the form, then what was recorded. On the money-in side also the payments saved on the
// Payments page that are not in the books yet, and the fee suggested after a client site payment.
function MoneyTab({ direction, data }: { direction: 'in' | 'out'; data: BooksData }) {
  const toast = useToast()
  const kind = direction === 'in' ? 'money_in' : 'money_out'
  const entries = useLoadData(() => booksGet<Entry[]>(`/entries?kind=${kind}&limit=300`), [kind], 'Could not load the entries.')
  const toPost = useLoadData(() => (direction === 'in' ? booksGet<PaymentToPost[]>('/payments-to-post') : Promise.resolve([])), [direction], 'Could not load the payments.')
  const [feeFrom, setFeeFrom] = useState<Entry | null>(null)
  const [postAccount, setPostAccount] = useState('')
  const [postCategory, setPostCategory] = useState('')
  const [posting, setPosting] = useState('')

  const places = data.accounts.filter((a) => a.kind === 'money' && a.is_active)
  const feeCategories = data.categories.filter((c) => c.direction === 'in' && c.is_active && c.records_payment)

  async function refresh() {
    await Promise.all([entries.reload(), toPost.reload(), data.reload()])
  }

  function saved(entry: Entry) {
    // client money for site work: offer the fee the project's rate suggests (never posted on its own)
    const category = data.categories.find((c) => c.name === entry.category_name && c.direction === 'in')
    if (direction === 'in' && category?.to_project_account) setFeeFrom(entry)
    refresh()
  }

  async function postPayment(payment: PaymentToPost) {
    if (!postAccount || !postCategory) return toast.error('Choose the account it arrived in and the fee category first.')
    setPosting(payment.id)
    try {
      await booksPost(`/payments-to-post/${payment.id}`, { money_account_id: postAccount, category_id: postCategory })
      toast.success('Payment put in the books.')
      await refresh()
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not put the payment in the books.'))
    } finally {
      setPosting('')
    }
  }

  return (
    <>
      <div className="card entry-panel">
        <h2>{direction === 'in' ? 'Money in' : 'Money out'}</h2>
        <EntryForm direction={direction} data={data} onSaved={saved} />
      </div>

      {feeFrom && (
        <div className="card entry-panel">
          <h2>Fee on this site payment?</h2>
          <FeeFromSiteForm data={data} from={{ entry: feeFrom }} onSaved={() => { setFeeFrom(null); refresh() }} onSkip={() => setFeeFrom(null)} />
        </div>
      )}

      {direction === 'in' && (toPost.data ?? []).length > 0 && (
        <div className="card">
          <h2>Payments not in the books yet</h2>
          <p className="empty-state">Saved on the Payments or Receipts page. Say where each arrived and what kind of fee it is.</p>
          <div className="form-grid">
            <label className="form-field">
              Arrived in
              <select value={postAccount} onChange={(e) => setPostAccount(e.target.value)}>
                <option value="">Select an account</option>
                {places.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
            <label className="form-field">
              Fee category
              <select value={postCategory} onChange={(e) => setPostCategory(e.target.value)}>
                <option value="">Select a category</option>
                {feeCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          </div>
          <table className="data-table">
            <thead><tr><th>Date</th><th>Project</th><th>Reason</th><th className="num">Amount</th><th></th></tr></thead>
            <tbody>
              {(toPost.data ?? []).map((payment) => (
                <tr key={payment.id}>
                  <td data-label="Date">{payment.payment_date}</td>
                  <td data-label="Project">{payment.project_name}<div className="stat-note">{payment.client_name}</div></td>
                  <td data-label="Reason">{payment.reason}{payment.invoice_number && <div className="stat-note">Invoice {payment.invoice_number}</div>}</td>
                  <td data-label="Amount" className="num">{money(payment.amount)}</td>
                  <td data-label="Actions">
                    {payment.locked
                      ? <span className="status-badge" title="Its date is in a locked period">Locked</span>
                      : <button type="button" className="btn-sm btn-ghost" disabled={posting === payment.id} onClick={() => postPayment(payment)}>{posting === payment.id && <Spinner />} Put in the books</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="card">
        <h2>Recorded</h2>
        {entries.error && <p className="error-message">{entries.error}</p>}
        {entries.loading && !entries.data ? <PageLoader label="Loading..." /> : <EntriesTable entries={entries.data ?? []} onChanged={refresh} />}
      </div>
    </>
  )
}

export default MoneyTab
