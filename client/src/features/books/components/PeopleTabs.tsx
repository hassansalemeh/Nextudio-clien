import { useState } from 'react'
import EmptyState from '../../../shared/components/EmptyState'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { CloseIcon } from '../../../shared/components/icons'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { apiPost } from '../../../shared/api/client'
import { booksGet, booksPost, booksPut, query } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import { sortAndSearch, SORTS, yearStart } from '../listTools'
import type { SortKey } from '../listTools'
import type { BooksData, EmployeeRow, SupplierRow } from '../types'
import DocumentView, { PdfButton } from './DocumentView'

// What Books keeps about a supplier beside the shared record: chart code (supplier class), email, and whether
// they are a monthly service provider (paid every month, but not a salary)
function SupplierDialog({ supplier, data, onSaved, onClose }: { supplier: SupplierRow; data: BooksData; onSaved: () => void; onClose: () => void }) {
  const toast = useToast()
  const [code, setCode] = useState(supplier.code ?? '')
  const [email, setEmail] = useState(supplier.email ?? '')
  const [monthly, setMonthly] = useState(supplier.is_monthly_provider)
  const [amount, setAmount] = useState(supplier.monthly_amount ? String(Number(supplier.monthly_amount)) : '')
  const [categoryId, setCategoryId] = useState(supplier.category_id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const categories = data.categories.filter((c) => c.direction === 'out' && !c.to_project_account && (c.is_active || c.id === supplier.category_id))

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    if (monthly && !categoryId) return setError('Choose the category this provider is paid under.')
    setBusy(true)
    try {
      await booksPut(`/suppliers/${supplier.id}/details`, { code: code || null, email: email || null, is_monthly_provider: monthly, monthly_amount: monthly && amount ? Number(amount) : null, category_id: monthly ? categoryId : null }, 'Could not save the supplier.')
      toast.success('Supplier saved.')
      onSaved()
    } catch (err) {
      setError(getErrorMessage(err, 'Could not save the supplier.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="supplier-details-title">
        <div className="modal-header">
          <h2 id="supplier-details-title">{supplier.name}</h2>
          <button type="button" className="doc-icon" aria-label="Close" disabled={busy} onClick={onClose}><CloseIcon /></button>
        </div>
        <form onSubmit={submit} noValidate>
          <div className="form-grid">
            <label className="form-field">Code (supplier class in the chart, optional)<input value={code} maxLength={40} onChange={(e) => setCode(e.target.value)} /></label>
            <label className="form-field">Email (optional)<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          </div>
          <label className="payment-apply"><input type="checkbox" checked={monthly} onChange={(e) => setMonthly(e.target.checked)} /><span>Monthly service provider (paid every month, kept out of salaries)</span></label>
          {monthly && (
            <div className="form-grid">
              <label className="form-field">Monthly amount<input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
              <label className="form-field">
                Paid under
                <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">Select a category</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
            </div>
          )}
          {error && <p className="error-message">{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy}>{busy && <Spinner />} Save</button>
          </div>
        </form>
      </div>
    </div>
  )
}

// Suppliers (the same suppliers Site Accounts uses) with their code, what Books has paid each of them, a
// statement per supplier, and the monthly service providers
export function SuppliersTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const confirm = useConfirm()
  const today = localDateString()
  const [from, setFrom] = useState(yearStart(today))
  const [to, setTo] = useState(today)
  const [projectId, setProjectId] = useState('')
  const [sort, setSort] = useState<SortKey>('name')
  const [search, setSearch] = useState('')
  const list = useLoadData(() => booksGet<{ suppliers: SupplierRow[]; total_paid: string }>(`/suppliers${query({ from, to, project_id: projectId })}`), [from, to, projectId], 'Could not load the suppliers.')
  const [name, setName] = useState('')
  const [trade, setTrade] = useState('')
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [email, setEmail] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<SupplierRow | null>(null)
  const [statement, setStatement] = useState<SupplierRow | null>(null)
  const [payFrom, setPayFrom] = useState('')
  const [paying, setPaying] = useState('')
  const places = data.accounts.filter((a) => a.kind === 'money' && a.is_active)
  const month = today.slice(0, 7)

  async function add(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    if (!name.trim()) return setError('Enter the supplier name.')
    setSaving(true)
    try {
      const created = await booksPost<{ id: string }>('/suppliers', { name, trade: trade || null, phone: phone || null }, 'Could not add the supplier.')
      if (code.trim() || email.trim()) await booksPut(`/suppliers/${created.id}/details`, { code: code || null, email: email || null }, 'The supplier was added, but its code and email could not be saved.')
      toast.success('Supplier added.')
      setName('')
      setTrade('')
      setPhone('')
      setCode('')
      setEmail('')
      await list.reload()
    } catch (err) {
      setError(getErrorMessage(err, 'Could not add the supplier.'))
      await list.reload()
    } finally {
      setSaving(false)
    }
  }

  async function payProvider(supplier: SupplierRow, again = false) {
    if (!payFrom) return toast.error('Choose the account the providers are paid from.')
    setPaying(supplier.id)
    try {
      // a 409 here is a question ("already paid this month, pay again?"), not a failure
      const response = await apiPost('/api/books/pay-provider', { supplier_id: supplier.id, month, entry_date: today, money_account_id: payFrom, confirm_again: again })
      const body = await response.json().catch(() => null)
      if (response.status === 409 && !again) {
        setPaying('')
        if (await confirm({ title: 'Pay again?', message: `${body?.error ?? 'Already paid this month'}. Record another payment for the same month?`, confirmLabel: 'Pay again' })) await payProvider(supplier, true)
        return
      }
      if (!response.ok) throw new Error(body?.error || 'Could not record the payment.')
      toast.success(`${supplier.name} paid for ${month}.`)
      await Promise.all([list.reload(), data.reload()])
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not record the payment.'))
    } finally {
      setPaying('')
    }
  }

  const all = list.data?.suppliers ?? []
  const providers = all.filter((s) => s.is_monthly_provider && s.is_active)
  // with a project chosen, only the suppliers paid for it
  const rows = sortAndSearch(projectId ? all.filter((s) => s.payments > 0) : all, (s) => ({ name: s.name, code: s.code, amount: Number(s.paid) }), sort, search)

  return (
    <>
      <div className="card entry-panel">
        <h2>Add a supplier</h2>
        <form onSubmit={add} noValidate>
          <div className="form-grid">
            <label className="form-field">Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label className="form-field">What for (optional)<input value={trade} onChange={(e) => setTrade(e.target.value)} /></label>
            <label className="form-field">Phone (optional)<input value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
            <label className="form-field">Code (optional)<input value={code} maxLength={40} onChange={(e) => setCode(e.target.value)} /></label>
            <label className="form-field">Email (optional)<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          </div>
          <div className="edit-actions"><button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Add supplier</button></div>
          {error && <p className="error-message">{error}</p>}
        </form>
      </div>

      {providers.length > 0 && (
        <div className="card">
          <h2>Monthly service providers</h2>
          <div className={styles.toolbar}>
            <label>
              Paid from
              <select value={payFrom} onChange={(e) => setPayFrom(e.target.value)}>
                <option value="">Select an account</option>
                {places.map((a) => <option key={a.id} value={a.id}>{a.name} ({money(a.balance)})</option>)}
              </select>
            </label>
          </div>
          <table className="data-table">
            <thead><tr><th>Provider</th><th className="num">Monthly amount</th><th>{month}</th><th></th></tr></thead>
            <tbody>
              {providers.map((s) => (
                <tr key={s.id}>
                  <td data-label="Provider">{s.name}{s.trade && <div className="stat-note">{s.trade}</div>}</td>
                  <td data-label="Monthly amount" className="num">{s.monthly_amount ? money(s.monthly_amount) : '—'}</td>
                  <td data-label="This month">{s.provider_paid_this_month ? <span className="status-badge status-paid">Paid</span> : 'Not paid yet'}</td>
                  <td data-label="Actions"><button type="button" className="btn-sm btn-ghost" disabled={paying === s.id} onClick={() => payProvider(s)}>{paying === s.id && <Spinner />} Pay this month</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="stat-note">Recurring providers, not employees: what they are paid goes under their own category, never under salaries.</p>
        </div>
      )}

      <div className="card">
        <h2>Suppliers</h2>
        <div className={styles.toolbar}>
          <label>Paid from<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>to<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label>
            Project
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All projects</option>
              {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>Search<input value={search} placeholder="Name or code" onChange={(e) => setSearch(e.target.value)} /></label>
          <label>Sort by<select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>{SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></label>
          {list.data && <strong>Total paid: {money(list.data.total_paid)}</strong>}
        </div>
        {list.loading && !list.data ? <PageLoader label="Loading suppliers..." /> : rows.length === 0 ? <EmptyState message={all.length === 0 ? 'No suppliers yet.' : 'No supplier matches.'} /> : (
          <table className="data-table">
            <thead><tr><th>Code</th><th>Supplier</th><th>What for</th><th className="num">Payments</th><th>Last paid</th><th className="num">Total paid</th><th></th></tr></thead>
            <tbody>
              {rows.map((supplier) => (
                <tr key={supplier.id} className={supplier.is_active ? undefined : 'row-cancelled'}>
                  <td data-label="Code">{supplier.code ?? '—'}</td>
                  <td data-label="Supplier">{supplier.name}<div className="stat-note">{[supplier.phone, supplier.email, supplier.is_monthly_provider && 'Monthly provider'].filter(Boolean).join(' · ')}</div></td>
                  <td data-label="What for">{supplier.trade ?? '—'}</td>
                  <td data-label="Payments" className="num">{supplier.payments}</td>
                  <td data-label="Last paid">{supplier.last_paid ?? '—'}</td>
                  <td data-label="Total paid" className="num">{money(supplier.paid)}</td>
                  <td data-label="Actions">
                    <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(supplier)}>Statement</button>
                    <button type="button" className="btn-sm btn-ghost" onClick={() => setEditing(supplier)}>Edit</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {statement && (
        <div className="card">
          <h2>Statement: {statement.name}</h2>
          <div className={styles.toolbar}>
            <PdfButton name="supplier-statement" params={{ supplier_id: statement.id, from, to }} />
            <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(null)}>Close</button>
          </div>
          <DocumentView name="supplier-statement" params={{ supplier_id: statement.id, from, to }} />
        </div>
      )}
      {editing && <SupplierDialog supplier={editing} data={data} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload() }} />}
    </>
  )
}

// Employees with their monthly salary, what was paid, and a one-click "Pay salary"
export function EmployeesTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const confirm = useConfirm()
  const [month, setMonth] = useState(localDateString().slice(0, 7))
  const [accountId, setAccountId] = useState('')
  const [paying, setPaying] = useState('')
  const list = useLoadData(() => booksGet<{ employees: EmployeeRow[] }>(`/employees?month=${month}`), [month], 'Could not load the employees.')
  const places = data.accounts.filter((a) => a.kind === 'money' && a.is_active)

  async function pay(employee: EmployeeRow, again = false) {
    if (!accountId) return toast.error('Choose the account the salaries are paid from.')
    setPaying(employee.id)
    try {
      // goes through fetch directly: a 409 here is a question ("already paid, pay again?"), not a failure
      const response = await apiPost('/api/books/pay-salary', { employee_id: employee.id, month, entry_date: localDateString(), money_account_id: accountId, confirm_again: again })
      const body = await response.json().catch(() => null)
      if (response.status === 409 && !again) {
        setPaying('')
        if (await confirm({ title: 'Pay again?', message: `${body?.error ?? 'This salary is already paid'}. Record another payment for the same month?`, confirmLabel: 'Pay again' })) await pay(employee, true)
        return
      }
      if (!response.ok) throw new Error(body?.error || 'Could not pay the salary.')
      toast.success(`Salary of ${employee.full_name} for ${month} recorded.`)
      await Promise.all([list.reload(), data.reload()])
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not pay the salary.'))
    } finally {
      setPaying('')
    }
  }

  const [sort, setSort] = useState<SortKey>('name')
  const [search, setSearch] = useState('')
  const [statement, setStatement] = useState<EmployeeRow | null>(null)
  const shown = (list.data?.employees ?? []).filter((employee) => employee.is_active || Number(employee.paid_in_year) > 0)
  // employees have no chart code: sorting by code falls back to the name
  const active = sortAndSearch(shown, (e) => ({ name: e.full_name, code: null, amount: Number(e.paid_in_year) }), sort, search)
  const year = { from: month.slice(0, 4) + '-01-01', to: month.slice(0, 4) + '-12-31' }

  return (
    <>
    <div className="card">
      <h2>Employees</h2>
      <div className={styles.toolbar}>
        <label>Salary month<input type="month" value={month} max={localDateString().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
        <label>
          Paid from
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Select an account</option>
            {places.map((a) => <option key={a.id} value={a.id}>{a.name} ({money(a.balance)})</option>)}
          </select>
        </label>
        <label>Search<input value={search} placeholder="Name" onChange={(e) => setSearch(e.target.value)} /></label>
        <label>Sort by<select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>{SORTS.filter((s) => s.key !== 'code').map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></label>
      </div>
      <p className="empty-state">"Pay salary" records today's payment of the monthly salary, for the month chosen above. For another amount or date, use Money out and choose the employee.</p>
      {list.loading && !list.data ? <PageLoader label="Loading employees..." /> : active.length === 0 ? <EmptyState message="No employees yet. Add them on the Employees page." /> : (
        <table className="data-table">
          <thead><tr><th>Employee</th><th className="num">Monthly salary</th><th className="num">Paid in {month}</th><th className="num">Paid this year</th><th>Last paid</th><th></th></tr></thead>
          <tbody>
            {active.map((employee) => (
              <tr key={employee.id} className={employee.is_active ? undefined : 'row-cancelled'}>
                <td data-label="Employee">{employee.full_name}<div className="stat-note">{employee.position}</div></td>
                <td data-label="Monthly salary" className="num">{money(employee.monthly_salary)}</td>
                <td data-label="Paid in the month" className="num">{money(employee.paid_in_month)}</td>
                <td data-label="Paid this year" className="num">{money(employee.paid_in_year)}</td>
                <td data-label="Last paid">{employee.last_paid ?? '—'}</td>
                <td data-label="Actions">
                  {employee.salary_paid_for_month && <span className="status-badge status-paid">Paid</span>}
                  {employee.is_active && Number(employee.monthly_salary) > 0 && (
                    <button type="button" className="btn-sm btn-ghost" disabled={paying === employee.id} onClick={() => pay(employee)}>{paying === employee.id && <Spinner />} Pay salary</button>
                  )}
                  <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(employee)}>Statement</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
    {statement && (
      <div className="card">
        <h2>Statement: {statement.full_name}</h2>
        <div className={styles.toolbar}>
          <PdfButton name="employee-statement" params={{ employee_id: statement.id, ...year }} />
          <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(null)}>Close</button>
        </div>
        <DocumentView name="employee-statement" params={{ employee_id: statement.id, ...year }} />
      </div>
    )}
    </>
  )
}
