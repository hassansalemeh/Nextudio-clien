import { useEffect, useState } from 'react'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { fetchSigners } from '../../signatures-and-stamps/document-signers-api'
import type { DocumentSigner } from '../../signatures-and-stamps/document-signers-api'
import { booksGet, booksPut } from '../api'
import type { CompanyDetails, FeeSettings } from '../types'

const EMPTY: Record<keyof CompanyDetails, string> = { name: '', address: '', phone: '', mobile: '', website: '', vat_number: '', footer: '', bank_details: '' }

// The company's details as printed on every document, and the company's signature that is put on every receipt
// and voucher. Typed once here; nothing of it is built into the app.
function CompanyDetailsCard() {
  const toast = useToast()
  const settings = useLoadData(() => booksGet<FeeSettings>('/settings'), [], 'Could not load the settings.')
  const [signers, setSigners] = useState<DocumentSigner[]>([])
  const [form, setForm] = useState(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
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
    setBusy(true)
    try {
      show(await booksPut<CompanyDetails>('/company', form, 'Could not save the company details.'))
      toast.success('Company details saved.')
    } catch (err) {
      setError(getErrorMessage(err, 'Could not save the company details.'))
    } finally {
      setBusy(false)
    }
  }

  async function saveSigner(signerId: string) {
    if (!settings.data) return
    try {
      settings.setData(await booksPut<FeeSettings>('/settings', { ...settings.data, default_signer_id: signerId || null }, 'Could not save the company signature.'))
      toast.success(signerId ? 'Company signature saved.' : 'Company signature removed.')
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not save the company signature.'))
    }
  }

  return (
    <div className="card entry-panel" data-company-details>
      <h2>Company details</h2>
      <form onSubmit={save} noValidate>
        <div className="form-grid">
          <label className="form-field">Name<input maxLength={200} {...field('name')} /></label>
          <label className="form-field">Website<input maxLength={200} {...field('website')} /></label>
          <label className="form-field">Phone<input maxLength={60} {...field('phone')} /></label>
          <label className="form-field">Mobile<input maxLength={60} {...field('mobile')} /></label>
          <label className="form-field">VAT number (printed only on a document with VAT)<input maxLength={60} {...field('vat_number')} /></label>
        </div>
        <label className="form-field">Address<textarea rows={3} maxLength={600} {...field('address')} /></label>
        <label className="form-field">Bank details (printed on invoices)<textarea rows={3} maxLength={1000} {...field('bank_details')} /></label>
        <label className="form-field">Footer<textarea rows={2} maxLength={600} {...field('footer')} /></label>
        {error && <p className="error-message">{error}</p>}
        <div className="form-actions">
          <button type="submit" className="btn-primary" disabled={busy || !loaded}>{busy && <Spinner />} Save company details</button>
        </div>
      </form>
      {settings.data && (
        <label className="form-field">
          Company signature on receipts and vouchers
          <select value={settings.data.default_signer_id ?? ''} onChange={(e) => saveSigner(e.target.value)}>
            <option value="">None: sign each one</option>
            {signers.map((signer) => <option key={signer.id} value={signer.id}>{signer.display_name}</option>)}
          </select>
        </label>
      )}
      <p className="stat-note">These details are printed on every document. The signature is chosen from Signatures &amp; Stamps and is then filled in by itself.</p>
    </div>
  )
}

export default CompanyDetailsCard
