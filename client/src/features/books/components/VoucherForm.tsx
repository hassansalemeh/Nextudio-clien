import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import Spinner from '../../../shared/components/Spinner'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { photoForReader } from '../../site-accounts/photoForReader'
import { booksGet, booksPost, booksPut, booksUpload } from '../api'
import styles from '../Books.module.css'
import { dayName, money } from '../format'
import { dayAfter } from '../listTools'
import { moneyAccounts, payWay, hasOfficeProject, pickerProjects, safeOf, siteCost } from '../moneyAccounts'
import type { BooksData, CompanyDetails, Locks, ReceiptFormInfo, SupplierRow, Voucher } from '../types'
import ReceiptPaper from './ReceiptPaper'
import SignaturePad from './SignaturePad'
import type { SignaturePadHandle } from './SignaturePad'

type Item = { description: string; amount: string }
type ReaderForm = { who: string | null; amount: number | null; date: string | null; reference: string | null; note: string | null; unsure: string[] }

// "Make receipt" on money that is already in the books: the form opens filled in, and saving only attaches the paper
export type Prefill = {
  entryIds: string[]
  kind: 'in' | 'out'
  transfer: boolean
  date: string
  projectId: string | null
  party: string
  accountId: string | null
  categoryId: string | null
  categoryName: string | null
  // how the list names the line's type, when that is not the name of its category (a line of the imported books)
  typeName?: string | null
  items: Item[]
  // the money already in the books, which the lines must add up to
  total: number
  // how many lines of the books this one receipt is for (1: a single line)
  combined: number
  dates: string[]
  // a line of the imported closed books (said as "line"; a line typed after is an "entry")
  imported: boolean
}

// what a receipt can be for
const SERVICES = ['Design sub-consultant', 'Contractor / site works', 'Permits and municipality', "Engineers' syndicate (OEA)", 'Topography and surveys', 'Printing', 'Supplies and materials', 'Transport', 'Labour', 'Tips and small payments', 'Rent and utilities', 'Client payment (fees)', 'Other']
const CLIENT_PAYMENT = 'Client payment (fees)'
// the Books category each service goes to, when the books have a category of that name
const SERVICE_CATEGORY: Record<string, string> = {
  'Design sub-consultant': 'Design sub-consultants',
  'Contractor / site works': 'Site cost (paid from a project account)',
  'Permits and municipality': 'Cost paid for a client (to be paid back)',
  "Engineers' syndicate (OEA)": 'Cost paid for a client (to be paid back)',
  'Topography and surveys': 'Cost paid for a client (to be paid back)',
  Printing: 'Printing and office supplies',
  'Supplies and materials': 'Printing and office supplies',
  Transport: 'Petty cash and hospitality',
  Labour: 'Cleaning, labour and maintenance',
  'Tips and small payments': 'Miscellaneous Nextudio expenses',
  'Rent and utilities': 'Office rent',
  [CLIENT_PAYMENT]: 'Design fee',
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

type Props = {
  data: BooksData
  company: CompanyDetails | null
  prefill: Prefill | null
  // the saved receipt shown in place of the preview (after saving, or opened from the list)
  shown: ReactNode | null
  onSaved: (voucher: Voucher) => void
}

// A signed receipt: a payment voucher (Nextudio pays someone) or a receipt voucher (someone pays Nextudio). The
// other party signs, Nextudio's saved signature is filled in, and saving it records the money in the same step
// (or, for money already in the books, only attaches the paper). Beside the form: the receipt as it will read.
function VoucherForm({ data, company, prefill, shown, onSaved }: Props) {
  const today = localDateString()
  const [kind, setKind] = useState<'out' | 'in'>(prefill?.kind ?? 'out')
  const [date, setDate] = useState(prefill?.date ?? '')
  const [accountId, setAccountId] = useState(prefill?.accountId ?? '')
  const [categoryId, setCategoryId] = useState(prefill?.categoryId ?? '')
  const [projectId, setProjectId] = useState(prefill?.projectId ?? '')
  const [partyName, setPartyName] = useState(prefill?.party ?? '')
  const [partyPhone, setPartyPhone] = useState('')
  const [service, setService] = useState(prefill?.kind === 'in' ? CLIENT_PAYMENT : SERVICES[0])
  const [items, setItems] = useState<Item[]>(prefill?.items ?? [{ description: '', amount: '' }])
  const [otherSignature, setOtherSignature] = useState<string | null>(null)
  const [otherName, setOtherName] = useState('')
  const [companySignature, setCompanySignature] = useState<string | null>(null)
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([])
  const [info, setInfo] = useState<ReceiptFormInfo | null>(null)
  const [savedSignature, setSavedSignature] = useState<string | null>(null)
  const [locks, setLocks] = useState<Locks | null>(null)
  const [photo, setPhoto] = useState<File | null>(null)
  const [reading, setReading] = useState(false)
  const [photoNote, setPhotoNote] = useState('')
  const [signatureNote, setSignatureNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean }>({ text: '', error: false })
  const otherPad = useRef<SignaturePadHandle | null>(null)
  const companyPad = useRef<SignaturePadHandle | null>(null)

  useEffect(() => {
    booksGet<{ suppliers: SupplierRow[] }>('/suppliers').then((r) => setSuppliers(r.suppliers.filter((s) => s.is_active))).catch(() => undefined)
    booksGet<Locks>('/locks').then(setLocks).catch(() => undefined)
    booksGet<ReceiptFormInfo>('/receipt-form').then((form) => {
      setInfo(form)
      setSavedSignature(form.saved_signature)
      // Nextudio's saved signature is filled in on every new receipt
      if (form.saved_signature) companyPad.current?.draw(form.saved_signature)
    }).catch(() => undefined)
  }, [])

  const places = moneyAccounts(data.accounts)
  const projects = pickerProjects(data.projects)
  // the site cost is offered once, under the name the older lines give it; a line of the books keeps its own
  const { site, twin } = siteCost(data.categories)
  const hidden = !site || !twin ? null : prefill?.categoryId === twin.id ? site.id : twin.id
  const allCategories = data.categories.filter((c) => c.direction === kind && c.is_active && c.id !== hidden).map((c) => (twin && c.id === site?.id ? { ...c, name: twin.name } : c))
  // a line of the books keeps its own type, also when that type is no longer offered
  const categories = prefill?.categoryId && prefill.categoryName && allCategories.length > 0 && !allCategories.some((c) => c.id === prefill.categoryId) ? [...allCategories, { ...allCategories[0], id: prefill.categoryId, name: prefill.categoryName }] : allCategories
  // a line that reads by a type of its own keeps it: the picker shows that name, for the category the line is in
  const ownType = prefill?.typeName && !categories.some((c) => c.name === prefill.typeName) ? prefill.typeName : null
  const serviceCategory = (name: string) => categories.find((c) => c.name === SERVICE_CATEGORY[name]) ?? null
  const category = categories.find((c) => c.id === categoryId) ?? serviceCategory(service) ?? categories[0] ?? null
  const place = places.find((a) => a.id === accountId) ?? safeOf(data.accounts) ?? places[0] ?? null
  const noProject = !hasOfficeProject(projects)
  const project = projects.find((p) => p.id === projectId) ?? (noProject ? null : projects[0]) ?? null
  // the first open day: dates before it are locked
  const start = locks?.locked_through ? dayAfter(locks.locked_through) : ''
  const day = date || (start && today < start ? start : today)
  const kept = items.filter((item) => item.description.trim() || Number(item.amount))
  const total = Math.round(kept.reduce((sum, item) => sum + (Number(item.amount) || 0), 0) * 100) / 100
  const supplier = suppliers.find((s) => same(s.name, partyName)) ?? null

  const other = !category ? '' : category.to_project_account ? `Project account: client money${project ? ` of ${project.name}` : ''}` : `${category.account_code ?? ''} ${category.account_name ?? ''}`.trim()
  const mine = place ? `${place.code} ${place.name}` : ''
  const post = total > 0 && place && category ? `Debit ${kind === 'in' ? mine : other}, credit ${kind === 'in' ? other : mine} · ${money(total)}` : 'enter the lines'
  const number = (kind === 'in' ? info?.next_receipt_number : info?.next_payment_number) ?? ''

  const setItem = (index: number, patch: Partial<Item>) => setItems((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)))

  function pickKind(next: 'out' | 'in') {
    setKind(next)
    setCategoryId('')
    if (next === 'in') setService(CLIENT_PAYMENT)
  }

  function pickService(name: string) {
    setService(name)
    const match = serviceCategory(name)
    if (match && !prefill) setCategoryId(match.id)
  }

  function pickParty(name: string) {
    setPartyName(name)
    const match = suppliers.find((s) => same(s.name, name))
    if (match?.phone && !partyPhone) setPartyPhone(match.phone)
  }

  function pickPhoto(file: File | null) {
    setPhoto(file)
    setPhotoNote(file ? `Photo attached: ${file.name}${info?.reader_enabled ? '' : " (reading photos isn't available here, fill the form by hand)"}` : '')
  }

  // The receipt reader fills what it can from the photo. Everything stays editable, and the other party still signs.
  async function readPhoto() {
    if (!photo) return
    setReading(true)
    setPhotoNote('Reading the receipt…')
    try {
      const form = await booksUpload<ReaderForm>('/reader', await photoForReader(photo), 'Could not read the scan.')
      if (form.who) setPartyName(form.who)
      if (form.date && (!start || form.date >= start) && !prefill) setDate(form.date)
      if (form.amount && !prefill) setItems([{ description: form.note ?? '', amount: String(form.amount) }])
      setPhotoNote('Filled from the photo. Check every field before saving.')
    } catch {
      setPhotoNote("Couldn't read it. Fill the form by hand.")
    } finally {
      setReading(false)
    }
  }

  function fillSaved() {
    if (!savedSignature) return setSignatureNote('No saved signature yet: upload one or sign and press Save this as my signature.')
    setSignatureNote('')
    companyPad.current?.draw(savedSignature)
  }

  async function keepSignature(done: string) {
    const image = companyPad.current?.dataUrl() ?? null
    if (!image) return setSignatureNote('Sign in the Nextudio box first.')
    try {
      const saved = await booksPut<{ image: string | null }>('/signature', { image }, "Couldn't save the signature.")
      setSavedSignature(saved.image)
      setSignatureNote(done)
    } catch {
      setSignatureNote("Couldn't save the signature.")
    }
  }

  function uploadSignature(file: File | null) {
    if (!file) return
    const reader = new FileReader()
    reader.onload = async () => {
      await companyPad.current?.draw(String(reader.result))
      await keepSignature('Signature uploaded and saved. It will be filled in on every new receipt.')
    }
    reader.readAsDataURL(file)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    const fail = (text: string) => setMessage({ text, error: true })
    if (!day) return fail('Pick a date.')
    if (!prefill && start && day < start) return fail(`Dates before ${dayName(start)} are locked.`)
    if (!prefill && (locks?.months ?? []).some((m) => m.month === day.slice(0, 7))) return fail('That month is locked.')
    if (!partyName.trim()) return fail('Enter who is paid or who paid.')
    if (!(total > 0)) return fail('Add at least one line with an amount.')
    const signature = otherPad.current?.dataUrl() ?? null
    if (!signature) return fail(`The ${kind === 'in' ? 'client' : 'supplier'} must sign first.`)
    if (prefill && Math.abs(total - prefill.total) > 0.005) return fail(`The lines must add up to ${money(prefill.total)}, the amount already in the books.`)
    if (!place || !category) return fail('Choose the account and the Books category.')
    const lines = kept.filter((item) => Number(item.amount) > 0).map((item) => ({ description: item.description.trim() || service, amount: Number(item.amount) }))
    const signing = { other_party_signature: signature, other_party_signer_name: otherName.trim() || null, company_signature: companyPad.current?.dataUrl() ?? null }
    setSaving(true)
    setMessage({ text: '', error: false })
    try {
      let voucher: Voucher
      if (prefill) {
        voucher = await booksPost<Voucher>('/vouchers/for-entries', { entry_ids: prefill.entryIds, items: lines, project_id: project?.id ?? null, party_name: partyName.trim(), party_phone: partyPhone.trim() || null, service, ...signing }, 'try again')
      } else {
        voucher = await booksPost<Voucher>('/vouchers', {
          voucher_type: kind === 'out' ? 'payment' : 'receipt',
          entry_date: day,
          money_account_id: place.id,
          category_id: category.id,
          project_id: project?.id ?? null,
          supplier_id: kind === 'out' ? supplier?.id ?? null : null,
          party_name: partyName.trim(),
          party_phone: partyPhone.trim() || null,
          service,
          items: lines,
          ...signing,
        }, 'try again')
      }
      if (photo) {
        // the receipt is saved; a photo that fails to attach does not undo it
        const saved = voucher
        voucher = await booksUpload<Voucher>(`/vouchers/${saved.id}/photo`, photo).catch(() => saved)
      }
      setMessage({
        text: !prefill ? 'Saved and recorded in the books.' : prefill.combined > 1 ? `Saved: one receipt for ${prefill.combined} payments, attached to each of them in the books.` : prefill.imported ? 'Saved and attached to the line in the books.' : 'Saved and attached to the entry in the books.',
        error: false,
      })
      onSaved(voucher)
    } catch (err) {
      fail(`Could not save: ${getErrorMessage(err, 'try again')}`)
    } finally {
      setSaving(false)
    }
  }

  const fixed = prefill !== null
  const prefillNote = !prefill ? '' : prefill.combined > 1
    ? `One receipt for ${prefill.combined} payments in, total ${money(prefill.total)} (${prefill.dates.join(', ')}). They are already in the books, so saving only attaches the signed receipt to each of them.`
    : `Receipt for the ${prefill.kind === 'in' ? 'money in' : prefill.transfer ? 'transfer' : 'money out'} of ${money(prefill.total)} on ${prefill.date}. It is already in the books, so saving only attaches the signed receipt.`

  return (
    <div className={styles.grid2}>
      <div className="card">
        <form className={styles.form} onSubmit={submit} noValidate data-receipt-form>
          {prefillNote && <p className={`stat-note ${styles.wide}`} data-receipt-note>{prefillNote}</p>}
          <label>
            Kind
            <select value={kind} disabled={fixed} onChange={(e) => pickKind(e.target.value as 'out' | 'in')}>
              <option value="out">Money out: payment voucher</option>
              <option value="in">Money in: receipt voucher</option>
            </select>
          </label>
          <label>
            Date
            <input type="date" value={day} min={start || undefined} disabled={fixed} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label>
            Project
            <select value={project?.id ?? ''} onChange={(e) => setProjectId(e.target.value)}>
              {noProject && <option value="">No project</option>}
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>
            {kind === 'out' ? 'Paid to (supplier)' : 'Received from (client)'}
            <input value={partyName} list="books-receipt-parties" placeholder="Name" onChange={(e) => pickParty(e.target.value)} />
            <datalist id="books-receipt-parties">{suppliers.map((s) => <option key={s.id} value={s.name} />)}</datalist>
          </label>
          <label>
            WhatsApp number
            <input type="tel" value={partyPhone} placeholder="e.g. 03 123 456" onChange={(e) => setPartyPhone(e.target.value)} />
          </label>
          <label>
            Type of service
            <select value={service} onChange={(e) => pickService(e.target.value)}>
              {SERVICES.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label>
            Paid from / into
            <select value={place?.id ?? ''} disabled={fixed} onChange={(e) => setAccountId(e.target.value)}>
              {places.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label>
            Books category
            <select value={ownType ? 'own' : (category?.id ?? '')} disabled={fixed} onChange={(e) => setCategoryId(e.target.value)}>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              {ownType && <option value="own">{ownType}</option>}
            </select>
          </label>

          <div className={styles.wide}>
            <h3>What is being paid for</h3>
            {items.map((item, index) => (
              <div className={styles.lineRow} key={index}>
                <input aria-label="Line description" placeholder="Description" value={item.description} onChange={(e) => setItem(index, { description: e.target.value })} />
                <input aria-label="Line amount" type="number" min="0" step="0.01" placeholder="Amount" value={item.amount} onChange={(e) => setItem(index, { amount: e.target.value })} />
                <button type="button" className="btn-sm btn-ghost" onClick={() => setItems((current) => current.filter((_, i) => i !== index))}>Remove</button>
              </div>
            ))}
            <button type="button" className="btn-sm btn-ghost" onClick={() => setItems((current) => [...current, { description: '', amount: '' }])}>Add a line</button>
          </div>

          <div className={styles.wide}>
            <h3>Scan a paper receipt (optional)</h3>
            <input type="file" accept="image/*" capture="environment" title="Photo of the paper receipt" onChange={(e) => pickPhoto(e.target.files?.[0] ?? null)} />
            <p className="stat-note" data-photo-note>{photoNote}</p>
            {/* there, and kept back until a photo is attached and the company has the reader switched on */}
            <button type="button" className="btn-sm btn-ghost" hidden={!photo || !info?.reader_enabled} style={!photo || !info?.reader_enabled ? { display: 'none' } : undefined} disabled={reading} onClick={readPhoto}>{reading && <Spinner />} Read it and fill the form</button>
          </div>

          <div className={styles.wide}>
            <h3>{kind === 'out' ? 'Supplier signature' : 'Client signature'}</h3>
            <SignaturePad ref={otherPad} label="Signature pad: sign with a finger or pen" onChange={setOtherSignature} />
            <label style={{ marginTop: 6 }}>
              Name of the person signing
              <input value={otherName} placeholder="Name" onChange={(e) => setOtherName(e.target.value)} />
            </label>
            <button type="button" className="btn-sm btn-ghost" onClick={() => otherPad.current?.clear()}>Clear</button>
          </div>

          <div className={styles.wide}>
            <h3>Nextudio signature</h3>
            <SignaturePad ref={companyPad} label="Signature pad for Nextudio" onChange={setCompanySignature} />
            <div className={styles.sigButtons}>
              <button type="button" className="btn-sm btn-ghost" onClick={() => companyPad.current?.clear()}>Clear</button>
              <button type="button" className="btn-sm btn-ghost" onClick={fillSaved}>Use my saved signature</button>
              <label className={`btn-sm btn-ghost ${styles.fileButton}`}>
                Upload signature image
                <input type="file" accept="image/*" hidden data-signature-file onChange={(e) => { uploadSignature(e.target.files?.[0] ?? null); e.target.value = '' }} />
              </label>
              <button type="button" className="btn-sm btn-ghost" onClick={() => keepSignature('Saved. It will be filled in on every new receipt.')}>Save this as my signature</button>
            </div>
            <p className="stat-note" data-signature-note>{signatureNote}</p>
          </div>

          <p className={styles.post}>Total {money(total)} · will post: {post}</p>
          <button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Save receipt</button>
          <p className={`${styles.msg} ${message.error ? styles.msgError : ''}`} role="alert" data-receipt-message>{message.text}</p>
        </form>
      </div>

      <div>
        <div className="card" data-receipt-view>
          {shown ?? (
            <>
              <h2>Receipt preview</h2>
              <ReceiptPaper
                data={{ kind, transfer: prefill?.transfer ?? false, number, date: day, project: project?.name ?? '', party: partyName.trim(), phone: partyPhone.trim(), service, way: payWay(place, data.accounts), items: kept.map((item) => ({ description: item.description.trim(), amount: Number(item.amount) || 0 })), total, signerName: otherName.trim() }}
                company={company}
                otherSignature={otherSignature}
                companySignature={companySignature}
              />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default VoucherForm
