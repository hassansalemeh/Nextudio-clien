import { useCallback, useEffect, useMemo, useState } from 'react'
import { addBookEntry, cancelBookEntry, createBook, fetchCompanyMoney } from '../api'
import type { CompanyEntry, CompanyMoney } from '../types'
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

type Props = { onOpenAccount: (bookId: string) => void; onOpenSite: (siteId: string) => void }

// The company's own money, as simply as it can be said: where it is kept and how much is there now,
// then one list of everything that came in and went out. "Money in" and "Money out" are the two
// things done here every day; adding a place to keep money is a small link, done once or twice ever.
function CompanyMoneyView({ onOpenAccount, onOpenSite }: Props) {
  const [data, setData] = useState<CompanyMoney | null>(null)
  // null until the first load picks the latest month that has entries; '' = the whole history
  const [month, setMonth] = useState<string | null>(null)
  const [place, setPlace] = useState('')
  const [loadError, setLoadError] = useState('')
  const [adding, setAdding] = useState<'in' | 'out' | null>(null)
  const [entryPlace, setEntryPlace] = useState<string | null>(null)
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today())
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState('')
  const [addingPlace, setAddingPlace] = useState(false)
  const [placeName, setPlaceName] = useState('')
  const [cancelTarget, setCancelTarget] = useState<CompanyEntry | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // finding a line in what is listed: by typing, and money in or out only
  const [find, setFind] = useState('')
  const [way, setWay] = useState<'' | 'in' | 'out'>('')
  const listed = useMemo(
    () => (data?.entries ?? []).filter((entry) => (way === '' || entry.direction === way) && lineMatches(find, [entry.description, entry.category, entry.place_name, entry.date], entry.amount)),
    [data, find, way],
  )
  const finding = find.trim() !== '' || way !== ''
  const foundTotal = (direction: 'in' | 'out') => listed.filter((entry) => !entry.cancelled_at && entry.direction === direction).reduce((sum, entry) => sum + Number(entry.amount), 0)

  const load = useCallback(async (forMonth: string | null, forPlace: string) => {
    try {
      let next = await fetchCompanyMoney(forMonth ?? '', forPlace)
      // first visit: open on the latest month that has something, not on years of history
      if (forMonth === null && next.months.length > 0) {
        next = await fetchCompanyMoney(next.months[0], forPlace)
        setMonth(next.months[0])
      } else if (forMonth === null) {
        setMonth('')
      }
      setData(next)
      setLoadError('')
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load the money.')
    }
  }, [])

  useEffect(() => {
    // the first load picks the month itself; after that every change of month or place reloads
    load(month, place)
  }, [load, month, place])

  const entryPlaceValue = entryPlace ?? (place || data?.places[0]?.id || '')

  function startAdding(direction: 'in' | 'out') {
    setCancelTarget(null)
    setAddingPlace(false)
    setError('')
    setAdding(direction)
  }

  async function handleAdd(event: React.FormEvent) {
    event.preventDefault()
    if (!adding) return
    const value = Number(amount)
    if (!entryPlaceValue) return setError('Choose where the money is kept.')
    if (amount === '' || Number.isNaN(value) || value <= 0) return setError('Enter the amount.')
    if (!date) return setError('Enter the date.')
    if (!description.trim()) return setError('Say what it was.')
    setError('')
    setBusy(true)
    try {
      await addBookEntry(entryPlaceValue, { direction: adding, amount: value, entry_date: date, description, category })
      setAdding(null)
      setAmount('')
      setDescription('')
      setCategory('')
      // show the month the entry belongs to, so it is seen straight away
      const entryMonth = date.slice(0, 7)
      setDate(today())
      if (month !== '' && month !== entryMonth) setMonth(entryMonth)
      else await load(month, place)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the entry.')
    } finally {
      setBusy(false)
    }
  }

  async function handleAddPlace(event: React.FormEvent) {
    event.preventDefault()
    if (!placeName.trim()) return setError('Give the place a name.')
    setError('')
    setBusy(true)
    try {
      await createBook({ name: placeName, kind: 'company', client_name: '' })
      setAddingPlace(false)
      setPlaceName('')
      await load(month, place)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the place.')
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
      await load(month, place)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel it.')
    } finally {
      setBusy(false)
    }
  }

  if (!data) {
    return loadError ? <p className={styles.formError} role="alert">{loadError}</p> : <p className={styles.empty} role="status">Loading...</p>
  }

  const company = data.company_name
  const noPlaces = data.places.length === 0
  const chosenPlace = data.places.find((item) => item.id === place)

  return (
    <>
      <div className={styles.intro}>
        <div>
          <h1 className={styles.title}>{company}'s money</h1>
          <p className={styles.lead}>What came in, what went out, and what {company} has now. The sites and their suppliers are not here: this is {company}'s own.</p>
        </div>
        {!adding && !noPlaces && (
          <div className={styles.formActions}>
            <button type="button" className={styles.scan} onClick={() => startAdding('in')}>Money in</button>
            <button type="button" className={styles.back} onClick={() => startAdding('out')}>Money out</button>
          </div>
        )}
      </div>

      <dl className={`${styles.facts} ${styles.supplierFacts}`}>
        {data.places.map((item) => (
          <div key={item.id}>
            <dt>{item.name}</dt>
            <dd>{usd.format(Number(item.balance))}</dd>
          </div>
        ))}
        {data.places.length > 1 && (
          <div className={Number(data.total_balance) < 0 ? styles.owed : styles.settled}>
            <dt>{company} has now</dt>
            <dd>{usd.format(Number(data.total_balance))}</dd>
          </div>
        )}
      </dl>
      {!addingPlace && (
        <button type="button" className={styles.textButton} onClick={() => { setAdding(null); setCancelTarget(null); setError(''); setAddingPlace(true) }}>
          {noPlaces ? `Start here: add the first place ${company} keeps money` : '+ Add a place where money is kept'}
        </button>
      )}

      {loadError && <p className={styles.formError} role="alert">{loadError}</p>}

      {addingPlace && (
        <form className={styles.addSite} onSubmit={handleAddPlace} noValidate>
          <h2 className={styles.panelTitle}>A place where {company} keeps its money</h2>
          <p className={styles.empty}>For example the safe, Whish, or a bank account. It is added once; after that you only use Money in and Money out.</p>
          <label className={styles.field}>
            Name
            <input value={placeName} onChange={(e) => setPlaceName(e.target.value)} maxLength={100} autoFocus placeholder="e.g. Bank" />
          </label>
          {error && <p className={styles.formError} role="alert">{error}</p>}
          <div className={styles.formActions}>
            <button type="submit" className={styles.scan} disabled={busy}>{busy ? 'Adding...' : 'Add the place'}</button>
            <button type="button" className={styles.back} onClick={() => setAddingPlace(false)} disabled={busy}>Cancel</button>
          </div>
        </form>
      )}

      {adding && (
        <form className={styles.addSite} onSubmit={handleAdd} noValidate>
          <h2 className={styles.panelTitle}>{adding === 'in' ? `Money came in to ${company}` : `${company} paid money out`}</h2>
          <div className={styles.fieldRow}>
            <label className={styles.field}>
              {adding === 'in' ? 'Where was it put?' : 'Where was it taken from?'}
              <select value={entryPlaceValue} onChange={(e) => setEntryPlace(e.target.value)}>
                {data.places.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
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
            <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} placeholder={adding === 'in' ? 'e.g. Design fee from a client' : 'e.g. Office rent, a salary'} />
          </label>
          <label className={styles.field}>
            {adding === 'in' ? 'From whom (optional)' : 'Paid to (optional)'}
            <input value={category} onChange={(e) => setCategory(e.target.value)} maxLength={100} />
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

      {!noPlaces && (
        <>
          <div className={styles.statementHead}>
            <h2 className={styles.siteName}>Everything in and out</h2>
            <div className={styles.fieldRow}>
              <label className={styles.field}>
                Period
                <select value={month ?? ''} onChange={(e) => setMonth(e.target.value)}>
                  <option value="">Whole history</option>
                  {data.months.map((value) => <option key={value} value={value}>{monthName(value)}</option>)}
                </select>
              </label>
              {data.places.length > 1 && (
                <label className={styles.field}>
                  Place
                  <select value={place} onChange={(e) => { setEntryPlace(null); setPlace(e.target.value) }}>
                    <option value="">All places</option>
                    {data.places.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
              )}
            </div>
          </div>

          <p className={styles.empty}>
            {data.month ? monthName(data.month) : 'Whole history'}{chosenPlace ? `, ${chosenPlace.name}` : ''}: {usd.format(Number(data.money_in))} came in, {usd.format(Number(data.money_out))} went out.
            {data.undated_entries > 0 && ` ${data.undated_entries} loaded ${data.undated_entries === 1 ? 'line has' : 'lines have'} no date; they count in every starting balance and show under "Whole history".`}
          </p>

          {data.entries.length > 5 && (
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
                  Showing {listed.length} of {data.entries.length} lines: {usd.format(foundTotal('in'))} in, {usd.format(foundTotal('out'))} out.{' '}
                  <button type="button" className={styles.filterClear} onClick={() => { setFind(''); setWay('') }}>Show all</button>
                </p>
              )}
            </div>
          )}

          {data.entries.length === 0 && !data.month ? (
            <p className={styles.placeholder}>Nothing yet. Use Money in when {company} receives money, and Money out when it pays something.</p>
          ) : (
            <table className={styles.statement}>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>What</th>
                  <th className={styles.num}>In</th>
                  <th className={styles.num}>Out</th>
                  <th className={styles.num}>{chosenPlace ? `In ${chosenPlace.name}` : `${company} has`}</th>
                  <th><span className={styles.srOnly}>Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {data.month && !finding && (
                  <tr className={styles.carryRow}>
                    <td colSpan={4}>At the start of {monthName(data.month)}</td>
                    <td className={styles.num} data-label="Balance">{usd.format(Number(data.opening_balance))}</td>
                    <td></td>
                  </tr>
                )}
                {listed.map((entry) => (
                  <tr key={entry.id} className={entry.cancelled_at ? styles.cancelledRow : undefined}>
                    <td data-label="Date">{entry.date ?? 'No date'}</td>
                    <td data-label="What">
                      <span>{entry.description}</span>
                      <span className={styles.divisionNote}>{[data.places.length > 1 && !chosenPlace ? entry.place_name : '', entry.category].filter(Boolean).join(' · ')}</span>
                      {entry.cancelled_at && <span className={styles.cancelledTag}>Cancelled: {entry.cancel_reason}</span>}
                    </td>
                    <td className={styles.num} data-label="In">{entry.direction === 'in' ? usd.format(Number(entry.amount)) : ''}</td>
                    <td className={styles.num} data-label="Out">{entry.direction === 'out' ? usd.format(Number(entry.amount)) : ''}</td>
                    <td className={styles.num} data-label="Balance">{entry.cancelled_at ? '' : usd.format(Number(entry.balance))}</td>
                    <td data-label="">
                      {!entry.cancelled_at && !entry.from_site && (
                        <button type="button" className={styles.textButton} onClick={() => { setAdding(null); setAddingPlace(false); setError(''); setReason(''); setCancelTarget(entry) }}>Cancel</button>
                      )}
                    </td>
                  </tr>
                ))}
                {finding && listed.length === 0 && (
                  <tr><td colSpan={6}>No line matches.</td></tr>
                )}
                {data.month && !finding && (
                  <tr className={styles.carryRow}>
                    <td colSpan={4}>At the end of {monthName(data.month)}</td>
                    <td className={styles.num} data-label="Balance">{usd.format(Number(data.closing_balance))}</td>
                    <td></td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </>
      )}

      {data.site_shares.length > 0 && (
        <section className={styles.site}>
          <h2 className={styles.siteName}>Taken from the sites so far: {usd.format(Number(data.site_share_total))}</h2>
          <p className={styles.empty}>{company}'s share of each site. It is recorded on the site; press one to open it.</p>
          <ul className={styles.divisions}>
            {data.site_shares.map((site) => (
              <li key={site.id}>
                <button type="button" className={`${styles.division} ${styles.divisionButton}`} onClick={() => onOpenSite(site.id)}>
                  <span className={styles.divisionName}>{site.name}</span>
                  <span className={styles.divisionAmount}>{usd.format(Number(site.share))}</span>
                  <span className={styles.divisionNote}>{site.client_name}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.client_accounts.length > 0 && (
        <section className={styles.site}>
          <h2 className={styles.siteName}>Held for clients</h2>
          <p className={styles.empty}>Money a client handed over that is not {company}'s. It is never counted above.</p>
          <ul className={styles.divisions}>
            {data.client_accounts.map((account) => (
              <li key={account.id}>
                <button type="button" className={`${styles.division} ${styles.divisionButton}`} onClick={() => onOpenAccount(account.id)}>
                  <span className={styles.divisionName}>{account.name}</span>
                  <span className={styles.divisionAmount}>{usd.format(Number(account.balance))}</span>
                  <span className={styles.divisionNote}>{account.client_name ?? 'Client money'}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

export default CompanyMoneyView
