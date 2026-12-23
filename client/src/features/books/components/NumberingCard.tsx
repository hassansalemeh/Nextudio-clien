import { useEffect, useState } from 'react'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksGet, booksPut } from '../api'

type Pattern = { pattern: string; next_number: number } | null
type Numbering = { invoice: Pattern; estimate: Pattern }
type Row = { pattern: string; next: string }

const DOCUMENTS: { key: keyof Numbering; label: string }[] = [
  { key: 'invoice', label: 'Invoices' },
  { key: 'estimate', label: 'Estimates' },
]

function example(row: Row) {
  if (!row.pattern.trim()) return 'The app\u2019s own numbering'
  const year = new Date().getFullYear()
  return row.pattern
    .replace(/\{YYYY\}/g, String(year))
    .replace(/\{YY\}/g, String(year % 100).padStart(2, '0'))
    .replace(/\{(N+)\}/g, (_match, digits: string) => String(Number(row.next) || 1).padStart(digits.length, '0'))
}

// The number pattern of NEW invoices and estimates. Documents that already have a number keep it.
function NumberingCard() {
  const toast = useToast()
  const [rows, setRows] = useState<Record<keyof Numbering, Row>>({ invoice: { pattern: '', next: '1' }, estimate: { pattern: '', next: '1' } })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const show = (numbering: Numbering) =>
    setRows({
      invoice: { pattern: numbering.invoice?.pattern ?? '', next: String(numbering.invoice?.next_number ?? 1) },
      estimate: { pattern: numbering.estimate?.pattern ?? '', next: String(numbering.estimate?.next_number ?? 1) },
    })
  useEffect(() => {
    booksGet<Numbering>('/numbering', 'Could not load the numbering.').then(show, (err) => setError(getErrorMessage(err, 'Could not load the numbering.')))
  }, [])

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    setBusy(true)
    const value = (row: Row) => (row.pattern.trim() ? { pattern: row.pattern.trim(), next_number: Number(row.next) } : null)
    try {
      show(await booksPut<Numbering>('/numbering', { invoice: value(rows.invoice), estimate: value(rows.estimate) }, 'Could not save the numbering.'))
      toast.success('Numbering saved.')
    } catch (err) {
      setError(getErrorMessage(err, 'Could not save the numbering.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card entry-panel" data-numbering>
      <h2>Invoice and estimate numbers</h2>
      <p className="empty-state">
        Write the pattern with {'{YY}'} or {'{YYYY}'} for the year and {'{NNN}'} for the counter (one N per digit), for example ABC_{'{YY}'}_{'{NNN}'}. Leave it empty to keep the
        app&rsquo;s own numbering. Only new documents use it: a document that already has a number keeps it.
      </p>
      <form onSubmit={save} noValidate>
        {DOCUMENTS.map(({ key, label }) => (
          <div className="form-grid" key={key}>
            <label className="form-field">
              {label}: pattern
              <input maxLength={60} aria-label={`${label} pattern`} value={rows[key].pattern} onChange={(e) => setRows({ ...rows, [key]: { ...rows[key], pattern: e.target.value } })} />
            </label>
            <label className="form-field">
              Next number
              <input type="number" min="1" step="1" aria-label={`${label} next number`} value={rows[key].next} onChange={(e) => setRows({ ...rows, [key]: { ...rows[key], next: e.target.value } })} />
            </label>
            <div className="form-field">
              Next {label.toLowerCase().slice(0, -1)}
              <strong>{example(rows[key])}</strong>
            </div>
          </div>
        ))}
        {error && <p className="error-message">{error}</p>}
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? <Spinner /> : null} Save numbering
        </button>
      </form>
    </div>
  )
}

export default NumberingCard
