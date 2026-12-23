import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { booksGet } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import { filterQuery, PAGE_SIZE } from '../listTools'
import type { Filters } from '../listTools'
import type { BooksData, EntriesPage } from '../types'
import EntriesTable from './EntriesTable'

type Props = {
  kind: string
  filters: Filters
  // changes when something was saved elsewhere on the page, so that the list loads again
  version: number
  onChanged: () => void
  data?: BooksData
  emptyMessage?: string
  // under the money-out list: the fees on these payments
  feeSummary?: boolean
}

// One money list, a page at a time. The total and the number of lines are of EVERY line the filters keep, worked
// out by the server, never of the page on screen.
function EntryList({ kind, filters, version, onChanged, data, emptyMessage, feeSummary = false }: Props) {
  const base = filterQuery(kind, filters)
  const [at, setAt] = useState({ base, page: 0 })
  // a change of filters starts again from the first page
  const page = at.base === base ? at.page : 0
  const path = `/entries/page${base}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`
  const list = useLoadData(() => booksGet<EntriesPage>(path), [path, version], 'Could not load the entries.')
  const d = list.data
  if (list.error) return <p className="error-message">{list.error}</p>
  if (!d) return <PageLoader label="Loading..." />
  const pages = Math.max(1, Math.ceil(d.count / PAGE_SIZE))
  const first = d.count === 0 ? 0 : d.offset + 1
  const last = d.offset + d.entries.length
  const go = (to: number) => setAt({ base, page: to })
  const fees = feeSummary ? d.fee_summary : null

  return (
    <>
      <p data-total>
        <strong>Total: {money(d.total)}</strong>{' '}
        <span className="stat-note">
          {d.lines} line{d.lines === 1 ? '' : 's'} (imported book lines and new entries together)
          {d.mirrors_hidden > 0 && `. ${d.mirrors_hidden} line${d.mirrors_hidden === 1 ? '' : 's'} shown on another account too ${d.mirrors_hidden === 1 ? 'is' : 'are'} left out, so that the money counts once`}
        </span>
      </p>
      <EntriesTable entries={d.entries} onChanged={onChanged} data={data} emptyMessage={emptyMessage} />
      {pages > 1 && (
        <div className={styles.toolbar} data-pager>
          <button type="button" className="btn-sm btn-ghost" disabled={page === 0 || list.loading} onClick={() => go(page - 1)}>Previous</button>
          <span className="stat-note">Lines {first} to {last} of {d.count} · page {page + 1} of {pages}</span>
          <button type="button" className="btn-sm btn-ghost" disabled={page + 1 >= pages || list.loading} onClick={() => go(page + 1)}>Next</button>
        </div>
      )}
      {fees && (
        <div data-fee-summary>
          <h3>Fees on these payments</h3>
          <table className="data-table">
            <tbody>
              <tr><td>Money out (payments)</td><td className="num">{money(fees.payments)}</td></tr>
              <tr><td>Fees charged on these payments</td><td className="num">{money(fees.fees_on_payments)}</td></tr>
              <tr><td>Payments + fees</td><td className="num">{money(fees.payments_and_fees)}</td></tr>
              {Number(fees.taken_from_site) !== 0 && <tr><td>Fees taken directly from site money</td><td className="num">{money(fees.taken_from_site)}</td></tr>}
              {Number(fees.taken_from_site) !== 0 && <tr><td>Total fees charged</td><td className="num">{money(fees.fees_charged)}</td></tr>}
              <tr><td>Collected (moved or taken to the company)</td><td className="num">{money(fees.collected)}</td></tr>
              <tr className={styles.totalRow}><td><strong>Charged, not collected yet</strong></td><td className="num"><strong>{money(fees.not_collected)}</strong></td></tr>
            </tbody>
          </table>
          <p className="stat-note">For the dates and the project chosen above. Each site cost paid from a project account is charged its fee right away. The fee is collected only when someone moves it to a company account: nothing moves by itself.</p>
        </div>
      )}
    </>
  )
}

export default EntryList
