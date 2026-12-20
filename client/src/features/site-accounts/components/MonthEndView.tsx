import { useEffect, useState } from 'react'
import { fetchMonthEnd } from '../api'
import type { MonthEnd } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const amount = (value: string) => usd.format(Number(value))
// a zero in a column of movements is noise: show a dash
const moved = (value: string) => (Number(value) === 0 ? '–' : amount(value))

function monthName(month: string) {
  const [year, number] = month.split('-').map(Number)
  return new Date(Date.UTC(year, number - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

// What a supplier's balance means in words
const owedText = (value: string) => (Number(value) < 0 ? `${usd.format(-Number(value))} in advance` : amount(value))

// The month-end page: the job that used to be done by comparing with the accountant. For one month it
// shows, for every site, every place the company keeps money and the suppliers: what it started with,
// what came in, what went out, what it ended with - and then the things worth a second look.
function MonthEndView({ onOpen }: { onOpen: (path: string) => void }) {
  const [data, setData] = useState<MonthEnd | null>(null)
  const [month, setMonth] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    fetchMonthEnd(month)
      .then((loaded) => { if (current) { setData(loaded); setError('') } })
      .catch((err) => { if (current) setError(err instanceof Error ? err.message : 'Could not load the month.') })
    return () => { current = false }
  }, [month])

  if (!data) {
    return error ? <p className={styles.formError} role="alert">{error}</p> : <p className={styles.empty} role="status">Loading the month...</p>
  }

  const { checks } = data
  const checkCount = checks.missing_receipts.length + checks.twins.length + checks.sites_overspent.length + checks.suppliers_in_advance.length + checks.undated.length
  const name = monthName(data.month)

  return (
    <>
      <div className={styles.statementHead}>
        <div>
          <h1 className={styles.title}>Month end</h1>
          <p className={styles.lead}>{name}: what everything started with, what moved, and what it ended with.</p>
        </div>
        <label className={styles.field}>
          Month
          <select value={data.month} onChange={(e) => setMonth(e.target.value)}>
            {!data.months.includes(data.month) && <option value={data.month}>{name}</option>}
            {data.months.map((value) => <option key={value} value={value}>{monthName(value)}</option>)}
          </select>
        </label>
      </div>
      {error && <p className={styles.formError} role="alert">{error}</p>}

      <section className={styles.monthBlock} aria-labelledby="month-checks">
        <h2 className={styles.siteName} id="month-checks">To look at</h2>
        {checkCount === 0 ? (
          <p className={styles.monthOk}>Nothing to look at for {name}.</p>
        ) : (
          <ul className={styles.checkList}>
            {checks.missing_receipts.length > 0 && (
              <li>
                <strong>{checks.missing_receipts.length} {checks.missing_receipts.length === 1 ? 'receipt has' : 'receipts have'} no photo or PDF yet.</strong>
                {checks.missing_receipts.map((item) => (
                  <button type="button" key={item.id} className={styles.checkLine} onClick={() => onOpen(`/site-accounts/sites/${item.site_id}/divisions/${item.division_id}`)}>
                    {item.date} · {amount(item.amount)} · {item.who ?? 'No supplier'} · {item.where}
                  </button>
                ))}
              </li>
            )}
            {checks.twins.length > 0 && (
              <li>
                <strong>{checks.twins.length === 1 ? 'One receipt looks' : `${checks.twins.length} receipts look`} like another one.</strong>
                <span className={styles.divisionNote}>Same supplier, site, division and amount within three days. It may be right; it is worth a look.</span>
                {checks.twins.map((item) => (
                  <button type="button" key={item.id} className={styles.checkLine} onClick={() => onOpen(`/site-accounts/sites/${item.site_id}/divisions/${item.division_id}`)}>
                    {item.date} · {amount(item.amount)} · {item.who} · {item.where} · the other one is dated {item.other_date}
                  </button>
                ))}
              </li>
            )}
            {checks.sites_overspent.length > 0 && (
              <li>
                <strong>{checks.sites_overspent.length === 1 ? 'One site has' : `${checks.sites_overspent.length} sites have`} paid out more than came in.</strong>
                {checks.sites_overspent.map((item) => (
                  <button type="button" key={item.id} className={styles.checkLine} onClick={() => onOpen(`/site-accounts/sites/${item.id}`)}>
                    {item.name} · {usd.format(-Number(item.end))} short at the end of the month
                  </button>
                ))}
              </li>
            )}
            {checks.suppliers_in_advance.length > 0 && (
              <li>
                <strong>{checks.suppliers_in_advance.length === 1 ? 'One supplier was' : `${checks.suppliers_in_advance.length} suppliers were`} paid more than they billed.</strong>
                <span className={styles.divisionNote}>An advance, or a bill that was never entered.</span>
                {checks.suppliers_in_advance.map((item) => (
                  <button type="button" key={item.id} className={styles.checkLine} onClick={() => onOpen(`/site-accounts/suppliers/${item.id}`)}>
                    {item.name} · {usd.format(-Number(item.end))} in advance
                  </button>
                ))}
              </li>
            )}
            {checks.undated.length > 0 && (
              <li>
                <strong>Some entries have no date.</strong>
                <span className={styles.divisionNote}>They are counted from the very start, so today's figures are exact but earlier months are approximate until the dates are filled in.</span>
                {checks.undated.map((item) => (
                  <button type="button" key={item.id} className={styles.checkLine} onClick={() => onOpen(`/site-accounts/money/${item.id}`)}>
                    {item.name} · {item.entries} {item.entries === 1 ? 'entry' : 'entries'} · {amount(item.net)} in total
                  </button>
                ))}
              </li>
            )}
          </ul>
        )}
      </section>

      <section className={styles.monthBlock} aria-labelledby="month-sites">
        <h2 className={styles.siteName} id="month-sites">Sites</h2>
        <p className={styles.divisionNote}>The money of each site: what the client paid in, what was paid out, the company's share, and what is left.</p>
        <table className={styles.statement}>
          <thead>
            <tr>
              <th>Site</th>
              <th className={styles.num}>Started with</th>
              <th className={styles.num}>Came in</th>
              <th className={styles.num}>Paid out</th>
              <th className={styles.num}>Company share</th>
              <th className={styles.num}>Left</th>
            </tr>
          </thead>
          <tbody>
            {data.sites.map((site) => (
              <tr key={site.id}>
                <td data-label="Site">
                  <button type="button" className={styles.textButton} onClick={() => onOpen(`/site-accounts/sites/${site.id}`)}>{site.name}</button>
                  <span className={styles.divisionNote}>{site.client_name}</span>
                </td>
                <td className={styles.num} data-label="Started with">{amount(site.start)}</td>
                <td className={styles.num} data-label="Came in">{moved(site.money_in)}</td>
                <td className={styles.num} data-label="Paid out">{moved(site.money_out)}</td>
                <td className={styles.num} data-label="Company share">{moved(site.share)}</td>
                <td className={styles.num} data-label="Left">{amount(site.end)}</td>
              </tr>
            ))}
            <tr className={styles.carryRow}>
              <td data-label="">All sites</td>
              <td className={styles.num} data-label="Started with">{amount(data.site_totals.start)}</td>
              <td className={styles.num} data-label="Came in">{moved(data.site_totals.money_in)}</td>
              <td className={styles.num} data-label="Paid out">{moved(data.site_totals.money_out)}</td>
              <td className={styles.num} data-label="Company share">{moved(data.site_totals.share)}</td>
              <td className={styles.num} data-label="Left">{amount(data.site_totals.end)}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className={styles.monthBlock} aria-labelledby="month-places">
        <h2 className={styles.siteName} id="month-places">The company's own money</h2>
        <p className={styles.divisionNote}>Each place the company keeps its money. Count the safe and read the bank: these are the figures to compare with.</p>
        <table className={styles.statement}>
          <thead>
            <tr>
              <th>Place</th>
              <th className={styles.num}>Started with</th>
              <th className={styles.num}>Came in</th>
              <th className={styles.num}>Went out</th>
              <th className={styles.num}>Ended with</th>
            </tr>
          </thead>
          <tbody>
            {data.places.map((place) => (
              <tr key={place.id}>
                <td data-label="Place"><button type="button" className={styles.textButton} onClick={() => onOpen(`/site-accounts/money/${place.id}`)}>{place.name}</button></td>
                <td className={styles.num} data-label="Started with">{amount(place.start)}</td>
                <td className={styles.num} data-label="Came in">{moved(place.money_in)}</td>
                <td className={styles.num} data-label="Went out">{moved(place.money_out)}</td>
                <td className={styles.num} data-label="Ended with">{amount(place.end)}</td>
              </tr>
            ))}
            <tr className={styles.carryRow}>
              <td data-label="">All places</td>
              <td className={styles.num} data-label="Started with">{amount(data.place_totals.start)}</td>
              <td className={styles.num} data-label="Came in">{moved(data.place_totals.money_in)}</td>
              <td className={styles.num} data-label="Went out">{moved(data.place_totals.money_out)}</td>
              <td className={styles.num} data-label="Ended with">{amount(data.place_totals.end)}</td>
            </tr>
          </tbody>
        </table>
      </section>

      {data.client_accounts.length > 0 && (
        <section className={styles.monthBlock} aria-labelledby="month-clients">
          <h2 className={styles.siteName} id="month-clients">Money held for clients</h2>
          <p className={styles.divisionNote}>Not the company's money: kept apart and never added to the figures above.</p>
          <table className={styles.statement}>
            <thead>
              <tr>
                <th>Account</th>
                <th className={styles.num}>Started with</th>
                <th className={styles.num}>Came in</th>
                <th className={styles.num}>Went out</th>
                <th className={styles.num}>Ended with</th>
              </tr>
            </thead>
            <tbody>
              {data.client_accounts.map((account) => (
                <tr key={account.id}>
                  <td data-label="Account"><button type="button" className={styles.textButton} onClick={() => onOpen(`/site-accounts/money/${account.id}`)}>{account.name}</button></td>
                  <td className={styles.num} data-label="Started with">{amount(account.start)}</td>
                  <td className={styles.num} data-label="Came in">{moved(account.money_in)}</td>
                  <td className={styles.num} data-label="Went out">{moved(account.money_out)}</td>
                  <td className={styles.num} data-label="Ended with">{amount(account.end)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className={styles.monthBlock} aria-labelledby="month-suppliers">
        <h2 className={styles.siteName} id="month-suppliers">Suppliers</h2>
        <p className={styles.divisionNote}>
          Owed at the start {amount(data.supplier_totals.owed_start)} · billed {amount(data.supplier_totals.billed)} · paid {amount(data.supplier_totals.paid)} · owed at the end{' '}
          <strong>{amount(data.supplier_totals.owed_end)}</strong>
        </p>
        {data.suppliers.length === 0 ? (
          <p className={styles.placeholder}>No supplier billed or was paid in {name}, and none is owed anything.</p>
        ) : (
          <table className={styles.statement}>
            <thead>
              <tr>
                <th>Supplier</th>
                <th className={styles.num}>Owed at the start</th>
                <th className={styles.num}>Billed</th>
                <th className={styles.num}>Paid</th>
                <th className={styles.num}>Owed at the end</th>
              </tr>
            </thead>
            <tbody>
              {data.suppliers.map((supplier) => (
                <tr key={supplier.id}>
                  <td data-label="Supplier"><button type="button" className={styles.textButton} onClick={() => onOpen(`/site-accounts/suppliers/${supplier.id}`)}>{supplier.name}</button></td>
                  <td className={styles.num} data-label="Owed at the start">{owedText(supplier.start)}</td>
                  <td className={styles.num} data-label="Billed">{moved(supplier.billed)}</td>
                  <td className={styles.num} data-label="Paid">{moved(supplier.paid)}</td>
                  <td className={styles.num} data-label="Owed at the end">{owedText(supplier.end)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {checks.cancelled.length > 0 && (
        <section className={styles.monthBlock} aria-labelledby="month-cancelled">
          <h2 className={styles.siteName} id="month-cancelled">Cancelled this month</h2>
          <p className={styles.divisionNote}>Kept for the record. None of these counts in any figure.</p>
          <table className={styles.statement}>
            <thead>
              <tr>
                <th>Date</th>
                <th>What</th>
                <th className={styles.num}>Amount</th>
                <th>Why</th>
              </tr>
            </thead>
            <tbody>
              {checks.cancelled.map((item, index) => (
                <tr key={index} className={styles.cancelledRow}>
                  <td data-label="Date">{item.date}</td>
                  <td data-label="What">{item.what}{item.label ? ` · ${item.label}` : ''}</td>
                  <td className={styles.num} data-label="Amount">{amount(item.amount)}</td>
                  <td data-label="Why">{item.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  )
}

export default MonthEndView
