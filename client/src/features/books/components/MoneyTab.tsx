import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksGet, booksPost } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import type { BooksData, Entry, PaymentToPost } from '../types'
import EntriesTable from './EntriesTable'
import EntryFilters, { ListTotal } from './EntryFilters'
import { filterQuery, NO_FILTERS } from '../listTools'
import type { Filters } from '../listTools'
import EntryForm from './EntryForm'

// Money in or money out: the form, then what was recorded. On the money-in side also the payments saved on the
// Payments page that are not in the books yet. A site cost is charged the project's fee by itself (see Fees).
function MoneyTab({ direction, data }: { direction: 'in' | 'out'; data: BooksData }) {
  const toast = useToast()
  const kind = direction === 'in' ? 'money_in' : 'money_out'
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const listPath = `/entries${filterQuery(kind, filters)}`
  const entries = useLoadData(() => booksGet<Entry[]>(listPath), [listPath], 'Could not load the entries.')
  const toPost = useLoadData(() => (direction === 'in' ? booksGet<PaymentToPost[]>('/payments-to-post') : Promise.resolve([])), [direction], 'Could not load the payments.')
  const [postAccount, setPostAccount] = useState('')
  const [postCategory, setPostCategory] = useState('')
  const [posting, setPosting] = useState('')

  const places = data.accounts.filter((a) => a.kind === 'money' && a.is_active)
  const feeCategories = data.categories.filter((c) => c.direction === 'in' && c.is_active && c.records_payment)

  async function refresh() {
    await Promise.all([entries.reload(), toPost.reload(), data.reload()])
  }

  function saved(entry: Entry) {
    if (entry.fee_amount && Number(entry.fee_amount) > 0) toast.success(`Fee charged to the project: ${money(entry.fee_amount)} (${Number(entry.fee_percent)}%). It stays in the project account until it is taken.`)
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
                <tr key={payment.id} className={payment.locked ? styles.lockedRow : undefined}>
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
        <EntryFilters data={data} filters={filters} onChange={setFilters} direction={direction} />
        {entries.data && <ListTotal entries={entries.data} />}
        {entries.error && <p className="error-message">{entries.error}</p>}
        {entries.loading && !entries.data ? <PageLoader label="Loading..." /> : <EntriesTable entries={entries.data ?? []} onChanged={refresh} data={data} emptyMessage={Object.values(filters).some(Boolean) ? 'Nothing matches these filters.' : undefined} />}
      </div>
    </>
  )
}

export default MoneyTab
