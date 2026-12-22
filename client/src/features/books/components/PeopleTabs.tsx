import { useState } from 'react'
import EmptyState from '../../../shared/components/EmptyState'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { apiPost } from '../../../shared/api/client'
import { booksGet, booksPost, query } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import type { BooksData, EmployeeRow, SupplierRow } from '../types'

// Suppliers (the same suppliers Site Accounts uses) with what Books has paid each of them
export function SuppliersTab() {
  const toast = useToast()
  const [from, setFrom] = useState(`${localDateString().slice(0, 4)}-01-01`)
  const [to, setTo] = useState(localDateString())
  const list = useLoadData(() => booksGet<{ suppliers: SupplierRow[]; total_paid: string }>(`/suppliers${query({ from, to })}`), [from, to], 'Could not load the suppliers.')
  const [name, setName] = useState('')
  const [trade, setTrade] = useState('')
  const [phone, setPhone] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function add(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    if (!name.trim()) return setError('Enter the supplier name.')
    setSaving(true)
    try {
      await booksPost('/suppliers', { name, trade: trade || null, phone: phone || null }, 'Could not add the supplier.')
      toast.success('Supplier added.')
      setName('')
      setTrade('')
      setPhone('')
      await list.reload()
    } catch (err) {
      setError(getErrorMessage(err, 'Could not add the supplier.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="card entry-panel">
        <h2>Add a supplier</h2>
        <form onSubmit={add} noValidate>
          <div className="form-grid">
            <label className="form-field">Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label className="form-field">What for (optional)<input value={trade} onChange={(e) => setTrade(e.target.value)} /></label>
            <label className="form-field">Phone (optional)<input value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
          </div>
          <div className="edit-actions"><button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Add supplier</button></div>
          {error && <p className="error-message">{error}</p>}
        </form>
      </div>
      <div className="card">
        <h2>Suppliers</h2>
        <div className={styles.toolbar}>
          <label>Paid from<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>to<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          {list.data && <strong>Total paid: {money(list.data.total_paid)}</strong>}
        </div>
        {list.loading && !list.data ? <PageLoader label="Loading suppliers..." /> : (list.data?.suppliers ?? []).length === 0 ? <EmptyState message="No suppliers yet." /> : (
          <table className="data-table">
            <thead><tr><th>Supplier</th><th>What for</th><th className="num">Payments</th><th>Last paid</th><th className="num">Total paid</th></tr></thead>
            <tbody>
              {(list.data?.suppliers ?? []).map((supplier) => (
                <tr key={supplier.id} className={supplier.is_active ? undefined : 'row-cancelled'}>
                  <td data-label="Supplier">{supplier.name}{supplier.phone && <div className="stat-note">{supplier.phone}</div>}</td>
                  <td data-label="What for">{supplier.trade ?? '—'}</td>
                  <td data-label="Payments" className="num">{supplier.payments}</td>
                  <td data-label="Last paid">{supplier.last_paid ?? '—'}</td>
                  <td data-label="Total paid" className="num">{money(supplier.paid)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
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

  const active = (list.data?.employees ?? []).filter((employee) => employee.is_active || Number(employee.paid_in_year) > 0)

  return (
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
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
