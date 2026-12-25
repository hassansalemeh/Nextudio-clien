import { Fragment, useState } from 'react'
import CancelWithReasonDialog from '../../../shared/components/CancelWithReasonDialog'
import PageLoader from '../../../shared/components/PageLoader'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksBlob, booksGet, booksPost } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import type { BooksData, Voucher } from '../types'
import VoucherForm from './VoucherForm'

// Receipts: the form with the receipt as it will read beside it, then every receipt saved. A payment voucher
// (money out) and a receipt voucher (money in) are numbered, signed by both, printable, and sent on WhatsApp.
function VouchersTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const vouchers = useLoadData(() => booksGet<Voucher[]>('/vouchers'), [], 'Could not load the receipts.')
  const [open, setOpen] = useState('')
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
  // receipt's details typed in, and the PDF can be attached from the Open PDF button.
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
      toast.error(getErrorMessage(err, 'Could not share the receipt.'))
    }
  }

  async function cancel(reason: string) {
    if (!cancelling) return
    const recorded = cancelling.recorded_money
    await booksPost(`/vouchers/${cancelling.id}/cancel`, { reason }, 'Could not cancel the receipt.')
    setCancelling(null)
    toast.success(recorded ? 'Receipt cancelled and its line reversed.' : 'Receipt cancelled. The money stays in the books.')
    await refresh()
  }

  const list = vouchers.data ?? []

  return (
    <>
      <h1>Receipts</h1>
      <p className={styles.sub}>Make a signed digital receipt for every payment out (payment voucher) and every payment in (receipt voucher). Saving it also records the money in the books.</p>
      <VoucherForm data={data} onSaved={refresh} />
      <div className="card">
        <h2>Saved receipts</h2>
        {vouchers.error && <p className="error-message">{vouchers.error}</p>}
        {vouchers.loading && !vouchers.data ? <PageLoader label="Loading receipts..." /> : list.length === 0 ? <p className="stat-note">No receipts yet.</p> : (
          <div className={styles.scroll}>
            <table className={`data-table ${styles.lines}`}>
              <thead><tr><th>No.</th><th>Date</th><th>Kind</th><th>Party</th><th>Project</th><th>Service</th><th className="num">Total</th><th>Signed</th><th></th></tr></thead>
              <tbody>
                {list.map((voucher) => (
                  <Fragment key={voucher.id}>
                    <tr className={voucher.cancelled ? 'row-cancelled' : undefined}>
                      <td data-label="No.">{voucher.voucher_number}{voucher.cancelled && <> <span className={styles.pill} title={voucher.cancel_reason ?? ''}>Cancelled</span></>}</td>
                      <td data-label="Date">{voucher.entry_date}</td>
                      <td data-label="Kind">{voucher.voucher_type === 'payment' ? 'Money out' : 'Money in'}</td>
                      <td data-label="Party">{voucher.party_name}</td>
                      <td data-label="Project">{voucher.project_name ?? ''}</td>
                      <td data-label="Service">{voucher.service ?? voucher.items.map((item) => item.description).join(', ')}</td>
                      <td data-label="Total" className="num">{money(voucher.amount)}</td>
                      <td data-label="Signed">{voucher.other_party_signed_by ? 'Yes' : 'No'}</td>
                      <td data-label="Actions"><button type="button" className="btn-sm btn-ghost" aria-expanded={open === voucher.id} onClick={() => setOpen(open === voucher.id ? '' : voucher.id)}>Open</button></td>
                    </tr>
                    {open === voucher.id && (
                      <tr>
                        <td colSpan={9}>
                          <div className={styles.inlineActions}>
                            <button type="button" className="btn-sm btn-ghost" onClick={() => openFile(`/vouchers/${voucher.id}/pdf`)}>Open PDF</button>
                            <button type="button" className="btn-sm btn-ghost" onClick={() => share(voucher)}>WhatsApp</button>
                            {voucher.has_photo && <button type="button" className="btn-sm btn-ghost" onClick={() => openFile(`/vouchers/${voucher.id}/photo`)}>Photo</button>}
                            {!voucher.cancelled && <button type="button" className="btn-sm btn-ghost-danger" onClick={() => setCancelling(voucher)}>Cancel</button>}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {cancelling && (
        <CancelWithReasonDialog
          title={`Cancel ${cancelling.voucher_number}`}
          message={`${cancelling.party_name} · ${money(cancelling.amount)}. ${cancelling.recorded_money ? 'Cancelling the receipt also reverses its line in the books.' : 'This one was made for money already in the books: only the paper is cancelled, the money stays.'}`}
          onConfirm={cancel}
          onClose={() => setCancelling(null)}
        />
      )}
    </>
  )
}

export default VouchersTab
