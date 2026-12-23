import { useEffect, useState } from 'react'
import { CloseIcon } from '../../../shared/components/icons'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksPost } from '../api'
import type { BooksData, Entry } from '../types'

type Props = { entry: Entry; data: BooksData; onSaved: () => void; onClose: () => void }

// Correct a money in or money out line: date, type, project, who, amount, description. Never the account.
// The line first entered is kept (reversed); the corrected version takes its place and shows as Edited.
function CorrectDialog({ entry, data, onSaved, onClose }: Props) {
  const toast = useToast()
  const direction = entry.kind === 'money_in' ? 'in' : 'out'
  const [date, setDate] = useState(entry.entry_date)
  const [categoryId, setCategoryId] = useState(entry.category_id ?? '')
  const [projectId, setProjectId] = useState(entry.project_id ?? '')
  const [amount, setAmount] = useState(String(Number(entry.amount)))
  const [description, setDescription] = useState(entry.description)
  const [whoName, setWhoName] = useState(entry.counterparty_name ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // a supplier, employee or client picked from a list stays as it is; only a typed name is edited here
  const linkedWho = entry.supplier_id !== null || entry.employee_id !== null || (entry.who !== null && entry.counterparty_name === null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, busy])

  const categories = data.categories.filter((c) => c.direction === direction && (c.is_active || c.id === entry.category_id))

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    const changes: Record<string, unknown> = {}
    if (date !== entry.entry_date) changes.entry_date = date
    if (categoryId !== (entry.category_id ?? '')) changes.category_id = categoryId
    if (projectId !== (entry.project_id ?? '')) changes.project_id = projectId || null
    if (Number(amount) !== Number(entry.amount)) changes.amount = Number(amount)
    if (description.trim() !== entry.description) changes.description = description.trim()
    if (!linkedWho && whoName.trim() !== (entry.counterparty_name ?? '')) changes.counterparty_name = whoName.trim() || null
    if (Object.keys(changes).length === 0) return setError('Nothing was changed.')
    if (!(Number(amount) > 0)) return setError('Enter the amount (greater than 0).')
    if (!description.trim()) return setError('Enter a description.')
    setBusy(true)
    try {
      await booksPost(`/entries/${entry.id}/correct`, changes, 'Could not correct the line.')
      toast.success('Line corrected.')
      onSaved()
    } catch (err) {
      setError(getErrorMessage(err, 'Could not correct the line.'))
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="correct-line-title">
        <div className="modal-header">
          <h2 id="correct-line-title">Correct this line</h2>
          <button type="button" className="doc-icon" aria-label="Close" disabled={busy} onClick={onClose}><CloseIcon /></button>
        </div>
        <form onSubmit={submit} noValidate>
          <p className="modal-message">The account cannot be changed. The line as first entered is kept, and the correction can be undone on Month close.</p>
          <div className="form-grid">
            <label className="form-field">Date<input type="date" value={date} max={localDateString()} onChange={(e) => setDate(e.target.value)} /></label>
            <label className="form-field">Amount<input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
            <label className="form-field">
              Type
              <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label className="form-field">
              Project
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">No project</option>
                {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          </div>
          {!linkedWho && <label className="form-field">{direction === 'in' ? 'Received from' : 'Paid to'}<input value={whoName} onChange={(e) => setWhoName(e.target.value)} /></label>}
          <label className="form-field">Description<input value={description} onChange={(e) => setDescription(e.target.value)} /></label>
          {error && <p className="error-message">{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn-sm btn-ghost" disabled={busy} onClick={onClose}>Keep as it is</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy && <Spinner />} Save the correction</button>
          </div>
        </form>
      </div>
    </div>
  )
}

export default CorrectDialog
