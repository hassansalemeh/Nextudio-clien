import { useEffect, useState } from 'react'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { fetchClients } from '../../clients/api'
import type { Client } from '../../clients/types'
import { booksPost } from '../api'
import { PROJECT_TYPE_LABELS } from '../types'
import type { BooksData } from '../types'

const NEW_CLIENT = 'new'
const empty = () => ({ clientId: '', clientName: '', clientEmail: '', clientPhone: '', name: '', startDate: '', feePercent: '', countsAs: 'contracting', projectType: '', ownAccount: false, code: '', accountName: '', moneyType: 'cash' })

// One form for a new project: its client (existing or new), its fee rate, and its own account when the client's
// site money is kept apart. The project then shows everywhere in the app, not only in Books.
function NewProjectCard({ data }: { data: BooksData }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [clients, setClients] = useState<Client[]>([])
  const [form, setForm] = useState(empty())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (open) fetchClients().then(setClients, () => setClients([]))
  }, [open])

  const set = (name: keyof ReturnType<typeof empty>) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [name]: e.target.value })

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    const isNew = form.clientId === NEW_CLIENT
    if (!form.clientId) return setError('Choose the client, or add a new one.')
    if (isNew && !form.clientName.trim()) return setError('Type the name of the new client.')
    if (!form.name.trim()) return setError('Type the name of the project.')
    const fee = form.feePercent === '' ? 0 : Number(form.feePercent)
    if (!Number.isFinite(fee) || fee < 0 || fee > 100) return setError('The fee rate must be between 0 and 100.')
    if (form.ownAccount && !form.code.trim()) return setError('Type the code of the project account.')
    setBusy(true)
    try {
      await booksPost(
        '/projects',
        {
          client_id: isNew ? null : form.clientId,
          new_client: isNew ? { name: form.clientName.trim(), email: form.clientEmail.trim() || null, phone: form.clientPhone.trim() || null } : null,
          name: form.name.trim(),
          start_date: form.startDate || null,
          fee_percent: fee,
          fees_count_as: form.countsAs,
          project_type: form.projectType || null,
          site_account: form.ownAccount ? { code: form.code.trim(), name: form.accountName.trim() || form.name.trim(), money_type: form.moneyType } : null,
        },
        'Could not create the project.'
      )
      toast.success('Project added.')
      setForm(empty())
      setOpen(false)
      await data.reload()
    } catch (err) {
      setError(getErrorMessage(err, 'Could not create the project.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card entry-panel" data-new-project>
      <h2>New project</h2>
      {!open ? (
        <button type="button" className="btn-sm btn-ghost" onClick={() => setOpen(true)}>Add a project and its client</button>
      ) : (
        <form onSubmit={save} noValidate>
          <div className="form-grid">
            <label className="form-field">
              Client
              <select aria-label="Client" value={form.clientId} onChange={set('clientId')}>
                <option value="">Choose...</option>
                <option value={NEW_CLIENT}>+ New client</option>
                {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
              </select>
            </label>
            {form.clientId === NEW_CLIENT && (
              <>
                <label className="form-field">New client name<input maxLength={200} value={form.clientName} onChange={set('clientName')} /></label>
                <label className="form-field">Email (optional)<input type="email" maxLength={200} value={form.clientEmail} onChange={set('clientEmail')} /></label>
                <label className="form-field">Phone (optional)<input maxLength={50} value={form.clientPhone} onChange={set('clientPhone')} /></label>
              </>
            )}
            <label className="form-field">Project name<input maxLength={200} value={form.name} onChange={set('name')} /></label>
            <label className="form-field">Start date (optional)<input type="date" value={form.startDate} onChange={set('startDate')} /></label>
            <label className="form-field">Fee rate on site costs, %<input type="number" min="0" max="100" step="any" placeholder="0" value={form.feePercent} onChange={set('feePercent')} /></label>
            <label className="form-field">
              Type
              <select value={form.projectType} onChange={(e) => setForm({ ...form, projectType: e.target.value, countsAs: e.target.value === 'design' ? 'design' : e.target.value ? 'contracting' : form.countsAs })}>
                <option value="">Not said</option>
                {Object.entries(PROJECT_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="form-field">
              Fees count as
              <select value={form.countsAs} onChange={set('countsAs')}>
                <option value="contracting">Contracting fee</option>
                <option value="design">Design fee</option>
              </select>
            </label>
          </div>
          <p>
            <label><input type="checkbox" checked={form.ownAccount} onChange={(e) => setForm({ ...form, ownAccount: e.target.checked })} /> Keep this client&rsquo;s site money in its own account</label>
          </p>
          {form.ownAccount && (
            <div className="form-grid">
              <label className="form-field">Account code<input maxLength={40} value={form.code} onChange={set('code')} /></label>
              <label className="form-field">Account name<input maxLength={200} placeholder={form.name} value={form.accountName} onChange={set('accountName')} /></label>
              <label className="form-field">
                Kept as
                <select value={form.moneyType} onChange={set('moneyType')}>
                  <option value="cash">Cash</option>
                  <option value="wallet">Wallet</option>
                  <option value="bank">Bank</option>
                  <option value="card">Card</option>
                </select>
              </label>
            </div>
          )}
          {error && <p className="error-message">{error}</p>}
          <div className="form-actions">
            <button type="submit" className="btn-primary" disabled={busy}>{busy && <Spinner />} Add project</button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      )}
      <p className="stat-note">The project and its client are added to the whole app: estimates, invoices, payments, time tracking and every Books list.</p>
    </div>
  )
}

export default NewProjectCard
