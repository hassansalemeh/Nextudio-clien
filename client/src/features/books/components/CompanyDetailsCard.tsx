import { useEffect, useState } from 'react'
import Spinner from '../../../shared/components/Spinner'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksGet, booksPost, booksPut } from '../api'
import styles from '../Books.module.css'
import type { CompanyDetails } from '../types'

const EMPTY: Record<keyof CompanyDetails, string> = { name: '', address: '', phone: '', mobile: '', website: '', vat_number: '', footer: '', bank_details: '' }

// The company's details as printed on every document. (Nextudio's signature on receipts is saved on the Receipts
// screen, where it is signed or uploaded.)
// Typed once here; nothing of it is built into the app.
function CompanyDetailsCard() {
  const [form, setForm] = useState(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  // the VAT rate of invoices and estimates: fixed in the code, only shown here
  const [vatRate, setVatRate] = useState<number | null>(null)

  const show = (details: CompanyDetails & { vat_rate?: number }) => {
    if (typeof details.vat_rate === 'number') setVatRate(details.vat_rate)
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
      setMessage('Saved. New documents use these details.')
    } catch (err) {
      setError(getErrorMessage(err, 'Could not save the company details.'))
    } finally {
      setBusy(false)
    }
  }

  // the details as they were first filled in
  async function restore() {
    setError('')
    setMessage('')
    setBusy(true)
    try {
      show(await booksPost<CompanyDetails>('/company/restore', {}, 'Could not put the original details back.'))
    } catch (err) {
      setError(getErrorMessage(err, 'Could not put the original details back.'))
    } finally {
      setBusy(false)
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
          </div>
        </div>
        <div className={styles.actions}>
          <button type="submit" className="btn-primary" disabled={busy || !loaded}>{busy && <Spinner />} Save company details</button>
          <button type="button" className="btn-ghost" disabled={busy || !loaded} onClick={restore}>Back to the original details</button>
          {message && <span className={styles.msg}>{message}</span>}
          {error && <span className={styles.msg + ' ' + styles.msgError}>{error}</span>}
        </div>
      </form>
      {vatRate !== null && <p className="stat-note">The VAT rate ({vatRate}%) is fixed here on purpose: changing it would change the totals of invoices already issued. Your developer should store the rate on each invoice in Control.</p>}
    </div>
  )
}

export default CompanyDetailsCard
