import { useEffect, useState } from 'react'
import Spinner from '../../../shared/components/Spinner'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { fetchSigners } from '../../signatures-and-stamps/document-signers-api'
import type { DocumentSigner } from '../../signatures-and-stamps/document-signers-api'
import { booksGet, booksPut } from '../api'
import styles from '../Books.module.css'
import type { CompanyDetails, FeeSettings } from '../types'

const EMPTY: Record<keyof CompanyDetails, string> = { name: '', address: '', phone: '', mobile: '', website: '', vat_number: '', footer: '', bank_details: '' }

// The company's details as printed on every document, and the company's signature that is put on every receipt.
// Typed once here; nothing of it is built into the app.
function CompanyDetailsCard() {
  const settings = useLoadData(() => booksGet<FeeSettings>('/settings'), [], 'Could not load the settings.')
  const [signers, setSigners] = useState<DocumentSigner[]>([])
  const [form, setForm] = useState(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    fetchSigners().then((rows) => setSigners(rows.filter((row) => row.is_active && row.data_uri)), () => setSigners([]))
  }, [])
  const show = (details: CompanyDetails) => {
    setForm(Object.fromEntries(Object.keys(EMPTY).map((name) => [name, details[name as keyof CompanyDetails] ?? ''])) as typeof EMPTY)
    setLoaded(true)
  }
  useEffect(() => {
    booksGet<CompanyDetails>('/company', 'Could not load the company details.').then(show, (err) => setError(getErrorMessage(err, 'Could not load the company details.')))
  }, [])

  const field = (name: keyof CompanyDetails) => ({ value: form[name], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [name]: e.target.value }) })

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    setMessage('')
    setBusy(true)
    try {
      show(await booksPut<CompanyDetails>('/company', form, 'Could not save the company details.'))
      setMessage('Saved. New documents and PDFs use these details.')
    } catch (err) {
      setError(getErrorMessage(err, 'Could not save the company details.'))
    } finally {
      setBusy(false)
    }
  }

  async function saveSigner(signerId: string) {
    if (!settings.data) return
    setError('')
    try {
      settings.setData(await booksPut<FeeSettings>('/settings', { ...settings.data, default_signer_id: signerId || null }, 'Could not save the company signature.'))
      setMessage(signerId ? 'Company signature saved.' : 'Company signature removed.')
    } catch (err) {
      setError(getErrorMessage(err, 'Could not save the company signature.'))
    }
  }

  return (
    <div className="card" data-company-details>
      <h2>Company details on invoices, estimates, receipts and statements</h2>
      <p className="stat-note">What you save here shows on every new document and PDF. Invoices you already saved keep the notes they were saved with.</p>
      <form onSubmit={save} noValidate>
        <div className={styles.columns}>
          <div className={styles.form + ' ' + styles.stack}>
            <label>Company name<input maxLength={200} required {...field('name')} /></label>
            <label>Address (one line per row)<textarea rows={4} maxLength={600} {...field('address')} /></label>
            <label>Phone line<input maxLength={60} {...field('phone')} /></label>
            <label>Mobile line<input maxLength={60} {...field('mobile')} /></label>
            <label>Website<input maxLength={200} {...field('website')} /></label>
          </div>
          <div className={styles.form + ' ' + styles.stack}>
            <label>VAT number (shown when an invoice has VAT)<input maxLength={60} {...field('vat_number')} /></label>
            <label>Footer<input maxLength={600} {...field('footer')} /></label>
            <label>Bank details (Notes / Terms on new invoices)<textarea rows={7} maxLength={1000} {...field('bank_details')} /></label>
            {settings.data && (
              <label>
                Nextudio's signature on receipts
                <select value={settings.data.default_signer_id ?? ''} onChange={(e) => saveSigner(e.target.value)}>
                  <option value="">None: sign each one</option>
                  {signers.map((signer) => <option key={signer.id} value={signer.id}>{signer.display_name}</option>)}
                </select>
              </label>
            )}
          </div>
        </div>
        <div className={styles.actions}>
          <button type="submit" className="btn-primary" disabled={busy || !loaded}>{busy && <Spinner />} Save company details</button>
          {message && <span className={styles.msg}>{message}</span>}
          {error && <span className={styles.msg + ' ' + styles.msgError}>{error}</span>}
        </div>
      </form>
    </div>
  )
}

export default CompanyDetailsCard
