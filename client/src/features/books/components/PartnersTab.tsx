import { useState } from 'react'
import EmptyState from '../../../shared/components/EmptyState'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksGet, booksPost, booksPut, query } from '../api'
import styles from '../Books.module.css'
import { isNegative, money } from '../format'
import { sortAndSearch, SORTS, yearStart } from '../listTools'
import type { SortKey } from '../listTools'
import type { Partners } from '../types'
import DocumentView, { PdfButton } from './DocumentView'

// One statement per partner; there is no joint account. A partners line marked with one partner is fully theirs;
// a line for all partners is split equally, the last partner taking the odd cent.
function PartnersTab() {
  const [from, setFrom] = useState(yearStart(localDateString()))
  const [to, setTo] = useState(localDateString())
  const [sort, setSort] = useState<SortKey>('name')
  const [search, setSearch] = useState('')
  // '' = no statement open, 'all' = the combined statement, otherwise one partner
  const [statement, setStatement] = useState('')
  const list = useLoadData(() => booksGet<Partners>(`/partners${query({ from, to })}`), [from, to], 'Could not load the partners.')
  const rows = sortAndSearch(list.data?.partners ?? [], (p) => ({ name: p.name, code: p.code, amount: Number(p.paid) + Number(p.put_in) }), sort, search)
  const params = { from, to, partner_id: statement === 'all' ? null : statement }
  const open = rows.find((p) => p.id === statement)
  const toast = useToast()
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [editing, setEditing] = useState('')

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!name.trim()) return toast.error('Enter the partner name.')
    try {
      if (editing) await booksPut(`/partners/${editing}`, { name, code: code || null }, 'Could not save the partner.')
      else await booksPost('/partners', { name, code: code || null }, 'Could not add the partner.')
      toast.success(editing ? 'Partner saved.' : 'Partner added.')
      setName('')
      setCode('')
      setEditing('')
      await list.reload()
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not save the partner.'))
    }
  }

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
          <EmptyState message="No partners yet. Add each partner below, with the code their statement is printed under." />
        ) : (
          <table className="data-table">
            <thead><tr><th>Code</th><th>Partner</th><th className="num">Opening</th><th className="num">Put in</th><th className="num">Paid to them</th><th className="num">Balance</th><th></th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td data-label="Code">{p.code ?? '—'}</td>
                  <td data-label="Partner">{p.name}</td>
                  <td data-label="Opening" className={'num' + (isNegative(p.opening) ? ' negative' : '')}>{money(p.opening)}</td>
                  <td data-label="Put in" className="num">{money(p.put_in)}</td>
                  <td data-label="Paid to them" className="num">{money(p.paid)}</td>
                  <td data-label="Balance" className={'num' + (isNegative(p.balance) ? ' negative' : '')}>{money(p.balance)}</td>
                  <td data-label="Actions">
                    <button type="button" className="btn-sm btn-ghost" onClick={() => setStatement(p.id)}>Statement</button>
                    <PdfButton name="partners" params={{ from, to, partner_id: p.id }} />
                    <button type="button" className="btn-sm btn-ghost" onClick={() => { setEditing(p.id); setName(p.name); setCode(p.code ?? '') }}>Edit</button>
                  </td>
                </tr>
              ))}
              {list.data && <tr className={styles.totalRow}><td></td><td>Total</td><td></td><td className="num">{money(list.data.totals.put_in)}</td><td className="num">{money(list.data.totals.paid)}</td><td className="num">{money(list.data.totals.balance)}</td><td></td></tr>}
            </tbody>
          </table>
        )}
        <p className="stat-note">A positive balance is money the partner put in and has not taken back. To record money from or to the partners, use Money in or Money out with a partners category: choose one partner, or leave it for all partners and it is split equally (the last partner takes the odd cent).</p>
        <form className={styles.toolbar} onSubmit={save} noValidate>
          <label>{editing ? 'Partner name' : 'Add a partner'}<input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
          <label>Statement code (optional)<input value={code} maxLength={40} onChange={(e) => setCode(e.target.value)} /></label>
          <button type="submit" className="btn-sm btn-ghost">{editing ? 'Save partner' : 'Add partner'}</button>
          {editing && <button type="button" className="btn-sm btn-ghost" onClick={() => { setEditing(''); setName(''); setCode('') }}>Cancel</button>}
        </form>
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
