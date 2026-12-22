import { useEffect, useState } from 'react'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, booksPost } from '../api'
import { money } from '../format'
import type { BooksData, Entry } from '../types'
import PostingLines from './PostingLines'

type Props = {
  data: BooksData
  // set when the form follows a client site payment just recorded: the fee is suggested from it
  from?: { entry: Entry } | null
  onSaved: () => void
  onSkip?: () => void
}

// A fee taken from a project's site money: it leaves the client's money held and becomes the company's income.
// The project's rate only suggests the amount; nothing is posted until the admin confirms here.
function FeeFromSiteForm({ data, from = null, onSaved, onSkip }: Props) {
  const toast = useToast()
  const [date, setDate] = useState(from?.entry.entry_date ?? localDateString())
  const [projectId, setProjectId] = useState(from?.entry.project_id ?? '')
  const [categoryId, setCategoryId] = useState('')
  const [amount, setAmount] = useState('')
  const [percent, setPercent] = useState<string | null>(null)
  const [description, setDescription] = useState('Fee taken from site money')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const categories = data.categories.filter((c) => c.direction === 'in' && c.is_active && c.account_kind === 'income')
  const category = categories.find((c) => c.id === categoryId) ?? null
  const projectAccount = data.accounts.find((a) => a.kind === 'project' && a.project_id === projectId) ?? null
  const project = data.projects.find((p) => p.id === projectId) ?? null

  useEffect(() => {
    if (!from?.entry.project_id) return
    booksGet<{ fee_percent: string; suggested_amount: string | null }>(`/fee-suggestion?project_id=${from.entry.project_id}&amount=${from.entry.amount}`)
      .then((suggestion) => {
        setPercent(suggestion.fee_percent)
        if (suggestion.suggested_amount) setAmount(String(Number(suggestion.suggested_amount)))
      })
      .catch(() => undefined)
  }, [from])

  const value = Number(amount)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    if (!projectId) return setError('Choose the project.')
    if (!categoryId) return setError('Choose the fee category.')
    if (!(value > 0)) return setError('Enter the fee (greater than 0).')
    setSaving(true)
    try {
      await booksPost('/fees-from-site', {
        entry_date: date,
        project_id: projectId,
        category_id: categoryId,
        amount: value,
        fee_percent: from && percent !== null ? Number(percent) : null,
        parent_entry_id: from?.entry.id ?? null,
        description,
      })
      toast.success('Fee recorded.')
      setAmount('')
      onSaved()
    } catch (err) {
      const message = getErrorMessage(err, 'Could not save the fee.')
      setError(message)
      toast.error(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      {from && (
        <p className="empty-state">
          {Number(percent) > 0
            ? `This project's fee rate is ${Number(percent)}%. On ${money(from.entry.amount)} of site money that suggests ${money(amount || 0)}. Change it or confirm it.`
            : 'This project has no fee rate set. Type the fee, or skip.'}
        </p>
      )}
      <div className="form-grid">
        <label className="form-field">
          Date
          <input type="date" value={date} max={localDateString()} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="form-field">
          Project
          <select value={projectId} disabled={from !== null} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Select a project</option>
            {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="form-field">
          Counts as
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Select a fee category</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="form-field">
          Fee
          <input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
      </div>
      <label className="form-field">
        Description
        <input value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {projectAccount && <p className="stat-note">Client money held for this project now: {money(projectAccount.balance)}</p>}
      {category && value > 0 && (
        <PostingLines
          title="This will post"
          rows={[
            { side: 'Dr', code: projectAccount?.code ?? 'Project account', name: `Client money: ${project?.name ?? ''}`, amount: value },
            { side: 'Cr', code: category.account_code ?? '', name: category.account_name ?? '', amount: value },
          ]}
        />
      )}
      <div className="edit-actions">
        <button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Confirm the fee</button>
        {onSkip && <button type="button" className="btn-sm btn-ghost" onClick={onSkip}>No fee on this payment</button>}
      </div>
      {error && <p className="error-message">{error}</p>}
    </form>
  )
}

export default FeeFromSiteForm
