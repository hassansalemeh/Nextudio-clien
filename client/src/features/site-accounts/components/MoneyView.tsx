import { useEffect, useState } from 'react'
import { createBook, fetchBooks } from '../api'
import type { Book, BookKind, BookList } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

// The Money page: the company's own money and the money held for clients, kept apart. Each account
// opens its statement (money in, money out, balance).
function MoneyView({ onOpen, onOpenSite }: { onOpen: (bookId: string) => void; onOpenSite: (siteId: string) => void }) {
  const [list, setList] = useState<BookList | null>(null)
  const [loadError, setLoadError] = useState('')
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<BookKind>('company')
  const [clientName, setClientName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    fetchBooks()
      .then(setList)
      .catch((err) => setLoadError(err instanceof Error ? err.message : 'Could not load the accounts.'))
  }, [])

  async function handleAdd(event: React.FormEvent) {
    event.preventDefault()
    if (!name.trim()) return setError('Enter a name for the account.')
    setError('')
    setBusy(true)
    try {
      const statement = await createBook({ name, kind, client_name: kind === 'client' ? clientName : '' })
      onOpen(statement.book.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the account.')
      setBusy(false)
    }
  }

  function section(title: string, note: string, totalLabel: string, total: string, books: Book[], emptyText: string) {
    return (
      <section className={styles.site}>
        <div className={styles.siteHead}>
          <div>
            <h2 className={styles.siteName}>{title}</h2>
            <p className={styles.empty}>{note}</p>
          </div>
          <dl className={styles.facts}>
            <div className={Number(total) < 0 ? styles.owed : undefined}>
              <dt>{totalLabel}</dt>
              <dd>{usd.format(Number(total))}</dd>
            </div>
          </dl>
        </div>
        {books.length === 0 ? (
          <p className={styles.empty}>{emptyText}</p>
        ) : (
          <ul className={styles.supplierList}>
            {books.map((book) => (
              <li key={book.id}>
                <button type="button" className={styles.supplierRow} onClick={() => onOpen(book.id)}>
                  <span className={styles.supplierWho}>
                    <span className={styles.supplierName}>{book.name}</span>
                    {book.client_name && <span className={styles.divisionNote}>{book.client_name}</span>}
                  </span>
                  <span className={styles.supplierFigure}>
                    <span className={styles.divisionNote}>In</span>
                    {usd.format(Number(book.money_in))}
                  </span>
                  <span className={styles.supplierFigure}>
                    <span className={styles.divisionNote}>Out</span>
                    {usd.format(Number(book.money_out))}
                  </span>
                  <span className={`${styles.supplierFigure} ${styles.supplierOwed} ${Number(book.balance) < 0 ? styles.owed : styles.settled}`}>
                    <span className={styles.divisionNote}>Balance</span>
                    {usd.format(Number(book.balance))}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    )
  }

  return (
    <>
      <div className={styles.intro}>
        <div>
          <h1 className={styles.title}>Money</h1>
          <p className={styles.lead}>The company's own money, and the money clients handed over for their projects. The two are never mixed.</p>
        </div>
        {!adding && <button type="button" className={styles.scan} onClick={() => { setError(''); setAdding(true) }}>New account</button>}
      </div>

      {loadError && <p className={styles.formError} role="alert">{loadError}</p>}
      {!list && !loadError && <p className={styles.empty} role="status">Loading the accounts...</p>}

      {adding && (
        <form className={styles.addSite} onSubmit={handleAdd} noValidate>
          <fieldset className={styles.choice}>
            <legend>Whose money is it?</legend>
            <label>
              <input type="radio" name="book-kind" checked={kind === 'company'} onChange={() => setKind('company')} />
              <strong>The company's</strong>
              <small>A safe, a bank or Whish account</small>
            </label>
            <label>
              <input type="radio" name="book-kind" checked={kind === 'client'} onChange={() => setKind('client')} />
              <strong>A client's</strong>
              <small>Money handed over for their project</small>
            </label>
          </fieldset>
          <div className={styles.fieldRow}>
            <label className={styles.field}>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus placeholder={kind === 'client' ? 'The project, e.g. Wollo Sefer' : 'e.g. Office safe'} />
            </label>
            {kind === 'client' && (
              <label className={styles.field}>
                Client (optional)
                <input value={clientName} onChange={(e) => setClientName(e.target.value)} maxLength={150} />
              </label>
            )}
          </div>
          {error && <p className={styles.formError} role="alert">{error}</p>}
          <div className={styles.formActions}>
            <button type="submit" className={styles.scan} disabled={busy}>{busy ? 'Adding...' : 'Add account'}</button>
            <button type="button" className={styles.back} onClick={() => setAdding(false)} disabled={busy}>Cancel</button>
          </div>
        </form>
      )}

      {list && (
        <>
          {section('Company money', "The company's own: money from projects that are not sites, what was spent, what is left.", 'Left in total', list.company_balance, list.company, 'No company account yet.')}
          <section className={styles.site}>
            <div className={styles.siteHead}>
              <div>
                <h2 className={styles.siteName}>{list.company_name}'s share from the sites</h2>
                <p className={styles.empty}>What {list.company_name} took from each site it runs. It is recorded on the site, under "Client payments and {list.company_name}'s share".</p>
              </div>
              <dl className={styles.facts}>
                <div>
                  <dt>In total</dt>
                  <dd>{usd.format(Number(list.site_share_total))}</dd>
                </div>
              </dl>
            </div>
            {list.site_shares.length === 0 ? (
              <p className={styles.empty}>Nothing taken from a site yet.</p>
            ) : (
              <ul className={styles.divisions}>
                {list.site_shares.map((site) => (
                  <li key={site.id}>
                    <button type="button" className={`${styles.division} ${styles.divisionButton}`} onClick={() => onOpenSite(site.id)}>
                      <span className={styles.divisionName}>{site.name}</span>
                      <span className={styles.divisionAmount}>{usd.format(Number(site.share))}</span>
                      <span className={styles.divisionNote}>{site.client_name} · open</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {section('Client money', 'Handed over by clients for their projects: what came in, who it was paid to, what is left of it.', 'Held in total', list.client_balance, list.client, 'No client account yet.')}
        </>
      )}
    </>
  )
}

export default MoneyView
