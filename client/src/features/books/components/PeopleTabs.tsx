import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { apiPost } from '../../../shared/api/client'
import { createEmployee, fetchEmployees, updateEmployee } from '../../employees/api'
import { booksGet, booksPost, booksPut, query } from '../api'
import styles from '../Books.module.css'
import { money, monthName } from '../format'
import { nextCode, sortAndSearch, yearEnd, yearStart } from '../listTools'
import type { SortKey } from '../listTools'
import type { BooksData, EmployeeRow, SupplierRow } from '../types'
import DocumentView, { PdfButton } from './DocumentView'

type Suppliers = { suppliers: SupplierRow[]; total_paid: string }
type Message = { text: string; error: boolean }

// The kinds of service a supplier is listed under
const SERVICES = ['Office rent', 'Utilities and subscriptions', 'Software subscriptions', 'Marketing, software and website', 'IT and equipment', 'Printing and office supplies', 'Cleaning, labour and maintenance', 'Legal, permits and admin', 'Accounting and audit', 'Commissions', 'Design sub-consultant', 'Contractor / site works', 'Permits and municipality', 'Engineering consultant', 'Other']
const SORT_LABELS: Record<SortKey, string> = { name: 'Name (A to Z)', code: 'Code (account number)', amount: 'Amount paid (highest first)' }

const amount = (value: string | number | null) => (value !== null && Number(value) !== 0 ? money(value) : '')
const addUp = (values: (string | number | null)[]) => values.reduce<number>((sum, value) => sum + Math.round(Number(value ?? 0) * 100), 0) / 100
const note = (message: Message) => <p className={styles.msg + (message.error ? ' ' + styles.msgError : '')} role="status">{message.text}</p>

// The sort order of a list of people, and (for suppliers) the project they were paid for
function SortBar({ sort, sorts, onSort, projects }: { sort: SortKey; sorts: SortKey[]; onSort: (sort: SortKey) => void; projects?: { list: BooksData['projects']; value: string; onChange: (id: string) => void } }) {
  return (
    <div className={styles.form + ' ' + styles.sortBar}>
      <label>Sort by<select value={sort} onChange={(e) => onSort(e.target.value as SortKey)}>{sorts.map((key) => <option key={key} value={key}>{SORT_LABELS[key]}</option>)}</select></label>
      {projects && (
        <label>
          Project
          <select value={projects.value} onChange={(e) => projects.onChange(e.target.value)}>
            <option value="">All projects</option>
            {projects.list.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </label>
      )}
    </div>
  )
}

// A statement inside the list, under the row it belongs to
function StatementRow({ span, name, params, onHide }: { span: number; name: string; params: Record<string, string>; onHide: () => void }) {
  return (
    <tr>
      <td colSpan={span} className={styles.wrap}>
        <div className={styles.actions}>
          <PdfButton name={name} params={params} label="Save statement as PDF" primary />
          <button type="button" className="btn-sm btn-ghost" onClick={onHide}>Hide</button>
        </div>
        <DocumentView name={name} params={params} showTitle />
      </td>
    </tr>
  )
}

// The account a salary or a monthly provider is paid from, asked for when "Pay" is pressed
function PayRow({ span, data, accountId, onAccount, label, busy, onPay, onCancel }: { span: number; data: BooksData; accountId: string; onAccount: (id: string) => void; label: string; busy: boolean; onPay: () => void; onCancel: () => void }) {
  const places = data.accounts.filter((account) => account.kind === 'money' && account.is_active)
  return (
    <tr>
      <td colSpan={span}>
        <div className={styles.form}>
          <label>
            Paid from
            <select value={accountId} onChange={(e) => onAccount(e.target.value)}>
              <option value="">Choose an account</option>
              {places.map((account) => <option key={account.id} value={account.id}>{account.name} ({money(account.balance)})</option>)}
            </select>
          </label>
          <span className={styles.inlineActions}>
            <button type="button" className="btn-primary" disabled={busy || !accountId} onClick={onPay}>{busy && <Spinner />} {label}</button>
            <button type="button" className="btn-primary btn-ghost" disabled={busy} onClick={onCancel}>Cancel</button>
          </span>
        </div>
      </td>
    </tr>
  )
}

// What can be changed about a supplier, inside the list: the service, the phone, the email and the notes, and
// whether they are a monthly service provider (paid every month, but not a salary)
function SupplierEditRow({ supplier, data, freeCode, onSaved, onCancel }: { supplier: SupplierRow; data: BooksData; freeCode: string; onSaved: () => void; onCancel: () => void }) {
  const [service, setService] = useState(supplier.trade ?? '')
  const [phone, setPhone] = useState(supplier.phone ?? '')
  const [email, setEmail] = useState(supplier.email ?? '')
  const [notes, setNotes] = useState(supplier.notes ?? '')
  const [monthly, setMonthly] = useState(supplier.is_monthly_provider)
  const [monthlyAmount, setMonthlyAmount] = useState(supplier.monthly_amount ? String(Number(supplier.monthly_amount)) : '')
  const [categoryId, setCategoryId] = useState(supplier.category_id ?? '')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message>({ text: `The name stays as it is because payments in the books are linked to it.${supplier.code ? ` Code ${supplier.code} doesn't change.` : ''}`, error: false })
  const services = !supplier.trade || SERVICES.includes(supplier.trade) ? SERVICES : [supplier.trade, ...SERVICES]
  const categories = data.categories.filter((c) => c.direction === 'out' && !c.to_project_account && (c.is_active || c.id === supplier.category_id))

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (monthly && !categoryId) return setMessage({ text: 'Choose the category this provider is paid under.', error: true })
    setBusy(true)
    try {
      await booksPut(
        `/suppliers/${supplier.id}/details`,
        { code: supplier.code ?? (freeCode || null), email: email.trim() || null, is_monthly_provider: monthly, monthly_amount: monthly && monthlyAmount ? Number(monthlyAmount) : null, category_id: monthly ? categoryId : null, trade: service || null, phone: phone.trim() || null, notes: notes.trim() || null },
        'Could not save the supplier.'
      )
      onSaved()
    } catch (err) {
      setMessage({ text: getErrorMessage(err, 'Could not save the supplier.'), error: true })
      setBusy(false)
    }
  }

  return (
    <tr>
      <td colSpan={6}>
        <form className={styles.form} onSubmit={submit} noValidate>
          <label>Name<input value={supplier.name} readOnly /></label>
          <label>
            Type of service
            <select value={service} onChange={(e) => setService(e.target.value)}>
              {!supplier.trade && <option value=""></option>}
              {services.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label>WhatsApp / phone<input type="tel" maxLength={50} value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
          <label>Email<input type="email" maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label>Notes<input maxLength={500} placeholder="Bank details, MoF number…" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          <label className={styles.tick}><input type="checkbox" checked={monthly} onChange={(e) => setMonthly(e.target.checked)} />Monthly service provider (paid every month, kept out of salaries)</label>
          {monthly && (
            <>
              <label>Monthly amount (USD)<input type="number" min="0" step="0.01" value={monthlyAmount} onChange={(e) => setMonthlyAmount(e.target.value)} /></label>
              <label>
                Paid under
                <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">Choose a category</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
            </>
          )}
          <span className={styles.inlineActions}>
            <button type="submit" className="btn-primary" disabled={busy}>{busy && <Spinner />} Save changes</button>
            <button type="button" className="btn-primary btn-ghost" disabled={busy} onClick={onCancel}>Cancel</button>
          </span>
          {note(message)}
        </form>
      </td>
    </tr>
  )
}

const noSupplier = () => ({ name: '', service: SERVICES[0], phone: '', email: '', notes: '' })

// Suppliers: everyone Nextudio pays, with their code, their service, what they were paid this year and a
// statement of each
export function SuppliersTab({ data }: { data: BooksData }) {
  const today = localDateString()
  const year = today.slice(0, 4)
  const range = { from: yearStart(today), to: yearEnd(today) }
  const [projectId, setProjectId] = useState('')
  const [sort, setSort] = useState<SortKey>('amount')
  const [search, setSearch] = useState('')
  const list = useLoadData(() => booksGet<Suppliers>(`/suppliers${query({ ...range, project_id: projectId })}`, 'Could not load the suppliers.'), [projectId], 'Could not load the suppliers.')
  const [form, setForm] = useState(noSupplier())
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<Message>({ text: '', error: false })
  const [editing, setEditing] = useState('')
  const [statement, setStatement] = useState('')

  const all = list.data?.suppliers ?? []
  const freeCode = nextCode(all.map((supplier) => supplier.code))
  const set = (name: 'name' | 'phone' | 'email' | 'notes') => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [name]: e.target.value })

  async function add(event: React.FormEvent) {
    event.preventDefault()
    setMessage({ text: '', error: false })
    const name = form.name.trim()
    if (!name) return setMessage({ text: 'Type the name of the supplier.', error: true })
    setSaving(true)
    try {
      const created = await booksPost<{ id: string }>('/suppliers', { name, trade: form.service || null, phone: form.phone.trim() || null, notes: form.notes.trim() || null }, 'Could not add the supplier.')
      // a new supplier takes the next free supplier account number
      await booksPut(`/suppliers/${created.id}/details`, { code: freeCode || null, email: form.email.trim() || null }, 'The supplier was added, but its code and email could not be saved.')
      setForm(noSupplier())
      setMessage({ text: `Supplier saved: ${name}${freeCode ? ` (${freeCode})` : ''}.`, error: false })
    } catch (err) {
      setMessage({ text: getErrorMessage(err, 'Could not add the supplier.'), error: true })
    } finally {
      setSaving(false)
      await list.reload()
    }
  }

  // with a project chosen, only the suppliers paid for it; the search reads the name and the service
  const wanted = search.trim().toLowerCase()
  const kept = (projectId ? all.filter((supplier) => supplier.payments > 0) : all).filter((supplier) => !wanted || supplier.name.toLowerCase().includes(wanted) || (supplier.trade ?? '').toLowerCase().includes(wanted))
  const rows = sortAndSearch(kept, (supplier) => ({ name: supplier.name, code: supplier.code, amount: Number(supplier.paid) }), sort, '')
  const totalPaid = list.data && !wanted ? list.data.total_paid : addUp(rows.map((supplier) => supplier.paid))

  return (
    <>
      <h1>Suppliers</h1>
      <p className={styles.sub}>Everyone Nextudio pays. The {year} totals are locked; new payments are added from Money out and Receipts.</p>

      <div className="card">
        <h2>Add a supplier</h2>
        <form className={styles.form} onSubmit={add} noValidate>
          <label>Name<input maxLength={150} placeholder="Company or person" value={form.name} onChange={set('name')} /></label>
          <label>Type of service<select value={form.service} onChange={(e) => setForm({ ...form, service: e.target.value })}>{SERVICES.map((name) => <option key={name} value={name}>{name}</option>)}</select></label>
          <label>WhatsApp / phone<input type="tel" maxLength={50} placeholder="e.g. 03 123 456" value={form.phone} onChange={set('phone')} /></label>
          <label>Email (optional)<input type="email" maxLength={200} placeholder="name@company.com" value={form.email} onChange={set('email')} /></label>
          <label>Notes<input maxLength={500} placeholder="Bank details, MoF number…" value={form.notes} onChange={set('notes')} /></label>
          <button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Save supplier</button>
          {note(message)}
        </form>
      </div>

      <div className="card">
        <SortBar sort={sort} sorts={['name', 'code', 'amount']} onSort={setSort} projects={{ list: data.projects, value: projectId, onChange: setProjectId }} />
        <div className={styles.form + ' ' + styles.sortBar}><label>Search<input value={search} placeholder="Name or service" onChange={(e) => setSearch(e.target.value)} /></label></div>
        {list.loading && !list.data ? <PageLoader label="Loading suppliers..." /> : !list.data ? <p className="error-message">{list.error}</p> : (
          <div className={styles.scroll}>
            <table className={'data-table ' + styles.lines}>
              <thead><tr><th>Code</th><th>Supplier</th><th>Service</th><th>Phone / email</th><th className="num">Paid in {year}</th><th></th></tr></thead>
              <tbody>
                {rows.flatMap((supplier) => [
                  <tr key={supplier.id}>
                    <td>{supplier.code ?? ''}</td>
                    <td>{supplier.name}{supplier.projects && <div className="stat-note">{supplier.projects}</div>}</td>
                    <td>{supplier.trade ?? ''}</td>
                    <td>{supplier.phone ?? ''}{supplier.email && <div className="stat-note">{supplier.email}</div>}</td>
                    <td className="num">{amount(supplier.paid)}</td>
                    <td>
                      <span className={styles.inlineActions}>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => setEditing(editing === supplier.id ? '' : supplier.id)}>Edit</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(statement === supplier.id ? '' : supplier.id)}>Statement</button>
                      </span>
                    </td>
                  </tr>,
                  editing === supplier.id && <SupplierEditRow key={supplier.id + '-edit'} supplier={supplier} data={data} freeCode={freeCode} onCancel={() => setEditing('')} onSaved={() => { setEditing(''); list.reload() }} />,
                  statement === supplier.id && <StatementRow key={supplier.id + '-statement'} span={6} name="supplier-statement" params={{ supplier_id: supplier.id, ...range }} onHide={() => setStatement('')} />,
                ])}
                <tr className={styles.totalRow}><td></td><td>Total ({rows.length} {rows.length === 1 ? 'supplier' : 'suppliers'})</td><td></td><td></td><td className="num">{money(totalPaid)}</td><td></td></tr>
              </tbody>
            </table>
          </div>
        )}
        <p className="stat-note">{year} totals are what was paid to each named supplier from the safe, Whish, the bank and the card. Staff and partners are not suppliers, so they&rsquo;re not listed here. Supplier codes follow the Lebanese chart of accounts (401 Suppliers): site suppliers keep the numbers from your accounting backup, new suppliers get the next free number.</p>
      </div>
    </>
  )
}

const noEmployee = () => ({ name: '', role: '', salary: '', status: 'Active' })

// Employees on a fixed salary, with what they were paid this year, "Pay salary" and a statement of each; and the
// monthly service providers, paid every month but never as a salary
export function EmployeesTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const confirm = useConfirm()
  const navigate = useNavigate()
  const today = localDateString()
  const year = today.slice(0, 4)
  const month = today.slice(0, 7)
  const range = { from: yearStart(today), to: yearEnd(today) }
  const list = useLoadData(() => booksGet<{ employees: EmployeeRow[] }>(`/employees?month=${month}`, 'Could not load the employees.'), [month], 'Could not load the employees.')
  const suppliers = useLoadData(() => booksGet<Suppliers>(`/suppliers${query(range)}`, 'Could not load the service providers.'), [], 'Could not load the service providers.')
  const [form, setForm] = useState(noEmployee())
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<Message>({ text: '', error: false })
  const [sort, setSort] = useState<SortKey>('name')
  const [accountId, setAccountId] = useState('')
  // the row whose "Pay" was pressed, and the one being paid
  const [asking, setAsking] = useState('')
  const [paying, setPaying] = useState('')
  const [statement, setStatement] = useState('')

  const set = (name: 'name' | 'role' | 'salary') => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [name]: e.target.value })

  // Saving a name that is already listed updates that employee; a new name adds an employee
  async function save(event: React.FormEvent) {
    event.preventDefault()
    setMessage({ text: '', error: false })
    const name = form.name.trim()
    if (!name) return setMessage({ text: 'Type the name of the employee.', error: true })
    const salary = form.salary === '' ? null : Number(form.salary)
    if (salary !== null && (!Number.isFinite(salary) || salary < 0)) return setMessage({ text: 'The monthly salary cannot be negative.', error: true })
    setSaving(true)
    try {
      const known = (await fetchEmployees()).find((employee) => employee.full_name.trim().toLowerCase() === name.toLowerCase())
      const active = form.status === 'Active'
      if (known) {
        await updateEmployee(known.id, { full_name: known.full_name, position: form.role.trim() || known.position, kind: known.kind, monthly_salary: salary ?? Number(known.monthly_salary), hourly_rate: known.hourly_rate === null ? null : Number(known.hourly_rate), contact_email: known.contact_email, is_active: active })
        setMessage({ text: `Employee updated: ${known.full_name}.`, error: false })
      } else {
        if (!form.role.trim()) return setMessage({ text: 'Type the role of the new employee.', error: true })
        const created = await createEmployee({ full_name: name, position: form.role.trim(), kind: 'staff', monthly_salary: salary ?? 0, hourly_rate: null, contact_email: null })
        if (!active) await updateEmployee(created.id, { full_name: created.full_name, position: created.position, kind: created.kind, monthly_salary: Number(created.monthly_salary), hourly_rate: null, contact_email: null, is_active: false })
        setMessage({ text: `Employee saved: ${name}.`, error: false })
      }
      setForm(noEmployee())
      await list.reload()
    } catch (err) {
      setMessage({ text: getErrorMessage(err, 'Could not save the employee.'), error: true })
    } finally {
      setSaving(false)
    }
  }

  // Records today's payment for this month. A 409 is a question ("already paid, pay again?"), not a failure.
  async function pay(path: string, body: Record<string, string>, who: string, again = false) {
    if (!accountId) return toast.error('Choose the account it is paid from.')
    setPaying(asking)
    try {
      const response = await apiPost(`/api/books/${path}`, { ...body, month, entry_date: today, money_account_id: accountId, confirm_again: again })
      const answer = await response.json().catch(() => null)
      if (response.status === 409 && !again) {
        setPaying('')
        if (await confirm({ title: 'Pay again?', message: `${answer?.error ?? 'Already paid this month'}. Record another payment for the same month?`, confirmLabel: 'Pay again' })) await pay(path, body, who, true)
        return
      }
      if (!response.ok) throw new Error(answer?.error || 'Could not record the payment.')
      toast.success(`${who}: paid for ${monthName(month)}, recorded in Money out.`)
      setAsking('')
      await Promise.all([list.reload(), suppliers.reload(), data.reload()])
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not record the payment.'))
    } finally {
      setPaying('')
    }
  }

  // employees who left stay listed while they were paid this year
  const shown = (list.data?.employees ?? []).filter((employee) => employee.is_active || Number(employee.paid_in_year) > 0)
  const employees = sortAndSearch(shown, (employee) => ({ name: employee.full_name, code: null, amount: Number(employee.paid_in_year) }), sort, '')
  // the monthly service providers, the largest monthly amount first
  const providers = (suppliers.data?.suppliers ?? []).filter((supplier) => supplier.is_monthly_provider).sort((a, b) => Number(b.monthly_amount ?? 0) - Number(a.monthly_amount ?? 0) || a.name.localeCompare(b.name))
  const categoryName = (id: string | null) => data.categories.find((category) => category.id === id)?.name ?? ''

  return (
    <>
      <h1>Employees</h1>
      <p className={styles.sub}>Staff on a fixed salary. Partners are paid through the partners&rsquo; lines, not here. Press Pay salary to record this month&rsquo;s salary in Money out.</p>

      <div className="card">
        <h2>Add or update an employee</h2>
        <form className={styles.form} onSubmit={save} noValidate>
          <label>Name<input maxLength={200} placeholder="Full name" value={form.name} onChange={set('name')} /></label>
          <label>Role<input maxLength={200} placeholder="e.g. Architect" value={form.role} onChange={set('role')} /></label>
          <label>Monthly salary (USD)<input type="number" min="0" step="0.01" value={form.salary} onChange={set('salary')} /></label>
          <label>Status<select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}><option>Active</option><option>Left</option></select></label>
          <button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Save employee</button>
          {note(message)}
        </form>
        <p className="stat-note">Saving a name that is already listed updates that employee&rsquo;s details.</p>
      </div>

      <div className="card">
        <SortBar sort={sort} sorts={['name', 'amount']} onSort={setSort} />
        {list.loading && !list.data ? <PageLoader label="Loading employees..." /> : !list.data ? <p className="error-message">{list.error}</p> : (
          <div className={styles.scroll}>
            <table className={'data-table ' + styles.lines}>
              <thead><tr><th>Name</th><th>Role</th><th>Status</th><th className="num">Monthly salary</th><th className="num">Paid in {year}</th><th>Last paid</th><th></th></tr></thead>
              <tbody>
                {employees.flatMap((employee) => [
                  <tr key={employee.id}>
                    <td>{employee.full_name}</td>
                    <td>{employee.position}</td>
                    <td>{employee.is_active ? 'Active' : 'Left'}</td>
                    <td className="num">{amount(employee.monthly_salary)}</td>
                    <td className="num">{amount(employee.paid_in_year)}</td>
                    <td>{employee.last_paid ?? ''}</td>
                    <td>
                      <span className={styles.inlineActions}>
                        <button type="button" className="btn-sm btn-ghost" disabled={!employee.is_active} onClick={() => (Number(employee.monthly_salary) > 0 ? setAsking(asking === employee.id ? '' : employee.id) : navigate(`/books/money-out?employee=${employee.id}`))}>Pay salary</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(statement === employee.id ? '' : employee.id)}>Statement</button>
                      </span>
                    </td>
                  </tr>,
                  asking === employee.id && <PayRow key={employee.id + '-pay'} span={7} data={data} accountId={accountId} onAccount={setAccountId} label={`Record ${money(employee.monthly_salary)} for ${monthName(month)}`} busy={paying === employee.id} onPay={() => pay('pay-salary', { employee_id: employee.id }, employee.full_name)} onCancel={() => setAsking('')} />,
                  statement === employee.id && <StatementRow key={employee.id + '-statement'} span={7} name="employee-statement" params={{ employee_id: employee.id, ...range }} onHide={() => setStatement('')} />,
                ])}
                <tr className={styles.totalRow}><td>Total</td><td></td><td></td><td className="num">{money(addUp(employees.map((employee) => employee.monthly_salary)))}</td><td className="num">{money(addUp(employees.map((employee) => employee.paid_in_year)))}</td><td></td><td></td></tr>
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Monthly service providers</h2>
        <p className="stat-note">Paid every month like staff, but they are not employees: their payments stay in their own category (not salaries), so the books stay right.</p>
        {suppliers.loading && !suppliers.data ? <PageLoader label="Loading the service providers..." /> : !suppliers.data ? <p className="error-message">{suppliers.error}</p> : (
          <div className={styles.scroll}>
            <table className={'data-table ' + styles.lines}>
              <thead><tr><th>Name</th><th>Service</th><th>Category</th><th className="num">Monthly</th><th className="num">Paid in {year}</th><th>Last paid</th><th></th></tr></thead>
              <tbody>
                {providers.flatMap((provider) => [
                  <tr key={provider.id}>
                    <td>{provider.name}</td>
                    <td>{provider.trade ?? ''}</td>
                    <td>{categoryName(provider.category_id)}</td>
                    <td className="num">{provider.monthly_amount !== null ? money(provider.monthly_amount) : ''}</td>
                    <td className="num">{money(provider.paid)}</td>
                    <td>{provider.last_paid ?? ''}</td>
                    <td>
                      <span className={styles.inlineActions}>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => setAsking(asking === 'p' + provider.id ? '' : 'p' + provider.id)}>Pay this month</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(statement === 'p' + provider.id ? '' : 'p' + provider.id)}>Statement</button>
                      </span>
                    </td>
                  </tr>,
                  asking === 'p' + provider.id && <PayRow key={provider.id + '-pay'} span={7} data={data} accountId={accountId} onAccount={setAccountId} label={`Record ${provider.monthly_amount !== null ? money(provider.monthly_amount) + ' ' : ''}for ${monthName(month)}`} busy={paying === 'p' + provider.id} onPay={() => pay('pay-provider', { supplier_id: provider.id }, provider.name)} onCancel={() => setAsking('')} />,
                  statement === 'p' + provider.id && <StatementRow key={provider.id + '-statement'} span={7} name="supplier-statement" params={{ supplier_id: provider.id, ...range }} onHide={() => setStatement('')} />,
                ])}
                <tr className={styles.totalRow}><td>Total</td><td></td><td></td><td className="num">{money(addUp(providers.map((provider) => provider.monthly_amount)))}</td><td className="num">{money(addUp(providers.map((provider) => provider.paid)))}</td><td></td><td></td></tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}
