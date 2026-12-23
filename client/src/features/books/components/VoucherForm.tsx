import { useEffect, useState } from 'react'
import { PlusIcon, TrashIcon } from '../../../shared/components/icons'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { fetchSigners } from '../../signatures-and-stamps/document-signers-api'
import type { DocumentSigner } from '../../signatures-and-stamps/document-signers-api'
import { photoForReader } from '../../site-accounts/photoForReader'
import { booksGet, booksPost, booksUpload } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import type { BooksData, FeeSettings, Voucher } from '../types'
import PostingLines from './PostingLines'
import SignaturePad from './SignaturePad'

type Item = { description: string; amount: string }
type ReaderForm = { who: string | null; amount: number | null; date: string | null; reference: string | null; note: string | null; unsure: string[] }

// A payment voucher (the company pays someone) or a receipt voucher (someone pays the company). Both sign;
// saving it records the money in the same step.
function VoucherForm({ data, onSaved }: { data: BooksData; onSaved: (voucher: Voucher) => void }) {
  const toast = useToast()
  const [type, setType] = useState<'payment' | 'receipt'>('payment')
  const [date, setDate] = useState(localDateString())
  const [accountId, setAccountId] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [partyName, setPartyName] = useState('')
  const [partyPhone, setPartyPhone] = useState('')
  const [service, setService] = useState('')
  const [items, setItems] = useState<Item[]>([{ description: '', amount: '' }])
  const [otherSignature, setOtherSignature] = useState<string | null>(null)
  const [companySignature, setCompanySignature] = useState<string | null>(null)
  const [companyName, setCompanyName] = useState('')
  const [signerId, setSignerId] = useState('')
  const [signers, setSigners] = useState<DocumentSigner[]>([])
  const [photo, setPhoto] = useState<File | null>(null)
  const [reading, setReading] = useState(false)
  const [readNote, setReadNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // a new pad for each voucher: changing the key empties both
  const [padKey, setPadKey] = useState(0)

  useEffect(() => {
    fetchSigners().then((list) => setSigners(list.filter((signer) => signer.is_active && signer.data_uri))).catch(() => undefined)
    // the company signature saved once in settings is filled in by itself
    booksGet<FeeSettings>('/settings').then((settings) => settings.default_signer_id && setSignerId((current) => current || settings.default_signer_id!)).catch(() => undefined)
  }, [])

  const direction = type === 'payment' ? 'out' : 'in'
  const places = data.accounts.filter((a) => a.kind === 'money' && a.is_active)
  const categories = data.categories.filter((c) => c.direction === direction && c.is_active)
  const category = categories.find((c) => c.id === categoryId) ?? null
  const place = places.find((a) => a.id === accountId) ?? null
  const project = data.projects.find((p) => p.id === projectId) ?? null
  const wantsProject = category !== null && (category.needs_project || category.to_project_account)
  const total = items.reduce((sum, item) => sum + (Number(item.amount) > 0 ? Math.round(Number(item.amount) * 100) : 0), 0) / 100

  const other = category?.to_project_account
    ? { code: 'Project account', name: project ? `Client money: ${project.name}` : 'choose the project' }
    : { code: category?.account_code ?? '', name: category?.account_name ?? '' }
  const posting = place && category && total > 0
    ? type === 'receipt'
      ? [{ side: 'Dr' as const, code: place.code, name: place.name, amount: total }, { side: 'Cr' as const, ...other, amount: total }]
      : [{ side: 'Dr' as const, ...other, amount: total }, { side: 'Cr' as const, code: place.code, name: place.name, amount: total }]
    : []

  const setItem = (index: number, patch: Partial<Item>) => setItems((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)))

  // The existing receipt reader fills what it can from the photo. Everything stays editable, and both still sign.
  async function readPhoto() {
    if (!photo) return
    setReading(true)
    setReadNote('')
    try {
      const form = await booksUpload<ReaderForm>('/reader', await photoForReader(photo), 'Could not read the photo.')
      if (form.who) setPartyName(form.who)
      if (form.date) setDate(form.date)
      if (form.note) setService(form.note)
      if (form.amount) setItems([{ description: form.note ?? 'As per the attached paper', amount: String(form.amount) }])
      setReadNote(form.unsure.length > 0 ? `Read from the photo. Please check: ${form.unsure.join(', ')}.` : 'Read from the photo. Check it before saving.')
    } catch (err) {
      setReadNote(getErrorMessage(err, 'Could not read the photo. Type the details.'))
    } finally {
      setReading(false)
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    const kept = items.filter((item) => item.description.trim() || item.amount)
    if (!accountId) return setError('Choose the account.')
    if (!categoryId) return setError('Choose the category.')
    if (wantsProject && !projectId) return setError('Choose the project.')
    if (!partyName.trim()) return setError(type === 'payment' ? 'Enter who is being paid.' : 'Enter who is paying.')
    if (kept.length === 0 || kept.some((item) => !item.description.trim() || !(Number(item.amount) > 0))) return setError('Each item needs a description and an amount greater than 0.')
    if (!otherSignature) return setError(`${partyName.trim()} must sign on the pad.`)
    if (!signerId && !companySignature) return setError('The company must sign too: on the pad, or with a stored signature.')
    if (!signerId && !companyName.trim()) return setError('Enter who signed for the company.')
    setSaving(true)
    try {
      let voucher = await booksPost<Voucher>('/vouchers', {
        voucher_type: type,
        entry_date: date,
        money_account_id: accountId,
        category_id: categoryId,
        project_id: projectId || null,
        party_name: partyName,
        party_phone: partyPhone || null,
        service: service || null,
        items: kept.map((item) => ({ description: item.description, amount: Number(item.amount) })),
        other_party_signature: otherSignature,
        company_signer_id: signerId || null,
        company_signature: signerId ? null : companySignature,
        company_signer_name: signerId ? null : companyName,
      }, 'Could not save the voucher.')
      if (photo) {
        // the voucher and its money are saved; a photo that fails to attach can be added again from the list
        try {
          voucher = await booksUpload<Voucher>(`/vouchers/${voucher.id}/photo`, photo)
        } catch (err) {
          toast.error(getErrorMessage(err, 'The voucher is saved, but its photo was not.'))
        }
      }
      toast.success(`${voucher.voucher_number} saved, and its money recorded.`)
      setPartyName('')
      setPartyPhone('')
      setService('')
      setItems([{ description: '', amount: '' }])
      setOtherSignature(null)
      setCompanySignature(null)
      setPhoto(null)
      setReadNote('')
      setPadKey((key) => key + 1)
      onSaved(voucher)
    } catch (err) {
      const message = getErrorMessage(err, 'Could not save the voucher.')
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
          Voucher
          <select value={type} onChange={(e) => { setType(e.target.value as 'payment' | 'receipt'); setCategoryId('') }}>
            <option value="payment">Payment voucher (we pay)</option>
            <option value="receipt">Receipt voucher (we receive)</option>
          </select>
        </label>
        <label className="form-field">
          Date
          <input type="date" value={date} max={localDateString()} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="form-field">
          {type === 'payment' ? 'Paid from' : 'Received in'}
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Select an account</option>
            {places.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label className="form-field">
          Category
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Select a category</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      </div>
      <div className="form-grid">
        <label className="form-field">
          {type === 'payment' ? 'Paid to' : 'Received from'}
          <input value={partyName} onChange={(e) => setPartyName(e.target.value)} />
        </label>
        <label className="form-field">
          Their phone (optional, for WhatsApp)
          <input value={partyPhone} onChange={(e) => setPartyPhone(e.target.value)} placeholder="+961 ..." />
        </label>
        <label className="form-field">
          Project {wantsProject ? '' : '(optional)'}
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">{wantsProject ? 'Select a project' : 'No project'}</option>
            {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="form-field">
          What it is for (optional)
          <input value={service} onChange={(e) => setService(e.target.value)} />
        </label>
      </div>

      <label className="form-field">
        Photo of the paper (optional)
        <input type="file" accept="image/*,application/pdf" onChange={(e) => { setPhoto(e.target.files?.[0] ?? null); setReadNote('') }} />
      </label>
      {photo && (
        <div className={styles.inlineActions}>
          <button type="button" className="btn-sm btn-ghost" disabled={reading} onClick={readPhoto}>{reading && <Spinner />} Read the photo</button>
          {readNote && <span className="stat-note">{readNote}</span>}
        </div>
      )}

      <h3>Items</h3>
      {items.map((item, index) => (
        <div className={styles.itemRow} key={index}>
          <input aria-label="Item description" placeholder="Description" value={item.description} onChange={(e) => setItem(index, { description: e.target.value })} />
          <input aria-label="Item amount" type="number" min="0" step="0.01" placeholder="Amount" value={item.amount} onChange={(e) => setItem(index, { amount: e.target.value })} />
          <button type="button" className="btn-sm btn-ghost" aria-label="Remove item" disabled={items.length === 1} onClick={() => setItems((current) => current.filter((_, i) => i !== index))}><TrashIcon /></button>
        </div>
      ))}
      <div className={styles.inlineActions}>
        <button type="button" className="btn-sm btn-ghost" onClick={() => setItems((current) => [...current, { description: '', amount: '' }])}><PlusIcon /> Add item</button>
        <strong>Total: {money(total)}</strong>
      </div>

      <div className={styles.signGrid}>
        <div>
          <h3>{type === 'payment' ? 'Received by' : 'Paid by'}: {partyName || 'the other party'}</h3>
          <SignaturePad key={`other-${padKey}`} label="Sign here" onChange={setOtherSignature} />
        </div>
        <div>
          <h3>For the company</h3>
          <label className="form-field">
            Signature
            <select value={signerId} onChange={(e) => setSignerId(e.target.value)}>
              <option value="">Sign on the pad</option>
              {signers.map((signer) => <option key={signer.id} value={signer.id}>{signer.display_name} (stored signature)</option>)}
            </select>
          </label>
          {!signerId && (
            <>
              <SignaturePad key={`company-${padKey}`} label="Sign here" onChange={setCompanySignature} />
              <label className="form-field">
                Signed by
                <input value={companyName} onChange={(e) => setCompanyName(e.target.value)} />
              </label>
            </>
          )}
        </div>
      </div>

      <PostingLines rows={posting} title="Saving this voucher will post" />
      <div className="edit-actions">
        <button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Save voucher</button>
      </div>
      {error && <p className="error-message">{error}</p>}
    </form>
  )
}

export default VoucherForm
