import { useCallback, useEffect, useMemo, useState } from 'react'
import { addBookEntry, cancelBookEntry, fetchBookStatement } from '../api'
import type { BookEntry, BookStatement } from '../types'
import { lineMatches } from '../find'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

const today = () => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

// '2026-12' -> 'December 2026'
function monthName(month: string) {
  const [year, number] = month.split('-').map(Number)
  return new Date(Date.UTC(year, number - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

// One account's statement: every amount that came in or went out with the balance after it, for the
// whole history or one month, and the place where a new entry is added.
function BookStatementView({ bookId, onBack }: { bookId: string; onBack: () => void }) {
  const [statement, setStatement] = useState<BookStatement | null>(null)
  const [month, setMonth] = useState('')
  const [loadError, setLoadError] = useState('')
  const [adding, setAdding] = useState<'in' | 'out' | null>(null)
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today())
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState('')
  const [cancelTarget, setCancelTarget] = useState<BookEntry | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // finding a line in what is listed: by typing, and money in or out only
  const [find, setFind] = useState('')
  const [way, setWay] = useState<'' | 'in' | 'out'>('')
  const listed = useMemo(
    () => (statement?.entries ?? []).filter((entry) => (way === '' || entry.direction === way) && lineMatches(find, [entry.description, entry.category, entry.date], entry.amount)),
    [statement, find, way],
  )
  const finding = find.trim() !== '' || way !== ''
  const foundTotal = (direction: 'in' | 'out') => listed.filter((entry) => !entry.cancelled_at && entry.direction === direction).reduce((sum, entry) => sum + Number(entry.amount), 0)

  const load = useCallback(async (forMonth: string) => {
    try {
      setStatement(await fetchBookStatement(bookId, forMonth))
      setLoadError('')
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load the statement.')
    }
  }, [bookId])

  useEffect(() => {
    load(month)
  }, [load, month])

  function startAdding(direction: 'in' | 'out') {
    setCancelTarget(null)
    setError('')
    setAdding(direction)
  }

  async function handleAdd(event: React.FormEvent) {
    event.preventDefault()
    if (!adding) return
    const value = Number(amount)
    if (amount === '' || Number.isNaN(value) || value <= 0) return setError('Enter the amount.')
    if (!date) return setError('Enter the date.')
    if (!description.trim()) return setError('Say what it was.')
    setError('')
    setBusy(true)
    try {
      await addBookEntry(bookId, { direction: adding, amount: value, entry_date: date, description, category })
      setAdding(null)
      setAmount('')
      setDescription('')
      setCategory('')
      setDate(today())
      await load(month)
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
      await cancelBookEntry(cancelTarget.id, reason)
      setCancelTarget(null)
      setReason('')
      await load(month)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel it.')
    } finally {
      setBusy(false)
    }
  }

  if (!statement) {
    return (
      <>
        <button type="button" className={styles.textButton} onClick={onBack}>← Back</button>
        {loadError ? <p className={styles.formError} role="alert">{loadError}</p> : <p className={styles.empty} role="status">Loading the statement...</p>}
      </>
    )
  }

  const { book } = statement
  const isClient = book.kind === 'client'

  return (
    <>
      <button type="button" className={styles.textButton} onClick={onBack}>← Back</button>

      <div className={styles.intro}>
        <div>
          <h1 className={styles.title}>{book.name}</h1>
          <p className={styles.lead}>{isClient ? `Client money${book.client_name ? ` · ${book.client_name}` : ''}` : 'Company money'}</p>
        </div>
        {!adding && (
          <div className={styles.formActions}>
            <button type="button" className={styles.scan} onClick={() => startAdding('in')}>Money in</button>
            <button type="button" className={styles.back} onClick={() => startAdding('out')}>Money out</button>
          </div>
        )}
      </div>

      <dl className={`${styles.facts} ${styles.supplierFacts}`}>
        <div>
          <dt>Money in</dt>
          <dd>{usd.format(Number(book.money_in))}</dd>
        </div>
        <div>
          <dt>Money out</dt>
          <dd>{usd.format(Number(book.money_out))}</dd>
        </div>
        <div className={Number(book.balance) < 0 ? styles.owed : styles.settled}>
          <dt>Balance</dt>
          <dd>{usd.format(Number(book.balance))}</dd>
        </div>
      </dl>

      {loadError && <p className={styles.formError} role="alert">{loadError}</p>}

      {adding && (
        <form className={styles.addSite} onSubmit={handleAdd} noValidate>
          <h2 className={styles.panelTitle}>{adding === 'in' ? `Money into ${book.name}` : `Money out of ${book.name}`}</h2>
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
          <label className={styles.field}>
            What was it?
            <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} placeholder={adding === 'in' ? 'e.g. Payment from the client' : 'e.g. Office rent'} />
          </label>
          <label className={styles.field}>
            {adding === 'in' ? 'From whom (optional)' : 'Paid to / for (optional)'}
            <input value={category} onChange={(e) => setCategory(e.target.value)} maxLength={100} list="book-categories" placeholder="A person, or e.g. Bank fees" />
            <datalist id="book-categories">
              {statement.paid_to.map((item) => <option key={item.name} value={item.name} />)}
            </datalist>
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
          <h2 className={styles.panelTitle}>Cancel "{cancelTarget.description}" of {usd.format(Number(cancelTarget.amount))}?</h2>
          <p className={styles.empty}>It stays in the statement, marked as cancelled, and stops counting.</p>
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

      {statement.paid_to.length > 0 && (
        <section className={styles.site}>
          <h2 className={styles.siteName}>Paid to each</h2>
          <p className={styles.empty}>What went out to each one, less anything they gave back. Whole history.</p>
          <ul className={styles.divisions}>
            {statement.paid_to.map((item) => (
              <li key={item.name} className={styles.division}>
                <span className={styles.divisionName}>{item.name}</span>
                <span className={styles.divisionAmount}>{usd.format(Number(item.paid))}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className={styles.statementHead}>
        <h2 className={styles.siteName}>Statement of account</h2>
        <label className={styles.field}>
          Period
          <select value={month} onChange={(e) => setMonth(e.target.value)}>
            <option value="">Whole history</option>
            {statement.months.map((value) => (
              <option key={value} value={value}>{monthName(value)}</option>
            ))}
          </select>
        </label>
      </div>

      {statement.undated_entries > 0 && (
        <p className={styles.empty}>
          {statement.undated_entries} {statement.undated_entries === 1 ? 'line has' : 'lines have'} no date in the sheet they were loaded from. They are listed first, in the sheet's order, and count in every month's starting balance.
        </p>
      )}

      {statement.entries.length > 5 && (
        <div className={styles.filters}>
          <input
            type="search"
            className={styles.filterFind}
            value={find}
            onChange={(e) => setFind(e.target.value)}
            placeholder="Filter this list: name, what it was for, or amount"
            aria-label="Filter these lines"
          />
          <div className={styles.filterChips} role="group" aria-label="Show">
            <button type="button" className={styles.filterChip} aria-pressed={way === ''} onClick={() => setWay('')}>All</button>
            <button type="button" className={styles.filterChip} aria-pressed={way === 'in'} onClick={() => setWay('in')}>Money in</button>
            <button type="button" className={styles.filterChip} aria-pressed={way === 'out'} onClick={() => setWay('out')}>Money out</button>
          </div>
          {finding && (
            <p className={styles.filterCount} role="status">
              Showing {listed.length} of {statement.entries.length} lines: {usd.format(foundTotal('in'))} in, {usd.format(foundTotal('out'))} out.{' '}
              <button type="button" className={styles.filterClear} onClick={() => { setFind(''); setWay('') }}>Show all</button>
            </p>
          )}
        </div>
      )}

      {statement.entries.length === 0 && !statement.month ? (
        <p className={styles.placeholder}>Nothing yet. Use Money in and Money out to add the first entries.</p>
      ) : (
        <table className={styles.statement}>
          <thead>
            <tr>
              <th>Date</th>
              <th>What</th>
              <th className={styles.num}>In</th>
              <th className={styles.num}>Out</th>
              <th className={styles.num}>Balance</th>
              <th><span className={styles.srOnly}>Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {statement.month && !finding && (
              <tr className={styles.carryRow}>
                <td colSpan={4}>Balance at the start of {monthName(statement.month)}</td>
                <td className={styles.num} data-label="Balance">{usd.format(Number(statement.opening_balance))}</td>
                <td></td>
              </tr>
            )}
            {listed.map((entry) => (
              <tr key={entry.id} className={entry.cancelled_at ? styles.cancelledRow : undefined}>
                <td data-label="Date">{entry.date ?? 'No date'}</td>
                <td data-label="What">
                  <span>{entry.description}</span>
                  {entry.category && <span className={styles.divisionNote}>{entry.category}</span>}
                  {entry.cancelled_at && <span className={styles.cancelledTag}>Cancelled: {entry.cancel_reason}</span>}
                </td>
                <td className={styles.num} data-label="In">{entry.direction === 'in' ? usd.format(Number(entry.amount)) : ''}</td>
                <td className={styles.num} data-label="Out">{entry.direction === 'out' ? usd.format(Number(entry.amount)) : ''}</td>
                <td className={styles.num} data-label="Balance">{entry.cancelled_at ? '' : usd.format(Number(entry.balance))}</td>
                <td data-label="">
                  {!entry.cancelled_at && (
                    <button type="button" className={styles.textButton} onClick={() => { setAdding(null); setError(''); setReason(''); setCancelTarget(entry) }}>Cancel</button>
                  )}
                </td>
              </tr>
            ))}
            {finding && listed.length === 0 && (
              <tr><td colSpan={6}>No line matches.</td></tr>
            )}
            {statement.month && !finding && (
              <tr className={styles.carryRow}>
                <td colSpan={4}>Balance at the end of {monthName(statement.month)}</td>
                <td className={styles.num} data-label="Balance">{usd.format(Number(statement.closing_balance))}</td>
                <td></td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </>
  )
}

export default BookStatementView
