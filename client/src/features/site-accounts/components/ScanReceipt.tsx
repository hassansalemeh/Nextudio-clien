import { useEffect, useRef, useState } from 'react'
import type { Site } from '../sampleData'
import styles from '../SiteAccounts.module.css'

export type ReceiptEntry = { siteId: string; division: string; supplier: string; amount: number; date: string; reference: string }

type Props = {
  sites: Site[]
  divisionNames: string[]
  onClose: () => void
  onSave: (entry: ReceiptEntry) => void
}

type Step = 'pick' | 'reading' | 'review'

// A receipt is a photo (taken now or chosen from the device) or a PDF, e.g. one a supplier emailed
type ReceiptFile = { kind: 'image'; name: string; dataUrl: string } | { kind: 'pdf'; name: string; size: number }

const MAX_FILE_BYTES = 10 * 1024 * 1024

function formatSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

const today = () => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

// Scan a receipt, in three moments: take a photo or choose a file, wait while it is read, then check what
// was read and correct anything before it is filed under a site and a division.
//
// SAMPLE: nothing is read from the file yet. The "reading" moment is a short pause and the fields are
// filled with example values, only so the flow can be seen and approved.
function ScanReceipt({ sites, divisionNames, onClose, onSave }: Props) {
  const [step, setStep] = useState<Step>('pick')
  const [receipt, setReceipt] = useState<ReceiptFile | null>(null)
  const [siteId, setSiteId] = useState('')
  const [division, setDivision] = useState('')
  const [supplier, setSupplier] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today())
  const [reference, setReference] = useState('')
  const [error, setError] = useState('')
  const cameraInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  // Escape closes the screen
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // SAMPLE: stands in for the real reading of the file
  function startSampleReading(file: ReceiptFile) {
    setReceipt(file)
    setStep('reading')
    window.setTimeout(() => {
      setSiteId(sites[0]?.id ?? '')
      setDivision(divisionNames.includes('Concrete Works') ? 'Concrete Works' : divisionNames[0] ?? '')
      setSupplier('Sample Supplier')
      setAmount('1250')
      setDate(today())
      setReference('R-0001')
      setStep('review')
    }, 1600)
  }

  function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
    if (!isPdf && !file.type.startsWith('image/')) {
      setError('Choose a photo or a PDF of the receipt.')
      return
    }
    if (file.size > MAX_FILE_BYTES) {
      setError(`That file is ${formatSize(file.size)}. The largest a receipt can be is 10 MB.`)
      return
    }
    setError('')
    if (isPdf) {
      startSampleReading({ kind: 'pdf', name: file.name, size: file.size })
      return
    }
    // The photo is shown as a data: address (not a blob: one): that is the only kind of in-page image
    // the site's security header (img-src 'self' data:) lets the browser display.
    const reader = new FileReader()
    reader.onerror = () => setError('Could not open that photo. Try again.')
    reader.onload = () => startSampleReading({ kind: 'image', name: file.name, dataUrl: String(reader.result) })
    reader.readAsDataURL(file)
  }

  function retake() {
    setReceipt(null)
    setError('')
    setStep('pick')
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    const value = Number(amount)
    if (!siteId) return setError('Choose the site this receipt belongs to.')
    if (!division) return setError('Choose the division.')
    if (amount === '' || Number.isNaN(value) || value <= 0) return setError('Enter the amount on the receipt.')
    if (!date) return setError('Enter the date on the receipt.')
    onSave({ siteId, division, supplier: supplier.trim(), amount: value, date, reference: reference.trim() })
  }

  return (
    <div className={styles.sheet} role="dialog" aria-modal="true" aria-label="Scan a receipt">
      <header className={styles.sheetBar}>
        <span className={styles.brandName}>Scan a receipt</span>
        <button type="button" className={styles.back} onClick={onClose}>Close</button>
      </header>

      <div className={styles.sheetBody}>
        {step === 'pick' && (
          <div className={styles.pick}>
            <h2 className={styles.sheetTitle}>Add the receipt</h2>
            <p className={styles.lead}>Take a photo with the whole receipt in the picture, or upload a photo or PDF you already have. The details are read from it and you check them before anything is saved.</p>
            <div className={styles.pickActions}>
              <button type="button" className={styles.scan} onClick={() => cameraInput.current?.click()}>
                <span className={styles.scanIcon} aria-hidden="true" />
                Take a photo
              </button>
              <button type="button" className={styles.back} onClick={() => fileInput.current?.click()}>Upload a photo or PDF</button>
            </div>
            {/* capture="environment" opens the back camera on a phone; a computer shows its file picker */}
            <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={handleFile} />
            <input ref={fileInput} type="file" accept="image/*,application/pdf" hidden onChange={handleFile} />
            {error && <p className={styles.formError}>{error}</p>}
          </div>
        )}

        {step !== 'pick' && receipt && (
          <div className={styles.review}>
            <div className={styles.photo}>
              {receipt.kind === 'image' ? (
                <img src={receipt.dataUrl} alt="The receipt you added" />
              ) : (
                // a PDF is shown as a file card: its pages are not drawn here
                <div className={styles.pdfCard}>
                  <span className={styles.pdfBadge} aria-hidden="true">PDF</span>
                  <span className={styles.pdfName}>{receipt.name}</span>
                  <span className={styles.divisionNote}>{formatSize(receipt.size)}</span>
                </div>
              )}
              {step === 'reading' && <div className={styles.readingVeil}><span className={styles.scanLine} aria-hidden="true" /></div>}
            </div>

            {step === 'reading' ? (
              <div className={styles.reading} role="status">
                <h2 className={styles.sheetTitle}>Reading the receipt...</h2>
                <p className={styles.lead}>Finding the supplier, the amount, the date and where it belongs.</p>
              </div>
            ) : (
              <form className={styles.form} onSubmit={handleSubmit} noValidate>
                <h2 className={styles.sheetTitle}>Check the details</h2>
                <p className={styles.sample}>Sample reading. These values are examples, not read from your receipt yet.</p>
                <label className={styles.field}>
                  Site
                  <select value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                    <option value="">Choose a site</option>
                    {sites.map((site) => (
                      <option key={site.id} value={site.id}>{site.name}</option>
                    ))}
                  </select>
                </label>
                <label className={styles.field}>
                  Division
                  <select value={division} onChange={(e) => setDivision(e.target.value)}>
                    <option value="">Choose a division</option>
                    {divisionNames.map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                  </select>
                </label>
                <label className={styles.field}>
                  Supplier
                  <input value={supplier} onChange={(e) => setSupplier(e.target.value)} maxLength={150} />
                </label>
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
                {error && <p className={styles.formError}>{error}</p>}
                <div className={styles.formActions}>
                  <button type="submit" className={styles.scan}>Save receipt</button>
                  <button type="button" className={styles.back} onClick={retake}>Use another file</button>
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
