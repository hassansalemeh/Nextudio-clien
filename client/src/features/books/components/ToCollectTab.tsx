import { useState } from 'react'
import { Link } from 'react-router-dom'
import CancelWithReasonDialog from '../../../shared/components/CancelWithReasonDialog'
import EmptyState from '../../../shared/components/EmptyState'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { apiPut } from '../../../shared/api/client'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, booksPost } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import type { BooksData, ToCollect } from '../types'

type OpenItem = ToCollect['open_items'][number]

// Invoices with what was paid and what is still to collect: the app's own invoices, and the open invoices carried
// in from before Books (reminders only: they never post anything by themselves).
function ToCollectTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const collect = useLoadData(() => booksGet<ToCollect>('/to-collect'), [], 'Could not load the invoices.')
  const [showPaid, setShowPaid] = useState(false)
  const [find, setFind] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [reference, setReference] = useState('')
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const [projectId, setProjectId] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [cancelling, setCancelling] = useState<OpenItem | null>(null)

  // A retention is still the company's money to collect; it is only shown apart
  const setRetention = async (invoice: ToCollect['invoices'][number], isRetention: boolean) => {
    try {
      const response = await apiPut(`/api/invoices/${invoice.id}/collection`, { is_retention: isRetention, written_off: Number(invoice.written_off) })
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? 'Could not save.')
      collect.reload()
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not save.'))
    }
  }

  async function add(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    if (!reference.trim()) return setError('Enter the invoice number.')
    if (!description.trim()) return setError('Enter a description.')
    if (!(Number(amount) > 0)) return setError('Enter what is still to collect (greater than 0).')
    setSaving(true)
    try {
      const project = data.projects.find((p) => p.id === projectId)
      collect.setData(await booksPost<ToCollect>('/open-items', { external_ref: reference, description, amount_open: Number(amount), as_of: localDateString(), project_id: projectId || null, client_id: project?.client_id ?? null }))
      toast.success('Open invoice added.')
      setReference('')
      setDescription('')
      setAmount('')
      setFormOpen(false)
    } catch (err) {
      setError(getErrorMessage(err, 'Could not add the open invoice.'))
    } finally {
      setSaving(false)
    }
  }

  async function cancel(reason: string) {
    if (!cancelling) return
    collect.setData(await booksPost<ToCollect>(`/open-items/${cancelling.id}/cancel`, { reason }, 'Could not cancel the open invoice.'))
    setCancelling(null)
    toast.success('Open invoice cancelled.')
  }

  if (collect.loading && !collect.data) return <PageLoader label="Loading invoices..." />
  if (!collect.data) return <p className="error-message">{collect.error}</p>
  // an invoice is found by its number, the number it had before, its client or its project
  const wanted = find.trim().toLowerCase()
  const invoices = collect.data.invoices.filter((invoice) => (showPaid || invoice.open) && (wanted === '' || [invoice.invoice_number, invoice.previous_number, invoice.client_name, invoice.project_name].some((value) => (value ?? '').toLowerCase().includes(wanted))))
  const openItems = collect.data.open_items.filter((item) => showPaid || item.open)

  return (
    <>
      <dl className="dashboard-metrics">
        <div className={styles.kpiMain}><dt>Still to collect</dt><dd>{money(collect.data.total_to_collect)}<span>Fees and retentions{Number(collect.data.retention_to_collect) > 0 ? ` (retentions ${money(collect.data.retention_to_collect)})` : ''}</span></dd></div>
        <div><dt>Site-works contracts</dt><dd>{money(collect.data.site_works_to_collect)}<span>Client money for site works, counted apart</span></dd></div>
        <div><dt>Open invoices</dt><dd>{collect.data.invoices.filter((i) => i.open).length + collect.data.open_items.filter((i) => i.open).length}<span>With something left to collect</span></dd></div>
      </dl>
      <p><label><input type="checkbox" checked={showPaid} onChange={(e) => setShowPaid(e.target.checked)} /> Also show paid and cancelled invoices</label></p>

      <div className="card">
        <h2>Invoices</h2>
        <p className="empty-state">To record a payment against one, use Money in and choose the invoice.</p>
        <p><label>Search <input type="search" value={find} placeholder="Number, previous number, client or project" aria-label="Search the invoices" onChange={(e) => setFind(e.target.value)} /></label></p>
        {invoices.length === 0 ? <EmptyState message="No invoices to collect." /> : (
          <table className="data-table">
            <thead><tr><th>Invoice</th><th>Client</th><th>Date</th><th className="num">Total</th><th className="num">Paid</th><th className="num">Still to collect</th></tr></thead>
            <tbody>
              {invoices.map((invoice) => (
                <tr key={invoice.id}>
                  <td data-label="Invoice"><Link to={`/invoices/${invoice.id}`}>{invoice.invoice_number}</Link>{invoice.kind !== 'normal' && <span className="status-badge"> {invoice.kind === 'retention' ? 'Retention' : 'Site works'}</span>}<div className="stat-note">{invoice.title}</div>{invoice.previous_number && <div className="stat-note">Previous number: {invoice.previous_number}</div>}{invoice.kind !== 'site_works' && <label className="stat-note"><input type="checkbox" aria-label={`Retention ${invoice.invoice_number}`} checked={invoice.kind === 'retention'} onChange={(e) => setRetention(invoice, e.target.checked)} /> Retention</label>}</td>
                  <td data-label="Client">{invoice.client_name}<div className="stat-note">{invoice.project_name}</div></td>
                  <td data-label="Date">{invoice.invoice_date}</td>
                  <td data-label="Total" className="num">{money(invoice.total)}</td>
                  <td data-label="Paid" className="num">{money(invoice.paid)}</td>
                  <td data-label="Still to collect" className="num"><strong>{money(invoice.to_collect)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h2>Open invoices from before Books</h2>
        <button type="button" className="btn-sm btn-ghost" onClick={() => setFormOpen((value) => !value)}>{formOpen ? 'Close' : 'Add one'}</button>
        {formOpen && (
          <form onSubmit={add} noValidate>
            <div className="form-grid">
              <label className="form-field">Invoice number<input value={reference} onChange={(e) => setReference(e.target.value)} /></label>
              <label className="form-field">Description<input value={description} onChange={(e) => setDescription(e.target.value)} /></label>
              <label className="form-field">Still to collect<input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
              <label className="form-field">
                Project (optional)
                <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                  <option value="">No project</option>
                  {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            </div>
            <div className="edit-actions"><button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Add open invoice</button></div>
            {error && <p className="error-message">{error}</p>}
          </form>
        )}
        {openItems.length === 0 ? <EmptyState message="No open invoices carried in." /> : (
          <table className="data-table">
            <thead><tr><th>Invoice</th><th>Client / project</th><th className="num">Was open</th><th className="num">Collected</th><th className="num">Still to collect</th><th></th></tr></thead>
            <tbody>
              {openItems.map((item) => (
                <tr key={item.id} className={item.cancelled ? 'row-cancelled' : undefined}>
                  <td data-label="Invoice">{item.external_ref}<div className="stat-note">{item.description}</div></td>
                  <td data-label="Client / project">{[item.client_name, item.project_name].filter(Boolean).join(' · ') || '—'}</td>
                  <td data-label="Was open" className="num">{money(item.amount_open)}</td>
                  <td data-label="Collected" className="num">{money(item.collected)}</td>
                  <td data-label="Still to collect" className="num"><strong>{money(item.to_collect)}</strong></td>
                  <td data-label="Actions">{item.cancelled ? <span className="status-badge status-rejected">Cancelled</span> : <button type="button" className="btn-sm btn-ghost-danger" onClick={() => setCancelling(item)}>Cancel</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {cancelling && (
        <CancelWithReasonDialog
          title={`Cancel ${cancelling.external_ref}`}
          message="It will no longer count as money to collect. What was already collected on it stays in the books."
          onConfirm={cancel}
          onClose={() => setCancelling(null)}
        />
      )}
    </>
  )
}

export default ToCollectTab
