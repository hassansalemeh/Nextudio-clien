import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, booksPost } from '../api'
import { confirmNotDuplicate } from '../duplicates'
import { money } from '../format'
import type { BooksData, Entry } from '../types'
import EntriesTable from './EntriesTable'
import EntryFilters, { ListTotal } from './EntryFilters'
import { filterQuery, NO_FILTERS } from '../listTools'
import type { Filters } from '../listTools'
import FeeFromSiteForm from './FeeFromSiteForm'
import PostingLines from './PostingLines'

// Money moved between two of the company's accounts (never income), and fees taken from a project's site money
// (the one move that does count as income).
function TransfersTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const confirm = useConfirm()
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const transfersPath = `/entries${filterQuery('transfer', filters)}`
  const feesPath = `/entries${filterQuery('fee_from_site', filters)}`
  const transfers = useLoadData(() => booksGet<Entry[]>(transfersPath), [transfersPath], 'Could not load the transfers.')
  const fees = useLoadData(() => booksGet<Entry[]>(feesPath), [feesPath], 'Could not load the fees.')
  const movesPath = `/entries${filterQuery('fee_move', filters)}`
  const moves = useLoadData(() => booksGet<Entry[]>(movesPath), [movesPath], 'Could not load the fees moved.')
  const [date, setDate] = useState(localDateString())
  const [fromId, setFromId] = useState('')
  const [toId, setToId] = useState('')
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const movable = data.accounts.filter((a) => (a.kind === 'money' || a.kind === 'project') && a.is_active)
  const from = movable.find((a) => a.id === fromId) ?? null
  const to = movable.find((a) => a.id === toId) ?? null
  const targets = from ? movable.filter((a) => a.kind === from.kind && a.id !== from.id) : movable
  const value = Number(amount)

  async function refresh() {
    await Promise.all([transfers.reload(), fees.reload(), moves.reload(), data.reload()])
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    if (!from || !to) return setError('Choose both accounts.')
    if (!(value > 0)) return setError('Enter the amount (greater than 0).')
    if (!(await confirmNotDuplicate(confirm, from.id, value, date))) return
    setSaving(true)
    try {
      await booksPost('/transfers', { entry_date: date, from_account_id: from.id, to_account_id: to.id, amount: value, description: description.trim() || `Transfer from ${from.name} to ${to.name}` })
      toast.success('Transfer recorded.')
      setAmount('')
      setDescription('')
      await refresh()
    } catch (err) {
      const message = getErrorMessage(err, 'Could not save the transfer.')
      setError(message)
      toast.error(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="card entry-panel">
        <h2>Transfer between accounts</h2>
        <p className="empty-state">Moving money between the company's own accounts is never income and never a cost.</p>
        <form onSubmit={submit} noValidate>
          <div className="form-grid">
            <label className="form-field">
              Date
              <input type="date" value={date} max={localDateString()} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="form-field">
              From
              <select value={fromId} onChange={(e) => { setFromId(e.target.value); setToId('') }}>
                <option value="">Select an account</option>
                {movable.map((a) => <option key={a.id} value={a.id}>{a.name} ({money(a.balance)})</option>)}
              </select>
            </label>
            <label className="form-field">
              To
              <select value={toId} onChange={(e) => setToId(e.target.value)}>
                <option value="">Select an account</option>
                {targets.map((a) => <option key={a.id} value={a.id}>{a.name} ({money(a.balance)})</option>)}
              </select>
            </label>
            <label className="form-field">
              Amount
              <input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </label>
          </div>
          <label className="form-field">
            Description (optional)
            <input value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          {from && to && value > 0 && <PostingLines title="This will post" rows={[{ side: 'Dr', code: to.code, name: to.name, amount: value }, { side: 'Cr', code: from.code, name: from.name, amount: value }]} />}
          <div className="edit-actions">
            <button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Record transfer</button>
          </div>
          {error && <p className="error-message">{error}</p>}
        </form>
      </div>

      <div className="card entry-panel">
        <h2>Fee taken from site money</h2>
        <p className="empty-state">Moves money from a project's client money to the company, and counts as a fee.</p>
        <FeeFromSiteForm data={data} onSaved={refresh} />
      </div>

      <div className="card">
        <h2>Transfers</h2>
        <EntryFilters data={data} filters={filters} onChange={setFilters} />
        {transfers.data && <ListTotal entries={transfers.data} />}
        {transfers.loading && !transfers.data ? <PageLoader label="Loading..." /> : <EntriesTable entries={transfers.data ?? []} onChanged={refresh} emptyMessage="No transfers yet." />}
      </div>
      <div className="card">
        <h2>Earned fees moved to the company</h2>
        <p className="empty-state">Fees already charged on site costs (and already income), moved as cash from a project's account. Made from the Fees page.</p>
        {moves.data && <ListTotal entries={moves.data} />}
        {moves.loading && !moves.data ? <PageLoader label="Loading..." /> : <EntriesTable entries={moves.data ?? []} onChanged={refresh} emptyMessage="No earned fees moved yet." />}
      </div>
      <div className="card">
        <h2>Fees taken from site money</h2>
        {fees.data && <ListTotal entries={fees.data} />}
        {fees.loading && !fees.data ? <PageLoader label="Loading..." /> : <EntriesTable entries={fees.data ?? []} onChanged={refresh} emptyMessage="No fees taken from site money yet." />}
      </div>
    </>
  )
}

export default TransfersTab
