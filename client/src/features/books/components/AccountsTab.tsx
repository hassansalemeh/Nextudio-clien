import { useState } from 'react'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet } from '../api'
import styles from '../Books.module.css'
import { dayAfter, yearEnd, yearStart } from '../listTools'
import type { BooksData, Locks } from '../types'
import DocumentView, { PdfButton } from './DocumentView'

// Every account with its opening, what came in, what went out and its closing, over the dates chosen;
// and the statement of any one of them
function AccountsTab({ data }: { data: BooksData }) {
  const today = localDateString()
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`)
  const [to, setTo] = useState(today)
  const [accountId, setAccountId] = useState('')
  const fullYear = from === yearStart(to) && to === yearEnd(to)
  const account = data.accounts.find((a) => a.id === accountId)
  // the open books: everything after the lock date
  const locks = useLoadData(() => booksGet<Locks>('/locks'), [], 'Could not load the locks.')
  const openFrom = locks.data?.locked_through ? dayAfter(locks.data.locked_through) : null

  return (
    <>
      <div className="card">
        <h2>Accounts</h2>
        <div className={styles.toolbar}>
          <label>From<input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
          <label>To<input type="date" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
          <button type="button" className="btn-sm btn-ghost" aria-pressed={fullYear} onClick={() => { setFrom(yearStart(to)); setTo(yearEnd(to)) }}>Full year {to.slice(0, 4)}</button>
          <button type="button" className="btn-sm btn-ghost" onClick={() => { setFrom(`${today.slice(0, 7)}-01`); setTo(today) }}>This month</button>
          {openFrom && openFrom <= today && <button type="button" className="btn-sm btn-ghost" onClick={() => { setFrom(openFrom); setTo(today) }}>Open books (since {openFrom})</button>}
          <PdfButton name="account-balances" params={{ from, to }} />
        </div>
        <DocumentView name="account-balances" params={{ from, to }} />
      </div>
      <div className="card">
        <h2>Statement of one account</h2>
        <div className={styles.toolbar}>
          <label>
            Account
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Select an account</option>
              {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </select>
          </label>
          {accountId && <PdfButton name="account-statement" params={{ account_id: accountId, from, to }} />}
        </div>
        {accountId ? <DocumentView key={accountId} name="account-statement" params={{ account_id: accountId, from, to }} showTitle /> : <p className="empty-state">Choose an account to see its lines with a running balance, over the same dates.</p>}
        {account && !account.is_active && <p className="stat-note">This account is no longer in use.</p>}
      </div>
    </>
  )
}

export default AccountsTab
