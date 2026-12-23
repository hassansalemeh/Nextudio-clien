import { useState } from 'react'
import styles from '../Books.module.css'
import { money } from '../format'
import { liveTotal, NO_FILTERS } from '../listTools'
import type { Filters } from '../listTools'
import type { BooksData, Entry } from '../types'

export function ListTotal({ entries }: { entries: Entry[] }) {
  const live = entries.filter((e) => e.reversed_at === null && e.reversal_of_id === null)
  return <p data-total><strong>Total: {money(liveTotal(entries))}</strong> <span className="stat-note">{live.length} line{live.length === 1 ? '' : 's'} (imported book lines and new entries together)</span></p>
}

type Props = { data: BooksData; filters: Filters; onChange: (filters: Filters) => void; direction?: 'in' | 'out' }

// Filters above a list of entries: account (or all company accounts together), project, type, dates and search
function EntryFilters({ data, filters, onChange, direction }: Props) {
  const [text, setText] = useState(filters.q)
  const set = (change: Partial<Filters>) => onChange({ ...filters, ...change })
  const accounts = data.accounts.filter((a) => a.kind === 'money' || a.kind === 'project')
  const categories = direction ? data.categories.filter((c) => c.direction === direction) : []
  const active = Object.values(filters).some(Boolean)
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
      {active && <button type="button" className="btn-sm btn-ghost" onClick={() => { setText(''); onChange(NO_FILTERS) }}>Clear</button>}
    </form>
  )
}

export default EntryFilters
