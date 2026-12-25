import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, query } from '../api'
import styles from '../Books.module.css'
import { dayName, isNegative, listOf, lockSentence, minus, money, monthName } from '../format'
import type { BooksData, Dashboard, Locks } from '../types'

// money in less money out, to the cent
const difference = (moneyIn: string, moneyOut: string) => (Math.round(Number(moneyIn) * 100) - Math.round(Number(moneyOut) * 100)) / 100
const negative = (value: string | number) => (isNegative(value) ? ' negative' : '')

// Named amounts, largest first, each with a bar as a share of the largest, and their total
function BarList({ rows }: { rows: { label: string; amount: number }[] }) {
  const shown = rows.filter((row) => Math.abs(row.amount) > 0.004).sort((x, y) => y.amount - x.amount)
  if (shown.length === 0) return <p className="stat-note">Nothing yet this month.</p>
  const max = Math.max(1, ...shown.map((row) => row.amount))
  const total = shown.reduce((sum, row) => sum + Math.round(row.amount * 100), 0) / 100
  return (
    <>
      {shown.map((row) => (
        <div key={row.label} className={styles.barRow}>
          <span>{row.label}</span>
          <div className={styles.track}><i style={{ width: `${((Math.max(0, row.amount) / max) * 100).toFixed(1)}%` }} /></div>
          <b>{money(row.amount)}</b>
        </div>
      ))}
      <div className={styles.barRow + ' ' + styles.barTotal}><span><b>Total</b></span><span /><b>{money(total)}</b></div>
    </>
  )
}

// Nextudio's money: today's money and where it is, the client money held in project accounts, money in and out
// month by month, the year at a glance with how the money gets to today's figure, and one month by category.
function DashboardTab({ data }: { data: BooksData }) {
  const clock = localDateString()
  // the year the screens show: a year that still has an open month stays, also after the next one has started. Then
  // "today" on this screen is the last day of that year.
  const year = data.year
  const today = year === clock.slice(0, 4) ? clock : `${year}-12-31`
  // the category card: Nextudio's own accounts, all project accounts, or one project account; and its month
  const [scope, setScope] = useState('company')
  const [pickedMonth, setMonth] = useState('')
  const month = pickedMonth.startsWith(year) ? pickedMonth : today.slice(0, 7)
  const projectAccounts = data.accounts.filter((account) => account.kind === 'money' && account.project_id !== null)
  const chosen = projectAccounts.find((account) => account.id === scope)

  const board = useLoadData(() => booksGet<Dashboard>(`/dashboard${query({ year })}`, 'Could not load the dashboard.'), [year], 'Could not load the dashboard.')
  const clients = useLoadData(() => booksGet<Dashboard>(`/dashboard${query({ year, scope: 'projects' })}`, 'Could not load the client money.'), [year], 'Could not load the client money.')
  const categoryPath = `/dashboard${query({ year, scope: scope === 'company' ? 'company' : scope === 'projects' ? 'projects' : 'project', project_id: chosen?.project_id ?? null, month })}`
  const categories = useLoadData(() => booksGet<Dashboard>(categoryPath, 'Could not load the categories.'), [categoryPath], 'Could not load the categories.')
  const locks = useLoadData(() => booksGet<Locks>('/locks', 'Could not load the locks.'), [], 'Could not load the locks.')

  const d = board.data
  const bridge = d?.bridge ?? null
  if (board.loading && !d) return <><h1>Nextudio money</h1><PageLoader label="Loading the dashboard..." /></>
  if (!d || !bridge) return <><h1>Nextudio money</h1><p className="error-message">{board.error}</p></>

  const thisMonth = d.months.find((row) => row.month === today.slice(0, 7)) ?? { month: today.slice(0, 7), in: '0', out: '0' }
  const monthMax = Math.max(1, ...d.months.flatMap((row) => [Number(row.in), Number(row.out)]))
  const keeping = d.company_accounts.filter((account) => account.clients_money_kept !== null && Number(account.clients_money_kept) !== 0)
  const keptIn = keeping.map((account) => account.name).join(' and ') || "Nextudio's accounts"
  // whose client money that is, when the projects' accounts say: "Short name $1,000 and Other $5"
  const parts = bridge.clients_money_parts ?? []
  const partsAddUp = parts.length > 0 && Math.round(parts.reduce((sum, part) => sum + Number(part.amount), 0) * 100) === Math.round(Number(bridge.clients_money) * 100)
  const whose = partsAddUp ? listOf(parts.map((part) => `${part.label} ${money(part.amount)}`)) : ''
  const hasClientMoney = Number(bridge.clients_money) !== 0
  const held = d.project_accounts
  const sumOf = (values: string[]) => values.reduce((sum, value) => sum + Math.round(Number(value) * 100), 0) / 100
  const months = Array.from({ length: 12 }, (_, index) => `${year}-${String(12 - index).padStart(2, '0')}`)
  const money26 = clients.data?.client_money ?? null
  const moved = money26 ? Number(money26.moved_to_company) - Number(money26.put_back) : 0
  const otherProjects = money26 ? Math.round((Number(money26.today) - Number(money26.opening) - Number(money26.received) + Number(money26.paid_out) + moved) * 100) / 100 : 0
  const shownCategories = categories.data?.categories ?? []

  return (
    <>
      <h1>Nextudio money</h1>
      <p className={styles.sub}>{locks.data ? lockSentence(locks.data.locked_through, today) : ' '}</p>

      <dl className="dashboard-metrics">
        <div className={styles.kpiMain}><dt>Nextudio's money today</dt><dd data-kpi="now" className={negative(bridge.own_now).trim() || undefined}>{money(bridge.own_now)}<span>{money(bridge.now)} in the {d.company_accounts.length} accounts{hasClientMoney && (whose ? `, less ${whose} still in ${keptIn}` : `, less ${money(bridge.clients_money)} client money still in ${keptIn}`)}</span></dd></div>
        <div><dt>Money in · {monthName(thisMonth.month)}</dt><dd>{money(thisMonth.in)}<span>Into Nextudio accounts this month</span></dd></div>
        <div><dt>Money out · {monthName(thisMonth.month)}</dt><dd>{money(thisMonth.out)}<span>From Nextudio accounts this month</span></dd></div>
        <div><dt>Still to collect</dt><dd>{money(d.glance?.to_collect ?? 0)}<span>Open invoices and retention</span></dd></div>
      </dl>

      <div className={styles.grid2}>
        <div className="card">
          <h2>Where the money is</h2>
          <div className={styles.scroll}>
            <table className="data-table">
              <thead><tr><th>Account</th><th className="num">Today</th></tr></thead>
              <tbody>
                {d.company_accounts.map((account) => (
                  <tr key={account.account_id}><td>{account.name}</td><td className={'num' + negative(account.now)}>{money(account.now)}</td></tr>
                ))}
                <tr className={styles.totalRow}><td>Total in the accounts</td><td className="num">{money(bridge.now)}</td></tr>
                {hasClientMoney && <tr><td>{whose ? `Less ${whose} (client money in ${keptIn})` : `Less client money in ${keptIn}`}</td><td className="num">{minus(bridge.clients_money)}</td></tr>}
                <tr className={styles.totalRow}><td>Nextudio's own money</td><td className={'num' + negative(bridge.own_now)}>{money(bridge.own_now)}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <div className="card">
          <h2>Client money held in project accounts</h2>
          <div className={styles.scroll}>
            <table className="data-table">
              <thead><tr><th>Project</th><th className="num">Cash today</th><th className="num">Nextudio fees inside</th><th className="num">Client's money</th></tr></thead>
              <tbody>
                {held.map((account) => (
                  <tr key={account.account_id}>
                    <td>{account.name}{account.note && <div className="stat-note">{account.note}</div>}</td>
                    <td className={'num' + negative(account.cash)}>{money(account.cash)}</td>
                    <td className="num">{Number(account.fees_inside) !== 0 ? money(account.fees_inside) : ''}</td>
                    <td className={'num' + negative(account.clients_money)}>{money(account.clients_money)}</td>
                  </tr>
                ))}
                <tr className={styles.totalRow}><td>Total</td><td className="num">{money(sumOf(held.map((account) => account.cash)))}</td><td className="num">{money(sumOf(held.map((account) => account.fees_inside)))}</td><td className="num">{money(sumOf(held.map((account) => account.clients_money)))}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="card">
        <h2>Money in and money out by month</h2>
        <div className={styles.legend}><span><i className={styles.swatchIn} />Money in</span><span><i className={styles.swatchOut} />Money out</span></div>
        <div className={styles.scroll}>
          <table className="data-table">
            <thead><tr><th>Month</th><th></th><th className="num">Money in</th><th className="num">Money out</th><th className="num">Difference</th></tr></thead>
            <tbody>
              {d.months.map((row) => (
                <tr key={row.month} className={row.month === today.slice(0, 7) ? styles.currentRow : undefined}>
                  <td>{monthName(row.month)}</td>
                  <td className={styles.monthBars} aria-hidden="true">
                    <div className={styles.monthIn} style={{ width: `${((Number(row.in) / monthMax) * 100).toFixed(1)}%` }} />
                    <div className={styles.monthOut} style={{ width: `${((Number(row.out) / monthMax) * 100).toFixed(1)}%` }} />
                  </td>
                  <td className="num">{money(row.in)}</td>
                  <td className="num">{money(row.out)}</td>
                  <td className={'num' + negative(difference(row.in, row.out))}>{money(difference(row.in, row.out))}</td>
                </tr>
              ))}
              <tr className={styles.totalRow}><td>Total</td><td></td><td className="num">{money(d.money_in)}</td><td className="num">{money(d.money_out)}</td><td className={'num' + negative(difference(d.money_in, d.money_out))}>{money(difference(d.money_in, d.money_out))}</td></tr>
            </tbody>
          </table>
        </div>
        <p className="stat-note">Money moved between Nextudio's own accounts is left out.{data.historyEnd && ` ${dayName(`${data.historyEnd.slice(0, 4)}-01-01`).replace(`, ${data.historyEnd.slice(0, 4)}`, '')} to ${dayName(data.historyEnd)} are the locked ${data.historyEnd.slice(0, 4)} figures, and new entries add to their month.`}</p>
      </div>

      <div className="card">
        <h2>{year} at a glance (live)</h2>
        <dl className="dashboard-metrics">
          <div><dt>Total received {year}</dt><dd>{money(d.money_in)}</dd></div>
          <div><dt>Nextudio fees {year}</dt><dd>{money(d.glance?.income ?? 0)}</dd></div>
          <div><dt>Total money out {year}</dt><dd>{money(d.money_out)}</dd></div>
          <div><dt>Money left today</dt><dd className={negative(bridge.own_now).trim() || undefined}>{money(bridge.own_now)}</dd></div>
        </dl>
        <div className={styles.bridges}>
          <div className={styles.scroll} data-bridge>
            <table className="data-table">
              <thead><tr><th>How we get to today's money: Nextudio</th><th className="num">Amount</th></tr></thead>
              <tbody>
                <tr><td>Opening balance, {dayName(d.from)}{bridge.opening_accounts.length > 0 && ` (${bridge.opening_accounts.map((account) => `${account.name} ${money(account.amount)}`).join(', ')})`}</td><td className={'num' + negative(bridge.own_opening)}>{money(bridge.own_opening)}</td></tr>
                {Number(bridge.other) !== 0 && <tr><td>{bridge.clients_money_stated ? `${keptIn} difference (small bank amounts outside money in and out)` : 'Other moves'}</td><td className={'num' + negative(bridge.other)}>{money(bridge.other)}</td></tr>}
                {Number(bridge.corrections) !== 0 && <tr><td>+ Correction entries</td><td className={'num' + negative(bridge.corrections)}>{money(bridge.corrections)}</td></tr>}
                <tr><td>+ Total received {year}</td><td className="num">{money(bridge.money_in)}</td></tr>
                <tr><td>&minus; Total money out {year}</td><td className="num">{minus(bridge.money_out)}</td></tr>
                {Number(bridge.put_back) !== 0 && <tr><td>&minus; Put back into project accounts</td><td className="num">{minus(bridge.put_back)}</td></tr>}
                <tr className={styles.totalRow}><td>= Nextudio's money today</td><td className={'num' + negative(bridge.own_now)}>{money(bridge.own_now)}</td></tr>
              </tbody>
            </table>
          </div>
          {money26 && (
            <div className={styles.scroll}>
              <table className="data-table">
                <thead><tr><th>How we get to today's money: project accounts (client money)</th><th className="num">Amount</th></tr></thead>
                <tbody>
                  <tr><td>Opening balance, {dayName(d.from)} (client money already held)</td><td className={'num' + negative(money26.opening)}>{money(money26.opening)}</td></tr>
                  <tr><td>+ Received {year} (site money from clients)</td><td className="num">{money(money26.received)}</td></tr>
                  <tr><td>&minus; Paid out {year} (suppliers, site costs, partners)</td><td className="num">{minus(money26.paid_out)}</td></tr>
                  <tr><td>&minus; Moved to Nextudio (fees taken{(money26.paid_company ?? []).length > 0 && `, ${listOf((money26.paid_company ?? []).map((name) => `${name}'s`))} payment${(money26.paid_company ?? []).length > 1 ? 's' : ''} to Nextudio`}){Number(money26.put_back) !== 0 && `, less ${money(money26.put_back)} put back`}</td><td className="num">{minus(moved)}</td></tr>
                  {Math.abs(otherProjects) > 0.004 && <tr><td>Other difference</td><td className={'num' + negative(otherProjects)}>{money(otherProjects)}</td></tr>}
                  <tr className={styles.totalRow}><td>= Client money in project accounts today</td><td className={'num' + negative(money26.today)}>{money(money26.today)}</td></tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <h2 className={styles.titleRow}>
          Money in and out by category
          <span>
            <select aria-label="Whose money" value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="company">Nextudio (its {d.company_accounts.length} accounts)</option>
              <option value="projects">All project accounts (client money)</option>
              {held.map((account) => <option key={account.account_id} value={account.account_id}>{account.name}</option>)}
            </select>
            <select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)}>
              {months.map((key) => <option key={key} value={key}>{monthName(key)}</option>)}
            </select>
          </span>
        </h2>
        <p className="stat-note">
          {scope !== 'company' && "Client money held in project accounts. This is not Nextudio's income: only the fees Nextudio takes from it are. "}
          Every line in {scope === 'company' ? `Nextudio's ${d.company_accounts.length} accounts` : 'the project account'} for the month you pick: lines already in the books plus the ones you add. Totals match the monthly table. Project site money{parts.length > 0 && ` (${parts.map((part) => part.label).join(', ')}, site accounts)`} and moves between Nextudio's own accounts are left out.
        </p>
        {categories.loading && !categories.data ? <PageLoader label="Loading the categories..." /> : (
          <div className={styles.columns}>
            <div><h3>Money in</h3><BarList rows={shownCategories.map((row) => ({ label: row.label, amount: Number(row.in) }))} /></div>
            <div><h3>Money out</h3><BarList rows={shownCategories.map((row) => ({ label: row.label, amount: Number(row.out) }))} /></div>
          </div>
        )}
      </div>
    </>
  )
}

export default DashboardTab
