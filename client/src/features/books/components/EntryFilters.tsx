import { localDateString } from '../../../shared/lib/timeUtils'
import styles from '../Books.module.css'
import { dayName, dayShort, monthStart } from '../format'
import { dayAfter, yearStart } from '../listTools'
import type { BooksData } from '../types'

// What a money list shows: its dates, then one account (or 'company': all of Nextudio's own accounts together),
// one project, one type and a few words to look for
export type Range = { from: string; to: string; account: string; project: string; type: string; q: string }

type Props = {
  data: BooksData
  range: Range
  onChange: (range: Range) => void
  // the projects and the types of the lines in these dates, to choose from
  projects: { id: string; name: string }[]
  types: string[]
  // the last locked day (empty: nothing is locked)
  lockedThrough: string | null
}

const shortDay = (day: string) => dayName(day).split(',')[0]

// The card above a money list: dates, account, project, type and search, with the quick dates under them
function EntryFilters({ data, range, onChange, projects, types, lockedThrough }: Props) {
  const set = (change: Partial<Range>) => onChange({ ...range, ...change })
  const accounts = data.accounts.filter((a) => a.kind === 'money')
  const own = accounts.filter((a) => a.project_id === null)
  const today = localDateString()
  const openFrom = lockedThrough ? dayAfter(lockedThrough) : null
  const filtered = Boolean(range.account || range.project || range.type || range.q)
  const quick = [
    { label: 'This month', from: monthStart(today) },
    ...(openFrom ? [{ label: `${shortDay(openFrom)} → today`, from: openFrom }] : []),
    { label: `All ${today.slice(0, 4)}`, from: yearStart(today) },
  ]
  return (
    <div className="card">
      <form className={styles.form} onSubmit={(event) => event.preventDefault()}>
        <label>From<input type="date" value={range.from} onChange={(e) => set({ from: e.target.value })} /></label>
        <label>To<input type="date" value={range.to} placeholder="today" onChange={(e) => set({ to: e.target.value })} /></label>
        <label>
          Account
          <select value={range.account} onChange={(e) => set({ account: e.target.value })}>
            <option value="">All accounts</option>
            <option value="company">All {own.length} Nextudio accounts (cash, Whish, banks, card)</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label>
          Project
          <select value={range.project} onChange={(e) => set({ project: e.target.value })}>
            <option value="">All projects</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label>
          Type
          <select value={range.type} onChange={(e) => set({ type: e.target.value })}>
            <option value="">All types</option>
            {types.map((type) => <option key={type} value={type}>{type}</option>)}
          </select>
        </label>
        <label>Search<input type="search" value={range.q} placeholder="Name or description" onChange={(e) => set({ q: e.target.value })} /></label>
        <div className={styles.quick}>
          {quick.map((item) => (
            <button key={item.label} type="button" className="btn-sm btn-ghost" data-quick-date onClick={() => set({ from: item.from, to: '' })}>{item.label}</button>
          ))}
          {filtered && <button type="button" className="btn-sm btn-ghost" onClick={() => set({ account: '', project: '', type: '', q: '' })}>Clear filters</button>}
        </div>
      </form>
      <p className="stat-note">
        Showing {range.from ? dayShort(range.from) : 'the first line'} → {range.to ? dayShort(range.to) : 'today'}.
        {lockedThrough && ` Lines up to ${dayName(lockedThrough)} come from the locked ${lockedThrough.slice(0, 4)} books.`}
      </p>
    </div>
  )
}

export default EntryFilters
