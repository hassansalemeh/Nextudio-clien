import { useState } from 'react'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet } from '../api'
import styles from '../Books.module.css'
import { PdfButton, ReportPaper } from './DocumentView'
import type { BooksData } from '../types'

type Report = 'trial-balance' | 'profit-and-loss' | 'balance-sheet' | 'cash-flow' | 'account-balances' | 'general-ledger'
const REPORTS: { key: Report; label: string }[] = [
  { key: 'trial-balance', label: 'Trial balance' },
  { key: 'profit-and-loss', label: 'Profit and loss' },
  { key: 'balance-sheet', label: 'Balance sheet' },
  { key: 'cash-flow', label: 'Cash flow' },
  { key: 'account-balances', label: 'Account balances' },
  { key: 'general-ledger', label: 'General ledger' },
]
// these two show one day, not a period
const AS_AT: Report[] = ['trial-balance', 'balance-sheet']

// The reports. Each one is a sheet of paper built by the server from the lines of the books, and its PDF is made
// from the very same rows. An empty "To" means today.
function ReportsTab({ data }: { data: BooksData }) {
  // the year the screens show: its last day stands for today once that year is over
  const year = data.year
  const today = year === localDateString().slice(0, 4) ? localDateString() : `${year}-12-31`
  const [report, setReport] = useState<Report>('trial-balance')
  const [from, setFrom] = useState(`${year}-01-01`)
  const [to, setTo] = useState('')
  // the general ledger opens on the first money account of the company; "All accounts" is the empty choice
  const [accountId, setAccountId] = useState<string | null>(null)
  // the accounts that have a line, as the ledger names them
  const ledger = useLoadData(() => booksGet<{ id: string; code: string; name: string }[]>('/reports/ledger-accounts', 'Could not load the accounts.'), [], 'Could not load the accounts.')
  const accounts = ledger.data ?? []
  const firstMoney = data.accounts.filter((account) => account.kind === 'money' && account.project_id === null).sort((x, y) => Number(x.id) - Number(y.id))[0]
  // (an account without a line is not in the list: the ledger then opens on all accounts)
  const chosenAccount = accountId ?? (firstMoney && (!ledger.data || accounts.some((account) => account.id === firstMoney.id)) ? firstMoney.id : '')
  const asAt = AS_AT.includes(report)
  const label = REPORTS.find((item) => item.key === report)?.label ?? ''
  const params = asAt ? { as_of: to || today } : { from: from || `${year}-01-01`, to: to || today, account_id: report === 'general-ledger' ? chosenAccount || null : null }

  return (
    <>
      <h1>Reports</h1>
      <p className={styles.sub}>Pick a report and the dates. Every report is built from all the {year} lines plus every new entry, so it is always up to date.</p>
      <div className="card">
        <div className={styles.tabs}>
          {REPORTS.map((item) => <button key={item.key} type="button" aria-pressed={report === item.key} className={styles.tab + (report === item.key ? ' ' + styles.tabActive : '')} onClick={() => setReport(item.key)}>{item.label}</button>)}
        </div>
        <form className={styles.form} onSubmit={(e) => e.preventDefault()}>
          {!asAt && <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>}
          <label>{asAt ? 'As at' : 'To'}<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          {report === 'general-ledger' && (
            <label>
              Account
              <select value={chosenAccount} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">All accounts</option>
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.code} {account.name}</option>)}
              </select>
            </label>
          )}
        </form>
        <div className={styles.actions}>
          <PdfButton primary name={report} params={params} label={`Save ${label.toLowerCase()} as PDF`} />
          {!to && <span className="stat-note">To = today.</span>}
        </div>
        <ReportPaper key={report} name={report} params={params} />
      </div>
    </>
  )
}

export default ReportsTab
