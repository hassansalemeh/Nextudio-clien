import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksBlob, booksDelete, booksGet, booksPost, booksPut, query } from '../api'
import styles from '../Books.module.css'
import { money, monthName } from '../format'
import type { SortKey } from '../listTools'
import type { BooksData } from '../types'
import StatementPaper from './StatementPaper'
import type { AccountStatement } from './StatementPaper'

// A supplier as the Suppliers screen lists it. locked: it came with the imported books and was not changed since.
type SupplierCard = {
  id: string
  name: string
  code: string | null
  trade: string | null
  phone: string | null
  email: string | null
  notes: string | null
  paid: string
  last_paid: string | null
  is_monthly_provider: boolean
  monthly_amount: string | null
  monthly_service: string | null
  category_id: string | null
  project_names: string[]
  locked: boolean
  can_rename: boolean
  can_delete: boolean
}
type Suppliers = { suppliers: SupplierCard[] }
// paid_imported: the part of the year's payments that came with the imported books
type EmployeeCard = {
  id: string
  full_name: string
  code: string | null
  role: string
  status: string
  monthly_salary: string
  start_date: string | null
  phone: string | null
  nssf_number: string | null
  paid_in_year: string
  paid_imported: string
  last_paid: string | null
  project_names: string[]
  can_delete: boolean
}
type Employees = { employees: EmployeeCard[]; staff: { category_id: string; category: string; imported: string } | null }
type Message = { text: string; error: boolean }

// The kinds of service a supplier is listed under
const SERVICES = ['Office rent', 'Utilities and subscriptions', 'Software subscriptions', 'Marketing, software and website', 'IT and equipment', 'Printing and office supplies', 'Cleaning, labour and maintenance', 'Legal, permits and admin', 'Accounting and audit', 'Commissions', 'Design sub-consultant', 'Contractor / site works', 'Permits and municipality', 'Engineering consultant', 'Other']
const STATUSES = ['Active', 'On leave', 'Left']
const SORTS: SortKey[] = ['name', 'code', 'amount']
const SORT_LABELS: Record<SortKey, string> = { name: 'Name (A to Z)', code: 'Code (account number)', amount: 'Amount paid (highest first)' }

const amount = (value: string | number | null) => (value !== null && Number(value) !== 0 ? money(value) : '')
const addUp = (values: (string | number | null)[]) => values.reduce<number>((sum, value) => sum + Math.round(Number(value ?? 0) * 100), 0) / 100
// two names are the same when they only differ by capitals or by spaces around them
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const note = (message: Message) => <p className={styles.msg + (message.error ? ' ' + styles.msgError : '')} role="status">{message.text}</p>

// The order of a list of people: by name, by code (those without a code last) or the most paid first. Two people
// paid the same stay in the order of their codes, as the books list them.
function inOrder<T>(rows: T[], read: (row: T) => { name: string; code: string | null; amount: number }, sort: SortKey): T[] {
  const code = (row: T) => read(row).code ?? 'zzzzzzzz'
  const byCode = [...rows].sort((a, b) => code(a).localeCompare(code(b)) || read(a).name.localeCompare(read(b).name))
  if (sort === 'code') return byCode
  return byCode.sort((a, b) => (sort === 'name' ? read(a).name.localeCompare(read(b).name) : read(b).amount - read(a).amount))
}

// The projects the "Project" picker lists: the ones that have a line with someone on it, by name
function usePeopleProjects(data: BooksData) {
  const ids = useLoadData(() => booksGet<string[]>('/projects-with-people', 'Could not load the projects.'), [], 'Could not load the projects.')
  const wanted = new Set(ids.data ?? [])
  return data.projects.filter((project) => wanted.has(String(project.id))).map((project) => project.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

// The sort order of a list of people, and the project they have lines for
function SortBar({ sort, onSort, projects, project, onProject }: { sort: SortKey; onSort: (sort: SortKey) => void; projects: string[]; project: string; onProject: (name: string) => void }) {
  return (
    <div className={styles.form + ' ' + styles.sortBar}>
      <label>Sort by<select value={sort} onChange={(e) => onSort(e.target.value as SortKey)}>{SORTS.map((key) => <option key={key} value={key}>{SORT_LABELS[key]}</option>)}</select></label>
      <label>
        Project
        <select value={project} onChange={(e) => onProject(e.target.value)}>
          <option value="">All projects</option>
          {projects.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
    </div>
  )
}

// The statement of account of one supplier, employee or monthly service provider, inside the list under the row
// it belongs to: the sheet of paper, and the same paper saved as a PDF
function StatementRow({ span, kind, id, provider = false, onHide }: { span: number; kind: 'supplier' | 'employee'; id: string; provider?: boolean; onHide: () => void }) {
  const params = { kind, id, as: provider ? 'provider' : null, today: localDateString() }
  const path = `/people/statement${query(params)}`
  const statement = useLoadData(() => booksGet<AccountStatement>(path, 'Could not load the statement.'), [path], 'Could not load the statement.')
  const [message, setMessage] = useState('')
  const s = statement.data

  async function savePdf() {
    if (!s) return
    setMessage('Making the PDF…')
    try {
      const url = URL.createObjectURL(await booksBlob(`/people/statement${query({ ...params, format: 'pdf' })}`, 'Could not make the PDF.'))
      const link = document.createElement('a')
      link.href = url
      link.download = `${kind === 'employee' ? 'Employee statement' : 'Statement'} ${s.name.replace(/[^\w ]+/g, '')}.pdf`
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      setMessage('PDF saved.')
    } catch {
      setMessage("Couldn't make the PDF here.")
    }
  }

  return (
    <tr>
      <td colSpan={span} className={styles.wrap}>
        <div className={styles.actions}>
          <button type="button" className="btn-primary" disabled={!s} onClick={savePdf}>Save statement as PDF</button>
          <button type="button" className="btn-primary btn-ghost" onClick={onHide}>Hide</button>
          <span className="stat-note" role="status">{message}</span>
        </div>
        {statement.loading && !s ? <PageLoader label="Loading the statement..." /> : !s ? <p className="error-message">{statement.error}</p> : (
          <StatementPaper statement={s} kind={kind} />
        )}
      </td>
    </tr>
  )
}

// What can be changed about a supplier, inside the list: the service, the phone, the email and the notes, and the
// name while nothing in the books is linked to it
function SupplierEditRow({ supplier, others, onSaved, onCancel }: { supplier: SupplierCard; others: string[]; onSaved: () => void; onCancel: () => void }) {
  const [name, setName] = useState(supplier.name)
  const [service, setService] = useState(supplier.trade ?? '')
  const [phone, setPhone] = useState(supplier.phone ?? '')
  const [email, setEmail] = useState(supplier.email ?? '')
  const [notes, setNotes] = useState(supplier.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message>({ text: supplier.can_rename ? '' : `The name stays as it is because payments in the books are linked to it. Code ${supplier.code ?? ''} doesn't change.`, error: false })
  const services = !supplier.trade || SERVICES.includes(supplier.trade) ? SERVICES : [supplier.trade, ...SERVICES]

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (supplier.can_rename && !name.trim()) return setMessage({ text: 'Enter a name.', error: true })
    if (supplier.can_rename && others.some((other) => sameName(other, name))) return setMessage({ text: 'Another supplier already has that name.', error: true })
    setBusy(true)
    try {
      await booksPut(`/people/suppliers/${supplier.id}`, { ...(supplier.can_rename ? { name: name.trim() } : {}), trade: service || null, phone: phone.trim() || null, email: email.trim() || null, notes: notes.trim() || null }, 'Could not save: try again')
      onSaved()
    } catch (err) {
      setMessage({ text: getErrorMessage(err, 'Could not save: try again'), error: true })
      setBusy(false)
    }
  }

  return (
    <tr>
      <td colSpan={6}>
        <form className={styles.form} onSubmit={submit} noValidate data-supplier-edit>
          <label>Name<input maxLength={150} value={name} readOnly={!supplier.can_rename} onChange={(e) => setName(e.target.value)} /></label>
          <label>
            Type of service
            <select value={service} onChange={(e) => setService(e.target.value)}>
              {!supplier.trade && <option value=""></option>}
              {services.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
          <label>WhatsApp / phone<input type="tel" maxLength={50} value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
          <label>Email<input type="email" maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label>Notes<input maxLength={500} placeholder="Bank details, MoF number…" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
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
  const toast = useToast()
  const year = data.year
  const list = useLoadData(() => booksGet<Suppliers>(`/people/suppliers?year=${year}`, 'Could not load the suppliers.'), [year], 'Could not load the suppliers.')
  const projects = usePeopleProjects(data)
  const [project, setProject] = useState('')
  const [sort, setSort] = useState<SortKey>('amount')
  const [search, setSearch] = useState('')
  const [form, setForm] = useState(noSupplier())
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<Message>({ text: '', error: false })
  const [editing, setEditing] = useState('')
  const [statement, setStatement] = useState('')

  const all = list.data?.suppliers ?? []
  const set = (name: 'name' | 'phone' | 'email' | 'notes') => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [name]: e.target.value })

  async function add(event: React.FormEvent) {
    event.preventDefault()
    setMessage({ text: '', error: false })
    const name = form.name.trim()
    if (!name) return setMessage({ text: 'Enter a name.', error: true })
    if (all.some((supplier) => sameName(supplier.name, name))) return setMessage({ text: 'That supplier is already in the list.', error: true })
    setSaving(true)
    try {
      // a new supplier takes the next free supplier account number
      await booksPost('/people/suppliers', { name, trade: form.service || null, phone: form.phone.trim() || null, email: form.email.trim() || null, notes: form.notes.trim() || null }, 'Could not save: try again')
      setForm(noSupplier())
      setMessage({ text: 'Saved.', error: false })
      await list.reload()
    } catch (err) {
      setMessage({ text: getErrorMessage(err, 'Could not save: try again'), error: true })
    } finally {
      setSaving(false)
    }
  }

  async function remove(supplier: SupplierCard) {
    try {
      await booksDelete(`/people/suppliers/${supplier.id}`, 'Could not delete the supplier.')
      await list.reload()
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not delete the supplier.'))
    }
  }

  // with a project chosen, only the suppliers paid for it (their totals stay whole); the search reads the name and
  // the service
  const wanted = search.trim().toLowerCase()
  const kept = all.filter((supplier) => !project || supplier.project_names.includes(project)).filter((supplier) => !wanted || supplier.name.toLowerCase().includes(wanted) || (supplier.trade ?? '').toLowerCase().includes(wanted))
  const rows = inOrder(kept, (supplier) => ({ name: supplier.name, code: supplier.code, amount: Number(supplier.paid) }), sort)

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
        <SortBar sort={sort} onSort={setSort} projects={projects} project={project} onProject={setProject} />
        <div className={styles.form + ' ' + styles.sortBar}><label>Search<input value={search} placeholder="Name or service" onChange={(e) => setSearch(e.target.value)} /></label></div>
        {list.loading && !list.data ? <PageLoader label="Loading suppliers..." /> : !list.data ? <p className="error-message">{list.error}</p> : (
          <div className={styles.scroll}>
            <table className={'data-table ' + styles.lines}>
              <thead><tr><th>Code</th><th>Supplier</th><th>Service</th><th>Phone / email</th><th className="num">Paid in {year}</th><th></th></tr></thead>
              <tbody>
                {rows.flatMap((supplier) => [
                  <tr key={supplier.id} className={supplier.locked ? styles.lockedRow : undefined}>
                    <td>{supplier.code ?? ''}</td>
                    <td>{supplier.name}{supplier.project_names.length > 0 && <div className="stat-note">{supplier.project_names.join(', ')}</div>}</td>
                    <td>{supplier.trade ?? ''}</td>
                    <td>{supplier.phone ?? ''}{supplier.email && <div className="stat-note">{supplier.email}</div>}</td>
                    <td className="num">{amount(supplier.paid)}</td>
                    <td>
                      <span className={styles.inlineActions}>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => setEditing(editing === supplier.id ? '' : supplier.id)}>Edit</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(statement === supplier.id ? '' : supplier.id)}>Statement</button>
                        {supplier.can_delete && <button type="button" className="btn-sm btn-ghost" onClick={() => remove(supplier)}>Delete</button>}
                      </span>
                    </td>
                  </tr>,
                  editing === supplier.id && <SupplierEditRow key={supplier.id + '-edit'} supplier={supplier} others={all.filter((other) => other.id !== supplier.id).map((other) => other.name)} onCancel={() => setEditing('')} onSaved={() => { setEditing(''); list.reload() }} />,
                  statement === supplier.id && <StatementRow key={supplier.id + '-statement'} span={6} kind="supplier" id={supplier.id} onHide={() => setStatement('')} />,
                ])}
                <tr className={styles.totalRow}><td></td><td>Total ({rows.length} suppliers)</td><td></td><td></td><td className="num">{money(addUp(rows.map((supplier) => supplier.paid)))}</td><td></td></tr>
              </tbody>
            </table>
          </div>
        )}
        <p className="stat-note">{year} totals are what was paid to each named supplier from the safe, Whish, the bank and the card. Staff and partners are not suppliers, so they&apos;re not listed here. Supplier codes follow the Lebanese chart of accounts (401 Suppliers): site suppliers keep the numbers from your accounting backup, new suppliers get the next free number.</p>
      </div>
    </>
  )
}

const noEmployee = () => ({ name: '', role: '', salary: '', start: '', phone: '', nssf: '', status: STATUSES[0] })

// Employees on a fixed salary, with what they were paid this year, "Pay salary" and a statement of each; and the
// monthly service providers, paid every month but never as a salary. "Pay salary" and "Pay this month" open Money
// out with the payment filled in: the account it is paid from is chosen there.
export function EmployeesTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const navigate = useNavigate()
  const year = data.year
  const thisMonth = monthName(localDateString().slice(0, 7))
  const list = useLoadData(() => booksGet<Employees>(`/people/employees?year=${year}`, 'Could not load the employees.'), [year], 'Could not load the employees.')
  const suppliers = useLoadData(() => booksGet<Suppliers>(`/people/suppliers?year=${year}`, 'Could not load the service providers.'), [year], 'Could not load the service providers.')
  const projects = usePeopleProjects(data)
  const [project, setProject] = useState('')
  const [form, setForm] = useState(noEmployee())
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<Message>({ text: '', error: false })
  const [sort, setSort] = useState<SortKey>('name')
  const [statement, setStatement] = useState('')

  const set = (name: 'name' | 'role' | 'salary' | 'start' | 'phone' | 'nssf') => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [name]: e.target.value })

  // Saving a name that is already listed updates that employee; a new name adds an employee
  async function save(event: React.FormEvent) {
    event.preventDefault()
    setMessage({ text: '', error: false })
    const name = form.name.trim()
    if (!name) return setMessage({ text: 'Enter a name.', error: true })
    const salary = form.salary === '' ? null : Number(form.salary)
    if (salary !== null && (!Number.isFinite(salary) || salary < 0)) return setMessage({ text: 'The monthly salary cannot be negative.', error: true })
    setSaving(true)
    try {
      await booksPost('/people/employees', { name, role: form.role.trim() || null, monthly_salary: salary, start_date: form.start || null, phone: form.phone.trim() || null, nssf_number: form.nssf.trim() || null, status: form.status }, 'Could not save: try again')
      setForm(noEmployee())
      setMessage({ text: 'Saved.', error: false })
      await list.reload()
    } catch (err) {
      setMessage({ text: getErrorMessage(err, 'Could not save: try again'), error: true })
    } finally {
      setSaving(false)
    }
  }

  async function remove(employee: EmployeeCard) {
    try {
      await booksDelete(`/people/employees/${employee.id}`, 'Could not delete the employee.')
      await list.reload()
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not delete the employee.'))
    }
  }

  // Money out opens with the payment filled in: who is paid, under which type, how much and what for
  const payOut = (params: Record<string, string | null>) => navigate(`/books/money-out${query(params)}`)

  const everyone = list.data?.employees ?? []
  const shown = everyone.filter((employee) => !project || employee.project_names.includes(project))
  const employees = inOrder(shown, (employee) => ({ name: employee.full_name, code: employee.code, amount: Number(employee.paid_in_year) }), sort)
  // the year's total is what the imported books paid to everyone, and what was paid since to the employees shown
  const paidTotal = addUp(everyone.map((employee) => employee.paid_imported)) + addUp(shown.map((employee) => Number(employee.paid_in_year) - Number(employee.paid_imported)))
  const staff = list.data?.staff ?? null
  // the monthly service providers, the largest monthly amount first
  const providers = (suppliers.data?.suppliers ?? []).filter((supplier) => supplier.is_monthly_provider).sort((a, b) => Number(b.monthly_amount ?? 0) - Number(a.monthly_amount ?? 0) || a.name.localeCompare(b.name))
  const categoryName = (id: string | null) => data.categories.find((category) => category.id === id)?.name ?? ''

  return (
    <>
      <h1>Employees</h1>
      <p className={styles.sub}>Staff on a fixed salary. Partners are paid through the partners&apos; lines, not here. Press Pay salary to record this month&apos;s salary in Money out.</p>

      <div className="card">
        <h2>Add or update an employee</h2>
        <form className={styles.form} onSubmit={save} noValidate>
          <label>Name<input maxLength={200} placeholder="Full name" value={form.name} onChange={set('name')} /></label>
          <label>Role<input maxLength={200} placeholder="e.g. Architect" value={form.role} onChange={set('role')} /></label>
          <label>Monthly salary (USD)<input type="number" min="0" step="0.01" value={form.salary} onChange={set('salary')} /></label>
          <label>Start date<input type="date" value={form.start} onChange={set('start')} /></label>
          <label>WhatsApp / phone<input type="tel" maxLength={50} value={form.phone} onChange={set('phone')} /></label>
          <label>NSSF number<input maxLength={50} placeholder="If registered" value={form.nssf} onChange={set('nssf')} /></label>
          <label>Status<select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>{STATUSES.map((status) => <option key={status}>{status}</option>)}</select></label>
          <button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Save employee</button>
          {note(message)}
        </form>
        <p className="stat-note">Saving a name that is already listed updates that employee&apos;s details.</p>
      </div>

      <div className="card">
        <SortBar sort={sort} onSort={setSort} projects={projects} project={project} onProject={setProject} />
        {list.loading && !list.data ? <PageLoader label="Loading employees..." /> : !list.data ? <p className="error-message">{list.error}</p> : (
          <div className={styles.scroll}>
            <table className={'data-table ' + styles.lines}>
              <thead><tr><th>Name</th><th>Role</th><th>Status</th><th className="num">Monthly salary</th><th className="num">Paid in {year}</th><th>Last paid</th><th></th></tr></thead>
              <tbody>
                {employees.flatMap((employee) => [
                  <tr key={employee.id}>
                    <td>{employee.full_name}</td>
                    <td>{employee.role}</td>
                    <td>{employee.status}</td>
                    <td className="num">{amount(employee.monthly_salary)}</td>
                    <td className="num">{amount(employee.paid_in_year)}</td>
                    <td>{employee.last_paid ?? ''}</td>
                    <td>
                      <span className={styles.inlineActions}>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => payOut({ employee: employee.id, amount: Number(employee.monthly_salary) > 0 ? String(Number(employee.monthly_salary)) : null, description: `Salary ${thisMonth}` })}>Pay salary</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(statement === employee.id ? '' : employee.id)}>Statement</button>
                        {employee.can_delete && <button type="button" className="btn-sm btn-ghost" onClick={() => remove(employee)}>Delete</button>}
                      </span>
                    </td>
                  </tr>,
                  statement === employee.id && <StatementRow key={employee.id + '-statement'} span={7} kind="employee" id={employee.id} onHide={() => setStatement('')} />,
                ])}
                <tr className={styles.totalRow}><td>Total</td><td></td><td></td><td className="num">{money(addUp(employees.map((employee) => employee.monthly_salary)))}</td><td className="num">{money(paidTotal)}</td><td></td><td></td></tr>
              </tbody>
            </table>
          </div>
        )}
        {staff && Number(staff.imported) > 0 && <p className="stat-note">{year} totals match &quot;{staff.category}&quot; in the Expenses sheet ({money(staff.imported)}).</p>}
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
                    <td>{provider.monthly_service ?? provider.trade ?? ''}</td>
                    <td>{categoryName(provider.category_id)}</td>
                    <td className="num">{provider.monthly_amount !== null ? money(provider.monthly_amount) : ''}</td>
                    <td className="num">{money(provider.paid)}</td>
                    <td>{provider.last_paid ?? ''}</td>
                    <td>
                      <span className={styles.inlineActions}>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => payOut({ supplier: provider.id, category: provider.category_id, amount: provider.monthly_amount !== null && Number(provider.monthly_amount) > 0 ? String(Number(provider.monthly_amount)) : null, description: `${provider.name} ${thisMonth}` })}>Pay this month</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(statement === 'p' + provider.id ? '' : 'p' + provider.id)}>Statement</button>
                      </span>
                    </td>
                  </tr>,
                  statement === 'p' + provider.id && <StatementRow key={provider.id + '-statement'} span={7} kind="supplier" id={provider.id} provider onHide={() => setStatement('')} />,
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
