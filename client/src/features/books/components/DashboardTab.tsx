import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, query } from '../api'
import styles from '../Books.module.css'
import { isNegative, money } from '../format'
import type { BooksData, Dashboard } from '../types'

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
// money in less money out, to the cent
const difference = (moneyIn: string, moneyOut: string) => ((Math.round(Number(moneyIn) * 100) - Math.round(Number(moneyOut) * 100)) / 100).toFixed(2)
const monthName = (month: string) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`

// Two thin bars, money in above money out, each as a share of the largest amount in the table
function Bars({ moneyIn, moneyOut, max }: { moneyIn: number; moneyOut: number; max: number }) {
  const width = (value: number) => `${max > 0 ? Math.max(value > 0 ? 1 : 0, (value / max) * 100) : 0}%`
  return (
    <div className={styles.bars} aria-hidden="true">
      <div className={styles.barIn} style={{ width: width(moneyIn) }} />
      <div className={styles.barOut} style={{ width: width(moneyOut) }} />
    </div>
  )
}

// The year at a glance: the money from the opening to today, in and out month by month, and one month by
// category. For the company's own money, for all projects' client money, or for one project.
function DashboardTab({ data }: { data: BooksData }) {
  const today = localDateString()
  const [scope, setScope] = useState<'company' | 'projects' | 'project'>('company')
  const [projectId, setProjectId] = useState('')
  const [year, setYear] = useState(today.slice(0, 4))
  const [month, setMonth] = useState('')
  const waiting = scope === 'project' && !projectId
  const path = `/dashboard${query({ scope, project_id: scope === 'project' ? projectId : null, year, month })}`
  const board = useLoadData(() => (waiting ? Promise.resolve(null) : booksGet<Dashboard>(path, 'Could not load the dashboard.')), [path, waiting], 'Could not load the dashboard.')
  const d = board.data
  const own = d?.bridge ?? null
  const years = Array.from({ length: 4 }, (_, index) => String(Number(today.slice(0, 4)) - index))
  const negative = (value: string) => (isNegative(value) ? 'negative' : undefined)
  const monthMax = d ? Math.max(...d.months.flatMap((m) => [Number(m.in), Number(m.out)]), 0) : 0
  const categoryMax = d ? Math.max(...d.categories.flatMap((c) => [Number(c.in), Number(c.out)]), 0) : 0

  return (
    <>
      <div className={'card ' + styles.toolbar}>
        <label>
          Show
          <select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
            <option value="company">The company</option>
            <option value="projects">All projects (client money)</option>
            <option value="project">One project</option>
          </select>
        </label>
        {scope === 'project' && (
          <label>
            Project
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Select a project</option>
              {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
        <label>Year<select value={year} onChange={(e) => { setYear(e.target.value); setMonth('') }}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select></label>
      </div>
      {waiting ? <p className="empty-state">Choose the project.</p> : board.loading && !d ? <PageLoader label="Loading the dashboard..." /> : !d ? <p className="error-message">{board.error}</p> : (
        <>
          <section className={styles.kpiSection}>
            <h2>{scope === 'company' ? "The company's money" : scope === 'projects' ? 'Client money held for all projects' : 'Client money held for this project'}, {d.from} to {d.to}</h2>
            <dl className="dashboard-metrics">
              {/* the company's tiles show its own money, so that opening + in - out is "Now"; clients' money in its accounts is in the card below */}
              <div><dt>Opening</dt><dd data-kpi="opening" className={negative(own ? own.own_opening : d.opening)}>{money(own ? own.own_opening : d.opening)}<span>{own ? `The company's own money on ${d.from}` : `On ${d.from}`}</span></dd></div>
              <div><dt>Money in</dt><dd>{money(d.money_in)}<span>Since the opening</span></dd></div>
              <div><dt>Money out</dt><dd>{money(d.money_out)}<span>Since the opening</span></dd></div>
              <div className={styles.kpiMain}><dt>Now</dt><dd data-kpi="now" className={negative(own ? own.own_now : d.now)}>{money(own ? own.own_now : d.now)}<span>{own ? (Number(own.clients_money) !== 0 ? `The company's own money on ${d.to}. In its accounts: ${money(own.now)}, with clients' money` : `The company's own money on ${d.to}`) : `On ${d.to}`}</span></dd></div>
              {scope === 'company' && <div><dt>Fees earned, not yet moved</dt><dd>{money(d.fees_not_moved)}<span>Still in project accounts</span></dd></div>}
            </dl>
            {scope === 'company' && <p className="stat-note">Money in and money out are real cash into and out of the company's own accounts. A fee charged on a site cost counts as money in only when its cash is moved to a company account. Moves between the company's own accounts are neither. Income and costs are just below.</p>}
          </section>

          {d.bridge && (
            <div className="card" data-bridge>
              <h2>How the company gets to today's money</h2>
              <table className="data-table">
                <tbody>
                  <tr>
                    <td>
                      The company's own money on {d.from}
                      {d.bridge.opening_accounts.length > 0 && <div className="stat-note">{d.bridge.opening_accounts.map((a) => `${a.name} ${money(a.amount)}`).join(', ')}</div>}
                    </td>
                    <td className={'num ' + (negative(d.bridge.own_opening) ?? '')}>{money(d.bridge.own_opening)}</td>
                  </tr>
                  <tr><td>+ Money in</td><td className="num">{money(d.bridge.money_in)}</td></tr>
                  <tr><td>&minus; Money out</td><td className="num">{money(d.bridge.money_out)}</td></tr>
                  {Number(d.bridge.put_back) !== 0 && <tr><td>&minus; Put back into project accounts</td><td className="num">{money(d.bridge.put_back)}</td></tr>}
                  {Number(d.bridge.corrections) !== 0 && <tr><td>+ Correction entries</td><td className={'num ' + (negative(d.bridge.corrections) ?? '')}>{money(d.bridge.corrections)}</td></tr>}
                  {Number(d.bridge.other) !== 0 && <tr><td>{d.bridge.clients_money_stated ? '+ Difference (small amounts outside money in and money out)' : '+ Other moves'}</td><td className={'num ' + (negative(d.bridge.other) ?? '')}>{money(d.bridge.other)}</td></tr>}
                  <tr className={styles.totalRow}><td><strong>= The company's own money on {d.to}</strong></td><td className={'num ' + (negative(d.bridge.own_now) ?? '')}><strong>{money(d.bridge.own_now)}</strong></td></tr>
                  <tr><td>+ Clients' money in the company's accounts</td><td className={'num ' + (negative(d.bridge.clients_money) ?? '')}>{money(d.bridge.clients_money)}</td></tr>
                  {!d.bridge.clients_money_stated && d.bridge.clients.map((row) => (
                    <tr key={row.project_id ?? 'none'}><td className="stat-note">&nbsp;&nbsp;{row.project_name ?? 'No project'}</td><td className={'num stat-note ' + (negative(row.amount) ?? '')}>{money(row.amount)}</td></tr>
                  ))}
                  <tr className={styles.totalRow}><td><strong>= In the company's accounts now</strong></td><td className={'num ' + (negative(d.bridge.now) ?? '')}><strong>{money(d.bridge.now)}</strong></td></tr>
                </tbody>
              </table>
              {d.bridge.clients_money_stated
                ? <p className="stat-note">Clients' money in the company's accounts is the amount stated on the accounts themselves, as the imported books state it. The lines add up to {money(d.bridge.clients_money_from_lines)}; the difference is the row above. It is not the company's money.</p>
                : <p className="stat-note">Clients' money in the company's accounts is worked out from the lines, never typed: money that came into a company account on its way to a project's own account, less what was passed on. It is not the company's, and is in neither money in nor money out.</p>}
            </div>
          )}

          {d.client_money && (
            <div className="card">
              <h2>How the project accounts get to today's money</h2>
              <table className="data-table">
                <tbody>
                  <tr><td>Opening</td><td className={'num ' + (negative(d.client_money.opening) ?? '')}>{money(d.client_money.opening)}</td></tr>
                  <tr><td>+ Received from clients</td><td className="num">{money(d.client_money.received)}</td></tr>
                  <tr><td>&minus; Paid out for the site</td><td className="num">{money(d.client_money.paid_out)}</td></tr>
                  <tr><td>&minus; Moved to the company (fees, payments to the company){Number(d.client_money.put_back) !== 0 && `, less ${money(d.client_money.put_back)} put back`}</td><td className="num">{money(String(Number(d.client_money.moved_to_company) - Number(d.client_money.put_back)))}</td></tr>
                  <tr className={styles.totalRow}><td><strong>= Today</strong></td><td className={'num ' + (negative(d.client_money.today) ?? '')}><strong>{money(d.client_money.today)}</strong></td></tr>
                  {Number(d.fees_not_moved) !== 0 && <tr><td>Of which fees earned by the company, not yet moved</td><td className="num">{money(d.fees_not_moved)}</td></tr>}
                </tbody>
              </table>
              <p className="stat-note">Client money is never added to the company's own money: it has its own figures here.</p>
            </div>
          )}

          {d.glance && (
            <section className={styles.kpiSection}>
              <h2>{d.year} at a glance</h2>
              <dl className="dashboard-metrics">
                <div><dt>Income</dt><dd>{money(d.glance.income)}<span>Fees and other income</span></dd></div>
                <div><dt>Costs</dt><dd>{money(d.glance.costs)}<span>Before partners</span></dd></div>
                <div><dt>Result after partners</dt><dd className={negative(d.glance.result_after_partners)}>{money(d.glance.result_after_partners)}<span>{money(d.glance.result_before_partners)} before, {money(d.glance.paid_to_partners)} paid to partners</span></dd></div>
                <div><dt>Still to collect</dt><dd>{money(d.glance.to_collect)}<span>Open invoices</span></dd></div>
              </dl>
            </section>
          )}

          <div className="card">
            <h2>Money in and out by month</h2>
            <p className="stat-note"><span className={styles.keyIn} /> Money in <span className={styles.keyOut} /> Money out. Choose a month to see it by category.</p>
            <table className="data-table">
              <thead><tr><th>Month</th><th className="num">In</th><th className="num">Out</th><th className="num">Difference</th><th className={styles.barCell}></th><th></th></tr></thead>
              <tbody>
                {d.months.map((m) => (
                  <tr key={m.month} className={m.month === d.month ? styles.groupRow : undefined}>
                    <td data-label="Month">{monthName(m.month)}</td>
                    <td data-label="In" className="num">{money(m.in)}</td>
                    <td data-label="Out" className="num">{money(m.out)}</td>
                    <td data-label="Difference" className={'num' + (Number(m.in) < Number(m.out) ? ' negative' : '')}>{money(difference(m.in, m.out))}</td>
                    <td className={styles.barCell}><Bars moneyIn={Number(m.in)} moneyOut={Number(m.out)} max={monthMax} /></td>
                    <td data-label="Actions">{m.month !== d.month && <button type="button" className="btn-sm btn-ghost" onClick={() => setMonth(m.month)}>By category</button>}</td>
                  </tr>
                ))}
                <tr className={styles.totalRow}><td>Total</td><td className="num">{money(d.money_in)}</td><td className="num">{money(d.money_out)}</td><td className={'num' + (Number(d.money_in) < Number(d.money_out) ? ' negative' : '')}>{money(difference(d.money_in, d.money_out))}</td><td></td><td></td></tr>
              </tbody>
            </table>
          </div>

          <div className="card">
            <h2>{monthName(d.month)} by category</h2>
            {d.categories.length === 0 ? <p className="empty-state">Nothing recorded in this month.</p> : (
              <table className="data-table">
                <thead><tr><th>Category</th><th className="num">In</th><th className="num">Out</th><th className={styles.barCell}></th></tr></thead>
                <tbody>
                  {d.categories.map((c) => (
                    <tr key={c.label}>
                      <td data-label="Category">{c.label}</td>
                      <td data-label="In" className="num">{Number(c.in) > 0 ? money(c.in) : ''}</td>
                      <td data-label="Out" className="num">{Number(c.out) > 0 ? money(c.out) : ''}</td>
                      <td className={styles.barCell}><Bars moneyIn={Number(c.in)} moneyOut={Number(c.out)} max={categoryMax} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {d.accounts.length > 0 && (
            <div className="card">
              <h2>By account</h2>
              <table className="data-table">
                <thead><tr><th>Code</th><th>Account</th><th className="num">Opening</th><th className="num">In</th><th className="num">Out</th><th className="num">Now</th></tr></thead>
                <tbody>
                  {d.accounts.map((a) => (
                    <tr key={a.account_id}>
                      <td data-label="Code">{a.code}</td>
                      <td data-label="Account">{a.name}{a.note && <div className="stat-note">{a.note}</div>}</td>
                      <td data-label="Opening" className="num">{money(a.opening)}</td>
                      <td data-label="In" className="num">{money(a.in)}</td>
                      <td data-label="Out" className="num">{money(a.out)}</td>
                      <td data-label="Now" className={'num' + (isNegative(a.now) ? ' negative' : '')}>{money(a.now)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  )
}

export default DashboardTab
