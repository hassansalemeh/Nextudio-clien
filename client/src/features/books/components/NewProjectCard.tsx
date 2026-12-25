import { useEffect, useState } from 'react'
import Spinner from '../../../shared/components/Spinner'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { fetchClients } from '../../clients/api'
import type { Client } from '../../clients/types'
import { booksPost } from '../api'
import styles from '../Books.module.css'
import { PROJECT_TYPE_LABELS } from '../types'
import type { BooksData, ProjectType } from '../types'

const empty = () => ({ name: '', client: '', phone: '', type: 'design' as ProjectType, agreedFee: '', percent: '', ownAccount: false })
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

// The code a new project account takes by itself: the next free number after the highest code of the project
// accounts (of the money accounts, when no project account has a number yet); 'P1', 'P2'... when none is a number
function nextAccountCode(data: BooksData) {
  const taken = new Set(data.accounts.map((account) => account.code))
  const numeric = (list: BooksData['accounts']) => list.filter((account) => /^\d+$/.test(account.code)).map((account) => account.code)
  const money = data.accounts.filter((account) => account.kind === 'money')
  const ofProjects = numeric(money.filter((account) => account.project_id !== null))
  const numbers = ofProjects.length > 0 ? ofProjects : numeric(money)
  if (numbers.length === 0) {
    let count = 1
    while (taken.has(`P${count}`)) count += 1
    return `P${count}`
  }
  const longest = Math.max(...numbers.map((code) => code.length))
  let next = Math.max(...numbers.map(Number)) + 1
  while (taken.has(String(next).padStart(longest, '0'))) next += 1
  return String(next).padStart(longest, '0')
}

// One form for a new project: its client (typed: an existing one is found by name, a new one is added), its
// type, its fee rate, and its own account when the client's site money is kept apart. The project then shows
// everywhere in the app, not only in Books.
function NewProjectCard({ data, onCreated }: { data: BooksData; onCreated?: () => void }) {
  const [clients, setClients] = useState<Client[]>([])
  const [form, setForm] = useState(empty())
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState({ text: '', error: false })

  useEffect(() => {
    fetchClients().then(setClients, () => setClients([]))
  }, [])

  const set = (name: 'name' | 'client' | 'phone' | 'agreedFee' | 'percent') => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [name]: e.target.value })
  const fail = (text: string) => setMessage({ text, error: true })

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setMessage({ text: '', error: false })
    if (!form.name.trim() || !form.client.trim()) return fail('Enter the project and the client.')
    if (data.projects.some((project) => same(project.name, form.name))) return fail('A project with that name already exists.')
    const percent = form.percent === '' ? 0 : Number(form.percent)
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) return fail('Nextudio % must be between 0 and 100.')
    const agreed = form.agreedFee === '' ? null : Number(form.agreedFee)
    if (agreed !== null && (!Number.isFinite(agreed) || agreed < 0)) return fail('The agreed fee cannot be negative.')
    // the project account takes the next free account number by itself
    const code = nextAccountCode(data)
    const known = clients.find((client) => same(client.name, form.client))
    setBusy(true)
    try {
      await booksPost(
        '/projects',
        {
          client_id: known ? String(known.id) : null,
          new_client: known ? null : { name: form.client.trim(), email: null, phone: form.phone.trim() || null },
          name: form.name.trim(),
          start_date: null,
          fee_percent: percent,
          fees_count_as: form.type === 'design' ? 'design' : 'contracting',
          project_type: form.type,
          total_fee: agreed,
          site_account: form.ownAccount ? { code, name: form.name.trim() } : null,
        },
        'Could not create the project.'
      )
      setMessage({ text: 'Project created and linked everywhere.', error: false })
      setForm(empty())
      await data.reload()
      fetchClients().then(setClients, () => undefined)
      onCreated?.()
    } catch (err) {
      fail(getErrorMessage(err, 'Could not save: try again'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card" data-new-project>
      <h2>New project / client</h2>
      <form className={styles.form} onSubmit={save} noValidate>
        <label>Project name<input maxLength={200} placeholder="e.g. Hamra Villa" value={form.name} onChange={set('name')} /></label>
        <label>Client<input maxLength={200} list="books-client-names" placeholder="New or existing client" value={form.client} onChange={set('client')} /></label>
        <datalist id="books-client-names">{clients.map((client) => <option key={client.id} value={client.name} />)}</datalist>
        <label>Client WhatsApp / phone<input type="tel" maxLength={50} value={form.phone} onChange={set('phone')} /></label>
        <label>
          Type
          <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as ProjectType })}>
            {Object.entries(PROJECT_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>Agreed fee (USD)<input type="number" min="0" step="0.01" placeholder="Optional" value={form.agreedFee} onChange={set('agreedFee')} /></label>
        <label>Nextudio % on site works<input type="number" min="0" max="100" step="0.1" placeholder="e.g. 12" value={form.percent} onChange={set('percent')} /></label>
        <label className={styles.tick}><input type="checkbox" checked={form.ownAccount} onChange={(e) => setForm({ ...form, ownAccount: e.target.checked })} />Open a project account for the client&apos;s site money (contracting projects)</label>
        <button type="submit" className="btn-primary" disabled={busy}>{busy && <Spinner />} Create project</button>
        <p className={styles.msg + (message.error ? ' ' + styles.msgError : '')} role="status">{message.text}</p>
      </form>
      <p className="stat-note">A new project appears at once in every Project list (Money in, Money out, Receipts, Invoices), on this page, in Profit and loss, and on the Dashboard. With a project account it also gets its own statement under Accounts.</p>
    </div>
  )
}

export default NewProjectCard
