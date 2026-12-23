import { useState } from 'react'
import EmptyState from '../../../shared/components/EmptyState'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksGet, booksPut } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import { sortAndSearch, SORTS } from '../listTools'
import type { SortKey } from '../listTools'
import type { CustomerRow } from '../types'

// Customers: the app's clients, each with its code in the chart of accounts, what was invoiced, paid and is still
// to pay. A customer who is also a supplier has a card on each list; the two are never merged.
function CustomersTab() {
  const toast = useToast()
  const list = useLoadData(() => booksGet<CustomerRow[]>('/customers'), [], 'Could not load the customers.')
  const [sort, setSort] = useState<SortKey>('code')
  const [search, setSearch] = useState('')
  const [onlyOpen, setOnlyOpen] = useState(false)
  const [editing, setEditing] = useState<CustomerRow | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)

  const rows = sortAndSearch((list.data ?? []).filter((row) => !onlyOpen || Number(row.to_pay) > 0), (row) => ({ name: `${row.name} ${row.projects}`, code: row.code, amount: Number(row.invoiced) }), sort, search)
  const total = (read: (row: CustomerRow) => string) => rows.reduce((sum, row) => sum + Math.round(Number(read(row)) * 100), 0) / 100

  async function save() {
    if (!editing) return
    setBusy(true)
    try {
      await booksPut(`/customers/${editing.id}/details`, { code: code.trim() || null }, 'Could not save the customer.')
      toast.success('Customer code saved.')
      setEditing(null)
      await list.reload()
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not save the customer.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <h2>Customers</h2>
      <div className={styles.toolbar}>
        <label>Search<input value={search} placeholder="Name, code or project" onChange={(e) => setSearch(e.target.value)} /></label>
        <label>Sort by<select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>{SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></label>
        <label><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Only with something still to pay</label>
      </div>
      <p className="empty-state">Customers are the clients of the app; add or change one on the Clients page. Here each one has its code. A customer who is also a supplier keeps a separate card on the Suppliers tab.</p>
      {list.loading && !list.data ? <PageLoader label="Loading customers..." /> : list.error && !list.data ? <p className="error-message">{list.error}</p> : rows.length === 0 ? <EmptyState message="No customers to show." /> : (
        <table className="data-table">
          <thead><tr><th>Code</th><th>Customer</th><th>Projects</th><th className="num">Invoiced</th><th className="num">Paid</th><th className="num">Still to pay</th><th></th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td data-label="Code">
                  {editing?.id === row.id ? <input value={code} maxLength={40} aria-label="Code" onChange={(e) => setCode(e.target.value)} /> : row.code ?? '—'}
                </td>
                <td data-label="Customer">
                  {row.name}
                  {(row.contact_name || row.email || row.phone) && <div className="stat-note">{[row.contact_name, row.email, row.phone].filter(Boolean).join(' · ')}</div>}
                  {row.also_supplier_id && <div className="stat-note">Also a supplier (separate card)</div>}
                </td>
                <td data-label="Projects">{row.projects || '—'}</td>
                <td data-label="Invoiced" className="num">{money(row.invoiced)}</td>
                <td data-label="Paid" className="num">{money(row.paid)}</td>
                <td data-label="Still to pay" className="num">{money(row.to_pay)}</td>
                <td data-label="Actions">
                  {editing?.id === row.id ? (
                    <>
                      <button type="button" className="btn-sm btn-primary" disabled={busy} onClick={save}>{busy && <Spinner />} Save</button>
                      <button type="button" className="btn-sm btn-ghost" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
                    </>
                  ) : (
                    <button type="button" className="btn-sm btn-ghost" onClick={() => { setEditing(row); setCode(row.code ?? '') }}>Code</button>
                  )}
                </td>
              </tr>
            ))}
            <tr className={styles.totalRow}><td></td><td><strong>Total ({rows.length})</strong></td><td></td><td className="num"><strong>{money(String(total((row) => row.invoiced)))}</strong></td><td className="num"><strong>{money(String(total((row) => row.paid)))}</strong></td><td className="num"><strong>{money(String(total((row) => row.to_pay)))}</strong></td><td></td></tr>
          </tbody>
        </table>
      )}
    </div>
  )
}

export default CustomersTab
