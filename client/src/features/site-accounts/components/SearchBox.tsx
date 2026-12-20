import { useEffect, useRef, useState } from 'react'
import { searchEverything } from '../api'
import type { SearchResults } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

const SITE_MONEY_WORDS: Record<string, string> = {
  client_in: 'Paid in by the client',
  to_company: 'Company share',
  from_company: 'Put in by the company',
  other_in: 'Money in',
  other_out: 'Money out',
}

// Search everything: a Search button in the top bar opens one panel. Type a name, a word from a note,
// a receipt number or an amount, and it looks in suppliers, sites, receipts, the company's money and
// client payments at once. Choosing a result opens the page it lives on. (It is a button and not a box
// on the page so it is never mistaken for a page's own "Filter this list" box.)
function SearchBox({ onOpen }: { onOpen: (path: string) => void }) {
  const [text, setText] = useState('')
  const [results, setResults] = useState<SearchResults | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  // search a moment after the typing stops; an answer to an older question is ignored
  useEffect(() => {
    const query = text.trim()
    if (query.length < 2) {
      setResults(null)
      setError('')
      return
    }
    let current = true
    const timer = window.setTimeout(() => {
      searchEverything(query)
        .then((found) => { if (current) { setResults(found); setError('') } })
        .catch((err) => { if (current) setError(err instanceof Error ? err.message : 'Could not search.') })
    }, 250)
    return () => { current = false; window.clearTimeout(timer) }
  }, [text])

  // a click anywhere else closes the results
  useEffect(() => {
    function away(event: MouseEvent) {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [])

  function go(path: string) {
    setOpen(false)
    setText('')
    onOpen(path)
  }

  const nothing = results && !results.suppliers.length && !results.sites.length && !results.receipts.length && !results.money.length && !results.site_money.length
  const showing = text.trim().length >= 2

  return (
    <>
      <button type="button" className={styles.back} onClick={() => setOpen(true)} aria-haspopup="dialog">
        <span aria-hidden="true">⌕</span> Search
      </button>
      {open && (
        <div className={styles.searchVeil}>
          <div className={styles.searchPanel} ref={box} role="dialog" aria-modal="true" aria-label="Search everything">
            <div className={styles.searchTop}>
              <input
                type="search"
                className={styles.searchInput}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}
                placeholder="Search everything: a name, a note, a receipt number or an amount"
                aria-label="Search everything in Site Accounts"
                maxLength={100}
                autoFocus
              />
              <button type="button" className={styles.back} onClick={() => setOpen(false)}>Close</button>
            </div>
            {!showing && <p className={styles.searchNote}>Looks in suppliers, sites, receipts, client payments and the company's money, all at once.</p>}
      {showing && (
        <div className={styles.searchResults} role="region" aria-label="Search results">
          {error && <p className={styles.formError} role="alert">{error}</p>}
          {!results && !error && <p className={styles.searchNote}>Searching...</p>}
          {nothing && <p className={styles.searchNote}>Nothing found for “{results.query}”.</p>}

          {results && results.suppliers.length > 0 && (
            <section>
              <h3 className={styles.searchGroup}>Suppliers</h3>
              {results.suppliers.map((item) => (
                <button type="button" key={item.id} className={styles.searchRow} onClick={() => go(`/site-accounts/suppliers/${item.id}`)}>
                  <span className={styles.searchMain}>{item.name}</span>
                  <span className={styles.searchSide}>{item.trade ?? 'Statement of account'}</span>
                </button>
              ))}
            </section>
          )}

          {results && results.sites.length > 0 && (
            <section>
              <h3 className={styles.searchGroup}>Sites</h3>
              {results.sites.map((item) => (
                <button type="button" key={item.id} className={styles.searchRow} onClick={() => go(`/site-accounts/sites/${item.id}`)}>
                  <span className={styles.searchMain}>{item.name}</span>
                  <span className={styles.searchSide}>Client: {item.client_name}</span>
                </button>
              ))}
            </section>
          )}

          {results && results.receipts.length > 0 && (
            <section>
              <h3 className={styles.searchGroup}>Receipts on sites</h3>
              {results.receipts.map((item) => (
                <button type="button" key={item.id} className={styles.searchRow} onClick={() => go(`/site-accounts/sites/${item.site_id}/divisions/${item.division_id}`)}>
                  <span className={styles.searchMain}>
                    {usd.format(Number(item.amount))} · {item.who ?? 'No supplier'}{item.cancelled ? ' (cancelled)' : ''}
                  </span>
                  <span className={styles.searchSide}>
                    {item.date} · {item.where}{item.reference ? ` · no. ${item.reference}` : ''}{item.note ? ` · ${item.note}` : ''}
                  </span>
                </button>
              ))}
            </section>
          )}

          {results && results.site_money.length > 0 && (
            <section>
              <h3 className={styles.searchGroup}>Money on sites</h3>
              {results.site_money.map((item) => (
                <button type="button" key={item.id} className={styles.searchRow} onClick={() => go(`/site-accounts/sites/${item.site_id}`)}>
                  <span className={styles.searchMain}>
                    {usd.format(Number(item.amount))} · {SITE_MONEY_WORDS[item.kind] ?? item.kind}{item.cancelled ? ' (cancelled)' : ''}
                  </span>
                  <span className={styles.searchSide}>{item.date} · {item.site_name}{item.note ? ` · ${item.note}` : ''}</span>
                </button>
              ))}
            </section>
          )}

          {results && results.money.length > 0 && (
            <section>
              <h3 className={styles.searchGroup}>Company and client money</h3>
              {results.money.map((item) => (
                <button type="button" key={item.id} className={styles.searchRow} onClick={() => go(`/site-accounts/money/${item.place_id}`)}>
                  <span className={styles.searchMain}>
                    {usd.format(Number(item.amount))} {item.direction === 'in' ? 'in' : 'out'} · {item.description}{item.cancelled ? ' (cancelled)' : ''}
                  </span>
                  <span className={styles.searchSide}>{item.date ?? 'No date'} · {item.place_name}{item.category ? ` · ${item.category}` : ''}</span>
                </button>
              ))}
            </section>
          )}

          {results && !nothing && <p className={styles.searchNote}>The newest few of each kind are shown. Add a word to narrow it down.</p>}
        </div>
      )}
          </div>
        </div>
      )}
    </>
  )
}

export default SearchBox
