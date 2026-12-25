import { useEffect, useState } from 'react'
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
import type { BooksData, CompanyDetails, FeeSettings, SupplierRow, Voucher } from '../types'
import SignaturePad from './SignaturePad'

type Item = { description: string; amount: string }
type ReaderForm = { who: string | null; amount: number | null; date: string | null; reference: string | null; note: string | null; unsure: string[] }

// what a receipt can be for
const SERVICES = ['Design sub-consultant', 'Contractor / site works', 'Permits and municipality', "Engineers' syndicate (OEA)", 'Topography and surveys', 'Printing', 'Supplies and materials', 'Transport', 'Labour', 'Tips and small payments', 'Rent and utilities', 'Client payment (fees)', 'Other']

const longDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' })
const cash = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// A signed receipt: a payment voucher (Nextudio pays someone) or a receipt voucher (someone pays Nextudio). Both
// sign, and saving it records the money in the same step. Beside the form: the receipt as it will read.
function VoucherForm({ data, onSaved }: { data: BooksData; onSaved: (voucher: Voucher) => void }) {
  const toast = useToast()
  const [kind, setKind] = useState<'out' | 'in'>('out')
  const [date, setDate] = useState(localDateString())
  const [accountId, setAccountId] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [partyName, setPartyName] = useState('')
  const [partyPhone, setPartyPhone] = useState('')
  const [service, setService] = useState(SERVICES[0])
  const [items, setItems] = useState<Item[]>([{ description: '', amount: '' }])
  const [otherSignature, setOtherSignature] = useState<string | null>(null)
  const [otherName, setOtherName] = useState('')
  const [companySignature, setCompanySignature] = useState<string | null>(null)
  const [companyName, setCompanyName] = useState('')
  // the saved signature used for Nextudio (empty: signed on the pad)
  const [signerId, setSignerId] = useState('')
  const [savedSignerId, setSavedSignerId] = useState('')
  const [signers, setSigners] = useState<DocumentSigner[]>([])
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([])
  const [company, setCompany] = useState<CompanyDetails | null>(null)
  const [photo, setPhoto] = useState<File | null>(null)
  const [reading, setReading] = useState(false)
  const [readNote, setReadNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  // a new pad for each receipt: changing the key empties both
  const [padKey, setPadKey] = useState(0)

  useEffect(() => {
    fetchSigners().then((list) => setSigners(list.filter((signer) => signer.is_active && signer.data_uri))).catch(() => undefined)
    // Nextudio's signature saved once in settings is used by itself
    booksGet<FeeSettings>('/settings').then((settings) => {
      if (!settings.default_signer_id) return
      setSavedSignerId(settings.default_signer_id)
      setSignerId((current) => current || settings.default_signer_id!)
    }).catch(() => undefined)
    booksGet<{ suppliers: SupplierRow[] }>('/suppliers').then((r) => setSuppliers(r.suppliers.filter((s) => s.is_active))).catch(() => undefined)
    booksGet<CompanyDetails>('/company').then(setCompany).catch(() => undefined)
  }, [])

  const places = data.accounts.filter((a) => a.kind === 'money' && a.is_active)
  const own = places.filter((a) => a.project_id === null)
  const categories = data.categories.filter((c) => c.direction === kind && c.is_active)
  const category = categories.find((c) => c.id === categoryId) ?? categories[0] ?? null
  const place = places.find((a) => a.id === accountId) ?? own.find((a) => a.money_type === 'cash') ?? own[0] ?? null
  const project = data.projects.find((p) => p.id === projectId) ?? null
  const wantsProject = category !== null && (category.needs_project || category.to_project_account)
  const total = items.reduce((sum, item) => sum + (Number(item.amount) > 0 ? Math.round(Number(item.amount) * 100) : 0), 0) / 100
  const supplier = kind === 'out' ? suppliers.find((s) => s.name.trim().toLowerCase() === partyName.trim().toLowerCase()) ?? null : null
  const signer = signers.find((s) => s.id === signerId) ?? null
  const savedSigner = signers.find((s) => s.id === savedSignerId) ?? (signers.length === 1 ? signers[0] : null)
  const clients = [...new Set(data.projects.map((p) => p.client_name).filter(Boolean))].sort()

  const other = !category ? '' : category.to_project_account ? `Project account: client money${project ? ` of ${project.name}` : ''}` : `${category.account_code ?? ''} ${category.account_name ?? ''}`.trim()
  const mine = place ? `${place.code} ${place.name}` : ''
  const post = total > 0 && place && category ? `Debit ${kind === 'in' ? mine : other}, credit ${kind === 'in' ? other : mine} · ${money(total)}` : 'enter the lines'
  const way = !place ? '' : place.money_type === 'cash' ? 'cash' : place.money_type === 'bank' ? `bank transfer (${place.name})` : place.name

  const setItem = (index: number, patch: Partial<Item>) => setItems((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)))

  function pickParty(name: string) {
    setPartyName(name)
    const match = kind === 'out' ? suppliers.find((s) => s.name.trim().toLowerCase() === name.trim().toLowerCase()) : null
    if (match?.phone && !partyPhone) setPartyPhone(match.phone)
  }

  // The receipt reader fills what it can from the scan. Everything stays editable, and both still sign.
  async function readPhoto() {
    if (!photo) return
    setReading(true)
    setReadNote('')
    try {
      const form = await booksUpload<ReaderForm>('/reader', await photoForReader(photo), 'Could not read the scan.')
      if (form.who) setPartyName(form.who)
      if (form.date) setDate(form.date)
      if (form.amount) setItems([{ description: form.note ?? 'As per the attached paper', amount: String(form.amount) }])
      setReadNote(form.unsure.length > 0 ? `Read from the scan. Please check: ${form.unsure.join(', ')}.` : 'Read from the scan. Check it before saving.')
    } catch (err) {
      setReadNote(getErrorMessage(err, 'Could not read the scan. Type the details.'))
    } finally {
      setReading(false)
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    const kept = items.filter((item) => item.description.trim() || item.amount)
    if (!place) return setMessage('Choose the account.')
    if (!category) return setMessage('Choose the Books category.')
    if (wantsProject && !projectId) return setMessage('Choose the project.')
    if (!partyName.trim()) return setMessage(kind === 'out' ? 'Enter who is being paid.' : 'Enter who is paying.')
    if (kept.length === 0 || kept.some((item) => !item.description.trim() || !(Number(item.amount) > 0))) return setMessage('Each line needs a description and an amount greater than 0.')
    if (!otherSignature) return setMessage(`${otherName.trim() || partyName.trim()} must sign on the pad.`)
    if (!signerId && !companySignature) return setMessage('Nextudio must sign too: on the pad, or with the saved signature.')
    if (!signerId && !companyName.trim()) return setMessage('Enter who signed for Nextudio.')
    setSaving(true)
    try {
      let voucher = await booksPost<Voucher>('/vouchers', {
        voucher_type: kind === 'out' ? 'payment' : 'receipt',
        entry_date: date,
        money_account_id: place.id,
        category_id: category.id,
        project_id: projectId || null,
        supplier_id: supplier?.id ?? null,
        party_name: partyName,
        party_phone: partyPhone || null,
        service: service || null,
        items: kept.map((item) => ({ description: item.description, amount: Number(item.amount) })),
        other_party_signature: otherSignature,
        other_party_signer_name: otherName.trim() || null,
        company_signer_id: signerId || null,
        company_signature: signerId ? null : companySignature,
        company_signer_name: signerId ? null : companyName,
      }, 'Could not save the receipt.')
      if (photo) {
        // the receipt and its money are saved; a scan that fails to attach is said, not hidden
        try {
          voucher = await booksUpload<Voucher>(`/vouchers/${voucher.id}/photo`, photo)
        } catch (err) {
          toast.error(getErrorMessage(err, 'The receipt is saved, but its scan was not.'))
        }
      }
      toast.success(`${voucher.voucher_number} saved, and its money recorded.`)
      setPartyName('')
      setPartyPhone('')
      setOtherName('')
      setItems([{ description: '', amount: '' }])
      setOtherSignature(null)
      setCompanySignature(null)
      setPhoto(null)
      setReadNote('')
      setPadKey((key) => key + 1)
      onSaved(voucher)
    } catch (err) {
      const text = getErrorMessage(err, 'Could not save the receipt.')
      setMessage(text)
      toast.error(text)
    } finally {
      setSaving(false)
    }
  }

  const shown = items.filter((item) => item.description.trim() || item.amount)

  return (
    <div className={styles.grid2}>
      <div className="card">
        <form className={styles.form} onSubmit={submit} noValidate>
          <label>
            Kind
            <select value={kind} onChange={(e) => { setKind(e.target.value as 'out' | 'in'); setCategoryId('') }}>
              <option value="out">Money out: payment voucher</option>
              <option value="in">Money in: receipt voucher</option>
            </select>
          </label>
          <label>
            Date
            <input type="date" value={date} max={localDateString()} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label>
            Project
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">No project</option>
              {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>
            {kind === 'out' ? 'Paid to (supplier)' : 'Received from (client)'}
            <input value={partyName} list="books-receipt-parties" placeholder="Name" onChange={(e) => pickParty(e.target.value)} />
            <datalist id="books-receipt-parties">{(kind === 'out' ? suppliers.map((s) => s.name) : clients).map((name) => <option key={name} value={name} />)}</datalist>
          </label>
          <label>
            WhatsApp number
            <input type="tel" value={partyPhone} placeholder="e.g. 03 123 456" onChange={(e) => setPartyPhone(e.target.value)} />
          </label>
          <label>
            Type of service
            <select value={service} onChange={(e) => setService(e.target.value)}>
              {SERVICES.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label>
            Paid from / into
            <select value={place?.id ?? ''} onChange={(e) => { setAccountId(e.target.value); const owner = places.find((a) => a.id === e.target.value)?.project_id; if (owner) setProjectId(owner) }}>
              {places.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label>
            Books category
            <select value={category?.id ?? ''} onChange={(e) => setCategoryId(e.target.value)}>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>

          <div className={styles.wide}>
            <h3>What is being paid for</h3>
            {items.map((item, index) => (
              <div className={styles.lineRow} key={index}>
                <input aria-label="Line description" placeholder="Description" value={item.description} onChange={(e) => setItem(index, { description: e.target.value })} />
                <input aria-label="Line amount" type="number" min="0" step="0.01" placeholder="Amount" value={item.amount} onChange={(e) => setItem(index, { amount: e.target.value })} />
                <button type="button" className="btn-sm btn-ghost" disabled={items.length === 1} onClick={() => setItems((current) => current.filter((_, i) => i !== index))}>Remove</button>
              </div>
            ))}
            <button type="button" className="btn-sm btn-ghost" onClick={() => setItems((current) => [...current, { description: '', amount: '' }])}>Add a line</button>
          </div>

          <div className={styles.wide}>
            <h3>Scan a paper receipt (optional)</h3>
            <input type="file" accept="image/*,application/pdf" aria-label="Scan of the paper receipt" onChange={(e) => { setPhoto(e.target.files?.[0] ?? null); setReadNote('') }} />
            {photo && (
              <div className={styles.actions}>
                <button type="button" className="btn-sm btn-ghost" disabled={reading} onClick={readPhoto}>{reading && <Spinner />} Read it and fill the form</button>
                {readNote && <span className="stat-note">{readNote}</span>}
              </div>
            )}
          </div>

          <div className={styles.wide}>
            <h3>{kind === 'out' ? 'Supplier signature' : 'Client signature'}</h3>
            <SignaturePad key={`other-${padKey}`} label="Sign here" onChange={setOtherSignature} />
            <label>
              Name of the person signing
              <input value={otherName} placeholder="Name" onChange={(e) => setOtherName(e.target.value)} />
            </label>
          </div>

          <div className={styles.wide}>
            <h3>Nextudio signature</h3>
            {signer ? (
              <>
                {signer.data_uri && <img src={signer.data_uri} alt={`Saved signature of ${signer.display_name}`} className={styles.pad} style={{ objectFit: 'contain' }} />}
                <div className={styles.actions}>
                  <span className="stat-note">The saved signature of {signer.display_name}.</span>
                  <button type="button" className="btn-sm btn-ghost" onClick={() => setSignerId('')}>Clear</button>
                </div>
              </>
            ) : (
              <>
                <SignaturePad key={`company-${padKey}`} label="Sign here" onChange={setCompanySignature} />
                <label>
                  Name of the person signing for Nextudio
                  <input value={companyName} placeholder="Name" onChange={(e) => setCompanyName(e.target.value)} />
                </label>
                <div className={styles.actions}>
                  <button type="button" className="btn-sm btn-ghost" onClick={() => (savedSigner ? setSignerId(savedSigner.id) : setMessage('No saved signature yet. Save Nextudio\'s signature in Settings first.'))}>Use my saved signature</button>
                </div>
              </>
            )}
          </div>

          <p className={styles.post}>Total {money(total)} · will post: {post}</p>
          <button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Save receipt</button>
          <p className={`${styles.msg} ${styles.msgError}`} role="alert">{message}</p>
        </form>
      </div>

      <div className="card">
        <h2>Receipt preview</h2>
        <div className={styles.paper} data-receipt-preview>
          <div className={styles.paperHead}>
            <img src="/nextudio-logo.webp" alt="Nextudio" />
            <div>
              <h3>{kind === 'out' ? 'PAYMENT VOUCHER' : 'RECEIPT'}</h3>
              <div className={styles.paperProject}>{project?.name ?? ''}</div>
              <div className={styles.paperCompany}><b>{company?.name ?? ''}</b>{'\n'}{[company?.address, company?.phone, company?.mobile, company?.website].filter(Boolean).join('\n')}</div>
            </div>
          </div>
          <div className={styles.paperParty}>
            <div><span>{kind === 'out' ? 'PAID TO' : 'RECEIVED FROM'}</span><b>{partyName.trim() || '—'}</b></div>
            <dl>
              <dt>{kind === 'out' ? 'Voucher Number:' : 'Receipt Number:'}</dt><dd>Given when saved</dd>
              <dt>{kind === 'out' ? 'Payment Date:' : 'Receipt Date:'}</dt><dd>{date ? longDay(date) : ''}</dd>
              <dt>Service:</dt><dd>{service}</dd>
              <dt>{kind === 'out' ? 'Amount Paid (USD):' : 'Amount Received (USD):'}</dt><dd><b>{cash(total)}</b></dd>
            </dl>
          </div>
          <table>
            <thead><tr><th>Description</th><th>Amount</th></tr></thead>
            <tbody>
              {shown.map((item, index) => <tr key={index}><td>{item.description}</td><td>{cash(Number(item.amount) > 0 ? Number(item.amount) : 0)}</td></tr>)}
            </tbody>
          </table>
          <div className={styles.paperTotals}>
            <b>Total:</b><span>{cash(total)}</span>
            <span>{kind === 'out' ? 'Paid' : 'Received'} on {date ? longDay(date) : ''} using {way}:</span><span>{cash(total)}</span>
            <b className={styles.paperBig}>{kind === 'out' ? 'Amount Paid (USD):' : 'Amount Received (USD):'}</b><b className={styles.paperBig}>{cash(total)}</b>
          </div>
          <div className={styles.paperSigns}>
            <div>{otherSignature && <img src={otherSignature} alt="" />}<span>{kind === 'out' ? 'Received by:' : 'Paid by:'}</span> {otherName.trim() || partyName.trim()}</div>
            <div>{(signer?.data_uri ?? companySignature) && <img src={signer?.data_uri ?? companySignature ?? ''} alt="" />}<span>For Nextudio</span></div>
          </div>
          <div className={styles.paperFoot}>Thank you for your cooperation</div>
        </div>
      </div>
    </div>
  )
}

export default VoucherForm
