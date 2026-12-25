import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { createClient } from '../../clients/api'
import { booksGet, booksPut } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import { nextCode } from '../listTools'
import type { CustomerRow } from '../types'

const empty = () => ({ name: '', email: '', phone: '', first: '', last: '', address: '' })
const amount = (value: string) => (Number(value) > 0.004 ? money(value) : '')
// customer accounts are numbered 411xxxxx
const FIRST_CUSTOMER_CODE = '41100001'

// Customers: everyone Nextudio bills (the clients of the app), each with its code in the chart of accounts, what
// was invoiced, paid and is still to pay. A customer who is also a supplier has a card on each list.
function CustomersTab() {
  const list = useLoadData(() => booksGet<CustomerRow[]>('/customers', 'Could not load the customers.'), [], 'Could not load the customers.')
  // how many customers came with the imported books (nothing when none were imported)
  const facts = useLoadData(() => booksGet<{ wave_customers: number | null }>('/people/customer-facts', 'Could not load the customers.'), [], 'Could not load the customers.')
  const [form, setForm] = useState(empty())
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState({ text: '', error: false })
  const [typed, setTyped] = useState('')
  const [search, setSearch] = useState('')

  const all = list.data ?? []
  const set = (name: keyof ReturnType<typeof empty>) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [name]: e.target.value })

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setMessage({ text: '', error: false })
    const name = form.name.trim()
    if (!name) return setMessage({ text: 'Enter the customer.', error: true })
    if (all.some((row) => row.name.trim().toLowerCase() === name.toLowerCase())) return setMessage({ text: 'That customer already exists.', error: true })
    setBusy(true)
    try {
      const created = await createClient({ name, contact_name: [form.first.trim(), form.last.trim()].filter(Boolean).join(' '), email: form.email.trim(), phone: form.phone.trim(), address: form.address.trim() })
      // a new customer takes the next free customer account number (the first one of the chart when there is none)
      const code = nextCode(all.map((row) => row.code)) || FIRST_CUSTOMER_CODE
      if (code) await booksPut(`/customers/${created.id}/details`, { code }, 'The customer was saved, but its code could not be given.')
      setForm(empty())
      setMessage({ text: `Customer saved: ${name}`, error: false })
    } catch (err) {
      setMessage({ text: getErrorMessage(err, 'Could not save: try again'), error: true })
    } finally {
      setBusy(false)
      await list.reload()
    }
  }

  const wanted = search.trim().toLowerCase()
  // the office is Nextudio itself: the stand-in client of that project alone is no customer
  const customers = all.filter((row) => row.code || !/^[^,]*office[^,]*$/i.test(row.projects))
  const rows = [...customers].filter((row) => !wanted || row.name.toLowerCase().includes(wanted) || row.projects.toLowerCase().includes(wanted)).sort((a, b) => a.name.localeCompare(b.name))

  return (
    <>
      <h1>Customers</h1>
      <p className={styles.sub}>Everyone Nextudio bills: your {facts.data?.wave_customers ? `${facts.data.wave_customers} ` : ''}Wave customers plus clients added here. Customer accounts are numbered 411xxxxx. A client who also supplies Nextudio keeps a separate supplier card (401xxxxx) and is marked &quot;also a supplier&quot;.</p>

      <div className="card">
        <h2>New customer</h2>
        <form className={styles.form} onSubmit={save} noValidate>
          <label>Customer<input maxLength={200} placeholder="Business or person" value={form.name} onChange={set('name')} /></label>
          <label>Email<input type="email" maxLength={200} value={form.email} onChange={set('email')} /></label>
          <label>Phone / WhatsApp<input type="tel" maxLength={50} placeholder="e.g. 03 123 456" value={form.phone} onChange={set('phone')} /></label>
          <label>Contact first name<input maxLength={100} value={form.first} onChange={set('first')} /></label>
          <label>Contact last name<input maxLength={100} value={form.last} onChange={set('last')} /></label>
          <label>Billing address<input maxLength={300} value={form.address} onChange={set('address')} /></label>
          <button type="submit" className="btn-primary" disabled={busy}>{busy && <Spinner />} Save customer</button>
          <p className={styles.msg + (message.error ? ' ' + styles.msgError : '')} role="status">{message.text}</p>
        </form>
      </div>

      <div className="card">
        <form className={styles.form} onSubmit={(event) => { event.preventDefault(); setSearch(typed) }}>
          <label>Search<input value={typed} placeholder="Customer or project" onChange={(e) => setTyped(e.target.value)} /></label>
          <button type="submit" className="btn-primary btn-ghost">Search</button>
        </form>
        {list.loading && !list.data ? <PageLoader label="Loading customers..." /> : list.error && !list.data ? <p className="error-message">{list.error}</p> : (
          <div className={styles.scroll}>
            <table className={'data-table ' + styles.lines}>
              <thead><tr><th>Code</th><th>Customer</th><th>Projects</th><th>Contact</th><th className="num">Invoiced</th><th className="num">Paid</th><th className="num">Still to pay</th></tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.code ?? ''}</td>
                    <td>
                      <b>{row.name}</b>
                      {row.also_supplier_id && <div className="stat-note">Also a supplier (401)</div>}
                      {row.address && <div className="stat-note">{row.address}</div>}
                    </td>
                    <td className={styles.wrap}>{row.projects}</td>
                    <td>{[row.contact_name, row.phone, row.email].filter(Boolean).join(' · ')}</td>
                    <td className="num">{amount(row.invoiced)}</td>
                    <td className="num">{amount(row.paid)}</td>
                    <td className="num">{amount(row.to_pay)}</td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={7} className="empty-state">No customer matches.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}

export default CustomersTab
