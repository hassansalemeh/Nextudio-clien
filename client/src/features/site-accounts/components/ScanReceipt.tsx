import { useEffect, useRef, useState } from 'react'
import { createDivision, createReceipt, createSupplier, uploadReceiptFile } from '../api'
import type { DivisionOption, PaymentChoice, SavedReceipt, Site, SupplierOption } from '../types'
import styles from '../SiteAccounts.module.css'

type Props = {
  sites: Site[]
  divisions: DivisionOption[]
  suppliers: SupplierOption[]
  onClose: () => void
  onDivisionCreated: (division: DivisionOption) => void
  onSupplierCreated: (supplier: SupplierOption) => void
  // the receipt is saved; `fileMissing` is true when its photo/PDF could not be stored with it
  onSaved: (receipt: SavedReceipt, fileMissing: boolean) => void
}

type Step = 'pick' | 'review'

const MAX_FILE_BYTES = 10 * 1024 * 1024

const today = () => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function formatSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

const isPdfFile = (file: File) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
// iPhone photos picked from the library can arrive with no type at all, only their extension
const isPhotoFile = (file: File) => file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)

// Scan a receipt: add the photo or PDF, fill in where it belongs and what it says, save.
// Reading the details out of the file automatically is not connected yet, so they are typed in.
function ScanReceipt({ sites, divisions, suppliers, onClose, onDivisionCreated, onSupplierCreated, onSaved }: Props) {
  const [step, setStep] = useState<Step>('pick')
  const [file, setFile] = useState<File | null>(null)
  // a photo is shown from a data: address - the only kind of in-page image the site's security header allows
  const [previewUrl, setPreviewUrl] = useState('')
  const [siteId, setSiteId] = useState(sites.length === 1 ? sites[0].id : '')
  const [divisionId, setDivisionId] = useState('')
  const [supplierId, setSupplierId] = useState('')
  const [addingSupplier, setAddingSupplier] = useState(false)
  const [newSupplier, setNewSupplier] = useState('')
  const [payment, setPayment] = useState<PaymentChoice>('paid')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today())
  const [reference, setReference] = useState('')
  const [addingDivision, setAddingDivision] = useState(false)
  const [newDivision, setNewDivision] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // set once the receipt itself is saved but its file failed to upload: only the upload is retried
  const [savedWithoutFile, setSavedWithoutFile] = useState<SavedReceipt | null>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  // Escape closes the screen (not while something is being saved)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Closing after the receipt was saved must still tell the page, or its totals would be stale
  function close() {
    if (savedWithoutFile) onSaved(savedWithoutFile, true)
    else onClose()
  }

  function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0]
    event.target.value = ''
    if (!chosen) return
    if (!isPdfFile(chosen) && !isPhotoFile(chosen)) return setError('Choose a photo or a PDF of the receipt.')
    if (chosen.size > MAX_FILE_BYTES) return setError(`That file is ${formatSize(chosen.size)}. The largest a receipt can be is 10 MB.`)
    setError('')
    setFile(chosen)
    setPreviewUrl('')
    setStep('review')
    if (isPdfFile(chosen)) return
    const reader = new FileReader()
    reader.onload = () => setPreviewUrl(String(reader.result))
    reader.readAsDataURL(chosen)
  }

  function useAnotherFile() {
    setFile(null)
    setPreviewUrl('')
    setError('')
    setStep('pick')
  }

  async function addDivision() {
    const name = newDivision.trim()
    if (!name) return setError('Enter the name of the new division.')
    setError('')
    setBusy(true)
    try {
      const division = await createDivision(name)
      onDivisionCreated(division)
      setDivisionId(division.id)
      setNewDivision('')
      setAddingDivision(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the division.')
    } finally {
      setBusy(false)
    }
  }

  async function addSupplier() {
    const name = newSupplier.trim()
    if (!name) return setError('Enter the name of the new supplier.')
    setError('')
    setBusy(true)
    try {
      const supplier = await createSupplier({ name, trade: '', phone: '' })
      onSupplierCreated(supplier)
      setSupplierId(supplier.id)
      setNewSupplier('')
      setAddingSupplier(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the supplier.')
    } finally {
      setBusy(false)
    }
  }

  async function uploadFor(receipt: SavedReceipt) {
    if (!file) return onSaved(receipt, false)
    try {
      onSaved(await uploadReceiptFile(receipt.id, file), false)
    } catch (err) {
      // the receipt is in; only its file is not. Say exactly that, and let them retry just the upload.
      setSavedWithoutFile(receipt)
      setError(`The receipt is saved, but its file could not be uploaded: ${err instanceof Error ? err.message : 'unknown problem'}`)
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    const value = Number(amount)
    if (!siteId) return setError('Choose the site this receipt belongs to.')
    if (!divisionId) return setError('Choose the division.')
    if (payment === 'later' && !supplierId) return setError('Choose the supplier this is owed to.')
    if (amount === '' || Number.isNaN(value) || value <= 0) return setError('Enter the amount on the receipt.')
    if (!date) return setError('Enter the date on the receipt.')
    setError('')
    setBusy(true)
    try {
      const receipt = await createReceipt({ project_id: siteId, division_id: divisionId, supplier_id: supplierId || null, payment, amount: value, expense_date: date, reference })
      await uploadFor(receipt)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the receipt.')
    } finally {
      setBusy(false)
    }
  }

  async function retryUpload() {
    if (!savedWithoutFile) return
    setError('')
    setBusy(true)
    try {
      await uploadFor(savedWithoutFile)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.sheet} role="dialog" aria-modal="true" aria-label="Scan a receipt">
      <header className={styles.sheetBar}>
        <span className={styles.brandName}>Scan a receipt</span>
        <button type="button" className={styles.back} onClick={close} disabled={busy}>Close</button>
      </header>

      <div className={styles.sheetBody}>
        {step === 'pick' && (
          <div className={styles.pick}>
            <h2 className={styles.sheetTitle}>Add the receipt</h2>
            <p className={styles.lead}>Take a photo with the whole receipt in the picture, or upload a photo or PDF you already have. It is kept with the receipt.</p>
            <div className={styles.pickActions}>
              <button type="button" className={styles.scan} onClick={() => cameraInput.current?.click()}>
                <span className={styles.scanIcon} aria-hidden="true" />
                Take a photo
              </button>
              <button type="button" className={styles.back} onClick={() => fileInput.current?.click()}>Upload a photo or PDF</button>
              <button type="button" className={styles.textButton} onClick={() => { setError(''); setStep('review') }}>Continue without a file</button>
            </div>
            {/* capture="environment" opens the back camera on a phone; a computer shows its file picker */}
            <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={handleFile} />
            <input ref={fileInput} type="file" accept="image/*,application/pdf" hidden onChange={handleFile} />
            {error && <p className={styles.formError} role="alert">{error}</p>}
          </div>
        )}

        {step === 'review' && (
          <div className={file ? styles.review : styles.reviewNoFile}>
            {file && (
              <div className={styles.photo}>
                {previewUrl ? (
                  // a photo this browser cannot draw (some iPhone formats) falls back to the file card
                  <img src={previewUrl} alt="The receipt you added" onError={() => setPreviewUrl('')} />
                ) : (
                  <div className={styles.pdfCard}>
                    <span className={styles.pdfBadge} aria-hidden="true">{isPdfFile(file) ? 'PDF' : 'PHOTO'}</span>
                    <span className={styles.pdfName}>{file.name}</span>
                    <span className={styles.divisionNote}>{formatSize(file.size)}</span>
                  </div>
                )}
              </div>
            )}

            {savedWithoutFile ? (
              <div className={styles.form}>
                <h2 className={styles.sheetTitle}>Receipt saved, file not uploaded</h2>
                {error && <p className={styles.formError} role="alert">{error}</p>}
                <div className={styles.formActions}>
                  <button type="button" className={styles.scan} onClick={retryUpload} disabled={busy}>{busy ? 'Uploading...' : 'Try the upload again'}</button>
                  <button type="button" className={styles.back} onClick={close} disabled={busy}>Continue without the file</button>
                </div>
              </div>
            ) : (
              <form className={styles.form} onSubmit={handleSubmit} noValidate>
                <h2 className={styles.sheetTitle}>Receipt details</h2>
                <p className={styles.sample}>Reading the details from the file is not connected yet. Type them in for now.</p>
                <label className={styles.field}>
                  Site
                  <select value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                    <option value="">Choose a site</option>
                    {sites.map((site) => (
                      <option key={site.id} value={site.id}>{site.name}</option>
                    ))}
                  </select>
                </label>
                <div className={styles.field}>
                  <label htmlFor="receipt-division">Division</label>
                  <div className={styles.inline}>
                    <select id="receipt-division" value={divisionId} onChange={(e) => setDivisionId(e.target.value)}>
                      <option value="">Choose a division</option>
                      {divisions.map((division) => (
                        <option key={division.id} value={division.id}>{division.name}</option>
                      ))}
                    </select>
                    {!addingDivision && <button type="button" className={styles.back} onClick={() => setAddingDivision(true)}>New</button>}
                  </div>
                  {addingDivision && (
                    <div className={styles.inline}>
                      <input aria-label="Name of the new division" placeholder="New division name" value={newDivision} maxLength={100} autoFocus
                        onChange={(e) => setNewDivision(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addDivision() } }} />
                      <button type="button" className={styles.back} onClick={addDivision} disabled={busy}>Add</button>
                      <button type="button" className={styles.textButton} onClick={() => { setAddingDivision(false); setNewDivision('') }}>Cancel</button>
                    </div>
                  )}
                </div>
                <div className={styles.field}>
                  <label htmlFor="receipt-supplier">Supplier{payment === 'paid' ? ' (optional)' : ''}</label>
                  <div className={styles.inline}>
                    <select id="receipt-supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                      <option value="">{payment === 'paid' ? 'No supplier' : 'Choose a supplier'}</option>
                      {suppliers.map((supplier) => (
                        <option key={supplier.id} value={supplier.id}>{supplier.name}{supplier.trade ? ` (${supplier.trade})` : ''}</option>
                      ))}
                    </select>
                    {!addingSupplier && <button type="button" className={styles.back} onClick={() => setAddingSupplier(true)}>New</button>}
                  </div>
                  {addingSupplier && (
                    <div className={styles.inline}>
                      <input aria-label="Name of the new supplier" placeholder="New supplier name" value={newSupplier} maxLength={150} autoFocus
                        onChange={(e) => setNewSupplier(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addSupplier() } }} />
                      <button type="button" className={styles.back} onClick={addSupplier} disabled={busy}>Add</button>
                      <button type="button" className={styles.textButton} onClick={() => { setAddingSupplier(false); setNewSupplier('') }}>Cancel</button>
                    </div>
                  )}
                </div>
                <div className={styles.fieldRow}>
                  <label className={styles.field}>
                    Amount (USD)
                    <input type="number" min="0" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                  </label>
                  <label className={styles.field}>
                    Date
                    <input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
                  </label>
                </div>
                <label className={styles.field}>
                  Receipt no. (optional)
                  <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} />
                </label>
                <fieldset className={styles.choice}>
                  <legend>Payment</legend>
                  <label>
                    <input type="radio" name="receipt-payment" checked={payment === 'paid'} onChange={() => setPayment('paid')} />
                    <span>
                      <strong>Paid now</strong>
                      <small>The money was handed over. Nothing is owed.</small>
                    </span>
                  </label>
                  <label>
                    <input type="radio" name="receipt-payment" checked={payment === 'later'} onChange={() => setPayment('later')} />
                    <span>
                      <strong>To pay later</strong>
                      <small>Added to what the supplier is owed.</small>
                    </span>
                  </label>
                </fieldset>
                {error && <p className={styles.formError} role="alert">{error}</p>}
                <div className={styles.formActions}>
                  <button type="submit" className={styles.scan} disabled={busy}>{busy ? 'Saving...' : 'Save receipt'}</button>
                  <button type="button" className={styles.back} onClick={useAnotherFile} disabled={busy}>{file ? 'Use another file' : 'Add a file'}</button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export default ScanReceipt
