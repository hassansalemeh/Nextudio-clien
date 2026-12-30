import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import Spinner from '../../../shared/components/Spinner'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, booksPost, query } from '../api'
import styles from '../Books.module.css'
import { confirmNotDuplicate } from '../duplicates'
import type { ListRow } from '../entryRows'
import { dayName, money } from '../format'
import { dayAfter } from '../listTools'
import { moneyAccounts, hasOfficeProject, pickerProjects, safeOf, siteCost } from '../moneyAccounts'
import type { BooksData, Category, Division, EmployeeRow, Entry, Locks, PartnerRow, Partners, ProjectFees, SupplierRow, ToCollect } from '../types'

type Props = {
  direction: 'in' | 'out'
  data: BooksData
  // the line being edited (Edit on a row of the list), or null for a new line
  editing: ListRow | null
  onCancelEdit: () => void
  // what the form says under its button when it opens (after an edit was saved)
  notice: string
  onSaved: (entry: Entry, message: string) => void
}

const ADD_SUPPLIER = 'add-supplier'
// who else money is paid to, besides suppliers, employees and the partners
const OTHERS = ['Bank', 'Municipality', 'Notary']
// the first digits of a list's codes ("401" of the suppliers' codes), or the usual class when the list has no codes
const codeClass = (codes: (string | null | undefined)[], usual: string) => codes.find((code) => code && /^\d{3}/.test(code))?.slice(0, 3) ?? usual
const lastWord = (name: string) => name.trim().split(/\s+/).pop() ?? name

// Money in or money out: the account it arrived in or left from, what it is (the type decides the account it is
// posted to), the project and who. Under the button: what saving will post. Edit on a line of the list opens the
// same form with the line in it.
function EntryForm({ direction, data, editing, onCancelEdit, notice, onSaved }: Props) {
  const confirm = useConfirm()
  const navigate = useNavigate()
  // another screen can open the form for one invoice ("Record payment"), one employee ("Pay salary"), or one line
  // of a statement ("Add to books")
  const [searchParams] = useSearchParams()
  const askedInvoice = direction === 'in' && !editing ? searchParams.get('invoice') : null
  const askedEmployee = direction === 'out' && !editing ? searchParams.get('employee') : null
  // ... or one monthly service provider ("Pay this month"), with the type it is paid under
  const askedSupplier = direction === 'out' && !editing ? searchParams.get('supplier') : null
  const asked = (name: string) => (editing ? null : searchParams.get(name))
  const old = editing?.entries[0] ?? null
  const oldAccount = old?.lines.find((line) => line.account_kind === 'money')?.account_id ?? ''
  const oldWho = !old ? '' : direction === 'in' ? (old.who ?? '') : old.supplier_id ? `supplier:${old.supplier_id}` : old.employee_id ? `employee:${old.employee_id}` : old.partner_id ? `partner:${old.partner_id}` : old.who ? `name:${old.who}` : ''
  // a line of the imported closed books stays in its account
  const imported = old?.source_part === 'history'
  const [date, setDate] = useState(old?.entry_date ?? asked('date') ?? '')
  const [accountId, setAccountId] = useState(oldAccount || (asked('account') ?? ''))
  const [keepType, setKeepType] = useState(true)
  const [categoryId, setCategoryId] = useState(() => {
    if (old) return old.category_id ?? ''
    const wanted = data.categories.find((c) => c.id === asked('category') && c.direction === direction)
    if (wanted) return wanted.id
    if (!askedEmployee) return ''
    // an employee is paid a salary: the first category that posts to a staff account
    const staff = new Set(data.accounts.filter((a) => a.report_group === 'staff').map((a) => a.id))
    return data.categories.find((c) => c.direction === 'out' && c.is_active && c.account_id !== null && staff.has(c.account_id))?.id ?? ''
  })
  const [amount, setAmount] = useState(old ? String(Number(old.amount)) : (asked('amount') ?? ''))
  const [projectId, setProjectId] = useState(old?.project_id ?? '')
  // money in: the name typed; money out: the supplier, employee, partner or other name picked
  const [who, setWho] = useState(old ? oldWho : askedEmployee ? `employee:${askedEmployee}` : askedSupplier ? `supplier:${askedSupplier}` : '')
  const [description, setDescription] = useState(editing ? editing.text : (asked('description') ?? ''))
  // money out: the construction division of a site cost ('' : none). A line that is edited opens with the one it
  // keeps; a line of the imported closed books with the one it is shown under (see the effect below).
  const [division, setDivision] = useState(old?.division ?? '')
  const [divisions, setDivisions] = useState<Division[]>([])
  const guessTurn = useRef(0)
  const [payFor, setPayFor] = useState('')
  const [collect, setCollect] = useState<ToCollect | null>(null)
  // the customer as each invoice names them (the name written on the invoice, which may differ from the client's card)
  const [invoiceCustomers, setInvoiceCustomers] = useState<Record<string, string>>({})
  const [partners, setPartners] = useState<PartnerRow[]>([])
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([])
  const [employees, setEmployees] = useState<EmployeeRow[]>([])
  const [locks, setLocks] = useState<Locks | null>(null)
  const [feePercent, setFeePercent] = useState<{ project: string; percent: number } | null>(null)
  const [prefilled, setPrefilled] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean }>({ text: notice, error: false })

  useEffect(() => {
    booksGet<Partners>('/partners').then((r) => setPartners(r.partners.filter((p) => p.is_active))).catch(() => undefined)
    booksGet<Locks>('/locks').then(setLocks).catch(() => undefined)
    if (direction === 'in') {
      booksGet<ToCollect>('/to-collect').then(setCollect).catch(() => undefined)
      booksGet<{ invoices: { id: string; client_label: string | null }[] }>('/papers/invoices')
        .then((r) => setInvoiceCustomers(Object.fromEntries(r.invoices.filter((i) => i.client_label).map((i) => [i.id, i.client_label as string]))))
        .catch(() => undefined)
    } else {
      booksGet<{ suppliers: SupplierRow[] }>('/suppliers').then((r) => setSuppliers(r.suppliers.filter((s) => s.is_active).sort((a, b) => a.name.localeCompare(b.name)))).catch(() => undefined)
      booksGet<{ employees: EmployeeRow[] }>(`/employees?month=${localDateString().slice(0, 7)}`).then((r) => setEmployees(r.employees.filter((e) => e.is_active).sort((a, b) => a.full_name.localeCompare(b.full_name)))).catch(() => undefined)
      booksGet<{ divisions: Division[] }>('/divisions').then((r) => setDivisions(r.divisions)).catch(() => undefined)
    }
  }, [direction])

  // a line of the imported closed books opens with the division it is listed under, chosen or worked out
  const historyId = direction === 'out' && imported && old ? old.id : ''
  useEffect(() => {
    if (!historyId) return
    const turn = ++guessTurn.current
    booksGet<{ division: string }>(`/divisions/guess?entry_id=${historyId}`).then((r) => turn === guessTurn.current && setDivision(r.division)).catch(() => undefined)
  }, [historyId])

  const places = moneyAccounts(data.accounts)
  const projects = pickerProjects(data.projects)
  const own = places.filter((a) => a.project_id === null)
  const projectPlaces = places.filter((a) => a.project_id !== null)
  // the site cost is offered once: Books' own category, or the older lines' one when such a line is being edited
  const { site, twin } = siteCost(data.categories)
  const hidden = !site || !twin ? null : old?.category_id === twin.id ? site.id : twin.id
  const categories = data.categories.filter((c) => c.direction === direction && (c.is_active || c.id === old?.category_id) && c.id !== hidden)
  // until something is picked: the safe (the first cash account of Nextudio's own) and the first type
  const place = places.find((a) => a.id === accountId) ?? data.accounts.find((a) => a.id === accountId) ?? safeOf(data.accounts) ?? own[0] ?? null
  // until one is picked: the first type that goes with a Nextudio account (the form opens on the safe)
  const category = categories.find((c) => c.id === categoryId) ?? categories.find((c) => !c.to_project_account) ?? categories[0] ?? null
  const categoryLabel = (c: Category) => (direction === 'out' && (c.to_project_account || c.id === twin?.id) ? 'Paid to supplier / site cost (from a project account)' : c.name)
  // a line that reads by a type of its own (a line of the imported books) keeps it until another is picked: the
  // picker shows that name, for the category the line is in
  const ownType = editing && old && !categories.some((c) => c.name === editing.type || categoryLabel(c) === editing.type) && old.category_id !== site?.id && old.category_id !== twin?.id ? editing.type : null
  const siteMoney = categories.find((c) => c.to_project_account) ?? null
  const noProject = !hasOfficeProject(projects)
  const project = projects.find((p) => p.id === projectId) ?? (noProject ? null : projects[0]) ?? null
  const partnerCategory = category?.account_kind === 'partners'
  const value = Number(amount)
  const today = localDateString()
  // the first open day: dates before it are locked
  const start = locks?.locked_through ? dayAfter(locks.locked_through) : ''
  const day = date || (start && today < start ? start : today)
  // a site cost paid from a project's own account is charged that project's fee by the books
  const chargesFee = direction === 'out' && Boolean(category?.to_project_account) && project !== null
  const feeProject = chargesFee ? project!.id : ''

  useEffect(() => {
    if (!feeProject) return
    let current = true
    booksGet<ProjectFees>(`/projects/${feeProject}/fees`).then((fees) => current && setFeePercent({ project: feeProject, percent: Number(fees.fee_percent) })).catch(() => undefined)
    return () => {
      current = false
    }
  }, [feeProject])

  // what this will post, in words
  const other = !category ? '' : category.to_project_account ? `Project account: client money${project ? ` of ${project.name}` : ''}` : `${category.account_code ?? ''} ${category.account_name ?? ''}`.trim()
  const mine = place ? `${place.code} ${place.name}` : ''
  const percent = chargesFee && feePercent?.project === feeProject ? feePercent.percent : 0
  const post = !place || !category ? '' : `Will post: Debit ${direction === 'in' ? mine : other}, credit ${direction === 'in' ? other : mine} · ${money(value > 0 ? value : 0)}${percent > 0 ? ` · plus Nextudio fee ${percent}% = ${money(Math.round((value > 0 ? value : 0) * percent) / 100)}, charged automatically` : ''}`

  // open invoices this money can pay, in the order of the Invoices screen: picking one fills the form
  const payable = direction !== 'in' || !collect ? [] : [
    ...collect.invoices.filter((i) => i.open).sort((a, b) => Number(a.id) - Number(b.id)).map((i) => ({ value: `invoice:${i.id}`, label: [i.invoice_number, i.project_name, invoiceCustomers[i.id] ?? i.client_name ?? '', `open ${money(i.to_collect)}`].join(' · '), project: data.projects.find((p) => p.name === i.project_name)?.id ?? '', who: invoiceCustomers[i.id] ?? i.client_name ?? '', open: i.to_collect })),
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

  // The division fills itself when the account, the category or who is picked: the one worked out from the
  // supplier's service and the words of the line. Picking another account or who puts it in place of the one
  // shown; picking another category only fills an empty one. An account that does not sort its site costs by
  // division has none.
  function fillDivision(next: { account?: string; category?: string; who?: string }, picked: 'account' | 'category' | 'who') {
    if (direction !== 'out') return
    const from = next.account !== undefined ? (places.find((a) => a.id === next.account) ?? null) : place
    const turn = ++guessTurn.current
    if (!from?.by_division) return setDivision('')
    const [kind, id] = whoParts(next.who ?? who)
    const name = kind === 'name' ? id : kind === 'partner' ? (partners.find((p) => p.id === id)?.name ?? '') : ''
    booksGet<{ division: string }>(`/divisions/guess${query({ account_id: from.id, category_id: next.category ?? category?.id, supplier_id: kind === 'supplier' ? id : '', employee_id: kind === 'employee' ? id : '', who: name, description: description.trim() })}`)
      .then((r) => {
        if (turn === guessTurn.current && r.division) setDivision((current) => (picked === 'category' && current ? current : r.division))
      })
      .catch(() => undefined)
  }

  // a project's own account takes site money: the type and the project follow the account, and the other way round
  function pickAccount(id: string) {
    setAccountId(id)
    fillDivision({ account: id }, 'account')
    const owner = places.find((a) => a.id === id)?.project_id
    if (direction !== 'in') {
      if (owner) setProjectId(owner)
      return
    }
    if (owner && siteMoney) {
      setCategoryId(siteMoney.id)
      setProjectId(owner)
    } else if (!owner && category?.to_project_account) setCategoryId(categories.find((c) => !c.to_project_account)?.id ?? '')
  }

  function pickCategory(id: string) {
    // the line's own type again: the category it is in
    setKeepType(id === 'own')
    if (id === 'own') id = old?.category_id ?? ''
    setCategoryId(id)
    fillDivision({ category: id }, 'category')
    setPayFor('')
    if (direction === 'in' && !imported && categories.find((c) => c.id === id)?.to_project_account && place?.project_id === null) {
      const account = projectPlaces.find((a) => a.project_id === project?.id) ?? projectPlaces[0]
      if (account) {
        setAccountId(account.id)
        setProjectId(account.project_id ?? '')
      }
    }
  }

  function pickProject(id: string) {
    setProjectId(id)
    if (direction === 'in' && !imported && category?.to_project_account) {
      const account = projectPlaces.find((a) => a.project_id === id)
      if (account) setAccountId(account.id)
    }
  }

  function pickWho(chosen: string) {
    if (chosen === ADD_SUPPLIER) return navigate('/books/suppliers')
    setWho(chosen)
    fillDivision({ who: chosen }, 'who')
  }

  function whoParts(chosen: string) {
    const at = chosen.indexOf(':')
    return at < 0 ? ['', ''] : [chosen.slice(0, at), chosen.slice(at + 1)]
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    const fail = (text: string) => setMessage({ text, error: true })
    if (start && day < start) return fail(`Dates before ${dayName(start)} are locked. Pick ${dayName(start)} or later.`)
    if ((locks?.months ?? []).some((m) => m.month === day.slice(0, 7))) return fail('That month is locked.')
    if (!(value > 0)) return fail('Enter an amount.')
    if (!place || !category) return fail(direction === 'in' ? 'Choose the account and the type.' : 'Choose the account and the category.')
    // site money goes into the project's own account, and nothing else does
    if (direction === 'in' && category.to_project_account && place.project_id === null) return fail(`Site money goes into the project account: pick it under "Into account"${projectPlaces[0] ? ` (for example ${projectPlaces[0].name})` : ''}.`)
    if (direction === 'in' && place.project_id !== null && !category.to_project_account) return fail(`Money into a project account is client site money. Pick the type "${siteMoney?.name ?? ''}", or pick a Nextudio account for a fee.`)
    if (direction === 'in' && !who.trim()) return fail('Enter who the money was received from.')
    const [whoKind, whoId] = direction === 'out' ? whoParts(who) : ['', '']
    if (whoKind === 'partner' && !partnerCategory) return fail('A partner can only be picked with a partners category (salaries, commissions, taken from the safe).')
    // money from the partners: a name that is one partner's is that partner's line; any other name is split between them
    const fromPartner = direction === 'in' && partnerCategory ? partners.find((p) => p.name.trim().toLowerCase() === who.trim().toLowerCase()) : null
    const whoName = direction === 'in' ? who.trim() : whoKind === 'supplier' ? suppliers.find((s) => s.id === whoId)?.name : whoKind === 'employee' ? employees.find((e) => e.id === whoId)?.full_name : whoKind === 'partner' ? partners.find((p) => p.id === whoId)?.name : whoId
    const words = description.trim() || (old ? old.description : '') || whoName || category.name
    // a site cost paid from an account that sorts them by division says which division it is for (a line of the
    // imported closed books may stay without one)
    const sorted = direction === 'out' && place.by_division
    if (sorted && !imported && (category.to_project_account || category.id === twin?.id) && !division) return fail(`Pick the division this payment is for${divisions.length > 0 ? ` (for example ${(divisions.find((d) => d.code === '09') ?? divisions[0]).label})` : ''}.`)

    if (old) {
      // only what changed is sent: the line first entered is reversed and the corrected one takes its place
      const changes: Record<string, unknown> = {}
      if (day !== old.entry_date) changes.entry_date = day
      if (!imported && place.id !== oldAccount) changes.money_account_id = place.id
      if (category.id !== (old.category_id ?? '')) changes.category_id = category.id
      if (Math.round(value * 100) !== Math.round(Number(old.amount) * 100)) changes.amount = value
      if ((project?.id ?? null) !== old.project_id) changes.project_id = project?.id ?? null
      if (words !== old.description) changes.description = words
      if (who !== oldWho) {
        if (direction === 'in') changes.counterparty_name = who.trim() || null
        else if (whoKind === 'supplier') changes.supplier_id = whoId
        else if (whoKind === 'employee') changes.employee_id = whoId
        else if (whoKind === 'name') changes.counterparty_name = whoId
        else if (whoKind === 'partner') return fail('The partner of a line cannot be changed here: delete the line and enter it again.')
        else changes.counterparty_name = null
      }
      // the division: kept on a line of the imported closed books whenever it is saved (also "none"), on any other
      // line when one is picked
      if (sorted && (imported ? division : division || null) !== (old.division ?? null)) changes.division = division
      if (Object.keys(changes).length === 0) return fail('Nothing was changed.')
      setSaving(true)
      try {
        const entry = await booksPost<Entry>(`/entries/${old.id}/correct`, changes, 'try again')
        const fee = Number(entry.fee_amount ?? 0)
        onSaved(entry, imported ? 'Changes saved. Balances and reports are updated.' : `Changes saved. ${fee > 0 ? `Saved. Nextudio fee of ${money(fee)} (${Number(entry.fee_percent)}%) charged automatically; it waits in the project account until you move it.` : 'Saved. Every report has been updated.'}`)
      } catch (err) {
        fail(`Could not save: ${getErrorMessage(err, 'try again')}`)
        setSaving(false)
      }
      return
    }

    if (!(await confirmNotDuplicate(confirm, place.id, value, day))) return
    setSaving(true)
    try {
      const entry = await booksPost<Entry>(direction === 'in' ? '/money-in' : '/money-out', {
        entry_date: day,
        money_account_id: place.id,
        category_id: category.id,
        amount: value,
        project_id: project?.id ?? null,
        // the books never keep a line without words: with none typed, who it was, or the type
        description: words,
        external_ref: null,
        supplier_id: whoKind === 'supplier' ? whoId : null,
        employee_id: whoKind === 'employee' ? whoId : null,
        ...(whoKind === 'partner' ? { partner_id: whoId } : fromPartner ? { partner_id: fromPartner.id } : {}),
        counterparty_name: direction === 'in' ? (fromPartner ? null : who.trim()) : whoKind === 'name' ? whoId : null,
        ...(sorted && division ? { division } : {}),
        ...(direction === 'in' ? { invoice_id: payFor.startsWith('invoice:') ? payFor.slice(8) : null, open_item_id: payFor.startsWith('open:') ? payFor.slice(5) : null } : {}),
      }, 'try again')
      const fee = Number(entry.fee_amount ?? 0)
      onSaved(entry, fee > 0 ? `Saved. Nextudio fee of ${money(fee)} (${Number(entry.fee_percent)}%) charged automatically; it waits in the project account until you move it.` : 'Saved. Every report has been updated.')
    } catch (err) {
      fail(`Could not save: ${getErrorMessage(err, 'try again')}`)
      setSaving(false)
    }
  }

  const accountOptions = (list: typeof places) => list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)
  // both partners together, by their family names
  const joint = partners.length > 1 ? partners.map((p) => lastWord(p.name)).join(' / ') : ''
  const others = [...(joint ? [joint] : []), ...OTHERS]
  const [whoKindNow, whoIdNow] = whoParts(who)
  // a name the lists do not hold (the line was imported with it) is offered as it is
  const extraName = direction === 'out' && whoKindNow === 'name' && !others.includes(whoIdNow) ? whoIdNow : ''

  return (
    <form className={styles.form} onSubmit={submit} noValidate data-entry-form>
      {editing && old && (
        <p className={`stat-note ${styles.wide}`} data-edit-note>
          <b>Editing the {old.entry_date} {imported ? 'line' : 'entry'} of {money(old.amount)}{imported ? ` (${data.accounts.find((a) => a.id === oldAccount)?.name ?? ''})` : ''}.</b> Change what you need and press Save.{imported ? ' The account stays the same.' : ''}{' '}
          <button type="button" className="btn-sm btn-ghost" onClick={onCancelEdit}>Cancel</button>
        </p>
      )}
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
        <input type="date" value={day} min={start || undefined} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label>
        {direction === 'in' ? 'Into account' : 'From account'}
        <select value={place?.id ?? ''} disabled={imported} onChange={(e) => pickAccount(e.target.value)}>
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
        <select value={ownType && keepType && category?.id === old?.category_id ? 'own' : (category?.id ?? '')} onChange={(e) => pickCategory(e.target.value)}>
          {categories.map((c) => <option key={c.id} value={c.id}>{categoryLabel(c)}</option>)}
          {ownType && <option value="own">{ownType}</option>}
        </select>
      </label>
      <label>
        Project
        <select value={project?.id ?? ''} onChange={(e) => pickProject(e.target.value)}>
          {noProject && <option value="">No project</option>}
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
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
            {extraName && <option value={`name:${extraName}`}>{extraName}</option>}
            <optgroup label={`Suppliers (${codeClass(suppliers.map((s) => s.code), '401')})`}>{suppliers.map((s) => <option key={s.id} value={`supplier:${s.id}`}>{s.name}{s.code ? ` · ${s.code}` : ''}</option>)}</optgroup>
            <optgroup label={`Employees (${codeClass(employees.map((e) => (e as { code?: string | null }).code), '421')})`}>{employees.map((e) => <option key={e.id} value={`employee:${e.id}`}>{e.full_name}{(e as { code?: string | null }).code ? ` · ${(e as { code?: string | null }).code}` : ''}</option>)}</optgroup>
            <optgroup label="Partners and others">
              {partners.map((p) => <option key={p.id} value={`partner:${p.id}`}>{p.name}{p.code ? ` · ${p.code}` : ''}</option>)}
              {others.map((name) => <option key={name} value={`name:${name}`}>{name}</option>)}
            </optgroup>
            <option value={ADD_SUPPLIER}>+ Add a new supplier…</option>
          </select>
        </label>
      )}
      {direction === 'out' && (
        <label>
          Division (site costs)
          <select value={division} onChange={(e) => { guessTurn.current++; setDivision(e.target.value) }} data-division>
            <option value="">None (not a site cost)</option>
            {divisions.map((d) => <option key={d.code} value={d.code}>{d.label}</option>)}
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
      <p className={`${styles.msg} ${message.error ? styles.msgError : ''}`} role="alert" data-entry-message>{message.text}</p>
    </form>
  )
}

export default EntryForm
