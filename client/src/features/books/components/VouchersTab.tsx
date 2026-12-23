import { useState } from 'react'
import CancelWithReasonDialog from '../../../shared/components/CancelWithReasonDialog'
import EmptyState from '../../../shared/components/EmptyState'
import { CloseIcon, PlusIcon } from '../../../shared/components/icons'
import PageLoader from '../../../shared/components/PageLoader'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksBlob, booksGet, booksPost } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import type { BooksData, Voucher } from '../types'
import VoucherForm from './VoucherForm'

// Payment and receipt vouchers: numbered, signed by both parties, printable, and sent on WhatsApp
function VouchersTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const vouchers = useLoadData(() => booksGet<Voucher[]>('/vouchers'), [], 'Could not load the vouchers.')
  const [formOpen, setFormOpen] = useState(false)
  const [cancelling, setCancelling] = useState<Voucher | null>(null)

  async function refresh() {
    await Promise.all([vouchers.reload(), data.reload()])
  }

  async function openFile(path: string) {
    try {
      const url = URL.createObjectURL(await booksBlob(path))
      window.open(url, '_blank', 'noopener')
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not open the file.'))
    }
  }

  // On a phone the PDF itself goes to WhatsApp through the share sheet; elsewhere WhatsApp opens with the
  // voucher's details typed in, and the PDF can be attached from the Open PDF button.
  async function share(voucher: Voucher) {
    try {
      const { message, url } = await booksGet<{ message: string; url: string }>(`/vouchers/${voucher.id}/share`)
      const file = new File([await booksBlob(`/vouchers/${voucher.id}/pdf`)], `${voucher.voucher_number}.pdf`, { type: 'application/pdf' })
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], text: message })
        return
      }
      window.open(url, '_blank', 'noopener')
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return
      toast.error(getErrorMessage(err, 'Could not share the voucher.'))
    }
  }

  async function cancel(reason: string) {
    if (!cancelling) return
    const recorded = cancelling.recorded_money
    await booksPost(`/vouchers/${cancelling.id}/cancel`, { reason }, 'Could not cancel the voucher.')
    setCancelling(null)
    toast.success(recorded ? 'Voucher cancelled and its entry reversed.' : 'Receipt cancelled. The money stays in the books.')
    await refresh()
  }

  return (
    <>
      <div className={styles.toolbar}>
        <button type="button" className="btn-primary" aria-expanded={formOpen} onClick={() => setFormOpen((open) => !open)}>
          {formOpen ? <CloseIcon /> : <PlusIcon />} {formOpen ? 'Close form' : 'New voucher'}
        </button>
      </div>
      {formOpen && (
        <div className="card entry-panel">
          <h2>New voucher</h2>
          <VoucherForm data={data} onSaved={() => { setFormOpen(false); refresh() }} />
        </div>
      )}
      <div className="card">
        <h2>Vouchers</h2>
        {vouchers.error && <p className="error-message">{vouchers.error}</p>}
        {vouchers.loading && !vouchers.data ? <PageLoader label="Loading vouchers..." /> : (vouchers.data ?? []).length === 0 ? <EmptyState message="No vouchers yet." /> : (
          <table className="data-table">
            <thead><tr><th>Number</th><th>Date</th><th>Party</th><th>For</th><th className="num">Amount</th><th></th></tr></thead>
            <tbody>
              {(vouchers.data ?? []).map((voucher) => (
                <tr key={voucher.id} className={voucher.cancelled ? 'row-cancelled' : undefined}>
                  <td data-label="Number">
                    {voucher.voucher_number}
                    <div className="stat-note">{voucher.voucher_type === 'payment' ? 'Payment' : 'Receipt'}</div>
                    {voucher.cancelled && <span className="status-badge status-rejected" title={voucher.cancel_reason ?? ''}>Cancelled</span>}
                  </td>
                  <td data-label="Date">{voucher.entry_date}</td>
                  <td data-label="Party">{voucher.party_name}<div className="stat-note">{voucher.money_account_name}</div></td>
                  <td data-label="For">{voucher.service ?? voucher.items.map((item) => item.description).join(', ')}<div className="stat-note">{[voucher.category_name, voucher.project_name].filter(Boolean).join(' · ')}</div></td>
                  <td data-label="Amount" className="num">{money(voucher.amount)}</td>
                  <td data-label="Actions">
                    <div className={styles.inlineActions}>
                      <button type="button" className="btn-sm btn-ghost" onClick={() => openFile(`/vouchers/${voucher.id}/pdf`)}>Open PDF</button>
                      <button type="button" className="btn-sm btn-ghost" onClick={() => share(voucher)}>WhatsApp</button>
                      {voucher.has_photo && <button type="button" className="btn-sm btn-ghost" onClick={() => openFile(`/vouchers/${voucher.id}/photo`)}>Photo</button>}
                      {!voucher.cancelled && <button type="button" className="btn-sm btn-ghost-danger" onClick={() => setCancelling(voucher)}>Cancel</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {cancelling && (
        <CancelWithReasonDialog
          title={`Cancel ${cancelling.voucher_number}`}
          message={`${cancelling.party_name} · ${money(cancelling.amount)}. ${cancelling.recorded_money ? 'Cancelling the voucher also reverses its entry in the books.' : 'This one was made for money already in the books: only the paper is cancelled, the money stays.'}`}
          onConfirm={cancel}
          onClose={() => setCancelling(null)}
        />
      )}
    </>
  )
}

export default VouchersTab
