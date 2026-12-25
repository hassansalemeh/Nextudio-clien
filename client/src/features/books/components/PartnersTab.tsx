import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { booksGet, query } from '../api'
import styles from '../Books.module.css'
import { money, orList } from '../format'
import { sortAndSearch } from '../listTools'
import type { SortKey } from '../listTools'
import type { BooksData, Partners } from '../types'
import StatementSheet, { StatementSheetPdfButton } from './StatementSheet'

const SORTS: { key: SortKey; label: string }[] = [
  { key: 'name', label: 'Name (A to Z)' },
  { key: 'code', label: 'Code (account number)' },
  { key: 'amount', label: 'Amount paid (highest first)' },
]

// One statement per partner; there is no joint account. A partners line marked with one partner is fully theirs;
// a line for all partners is split equally, the last partner taking the odd cent. Shows this year.
function PartnersTab({ data }: { data: BooksData }) {
  // the year the screens show
  const range = { from: `${data.year}-01-01`, to: `${data.year}-12-31` }
  const [sort, setSort] = useState<SortKey>('code')
  const [project, setProject] = useState('')
  // the partner whose statement is open under their row
  const [statement, setStatement] = useState('')
  const path = `/partners${query({ ...range, project_id: project })}`
  const list = useLoadData(() => booksGet<Partners>(path, 'Could not load the partners.'), [path], 'Could not load the partners.')
  const partners = list.data?.partners ?? []
  const rows = sortAndSearch(partners, (p) => ({ name: p.name, code: p.code, amount: Number(p.paid) }), sort, '')
  const names = partners.map((p) => p.name)
  // the partners' current account: the first digits their codes share
  const codes = partners.map((p) => p.code ?? '')
  const account = codes.length > 0 && codes.every((code) => code.length >= 3 && code.slice(0, 3) === codes[0].slice(0, 3)) ? ` (${codes[0].slice(0, 3)})` : ''
  const chosenProject = data.projects.find((p) => String(p.id) === project)
  // the picker lists the projects that have a line with someone on it, as the imported books do
  const withPeople = useLoadData(() => booksGet<string[]>('/projects-with-people', 'Could not load the projects.'), [], 'Could not load the projects.')
  // (by name, as the people screens list them)
  const pickable = data.projects.filter((p) => !withPeople.data || withPeople.data.includes(String(p.id))).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  // "both partners ... half on each statement" for two; the admin's own words about those lines, when Books has them
  const both = partners.length === 2
  const sharedNote = list.data?.shared_note ?? null
  // the partners by the last word of their name: "A or B"
  const lastNames = names.map((name) => name.trim().split(/\s+/).pop() ?? name)

  return (
    <>
      <h1>Partners</h1>
      <p className={styles.sub}>{names.length > 0 && `${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]}. `}Partners are not suppliers or employees: what they take and what they put in goes to their partners' current account{account}, not to expenses.</p>
      <div className="card">
        <div className={styles.form + ' ' + styles.sortBar}>
          <label>Sort by<select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>{SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></label>
          <label>Project<select value={project} onChange={(e) => setProject(e.target.value)}><option value="">All projects</option>{pickable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        </div>
        {chosenProject && <p className="stat-note">Showing only lines for {chosenProject.name}.</p>}
        {list.loading && !list.data ? <PageLoader label="Loading partners..." /> : !list.data ? <p className="error-message">{list.error}</p> : (
          <div className={styles.scroll}>
            <table className="data-table">
              <thead><tr><th>Code</th><th>Partner</th><th className="num">Taken (salaries, commissions, cash)</th><th className="num">Put in</th><th className="num">Net taken</th><th></th></tr></thead>
              <tbody>
                {rows.map((p) => [
                  <tr key={p.id}>
                    <td>{p.code ?? ''}</td>
                    <td>{p.name}<div className="stat-note">{p.lines ?? 0} lines</div></td>
                    <td className="num">{money(p.paid)}</td>
                    <td className="num">{money(p.put_in)}</td>
                    <td className="num">{money(Number(p.paid) - Number(p.put_in))}</td>
                    <td><button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(statement === p.id ? '' : p.id)}>Statement</button></td>
                  </tr>,
                  statement === p.id && (
                    <tr key={p.id + '-statement'}>
                      <td colSpan={6} className={styles.wrap}>
                        <div className={styles.actions}>
                          <StatementSheetPdfButton of={{ kind: 'partner', id: p.id }} />
                          <button type="button" className="btn-primary btn-ghost" onClick={() => setStatement('')}>Hide</button>
                        </div>
                        <StatementSheet of={{ kind: 'partner', id: p.id }} />
                      </td>
                    </tr>
                  ),
                ])}
                <tr className={styles.totalRow}><td></td><td>Total</td><td className="num">{money(list.data.totals.paid)}</td><td className="num">{money(list.data.totals.put_in)}</td><td className="num">{money(Number(list.data.totals.paid) - Number(list.data.totals.put_in))}</td><td></td></tr>
              </tbody>
            </table>
          </div>
        )}
        <p className="stat-note">Lines booked for {both ? 'both' : 'all'} partners at once{sharedNote && ` (${sharedNote})`} are split equally: {both ? 'half' : 'an equal share'} on each statement. Any new money in or out with {lastNames.length > 0 ? orList(lastNames) : 'a partner'} as "Paid to" / "Who" is added here automatically.</p>
      </div>
    </>
  )
}

export default PartnersTab
