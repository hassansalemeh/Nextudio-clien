import { useEffect, useState } from 'react'
import Spinner from '../../../shared/components/Spinner'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, booksPost } from '../api'
import { confirmNotDuplicate } from '../duplicates'
import { money } from '../format'
import type { PostingRow } from '../format'
import type { BooksData, EmployeeRow, Entry, PartnerRow, Partners, SupplierRow, ToCollect } from '../types'
import PostingLines from './PostingLines'

type Props = { direction: 'in' | 'out'; data: BooksData; onSaved: (entry: Entry) => void }

// Money in or money out: where it arrived or left from, what it is (the category decides the account), and for whom.
function EntryForm({ direction, data, onSaved }: Props) {
  const toast = useToast()
  const confirm = useConfirm()
  const [date, setDate] = useState(localDateString())
  const [accountId, setAccountId] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [amount, setAmount] = useState('')
  const [projectId, setProjectId] = useState('')
  const [who, setWho] = useState('')
  const [whoName, setWhoName] = useState('')
  const [description, setDescription] = useState('')
  const [reference, setReference] = useState('')
  const [payFor, setPayFor] = useState('')
  const [collect, setCollect] = useState<ToCollect | null>(null)
  const [partners, setPartners] = useState<PartnerRow[]>([])
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([])
  const [employees, setEmployees] = useState<EmployeeRow[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    booksGet<Partners>('/partners').then((r) => setPartners(r.partners.filter((p) => p.is_active))).catch(() => undefined)
    if (direction === 'in') {
      booksGet<ToCollect>('/to-collect').then(setCollect).catch(() => undefined)
    } else {
      booksGet<{ suppliers: SupplierRow[] }>('/suppliers').then((r) => setSuppliers(r.suppliers.filter((s) => s.is_active))).catch(() => undefined)
      booksGet<{ employees: EmployeeRow[] }>(`/employees?month=${localDateString().slice(0, 7)}`).then((r) => setEmployees(r.employees.filter((e) => e.is_active))).catch(() => undefined)
    }
  }, [direction])

  const places = data.accounts.filter((account) => account.kind === 'money' && account.is_active)
  const categories = data.categories.filter((category) => category.direction === direction && category.is_active)
  const category = categories.find((c) => c.id === categoryId) ?? null
  const place = places.find((a) => a.id === accountId) ?? null
  const project = data.projects.find((p) => p.id === projectId) ?? null
  const wantsProject = category !== null && (category.needs_project || category.to_project_account)
  // a partners line can belong to one partner; with no partner chosen it is for all of them, split equally
  const partnerCategory = category?.account_kind === 'partners'

  // what this entry will post, shown before saving
  const value = Number(amount)
  const posting: PostingRow[] = []
  if (place && category && value > 0) {
    const other = category.to_project_account
      ? { code: 'Project account', name: project ? `Client money: ${project.name}` : 'choose the project' }
      : { code: category.account_code ?? '', name: category.account_name ?? '' }
    const placeRow = { code: place.code, name: place.name, amount: value }
    if (direction === 'in') posting.push({ side: 'Dr', ...placeRow }, { side: 'Cr', ...other, amount: value })
    else posting.push({ side: 'Dr', ...other, amount: value }, { side: 'Cr', ...placeRow })
  }

  // an invoice or a carried-in open invoice this money can pay, for the chosen project
  const payable = direction === 'in' && category?.records_payment && collect
    ? [
        ...collect.invoices.filter((i) => i.open && i.project_name === project?.name).map((i) => ({ value: `invoice:${i.id}`, label: `${i.invoice_number}${i.previous_number ? ` (was ${i.previous_number})` : ''} (${money(i.to_collect)} to collect)` })),
        ...collect.open_items.filter((i) => i.open && (!i.project_id || i.project_id === projectId)).map((i) => ({ value: `open:${i.id}`, label: `${i.external_ref} (${money(i.to_collect)} to collect)` })),
      ]
    : []

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    if (!accountId) return setError('Choose the account.')
    if (!categoryId) return setError('Choose the category.')
    if (!(value > 0)) return setError('Enter the amount (greater than 0).')
    if (wantsProject && !projectId) return setError('Choose the project.')
    if (!description.trim()) return setError('Enter a description.')
    if (who.startsWith('partner:') && !partnerCategory) return setError('A partner can only be chosen with a partners category (salaries, commissions, drawings, money from partners).')
    const [whoKind, whoId] = who.split(':')
    if (!(await confirmNotDuplicate(confirm, accountId, value, date))) return
    setSaving(true)
    try {
      const entry = await booksPost<Entry>(direction === 'in' ? '/money-in' : '/money-out', {
        entry_date: date,
        money_account_id: accountId,
        category_id: categoryId,
        amount: value,
        project_id: projectId || null,
        description,
        external_ref: reference || null,
        supplier_id: whoKind === 'supplier' ? whoId : null,
        employee_id: whoKind === 'employee' ? whoId : null,
        ...(whoKind === 'partner' ? { partner_id: whoId } : {}),
        counterparty_name: !who && whoName.trim() ? whoName : null,
        ...(direction === 'in' ? { invoice_id: payFor.startsWith('invoice:') ? payFor.slice(8) : null, open_item_id: payFor.startsWith('open:') ? payFor.slice(5) : null } : {}),
      })
      toast.success(direction === 'in' ? 'Money in recorded.' : 'Money out recorded.')
      setAmount('')
      setDescription('')
      setReference('')
      setPayFor('')
      onSaved(entry)
    } catch (err) {
      const message = getErrorMessage(err, 'Could not save.')
      setError(message)
      toast.error(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <div className="form-grid">
        <label className="form-field">
          Date
          <input type="date" value={date} max={localDateString()} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="form-field">
          {direction === 'in' ? 'Received in' : 'Paid from'}
          <select value={accountId} onChange={(e) => { setAccountId(e.target.value); const own = places.find((a) => a.id === e.target.value)?.project_id; if (own) setProjectId(own) }}>
            <option value="">Select an account</option>
            {places.map((account) => <option key={account.id} value={account.id}>{account.name} ({money(account.balance)})</option>)}
          </select>
        </label>
        <label className="form-field">
          Category
          <select value={categoryId} onChange={(e) => { setCategoryId(e.target.value); setPayFor(''); if (direction === 'in') setWho('') }}>
            <option value="">Select a category</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="form-field">
          Amount
          <input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
      </div>
      <div className="form-grid">
        <label className="form-field">
          Project {wantsProject ? '' : '(optional)'}
          <select value={projectId} onChange={(e) => { setProjectId(e.target.value); setPayFor('') }}>
            <option value="">{wantsProject ? 'Select a project' : 'No project'}</option>
            {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {direction === 'out' && (
          <label className="form-field">
            Paid to
            <select value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="">Someone else (type the name)</option>
              <optgroup label="Suppliers">{suppliers.map((s) => <option key={s.id} value={`supplier:${s.id}`}>{s.name}</option>)}</optgroup>
              <optgroup label="Employees">{employees.map((e) => <option key={e.id} value={`employee:${e.id}`}>{e.full_name}</option>)}</optgroup>
              <optgroup label="Partners">{partners.map((p) => <option key={p.id} value={`partner:${p.id}`}>{p.name}</option>)}</optgroup>
            </select>
          </label>
        )}
        {direction === 'in' && partnerCategory && (
          <label className="form-field">
            From partner
            <select value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="">All partners (split equally)</option>
              {partners.map((p) => <option key={p.id} value={`partner:${p.id}`}>{p.name}</option>)}
            </select>
          </label>
        )}
        {!who && (
          <label className="form-field">
            {direction === 'in' ? 'Received from (optional)' : 'Name (optional)'}
            <input value={whoName} onChange={(e) => setWhoName(e.target.value)} />
          </label>
        )}
        {payable.length > 0 && (
          <label className="form-field">
            Pays an invoice (optional)
            <select value={payFor} onChange={(e) => setPayFor(e.target.value)}>
              <option value="">Not for an invoice</option>
              {payable.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        )}
      </div>
      <div className="form-grid">
        <label className="form-field">
          Description
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label className="form-field">
          Reference (optional)
          <input value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
      </div>
      <PostingLines rows={posting} title="This will post" />
      <div className="edit-actions">
        <button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} {direction === 'in' ? 'Record money in' : 'Record money out'}</button>
      </div>
      {error && <p className="error-message">{error}</p>}
    </form>
  )
}

export default EntryForm
