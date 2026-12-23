import { useState } from 'react'
import EmptyState from '../../../shared/components/EmptyState'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, query } from '../api'
import styles from '../Books.module.css'
import { isNegative, money } from '../format'
import { sortAndSearch, SORTS, yearStart } from '../listTools'
import type { SortKey } from '../listTools'
import type { Partners } from '../types'
import DocumentView, { PdfButton } from './DocumentView'

// Each partner is one account of the chart, with its own code. What each put in, what each was paid,
// a statement per partner and one for all of them together.
function PartnersTab() {
  const [from, setFrom] = useState(yearStart(localDateString()))
  const [to, setTo] = useState(localDateString())
  const [sort, setSort] = useState<SortKey>('name')
  const [search, setSearch] = useState('')
  // '' = no statement open, 'all' = the combined statement, otherwise one partner's account
  const [statement, setStatement] = useState('')
  const list = useLoadData(() => booksGet<Partners>(`/partners${query({ from, to })}`), [from, to], 'Could not load the partners.')
  const rows = sortAndSearch(list.data?.partners ?? [], (p) => ({ name: p.name, code: p.code, amount: Number(p.paid) + Number(p.put_in) }), sort, search)
  const params = { from, to, account_id: statement === 'all' ? null : statement }
  const open = rows.find((p) => p.account_id === statement)

  return (
    <>
      <div className="card">
        <h2>Partners</h2>
        <div className={styles.toolbar}>
          <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label>Search<input value={search} placeholder="Name or code" onChange={(e) => setSearch(e.target.value)} /></label>
          <label>Sort by<select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>{SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></label>
          <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement('all')}>Combined statement</button>
          <PdfButton name="partners" params={{ from, to }} label="Combined PDF" />
        </div>
        {list.loading && !list.data ? <PageLoader label="Loading partners..." /> : (list.data?.partners ?? []).length === 0 ? (
          <EmptyState message="No partners yet. Add one account per partner (kind: Partners) in Accounts & categories, each with its own code." />
        ) : (
          <table className="data-table">
            <thead><tr><th>Code</th><th>Partner</th><th className="num">Opening</th><th className="num">Put in</th><th className="num">Paid to them</th><th className="num">Balance</th><th></th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.account_id}>
                  <td data-label="Code">{p.code}</td>
                  <td data-label="Partner">{p.name}</td>
                  <td data-label="Opening" className={'num' + (isNegative(p.opening) ? ' negative' : '')}>{money(p.opening)}</td>
                  <td data-label="Put in" className="num">{money(p.put_in)}</td>
                  <td data-label="Paid to them" className="num">{money(p.paid)}</td>
                  <td data-label="Balance" className={'num' + (isNegative(p.balance) ? ' negative' : '')}>{money(p.balance)}</td>
                  <td data-label="Actions">
                    <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(p.account_id)}>Statement</button>
                    <PdfButton name="partners" params={{ from, to, account_id: p.account_id }} />
                  </td>
                </tr>
              ))}
              {list.data && <tr className={styles.totalRow}><td></td><td>Total</td><td></td><td className="num">{money(list.data.totals.put_in)}</td><td className="num">{money(list.data.totals.paid)}</td><td className="num">{money(list.data.totals.balance)}</td><td></td></tr>}
            </tbody>
          </table>
        )}
        <p className="stat-note">A positive balance is money the partner put in and has not taken back. To record money from or to a partner, use Money in or Money out with a partners category and choose the partner.</p>
      </div>
      {statement && (
        <div className="card">
          <h2>{statement === 'all' ? 'All partners' : `Statement: ${open?.name ?? ''}`}</h2>
          <div className={styles.toolbar}>
            <PdfButton name="partners" params={params} />
            <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement('')}>Close</button>
          </div>
          <DocumentView name="partners" params={params} />
        </div>
      )}
    </>
  )
}

export default PartnersTab
