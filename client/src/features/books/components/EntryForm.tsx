import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import Spinner from '../../../shared/components/Spinner'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, booksPost } from '../api'
import styles from '../Books.module.css'
import { confirmNotDuplicate } from '../duplicates'
import { money } from '../format'
import type { BooksData, EmployeeRow, Entry, PartnerRow, Partners, ProjectFees, SupplierRow, ToCollect } from '../types'

type Props = { direction: 'in' | 'out'; data: BooksData; onSaved: (entry: Entry) => void }

const ADD_SUPPLIER = 'add-supplier'

// Money in or money out: the account it arrived in or left from, what it is (the type decides the account it is
// posted to), the project and who. Under the button: what saving will post.
function EntryForm({ direction, data, onSaved }: Props) {
  const toast = useToast()
  const confirm = useConfirm()
  const navigate = useNavigate()
  // another screen can open the form for one invoice ("Record payment") or one employee ("Pay salary")
  const [searchParams] = useSearchParams()
  const askedInvoice = direction === 'in' ? searchParams.get('invoice') : null
  const askedEmployee = direction === 'out' ? searchParams.get('employee') : null
  const [date, setDate] = useState(localDateString())
  const [accountId, setAccountId] = useState('')
  const [categoryId, setCategoryId] = useState(() => {
    if (!askedEmployee) return ''
    // an employee is paid a salary: the first category that posts to a staff account
    const staff = new Set(data.accounts.filter((a) => a.report_group === 'staff').map((a) => a.id))
    return data.categories.find((c) => c.direction === 'out' && c.is_active && c.account_id !== null && staff.has(c.account_id))?.id ?? ''
  })
  const [amount, setAmount] = useState('')
  const [projectId, setProjectId] = useState('')
  // money in: the name typed; money out: the supplier, employee or partner picked
  const [who, setWho] = useState(askedEmployee ? `employee:${askedEmployee}` : '')
  const [description, setDescription] = useState('')
  const [payFor, setPayFor] = useState('')
  const [collect, setCollect] = useState<ToCollect | null>(null)
  const [partners, setPartners] = useState<PartnerRow[]>([])
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([])
  const [employees, setEmployees] = useState<EmployeeRow[]>([])
  const [feePercent, setFeePercent] = useState<{ project: string; percent: number } | null>(null)
  const [prefilled, setPrefilled] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    booksGet<Partners>('/partners').then((r) => setPartners(r.partners.filter((p) => p.is_active))).catch(() => undefined)
    if (direction === 'in') {
      booksGet<ToCollect>('/to-collect').then(setCollect).catch(() => undefined)
    } else {
      booksGet<{ suppliers: SupplierRow[] }>('/suppliers').then((r) => setSuppliers(r.suppliers.filter((s) => s.is_active))).catch(() => undefined)
      booksGet<{ employees: EmployeeRow[] }>(`/employees?month=${localDateString().slice(0, 7)}`).then((r) => setEmployees(r.employees.filter((e) => e.is_active))).catch(() => undefined)
    }
  }, [direction])

  const places = data.accounts.filter((a) => a.kind === 'money' && a.is_active)
  const own = places.filter((a) => a.project_id === null)
  const projectPlaces = places.filter((a) => a.project_id !== null)
  const categories = data.categories.filter((c) => c.direction === direction && c.is_active)
  // until something is picked: the safe (the first cash account of Nextudio's own) and the first type
  const place = places.find((a) => a.id === accountId) ?? own.find((a) => a.money_type === 'cash') ?? own[0] ?? null
  const category = categories.find((c) => c.id === categoryId) ?? categories[0] ?? null
  const siteMoney = categories.find((c) => c.to_project_account) ?? null
  const project = data.projects.find((p) => p.id === projectId) ?? null
  const wantsProject = category !== null && (category.needs_project || category.to_project_account)
  const partnerCategory = category?.account_kind === 'partners'
  const value = Number(amount)
  // a site cost paid from a project's own account is charged that project's fee by the books
  const chargesFee = direction === 'out' && Boolean(category?.to_project_account) && projectId !== ''

  useEffect(() => {
    if (!chargesFee) return
    let current = true
    booksGet<ProjectFees>(`/projects/${projectId}/fees`).then((fees) => current && setFeePercent({ project: projectId, percent: Number(fees.fee_percent) })).catch(() => undefined)
    return () => {
      current = false
    }
  }, [chargesFee, projectId])

  // what this will post, in words
  const other = !category ? '' : category.to_project_account ? `Project account: client money${project ? ` of ${project.name}` : ''}` : `${category.account_code ?? ''} ${category.account_name ?? ''}`.trim()
  const mine = place ? `${place.code} ${place.name}` : ''
  const percent = chargesFee && feePercent?.project === projectId ? feePercent.percent : 0
  const post = !place || !category ? '' : `Will post: Debit ${direction === 'in' ? mine : other}, credit ${direction === 'in' ? other : mine} · ${money(value > 0 ? value : 0)}${percent > 0 ? ` · plus Nextudio fee ${percent}% = ${money(Math.round((value > 0 ? value : 0) * percent) / 100)}, charged automatically` : ''}`

  // open invoices this money can pay: picking one fills the form
  const payable = direction !== 'in' || !collect ? [] : [
    ...collect.invoices.filter((i) => i.open).map((i) => ({ value: `invoice:${i.id}`, label: [i.invoice_number, i.project_name, i.client_name ?? '', `open ${money(i.to_collect)}`].join(' · '), project: data.projects.find((p) => p.name === i.project_name)?.id ?? '', who: i.client_name ?? '', open: i.to_collect })),
    ...collect.open_items.filter((i) => i.open).map((i) => ({ value: `open:${i.id}`, label: [i.external_ref, i.project_name ?? '', i.client_name ?? '', `open ${money(i.to_collect)}`].join(' · '), project: i.project_id ?? '', who: i.client_name ?? '', open: i.to_collect })),
  ]

  function pickInvoice(chosen: string) {
    setPayFor(chosen)
    const item = payable.find((option) => option.value === chosen)
    if (!item) return
    const pays = categories.find((c) => c.records_payment)
    if (!category?.records_payment && pays) setCategoryId(pays.id)
    if (item.project) setProjectId(item.project)
    setWho(item.who)
    setAmount(String(Number(item.open)))
  }

  // the invoice another screen asked for is picked once, when the open invoices have loaded
  if (askedInvoice && collect && !prefilled) {
    setPrefilled(true)
    pickInvoice(`invoice:${askedInvoice}`)
  }

  // a project's own account takes site money: the type and the project follow the account, and the other way round
  function pickAccount(id: string) {
    setAccountId(id)
    if (direction !== 'in') {
      const owner = places.find((a) => a.id === id)?.project_id
      if (owner) setProjectId(owner)
      return
    }
    const owner = places.find((a) => a.id === id)?.project_id
    if (owner && siteMoney) {
      setCategoryId(siteMoney.id)
      setProjectId(owner)
    } else if (!owner && category?.to_project_account) setCategoryId(categories.find((c) => !c.to_project_account)?.id ?? '')
  }

  function pickCategory(id: string) {
    setCategoryId(id)
    setPayFor('')
    if (direction === 'in' && categories.find((c) => c.id === id)?.to_project_account && place?.project_id === null) {
      const account = projectPlaces.find((a) => a.project_id === projectId) ?? projectPlaces[0]
      if (account) {
        setAccountId(account.id)
        setProjectId(account.project_id ?? '')
      }
    }
  }

  function pickProject(id: string) {
    setProjectId(id)
    if (direction === 'in' && category?.to_project_account) {
      const account = projectPlaces.find((a) => a.project_id === id)
      if (account) setAccountId(account.id)
    }
  }

  function pickWho(chosen: string) {
    if (chosen === ADD_SUPPLIER) return navigate('/books/suppliers')
    setWho(chosen)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    if (!place) return setMessage('Choose the account.')
    if (!category) return setMessage(direction === 'in' ? 'Choose the type.' : 'Choose the category.')
    if (wantsProject && !projectId) return setMessage('Choose the project.')
    if (direction === 'in' && !who.trim()) return setMessage('Enter who the money was received from.')
    if (!(value > 0)) return setMessage('Enter the amount (greater than 0).')
    const [whoKind, whoId] = direction === 'out' ? who.split(':') : ['', '']
    if (whoKind === 'partner' && !partnerCategory) return setMessage('A partner can only be picked with a partners category (salaries, commissions, taken from the safe).')
    // money from the partners: a name that is one partner's is that partner's line; any other name is split between them
    const fromPartner = direction === 'in' && partnerCategory ? partners.find((p) => p.name.trim().toLowerCase() === who.trim().toLowerCase()) : null
    const whoName = direction === 'in' ? who.trim() : whoKind === 'supplier' ? suppliers.find((s) => s.id === whoId)?.name : whoKind === 'employee' ? employees.find((e) => e.id === whoId)?.full_name : partners.find((p) => p.id === whoId)?.name
    if (!(await confirmNotDuplicate(confirm, place.id, value, date))) return
    setSaving(true)
    try {
      const entry = await booksPost<Entry>(direction === 'in' ? '/money-in' : '/money-out', {
        entry_date: date,
        money_account_id: place.id,
        category_id: category.id,
        amount: value,
        project_id: projectId || null,
        // the books never keep a line without words: with none typed, who it was, or the type
        description: description.trim() || whoName || category.name,
        external_ref: null,
        supplier_id: whoKind === 'supplier' ? whoId : null,
        employee_id: whoKind === 'employee' ? whoId : null,
        ...(whoKind === 'partner' ? { partner_id: whoId } : fromPartner ? { partner_id: fromPartner.id } : {}),
        counterparty_name: direction === 'in' && !fromPartner ? who.trim() : null,
        ...(direction === 'in' ? { invoice_id: payFor.startsWith('invoice:') ? payFor.slice(8) : null, open_item_id: payFor.startsWith('open:') ? payFor.slice(5) : null } : {}),
      })
      toast.success(direction === 'in' ? 'Money in saved.' : 'Money out saved.')
      setAmount('')
      setDescription('')
      setPayFor('')
      setWho('')
      onSaved(entry)
    } catch (err) {
      const text = getErrorMessage(err, 'Could not save.')
      setMessage(text)
      toast.error(text)
    } finally {
      setSaving(false)
    }
  }

  const accountOptions = (list: typeof places) => list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      {direction === 'in' && (
        <label className={styles.wide}>
          Pays invoice (pick one and the form fills itself)
          <select value={payFor} onChange={(e) => pickInvoice(e.target.value)}>
            <option value="">None: not for an invoice (partners, paid back…)</option>
            {payable.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
      )}
      <label>
        Date
        <input type="date" value={date} max={localDateString()} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label>
        {direction === 'in' ? 'Into account' : 'From account'}
        <select value={place?.id ?? ''} onChange={(e) => pickAccount(e.target.value)}>
          {direction === 'in' ? (
            <>
              <optgroup label="Nextudio accounts">{accountOptions(own)}</optgroup>
              <optgroup label="Project accounts (client site money)">{accountOptions(projectPlaces)}</optgroup>
            </>
          ) : accountOptions(places)}
        </select>
      </label>
      <label>
        {direction === 'in' ? 'Type' : 'Category'}
        <select value={category?.id ?? ''} onChange={(e) => pickCategory(e.target.value)}>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label>
        Project
        <select value={projectId} onChange={(e) => pickProject(e.target.value)}>
          <option value="">No project</option>
          {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      {direction === 'in' ? (
        <label>
          Received from
          <input value={who} placeholder="Client or partner name" onChange={(e) => setWho(e.target.value)} />
        </label>
      ) : (
        <label>
          Paid to
          <select value={who} onChange={(e) => pickWho(e.target.value)}>
            <option value="">Pick who was paid…</option>
            <optgroup label="Suppliers">{suppliers.map((s) => <option key={s.id} value={`supplier:${s.id}`}>{s.name}{s.code ? ` · ${s.code}` : ''}</option>)}</optgroup>
            <optgroup label="Employees">{employees.map((e) => <option key={e.id} value={`employee:${e.id}`}>{e.full_name}</option>)}</optgroup>
            <optgroup label="Partners">{partners.map((p) => <option key={p.id} value={`partner:${p.id}`}>{p.name}{p.code ? ` · ${p.code}` : ''}</option>)}</optgroup>
            <option value={ADD_SUPPLIER}>+ Add a new supplier…</option>
          </select>
        </label>
      )}
      <label>
        Amount (USD)
        <input type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label>
        Description
        <input value={description} placeholder="Optional" onChange={(e) => setDescription(e.target.value)} />
      </label>
      <button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} {direction === 'in' ? 'Save money in' : 'Save money out'}</button>
      <p className={styles.post}>{post}</p>
      <p className={`${styles.msg} ${styles.msgError}`} role="alert">{message}</p>
    </form>
  )
}

export default EntryForm
