import { useState } from 'react'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { booksGet, query } from '../api'
import styles from '../Books.module.css'
import { dayName, money } from '../format'
import type { DivisionReport } from '../types'

type Props = {
  title: string
  // one project account (Accounts), or every account that sorts its site costs by division (Projects)
  accountId?: string
}

// Site costs by construction division: one row per division with what each account paid, the number of payments
// and the total. Click a division to see its payments. It is of the whole books, whatever dates a screen shows.
// Nothing is shown while no account sorts its site costs by division, or none of them paid a site cost yet.
function DivisionTable({ title, accountId }: Props) {
  const path = `/reports/divisions${query({ account_id: accountId })}`
  const report = useLoadData(() => booksGet<DivisionReport>(path, 'Could not load the site costs by division.'), [path], 'Could not load the site costs by division.')
  // the division whose payments are open ('none': the payments without one)
  const [open, setOpen] = useState<string | null>(null)
  const data = report.data
  if (!data || data.rows.length === 0) return null
  const accounts = data.accounts
  const multi = accounts.length > 1
  const columns = (multi ? accounts.length : 0) + 3

  return (
    <div className="card" data-division-table>
      <h2>{title}</h2>
      <p className="stat-note">Every site cost paid from {multi ? 'the project accounts' : 'this account'}{data.since ? ` since ${dayName(data.since)}` : ''}, by division (whatever dates are picked). Click a division to see its payments.</p>
      <div className={styles.scroll}>
        <table className={'data-table ' + styles.lines}>
          <thead>
            <tr>
              <th>Division</th>
              {multi && accounts.map((account) => <th key={account.id} className="num">{account.name}</th>)}
              <th className="num">Payments</th>
              <th className="num">Total paid</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => {
              const key = row.division || 'none'
              return [
                <tr key={key}>
                  <td><button type="button" className={styles.link} aria-expanded={open === key} onClick={() => setOpen(open === key ? null : key)}>{row.label}</button></td>
                  {multi && accounts.map((account) => <td key={account.id} className="num">{row.amounts[account.id] && Number(row.amounts[account.id]) !== 0 ? money(row.amounts[account.id]) : ''}</td>)}
                  <td className="num">{row.payments}</td>
                  <td className="num">{money(row.total)}</td>
                </tr>,
                open === key && (
                  <tr key={`${key}-payments`} data-division-payments>
                    <td colSpan={columns}>
                      <table className="data-table">
                        <thead><tr><th>Date</th><th>Account</th><th>Paid to · description</th><th className="num">Amount</th></tr></thead>
                        <tbody>
                          {row.lines.map((line, index) => (
                            <tr key={`${line.entry_id}-${index}`}>
                              <td>{line.date}</td>
                              <td>{line.account}</td>
                              <td className={styles.wrap}>{line.who}{line.description && line.description !== line.who ? `${line.who ? ' · ' : ''}${line.description}` : ''}</td>
                              <td className="num">{money(line.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </td>
                  </tr>
                ),
              ]
            })}
            <tr className={styles.totalRow}>
              <td>Total</td>
              {multi && accounts.map((account) => <td key={account.id} className="num">{money(data.totals.amounts[account.id] ?? 0)}</td>)}
              <td className="num">{data.totals.payments}</td>
              <td className="num">{money(data.totals.total)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  )
}

export default DivisionTable
