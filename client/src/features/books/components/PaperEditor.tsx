import { Fragment, useId, useState } from 'react'
import Spinner from '../../../shared/components/Spinner'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksPost, booksPut } from '../api'
import styles from '../Books.module.css'
import paper from '../Papers.module.css'
import { paperPdf, saveFile } from '../paperPdf'
import { fileWords, lineAmount, m2, paperCalc, r2 } from '../papers'
import type { Paper, PaperCompany, PaperDefaults, PaperDoc, PaperLine } from '../papers'
import { PROJECT_TYPE_LABELS } from '../types'
import type { BooksData, CustomerRow, ProjectType } from '../types'

const LOGO = '/nextudio-logo.webp'
const NEW_PROJECT = '__new'

type ItemDraft = { service: string; description: string; quantity: string; unit_price: string; vat: boolean }
type Draft = {
  number: string
  date: string
  due: string
  client: string
  email: string
  po: string
  summary: string
  projectId: string
  items: ItemDraft[]
  showDiscount: boolean
  discount: { name: string; amount: string; type: '$' | '%' }
  memo: string
  footer: string
  intro: string
  pterms: string
  tline: string
  notes: string
  excl: string
  accept: boolean
  crep: string
  ctitle: string
  nrep: string
  ntitle: string
  sign: boolean
}

const isDay = (value: string) => /^\d{4}-\d\d-\d\d$/.test(value)
const same = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ')
const blankItem = (): ItemDraft => ({ service: '', description: '', quantity: '1', unit_price: '', vat: false })

// What the editor starts with: a new paper under the next number, or the saved paper being edited
function draftOf(editing: Paper | null, defaults: PaperDefaults, firstProject: string): Draft {
  if (!editing)
    return { number: defaults.number, date: localDateString(), due: '', client: '', email: '', po: '', summary: '', projectId: firstProject, items: [blankItem()], showDiscount: false, discount: { name: '', amount: '', type: '$' }, memo: defaults.memo, footer: defaults.footer, intro: '', pterms: '', tline: '', notes: '', excl: '', accept: false, crep: '', ctitle: '', nrep: defaults.nrep, ntitle: defaults.ntitle, sign: !!defaults.signature }
  return {
    number: editing.number,
    date: isDay(editing.date) ? editing.date : '',
    due: isDay(editing.due) ? editing.due : '',
    client: editing.client,
    email: editing.email,
    po: editing.po,
    summary: editing.summary,
    projectId: editing.project_id ?? firstProject,
    items: editing.items.map((item) => ({ service: item.service, description: item.description, quantity: String(item.quantity), unit_price: String(item.unit_price), vat: item.vat })),
    showDiscount: !!editing.discount,
    discount: editing.discount ? { name: editing.discount.name, amount: String(editing.discount.amount), type: editing.discount.type } : { name: '', amount: '', type: '$' },
    memo: editing.memo,
    footer: editing.footer,
    intro: editing.intro,
    pterms: editing.pterms,
    tline: editing.tline,
    notes: editing.notes,
    excl: editing.excl,
    accept: editing.accept,
    crep: editing.crep,
    ctitle: editing.ctitle,
    nrep: editing.nrep || defaults.nrep,
    ntitle: editing.ntitle || defaults.ntitle,
    sign: !!editing.signature || (!editing.accept && !!defaults.signature),
  }
}

// only the lines with something on them count; an empty quantity is one
const linesOf = (draft: Draft): PaperLine[] =>
  draft.items.filter((item) => item.service || item.description || Number(item.unit_price)).map((item) => ({ service: item.service, description: item.description, quantity: item.quantity === '' ? 1 : Number(item.quantity), unit_price: Number(item.unit_price) || 0, vat: item.vat }))
const discountOf = (draft: Draft) => (Number(draft.discount.amount) ? { name: draft.discount.name || 'Discount', amount: Number(draft.discount.amount), type: draft.discount.type } : null)

// The paper the form would make, as it stands
function previewOf(draft: Draft, editing: Paper | null, kind: 'invoice' | 'estimate', vatRate: number, signature: string | null): PaperDoc {
  const items = linesOf(draft)
  const discount = discountOf(draft)
  const calc = paperCalc(items, discount, vatRate)
  const paid = editing && kind === 'invoice' ? editing.paid : 0
  const writtenOff = editing?.written_off ?? 0
  return {
    estimate: kind === 'estimate',
    number: draft.number,
    summary: draft.summary,
    client: draft.client,
    email: draft.email,
    po: draft.po,
    date: draft.date,
    due: draft.due,
    items,
    discount,
    ...calc,
    paid: Math.min(paid, calc.total),
    writtenOff,
    open: Math.max(0, r2(calc.total - paid - writtenOff)),
    memo: draft.memo,
    footer: draft.footer,
    intro: draft.intro,
    pterms: draft.pterms,
    tline: draft.tline,
    notes: draft.notes,
    excl: draft.excl,
    accept: draft.accept,
    crep: draft.crep,
    ctitle: draft.ctitle,
    nrep: draft.nrep,
    ntitle: draft.ntitle,
    signature: draft.sign ? editing?.signature || signature || '' : '',
  }
}

// The next free number after the highest code of the project accounts; '' when none of them is a number
function nextAccountCode(data: BooksData) {
  const taken = new Set(data.accounts.map((account) => account.code))
  const numbers = data.accounts.filter((account) => account.kind === 'money' && account.project_id !== null && /^\d+$/.test(account.code)).map((account) => account.code)
  if (numbers.length === 0) return ''
  const longest = Math.max(...numbers.map((code) => code.length))
  let next = Math.max(...numbers.map(Number)) + 1
  while (taken.has(String(next).padStart(longest, '0'))) next += 1
  return String(next).padStart(longest, '0')
}

// A picture of a signature, made small, its white paper made see-through
function signaturePng(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not read the file.'))
    reader.onload = () => {
      const image = new Image()
      image.onerror = () => reject(new Error('Not a picture.'))
      image.onload = () => {
        const canvas = document.createElement('canvas')
        const k = Math.min(1, 600 / image.width, 240 / image.height)
        canvas.width = Math.round(image.width * k)
        canvas.height = Math.round(image.height * k)
        const context = canvas.getContext('2d')!
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        try {
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
          const a = pixels.data
          for (let i = 0; i < a.length; i += 4) if ((a[i] + a[i + 1] + a[i + 2]) / 3 > 200) a[i + 3] = 0
          context.putImageData(pixels, 0, 0)
        } catch {
          // the picture is kept with its paper
        }
        resolve(canvas.toDataURL('image/png'))
      }
      image.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}

type Props = {
  kind: 'invoice' | 'estimate'
  data: BooksData
  // the saved paper being edited; null: a new one
  editing: Paper | null
  defaults: PaperDefaults
  company: PaperCompany
  customers: CustomerRow[]
  // what the screen says under the buttons when the editor opens (after a save: "Saved: NO")
  notice: string
  onSaved: (paper: Paper, message: string) => Promise<void> | void
  onCancel: () => void
  onCustomersChanged: () => Promise<void> | void
  onSignature: (image: string) => void
}

// The editor of an invoice or an estimate, laid out as the paper it makes: every word of the paper is a field.
function PaperEditor({ kind, data, editing, defaults, company, customers, notice, onSaved, onCancel, onCustomersChanged, onSignature }: Props) {
  const word = kind === 'estimate' ? 'Estimate' : 'Invoice'
  // the fields are named by the words beside them, as on the paper (no hidden names)
  const named = useId()
  // the project the books call the office is Nextudio itself, never the project of a paper
  const projects = data.projects.filter((project) => !/^[^,]*office[^,]*$/i.test(project.name))
  const [draft, setDraft] = useState<Draft>(() => draftOf(editing, defaults, projects[0]?.id ?? ''))
  const [message, setMessage] = useState({ text: notice, error: false })
  const [busy, setBusy] = useState('')
  const [customerPanel, setCustomerPanel] = useState<{ name: string; email: string; phone: string; message: string } | null>(null)
  const [projectPanel, setProjectPanel] = useState<{ name: string; type: ProjectType; percent: string; ownAccount: boolean; message: string } | null>(null)
  const [signatureNote, setSignatureNote] = useState('Saved once, used on every invoice, estimate and receipt.')

  const set = <K extends keyof Draft>(name: K, value: Draft[K]) => setDraft((current) => ({ ...current, [name]: value }))
  const field = (name: 'number' | 'date' | 'due' | 'email' | 'po' | 'summary' | 'memo' | 'footer' | 'intro' | 'pterms' | 'tline' | 'notes' | 'excl' | 'crep' | 'ctitle' | 'nrep' | 'ntitle') => ({ value: draft[name], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(name, e.target.value) })
  const setItem = (index: number, change: Partial<ItemDraft>) => setDraft((current) => ({ ...current, items: current.items.map((item, at) => (at === index ? { ...item, ...change } : item)) }))

  const preview = previewOf(draft, editing, kind, company.vatRate, defaults.signature)

  // picking a customer of the list fills in their email, and their project when they have only one
  function pickClient(name: string) {
    const customer = customers.find((row) => same(row.name, name))
    setDraft((current) => {
      const next = { ...current, client: name }
      if (!customer) return next
      if (!current.email && customer.email) next.email = customer.email
      const own = projects.filter((project) => project.client_id === customer.id)
      if (own.length === 1) next.projectId = own[0].id
      return next
    })
  }

  async function saveCustomer() {
    if (!customerPanel) return
    const name = customerPanel.name.trim()
    if (!name) return setCustomerPanel({ ...customerPanel, message: 'Enter the customer.' })
    try {
      const saved = await booksPost<{ name: string; email: string; existed: boolean }>('/papers/customers', { name, email: customerPanel.email.trim(), phone: customerPanel.phone.trim() }, 'Could not save: try again')
      const email = customerPanel.email.trim() || saved.email
      setDraft((current) => ({ ...current, client: saved.name, ...(email ? { email } : {}) }))
      setCustomerPanel(null)
      setMessage({ text: saved.existed ? `Customer already on the list: picked ${saved.name}.` : `Customer saved and picked: ${saved.name}.`, error: false })
      await onCustomersChanged()
    } catch (err) {
      setCustomerPanel({ ...customerPanel, message: 'Could not save: ' + getErrorMessage(err, 'try again') })
    }
  }

  async function saveProject() {
    if (!projectPanel) return
    const name = projectPanel.name.trim()
    const client = draft.client.trim()
    const fail = (text: string) => setProjectPanel({ ...projectPanel, message: text })
    if (!name) return fail('Enter the project name.')
    if (!client) return fail('Pick or add the customer first (Bill to).')
    if (data.projects.some((project) => same(project.name, name))) return fail('A project with that name already exists: pick it from the list.')
    const percent = projectPanel.percent === '' ? 0 : Number(projectPanel.percent)
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) return fail('The fee % must be between 0 and 100.')
    const code = nextAccountCode(data)
    if (projectPanel.ownAccount && !code) return fail('Open the project account on the Projects page: its code cannot be worked out here.')
    const known = customers.find((row) => same(row.name, client))
    try {
      const created = await booksPost<{ project: { id: string } }>(
        '/projects',
        {
          client_id: known ? known.id : null,
          new_client: known ? null : { name: client, email: draft.email.trim() || null, phone: null },
          name,
          start_date: null,
          fee_percent: percent,
          fees_count_as: projectPanel.type === 'design' ? 'design' : 'contracting',
          project_type: projectPanel.type,
          total_fee: null,
          site_account: projectPanel.ownAccount ? { code, name } : null,
        },
        'Could not save: try again'
      )
      await Promise.all([data.reload(), onCustomersChanged()])
      set('projectId', String(created.project.id))
      setProjectPanel(null)
      setMessage({ text: `Project saved and picked: ${name}. It also shows on the Projects page.`, error: false })
    } catch (err) {
      fail('Could not save: ' + getErrorMessage(err, 'try again'))
    }
  }
  const projectId = draft.projectId

  async function uploadSignature(file: File | undefined) {
    if (!file) return
    try {
      const image = await signaturePng(file)
      const saved = await booksPut<{ image: string | null }>('/signature', { image }, "Couldn't save the e-signature.")
      onSignature(saved.image ?? image)
      set('sign', true)
      setSignatureNote('E-signature uploaded and saved. It will be used on every new invoice, estimate and receipt.')
    } catch {
      setSignatureNote("Couldn't save the e-signature.")
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (preview.items.length === 0 || !(preview.total > 0)) return setMessage({ text: 'Add at least one item with a price.', error: true })
    const body = {
      number: draft.number.trim(),
      date: draft.date,
      due: draft.due,
      client: draft.client,
      email: draft.email,
      po: draft.po,
      summary: draft.summary,
      project_id: projects.some((project) => project.id === projectId) ? projectId : null,
      items: preview.items,
      discount: preview.discount,
      memo: draft.memo,
      footer: draft.footer,
      intro: draft.intro,
      pterms: draft.pterms,
      tline: draft.tline,
      notes: draft.notes,
      excl: draft.excl,
      accept: draft.accept,
      crep: draft.crep,
      ctitle: draft.ctitle,
      nrep: draft.nrep,
      ntitle: draft.ntitle,
      sign: draft.sign,
    }
    setBusy('save')
    setMessage({ text: '', error: false })
    try {
      const path = kind === 'estimate' ? '/papers/estimates' : '/papers/invoices'
      const saved = editing ? await booksPut<Paper>(`${path}/${editing.id}`, body, 'try again') : await booksPost<Paper>(path, { ...body, today: localDateString() }, 'try again')
      await onSaved(saved, (editing ? 'Changes saved: ' : 'Saved: ') + saved.number)
    } catch (err) {
      const text = getErrorMessage(err, 'try again')
      // what the paper itself says is shown as it is; anything else is a failed save
      setMessage({ text: /already used\.$|at least one item|customer the invoice is for|already has/.test(text) ? text : 'Could not save: ' + text, error: true })
    } finally {
      setBusy('')
    }
  }

  async function draftPdf() {
    setMessage({ text: 'Making the PDF…', error: false })
    try {
      saveFile(`${preview.number || word} ${fileWords(preview.summary)}.pdf`, await paperPdf(preview, company))
      setMessage({ text: 'PDF saved: ' + preview.number, error: false })
    } catch {
      setMessage({ text: "Couldn't make the PDF here.", error: false })
    }
  }

  const rowsOf = (text: string, least: number, most: number, extra = 0) => Math.min(most, Math.max(least, text.split('\n').length + extra))

  return (
    <div className="card" data-paper-editor={kind}>
      <h2>{editing ? `Edit ${word.toLowerCase()} ${editing.number}` : `New ${word.toLowerCase()}`}</h2>
      <form className={paper.ive} onSubmit={submit} noValidate>
        <div className={paper.iveTop}>
          <div className={paper.iveLogo}><img src={LOGO} alt="Nextudio architects" /></div>
          <div className={paper.iveHd}>
            <input className={paper.iveTitle} value={word} readOnly tabIndex={-1} aria-label="Title" />
            <input className={paper.iveSum} placeholder="Summary (e.g. project name, description of invoice)" {...field('summary')} />
            <div className={paper.iveCo}>
              <b>{company.name}</b>
              {company.lines.map((line, index) => <Fragment key={index}><br />{line}</Fragment>)}
              <br />{company.phone}<br />{company.mobile}<br />{company.web}
            </div>
          </div>
        </div>

        <div className={paper.iveMid}>
          <div className={paper.iveCust}>
            <span className={paper.iveLb} id={`${named}-billto`}>Bill to</span>
            <input list="books-paper-customers" placeholder="Pick or type a customer" aria-labelledby={`${named}-billto`} value={draft.client} onChange={(e) => pickClient(e.target.value)} />
            <datalist id="books-paper-customers">{customers.map((customer) => <option key={customer.id} value={customer.name} />)}</datalist>
            <button type="button" className="btn-sm btn-ghost" onClick={() => setCustomerPanel(customerPanel ? null : { name: draft.client, email: '', phone: '', message: '' })}>+ New customer</button>
            {customerPanel && (
              <div className={paper.iveQa} data-new-customer>
                <b>New customer</b>
                <input placeholder="Customer (business or person)" autoFocus value={customerPanel.name} onChange={(e) => setCustomerPanel({ ...customerPanel, name: e.target.value })} />
                <input type="email" placeholder="Email" value={customerPanel.email} onChange={(e) => setCustomerPanel({ ...customerPanel, email: e.target.value })} />
                <input type="tel" placeholder="Phone / WhatsApp" value={customerPanel.phone} onChange={(e) => setCustomerPanel({ ...customerPanel, phone: e.target.value })} />
                <span><button type="button" className="btn-sm btn-primary" onClick={saveCustomer}>Save customer</button> <button type="button" className="btn-sm btn-ghost" onClick={() => setCustomerPanel(null)}>Cancel</button></span>
                <span className="stat-note">{customerPanel.message}</span>
              </div>
            )}
            <input type="email" placeholder="Email (optional)" {...field('email')} />
            <label className={paper.ivePj}>
              Project (for the books)
              <select
                value={projectPanel ? NEW_PROJECT : projectId}
                onChange={(e) => {
                  if (e.target.value === NEW_PROJECT) return setProjectPanel({ name: '', type: 'design', percent: '', ownAccount: false, message: '' })
                  setProjectPanel(null)
                  set('projectId', e.target.value)
                }}
              >
                {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                <option value={NEW_PROJECT}>+ New project…</option>
              </select>
            </label>
            {projectPanel && (
              <div className={paper.iveQa} data-new-project>
                <b>New project</b>
                <input placeholder="Project name (e.g. Hamra Villa)" autoFocus value={projectPanel.name} onChange={(e) => setProjectPanel({ ...projectPanel, name: e.target.value })} />
                <select aria-label="Project type" value={projectPanel.type} onChange={(e) => setProjectPanel({ ...projectPanel, type: e.target.value as ProjectType })}>
                  {Object.entries(PROJECT_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <input type="number" step="0.1" min="0" max="100" placeholder="Contracting fee % (optional)" value={projectPanel.percent} onChange={(e) => setProjectPanel({ ...projectPanel, percent: e.target.value })} />
                <label className={paper.iveCk}><input type="checkbox" checked={projectPanel.ownAccount} onChange={(e) => setProjectPanel({ ...projectPanel, ownAccount: e.target.checked })} /> Has its own project (site) account</label>
                <span><button type="button" className="btn-sm btn-primary" onClick={saveProject}>Save project</button> <button type="button" className="btn-sm btn-ghost" onClick={() => setProjectPanel(null)}>Cancel</button></span>
                <span className="stat-note">{projectPanel.message}</span>
              </div>
            )}
          </div>
          <dl className={paper.iveMeta}>
            <dt id={`${named}-number`}>{word} number</dt><dd><input required aria-labelledby={`${named}-number`} {...field('number')} /></dd>
            <dt id={`${named}-po`}>P.O./S.O. number</dt><dd><input aria-labelledby={`${named}-po`} {...field('po')} /></dd>
            <dt id={`${named}-date`}>{word} date</dt><dd><input type="date" aria-labelledby={`${named}-date`} {...field('date')} /></dd>
            <dt id={`${named}-due`}>{kind === 'estimate' ? 'Valid until' : 'Payment due'}</dt><dd><input type="date" aria-labelledby={`${named}-due`} {...field('due')} /></dd>
          </dl>
        </div>

        <div className={paper.iveNt}>
          <span className={paper.iveLb} id={`${named}-intro`}>Introduction (shown above the services)</span>
          <textarea rows={3} placeholder="e.g. NEXTUDIO has been appointed to…" aria-labelledby={`${named}-intro`} {...field('intro')} />
        </div>

        <table className={paper.iveTab}>
          <tbody>
            <tr><th>Services</th><th className={paper.iveN} id={`${named}-qty`}>Quantity</th><th className={paper.iveN} id={`${named}-price`}>Unit Price</th><th className={paper.iveC}>VAT {company.vatRate}%</th><th className={paper.iveN}>Amount</th><th></th></tr>
            {draft.items.map((item, index) => (
              <tr key={index} data-item={index}>
                <td>
                  <input placeholder="Service (e.g. Contracting fees)" value={item.service} onChange={(e) => setItem(index, { service: e.target.value })} />
                  <textarea rows={rowsOf(item.description, 2, 8)} placeholder="Description" value={item.description} onChange={(e) => setItem(index, { description: e.target.value })} />
                </td>
                <td className={paper.iveN}><input type="number" step="any" aria-labelledby={`${named}-qty`} value={item.quantity} onChange={(e) => setItem(index, { quantity: e.target.value })} /></td>
                <td className={paper.iveN}><input type="number" step="any" placeholder="0.00" aria-labelledby={`${named}-price`} value={item.unit_price} onChange={(e) => setItem(index, { unit_price: e.target.value })} /></td>
                <td className={paper.iveC}><input type="checkbox" aria-label="Add VAT to this item" checked={item.vat} onChange={(e) => setItem(index, { vat: e.target.checked })} /></td>
                <td className={paper.iveN}>{m2(lineAmount({ quantity: item.quantity === '' ? 1 : item.quantity, unit_price: item.unit_price }))}</td>
                <td>{draft.items.length > 1 && <button type="button" className={paper.iveX} aria-label="Remove item" onClick={() => setDraft((current) => ({ ...current, items: current.items.filter((_, at) => at !== index) }))}>✕</button>}</td>
              </tr>
            ))}
            <tr><td colSpan={6}><button type="button" className={paper.iveAdd} onClick={() => setDraft((current) => ({ ...current, items: [...current.items, blankItem()] }))}>⊕ Add an item</button></td></tr>
          </tbody>
        </table>

        <div className={paper.iveTots}>
          <div><span>Subtotal</span><b data-total="subtotal">{m2(preview.subtotal)}</b></div>
          {draft.showDiscount || Number(draft.discount.amount) ? (
            <div className={paper.iveDisc}>
              <input placeholder="Discount name" autoFocus={draft.showDiscount && !draft.discount.name && !draft.discount.amount} value={draft.discount.name} onChange={(e) => set('discount', { ...draft.discount, name: e.target.value })} />
              <input type="number" step="any" placeholder="0" value={draft.discount.amount} onChange={(e) => set('discount', { ...draft.discount, amount: e.target.value })} />
              <select aria-label="Discount in dollars or percent" value={draft.discount.type} onChange={(e) => set('discount', { ...draft.discount, type: e.target.value === '%' ? '%' : '$' })}><option value="$">$</option><option value="%">%</option></select>
              <b data-total="discount">({m2(preview.discountAmount)})</b>
              <button type="button" className={paper.iveX} aria-label="Remove discount" onClick={() => setDraft((current) => ({ ...current, showDiscount: false, discount: { name: '', amount: '', type: '$' } }))}>✕</button>
            </div>
          ) : (
            <div><span></span><button type="button" className={paper.iveAdd} onClick={() => set('showDiscount', true)}>⊕ Add a discount</button></div>
          )}
          {preview.vat > 0 && <div><span>VAT {company.vatRate}% <small>(VAT no. {company.vatNumber})</small></span><b data-total="vat">{m2(preview.vat)}</b></div>}
          <div className={paper.iveBig}><span>Total (USD)</span><b data-total="total">{m2(preview.total)}</b></div>
          {editing && kind === 'invoice' && <div><span>Payments received</span><b data-total="paid">({m2(preview.paid)})</b></div>}
          {kind === 'invoice' && <div className={paper.iveBig + ' ' + paper.iveDue}><span>Amount Due</span><b data-total="due">{m2(preview.open)}</b></div>}
        </div>

        {(
          [
            ['pterms', 'Payment Terms', 'e.g. 40% down payment upon acceptance…'],
            ['tline', 'Timeline', 'e.g. Site inspections: 4–6 working days…'],
            ['notes', 'Notes', 'e.g. Additional visits will be charged separately…'],
            ['excl', 'Exclusions', 'e.g. Laboratory fees and test reports…'],
          ] as const
        ).map(([name, title, placeholder]) => (
          <div key={name} className={paper.iveNt}>
            <span className={paper.iveLb} id={`${named}-${name}`}>{title}</span>
            <textarea rows={rowsOf(draft[name], 3, 10, 1)} placeholder={placeholder} aria-labelledby={`${named}-${name}`} {...field(name)} />
          </div>
        ))}
        <div className={paper.iveNt}>
          <span className={paper.iveLb} id={`${named}-memo`}>Notes / Terms (bottom, as in Wave)</span>
          <textarea rows={4} aria-labelledby={`${named}-memo`} {...field('memo')} />
        </div>

        <div className={paper.iveNt}>
          <label className={paper.iveCk}><input type="checkbox" checked={draft.accept} onChange={(e) => set('accept', e.target.checked)} /> <b>Add an &quot;Acceptance &amp; Signatures&quot; page</b></label>
          <div className={paper.iveG2}>
            <label>Client representative<input placeholder="Optional" {...field('crep')} /></label>
            <label>Client title / position<input placeholder="Optional" {...field('ctitle')} /></label>
            <label>Nextudio representative<input placeholder={defaults.signer ? `e.g. ${defaults.signer}` : 'Optional'} {...field('nrep')} /></label>
            <label>Nextudio title / position<input placeholder="e.g. Managing Partner" {...field('ntitle')} /></label>
          </div>
          <div className={paper.iveSig}>
            <label className={paper.iveCk}><input type="checkbox" checked={draft.sign} onChange={(e) => set('sign', e.target.checked)} /> Sign for Nextudio with the saved e-signature</label>
            {defaults.signature ? <img src={defaults.signature} alt="Saved e-signature" /> : <span className="stat-note">No e-signature saved yet.</span>}
            <label className="btn-sm btn-ghost" style={{ cursor: 'pointer' }}>Upload e-signature<input type="file" accept="image/*" hidden onChange={(e) => { void uploadSignature(e.target.files?.[0]); e.target.value = '' }} /></label>
            <span className="stat-note" data-signature-note>{signatureNote}</span>
          </div>
        </div>

        <div className={paper.iveNt}>
          <span className={paper.iveLb} id={`${named}-footer`}>Footer</span>
          <input aria-labelledby={`${named}-footer`} {...field('footer')} />
        </div>

        <div className={paper.iveAct}>
          <button type="submit" className="btn-primary" disabled={busy !== ''}>{busy === 'save' && <Spinner />} {editing ? 'Save changes' : `Save ${word.toLowerCase()}`}</button>
          {editing && <button type="button" className="btn-primary btn-ghost" onClick={onCancel}>Cancel</button>}
          <button type="button" className="btn-primary btn-ghost" onClick={draftPdf}>Save as PDF</button>
          <p className={styles.msg + (message.error ? ' ' + styles.msgError : '')} role="status" data-editor-message>{message.text}</p>
        </div>
      </form>
    </div>
  )
}

export default PaperEditor
