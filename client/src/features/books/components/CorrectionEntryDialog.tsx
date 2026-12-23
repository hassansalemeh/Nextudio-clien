import { useEffect, useState } from 'react'
import { CloseIcon } from '../../../shared/components/icons'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksPost } from '../api'
import { money } from '../format'
import type { Entry } from '../types'

type Props = { entry: Entry; onSaved: () => void; onClose: () => void }

// A mistake in a locked month. The locked line is never changed: a correction entry is added in the open month,
// on the same accounts, for the difference, and it points back to the line it corrects.
function CorrectionEntryDialog({ entry, onSaved, onClose }: Props) {
  const toast = useToast()
  const [date, setDate] = useState(localDateString())
  const [shouldBe, setShouldBe] = useState('')
  const [description, setDescription] = useState(`Correction of ${entry.entry_date}: ${entry.description}`.slice(0, 500))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, busy])

  const difference = shouldBe === '' ? 0 : Math.round((Number(shouldBe) - Number(entry.amount)) * 100) / 100

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    if (shouldBe === '' || !(Number(shouldBe) >= 0)) return setError('Enter the amount the line should have been (0 if it should not exist).')
    if (difference === 0) return setError('That is the amount the line already has.')
    if (!description.trim()) return setError('Enter a description.')
    setBusy(true)
    try {
      await booksPost(`/entries/${entry.id}/correction-entry`, { entry_date: date, difference, description: description.trim() }, 'Could not add the correction entry.')
      toast.success('Correction entry added in the open month.')
      onSaved()
    } catch (err) {
      setError(getErrorMessage(err, 'Could not add the correction entry.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="correction-entry-title">
        <div className="modal-header">
          <h2 id="correction-entry-title">Correction entry</h2>
          <button type="button" className="doc-icon" aria-label="Close" disabled={busy} onClick={onClose}><CloseIcon /></button>
        </div>
        <form onSubmit={submit} noValidate>
          <p className="modal-message">{entry.entry_date} · {entry.description} · {money(entry.amount)} is in a locked month, so the line itself never changes. A correction entry for the difference is added in the open month and refers to this line.</p>
          <div className="form-grid">
            <label className="form-field">Date of the correction<input type="date" value={date} max={localDateString()} onChange={(e) => setDate(e.target.value)} /></label>
            <label className="form-field">The amount should have been<input type="number" min="0" step="0.01" value={shouldBe} onChange={(e) => setShouldBe(e.target.value)} /></label>
          </div>
          <label className="form-field">Description<input value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} /></label>
          {difference !== 0 && <p className="stat-note">The correction entry will be for {money(Math.abs(difference))} {difference > 0 ? 'more' : 'less'}.</p>}
          {error && <p className="error-message">{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy && <Spinner />} Add the correction entry</button>
          </div>
        </form>
      </div>
    </div>
  )
}

export default CorrectionEntryDialog
