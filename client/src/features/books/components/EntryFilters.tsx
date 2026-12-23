import { useState } from 'react'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet } from '../api'
import styles from '../Books.module.css'
import { dayAfter, NO_FILTERS, yearStart } from '../listTools'
import type { Filters } from '../listTools'
import type { BooksData, Locks } from '../types'

type Props = { data: BooksData; filters: Filters; onChange: (filters: Filters) => void; direction?: 'in' | 'out' }

// Filters above a list of entries: account (or all company accounts together), project, type, dates and search
function EntryFilters({ data, filters, onChange, direction }: Props) {
  const [text, setText] = useState(filters.q)
  const set = (change: Partial<Filters>) => onChange({ ...filters, ...change })
  const accounts = data.accounts.filter((a) => a.kind === 'money' || a.kind === 'project')
  const categories = direction ? data.categories.filter((c) => c.direction === direction) : []
  const active = Object.values(filters).some(Boolean)
  // quick dates: this month, the open books (everything after the lock date), this year
  const today = localDateString()
  const locks = useLoadData(() => booksGet<Locks>('/locks'), [], 'Could not load the locks.')
  const openFrom = locks.data?.locked_through ? dayAfter(locks.data.locked_through) : null
  const quick = [
    { label: 'This month', from: `${today.slice(0, 7)}-01`, to: today },
    ...(openFrom ? [{ label: `Open books (since ${openFrom})`, from: openFrom, to: '' }] : []),
    { label: `All ${today.slice(0, 4)}`, from: yearStart(today), to: '' },
  ]
  return (
    <form className={styles.toolbar} onSubmit={(event) => { event.preventDefault(); set({ q: text.trim() }) }}>
      <label>
        Account
        <select value={filters.account} onChange={(e) => set({ account: e.target.value })}>
          <option value="">All accounts</option>
          <option value="company">All company accounts together</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <label>
        Project
        <select value={filters.project} onChange={(e) => set({ project: e.target.value })}>
          <option value="">All projects</option>
          {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      {direction && (
        <label>
          Type
          <select value={filters.category} onChange={(e) => set({ category: e.target.value })}>
            <option value="">All types</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      <label>From<input type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} /></label>
      <label>To<input type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} /></label>
      <label>Search<input value={text} placeholder="Description, name, reference" onChange={(e) => setText(e.target.value)} onBlur={() => text.trim() !== filters.q && set({ q: text.trim() })} /></label>
      <button type="submit" className="btn-sm btn-ghost">Search</button>
      {quick.map((range) => (
        <button key={range.label} type="button" className="btn-sm btn-ghost" data-quick-date aria-pressed={filters.from === range.from && filters.to === range.to} onClick={() => set({ from: range.from, to: range.to })}>{range.label}</button>
      ))}
      {active && <button type="button" className="btn-sm btn-ghost" onClick={() => { setText(''); onChange(NO_FILTERS) }}>Clear</button>}
    </form>
  )
}

export default EntryFilters
