import { useCallback, useEffect, useState } from 'react'
import { addSiteMoney, cancelSiteMoney, fetchSiteMoney } from '../api'
import type { SiteMoneyEntry, SiteMoneyPage } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

const today = () => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

// The money of one site: what the client paid in, what went out, the company's share and what is
// left - and the place where a client payment or the company's share is recorded.
function SiteMoneyView({ projectId, onBack }: { projectId: string; onBack: () => void }) {
  const [page, setPage] = useState<SiteMoneyPage | null>(null)
  const [loadError, setLoadError] = useState('')
  const [adding, setAdding] = useState<'client_in' | 'to_company' | null>(null)
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today())
  const [note, setNote] = useState('')
  // where the company's share goes (one of its own places); '' = not recorded in any
  const [place, setPlace] = useState<string | null>(null)
  const [cancelTarget, setCancelTarget] = useState<SiteMoneyEntry | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const placeValue = place ?? page?.places[0]?.id ?? ''

  const load = useCallback(async () => {
    try {
      setPage(await fetchSiteMoney(projectId))
      setLoadError('')
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load the site.')
    }
  }, [projectId])

  useEffect(() => {
    load()
  }, [load])

  function startAdding(kind: 'client_in' | 'to_company') {
    setCancelTarget(null)
    setError('')
    setAdding(kind)
  }

  async function handleAdd(event: React.FormEvent) {
    event.preventDefault()
    if (!adding) return
    const value = Number(amount)
    if (amount === '' || Number.isNaN(value) || value <= 0) return setError('Enter the amount.')
    if (!date) return setError('Enter the date.')
    setError('')
    setBusy(true)
    try {
      setPage(await addSiteMoney(projectId, { kind: adding, amount: value, entry_date: date, note, place_id: adding === 'to_company' && placeValue ? placeValue : null }))
      setAdding(null)
      setAmount('')
      setNote('')
      setDate(today())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the entry.')
    } finally {
      setBusy(false)
    }
  }

  async function handleCancel(event: React.FormEvent) {
    event.preventDefault()
    if (!cancelTarget) return
    if (!reason.trim()) return setError('Say why it is being cancelled.')
    setError('')
    setBusy(true)
    try {
      await cancelSiteMoney(cancelTarget.id, reason)
      setCancelTarget(null)
      setReason('')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel it.')
    } finally {
      setBusy(false)
    }
  }

  if (!page) {
    return (
      <>
        <button type="button" className={styles.textButton} onClick={onBack}>← All sites</button>
        {loadError ? <p className={styles.formError} role="alert">{loadError}</p> : <p className={styles.empty} role="status">Loading the site...</p>}
      </>
    )
  }

  const { site, money, company_name: company } = page
  const otherIn = Number(money.paid_in) - Number(money.client_paid)

  return (
    <>
      <button type="button" className={styles.textButton} onClick={onBack}>← All sites</button>

      <div className={styles.intro}>
        <div>
          <h1 className={styles.title}>{site.name}</h1>
          <p className={styles.lead}>{site.client_name} · the money of this site</p>
        </div>
        {!adding && (
          <div className={styles.formActions}>
            <button type="button" className={styles.scan} onClick={() => startAdding('client_in')}>Client paid in</button>
            <button type="button" className={styles.back} onClick={() => startAdding('to_company')}>{company}'s share</button>
          </div>
        )}
      </div>

      <dl className={`${styles.facts} ${styles.supplierFacts}`}>
        <div>
          <dt>Client paid in</dt>
          <dd>{usd.format(Number(money.client_paid))}</dd>
        </div>
        {otherIn !== 0 && (
          <div>
            <dt>Other money in</dt>
            <dd>{usd.format(otherIn)}</dd>
          </div>
        )}
        <div>
          <dt>Paid out (suppliers and costs)</dt>
          <dd>{usd.format(Number(money.paid_out))}</dd>
        </div>
        <div>
          <dt>For {company}</dt>
          <dd>{usd.format(Number(money.company_share))}</dd>
        </div>
        <div className={Number(money.left) < 0 ? styles.owed : styles.settled}>
          <dt>Left for the site</dt>
          <dd>{usd.format(Number(money.left))}</dd>
        </div>
      </dl>
      <p className={styles.empty}>Left = everything paid in, less what was paid out, less {company}'s share. Receipts and payments to suppliers are on the Sites and Suppliers pages; this page holds the client's payments and {company}'s share.</p>

      {loadError && <p className={styles.formError} role="alert">{loadError}</p>}

      {adding && (
        <form className={styles.addSite} onSubmit={handleAdd} noValidate>
          <h2 className={styles.panelTitle}>{adding === 'client_in' ? `${site.client_name} paid in for ${site.name}` : `${company}'s share from ${site.name}`}</h2>
          <div className={styles.fieldRow}>
            <label className={styles.field}>
              Amount (USD)
              <input type="number" min="0" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
            </label>
            <label className={styles.field}>
              Date
              <input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
            </label>
          </div>
          {adding === 'to_company' && page.places.length > 0 && (
            <label className={styles.field}>
              Where did the money go?
              <select value={placeValue} onChange={(e) => setPlace(e.target.value)}>
                {page.places.map((item) => <option key={item.id} value={item.id}>{company}'s {item.name}</option>)}
                <option value="">Do not add it to {company}'s money</option>
              </select>
            </label>
          )}
          <label className={styles.field}>
            Note (optional)
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={adding === 'client_in' ? 'e.g. Cash, second payment' : 'e.g. 10% of November'} />
          </label>
          {error && <p className={styles.formError} role="alert">{error}</p>}
          <div className={styles.formActions}>
            <button type="submit" className={styles.scan} disabled={busy}>{busy ? 'Saving...' : 'Save'}</button>
            <button type="button" className={styles.back} onClick={() => setAdding(null)} disabled={busy}>Cancel</button>
          </div>
        </form>
      )}

      {cancelTarget && (
        <form className={styles.addSite} onSubmit={handleCancel} noValidate>
          <h2 className={styles.panelTitle}>Cancel "{cancelTarget.label}" of {usd.format(Number(cancelTarget.amount))} from {cancelTarget.date}?</h2>
          <p className={styles.empty}>It stays in the list, marked as cancelled, and stops counting.</p>
          <label className={styles.field}>
            Why is it being cancelled?
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />
          </label>
          {error && <p className={styles.formError} role="alert">{error}</p>}
          <div className={styles.formActions}>
            <button type="submit" className={styles.scan} disabled={busy}>{busy ? 'Cancelling...' : 'Cancel it'}</button>
            <button type="button" className={styles.back} onClick={() => setCancelTarget(null)} disabled={busy}>Keep it</button>
          </div>
        </form>
      )}

      <div className={styles.statementHead}>
        <h2 className={styles.siteName}>Client payments and {company}'s share</h2>
      </div>

      {page.entries.length === 0 ? (
        <p className={styles.placeholder}>Nothing yet. Use "Client paid in" when the client hands over money for this site.</p>
      ) : (
        <table className={styles.statement}>
          <thead>
            <tr>
              <th>Date</th>
              <th>What</th>
              <th className={styles.num}>In</th>
              <th className={styles.num}>Out</th>
              <th><span className={styles.srOnly}>Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {page.entries.map((entry) => (
              <tr key={entry.id} className={entry.cancelled_at ? styles.cancelledRow : undefined}>
                <td data-label="Date">{entry.date}</td>
                <td data-label="What">
                  <span>{entry.kind === 'to_company' ? `${company}'s share` : entry.kind === 'from_company' ? `Put back by ${company}` : entry.label}</span>
                  {entry.note && <span className={styles.divisionNote}>{entry.note}</span>}
                  {entry.place_name && <span className={styles.divisionNote}>Added to {company}'s {entry.place_name}</span>}
                  {entry.cancelled_at && <span className={styles.cancelledTag}>Cancelled: {entry.cancel_reason}</span>}
                </td>
                <td className={styles.num} data-label="In">{entry.direction === 'in' ? usd.format(Number(entry.amount)) : ''}</td>
                <td className={styles.num} data-label="Out">{entry.direction === 'out' ? usd.format(Number(entry.amount)) : ''}</td>
                <td data-label="">
                  {!entry.cancelled_at && (
                    <button type="button" className={styles.textButton} onClick={() => { setAdding(null); setError(''); setReason(''); setCancelTarget(entry) }}>Cancel</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}

export default SiteMoneyView
