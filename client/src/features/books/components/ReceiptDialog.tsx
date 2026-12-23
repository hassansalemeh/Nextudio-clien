import { useEffect, useState } from 'react'
import { CloseIcon } from '../../../shared/components/icons'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksBlob, booksPost } from '../api'
import { money } from '../format'
import type { Entry, Voucher } from '../types'
import SignaturePad from './SignaturePad'

type Props = { entries: Entry[]; onSaved: () => void; onClose: () => void }

// A receipt (money in) or a payment voucher (money out) for lines that are already in the books. It records no
// money. Several money-in lines of the same project and account make one combined receipt. The company's
// signature is the one saved in Books settings; the other party signs here, or on the printed paper.
function ReceiptDialog({ entries, onSaved, onClose }: Props) {
  const toast = useToast()
  const payment = entries[0].kind === 'money_out'
  const paper = payment ? 'payment voucher' : entries.length > 1 ? 'combined receipt' : 'receipt'
  const [partyName, setPartyName] = useState(entries[0].who ?? '')
  const [phone, setPhone] = useState('')
  const [service, setService] = useState('')
  const [signature, setSignature] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const total = entries.reduce((sum, entry) => sum + Math.round(Number(entry.amount) * 100), 0) / 100

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, busy])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    if (!partyName.trim()) return setError(payment ? 'Enter who was paid.' : 'Enter who the money was received from.')
    setBusy(true)
    try {
      const voucher = await booksPost<Voucher>(
        '/vouchers/for-entries',
        { entry_ids: entries.map((entry) => entry.id), party_name: partyName.trim(), party_phone: phone.trim() || null, service: service.trim() || null, other_party_signature: signature },
        `Could not make the ${paper}.`
      )
      toast.success(`${payment ? 'Payment voucher' : 'Receipt'} ${voucher.voucher_number} made. Nothing was recorded again.`)
      try {
        const url = URL.createObjectURL(await booksBlob(`/vouchers/${voucher.id}/pdf`))
        window.open(url, '_blank', 'noopener')
        setTimeout(() => URL.revokeObjectURL(url), 60_000)
      } catch {
        // the paper is saved; it can be opened from the Vouchers tab
      }
      onSaved()
    } catch (err) {
      setError(getErrorMessage(err, `Could not make the ${paper}.`))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="receipt-dialog-title">
        <div className="modal-header">
          <h2 id="receipt-dialog-title">Make a {paper}</h2>
          <button type="button" className="doc-icon" aria-label="Close" disabled={busy} onClick={onClose}><CloseIcon /></button>
        </div>
        <form onSubmit={submit} noValidate>
          <p className="modal-message">This money is already in the books, so the {paper} records nothing again. It only makes the signed paper for it.</p>
          <table className="data-table">
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td>{entry.entry_date}</td>
                  <td>{entry.description}</td>
                  <td className="num">{money(entry.amount)}</td>
                </tr>
              ))}
              {entries.length > 1 && (
                <tr>
                  <td colSpan={2}><b>Total</b></td>
                  <td className="num"><b>{money(total)}</b></td>
                </tr>
              )}
            </tbody>
          </table>
          <div className="form-grid">
            <label className="form-field">{payment ? 'Paid to' : 'Received from'}<input value={partyName} maxLength={200} onChange={(e) => setPartyName(e.target.value)} /></label>
            <label className="form-field">Phone (for WhatsApp)<input value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} /></label>
          </div>
          <label className="form-field">What it is for<input value={service} maxLength={300} onChange={(e) => setService(e.target.value)} /></label>
          <div className="form-field">
            {payment ? 'Signature of the one who was paid' : 'Signature of the one who paid'} (or leave empty and sign on the paper)
            <SignaturePad label="Sign here" onChange={setSignature} />
          </div>
          <p className="stat-note">The company's signature is the one saved in Books settings.</p>
          {error && <p className="error-message">{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy && <Spinner />} Make the {paper}</button>
          </div>
        </form>
      </div>
    </div>
  )
}

export default ReceiptDialog
