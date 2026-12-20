import { useEffect, useMemo, useState } from 'react'
import { createSupplier, fetchSuppliers } from '../api'
import { owedLabel } from '../balance'
import type { SupplierBalance, SupplierList } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

type Show = 'all' | 'owed' | 'advance' | 'settled'
type Order = 'owed' | 'name' | 'latest'
const SHOW_WORDS: { key: Show; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'owed', label: 'We owe them' },
  { key: 'advance', label: 'Paid in advance' },
  { key: 'settled', label: 'Settled' },
]

// The Suppliers page: every supplier with what the company owes them right now
// (their bills minus the payments made to them), the most owed first. The row of filters
// narrows the list on the spot: by name, trade or phone, by balance, by site.
function SuppliersView({ onOpen }: { onOpen: (supplierId: string) => void }) {
  const [list, setList] = useState<SupplierList | null>(null)
  const [loadError, setLoadError] = useState('')
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [trade, setTrade] = useState('')
  const [phone, setPhone] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    fetchSuppliers()
      .then(setList)
      .catch((err) => setLoadError(err instanceof Error ? err.message : 'Could not load the suppliers.'))
  }, [])

  async function handleAdd(event: React.FormEvent) {
    event.preventDefault()
    if (!name.trim()) return setError('Enter the supplier name.')
    setError('')
    setBusy(true)
    try {
      await createSupplier({ name, trade, phone })
      setList(await fetchSuppliers())
      setAdding(false)
      setName('')
      setTrade('')
      setPhone('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the supplier.')
    } finally {
      setBusy(false)
    }
  }

  const [find, setFind] = useState('')
  const [show, setShow] = useState<Show>('all')
  const [site, setSite] = useState('')
  const [order, setOrder] = useState<Order>('owed')

  const everyone: SupplierBalance[] = list?.suppliers ?? []
  // the sites any supplier has bills on, for the site filter
  const siteNames = useMemo(() => [...new Set(everyone.flatMap((supplier) => supplier.sites))].sort(), [everyone])

  const suppliers = useMemo(() => {
    const words = find.trim().toLowerCase()
    const kept = everyone.filter((supplier) => {
      const owed = Number(supplier.owed)
      if (show === 'owed' && !(owed > 0)) return false
      if (show === 'advance' && !(owed < 0)) return false
      if (show === 'settled' && owed !== 0) return false
      if (site && !supplier.sites.includes(site)) return false
      if (words && ![supplier.name, supplier.trade ?? '', supplier.phone ?? ''].some((value) => value.toLowerCase().includes(words))) return false
      return true
    })
    if (order === 'name') return [...kept].sort((a, b) => a.name.localeCompare(b.name))
    if (order === 'latest') return [...kept].sort((a, b) => (b.last_date ?? '').localeCompare(a.last_date ?? ''))
    return [...kept].sort((a, b) => Number(b.owed) - Number(a.owed))
  }, [everyone, find, show, site, order])

  const filtered = find.trim() !== '' || show !== 'all' || site !== ''
  const shownOwed = suppliers.reduce((sum, supplier) => sum + Math.max(Number(supplier.owed), 0), 0)

  return (
    <>
      <div className={styles.intro}>
        <div>
          <h1 className={styles.title}>Suppliers</h1>
          <p className={styles.lead}>What is owed to each supplier: their bills, minus what was paid to them.</p>
        </div>
        {!adding && <button type="button" className={styles.scan} onClick={() => { setError(''); setAdding(true) }}>New supplier</button>}
      </div>

      {loadError && <p className={styles.formError} role="alert">{loadError}</p>}
      {!list && !loadError && <p className={styles.empty} role="status">Loading the suppliers...</p>}

      {adding && (
        <form className={styles.addSite} onSubmit={handleAdd} noValidate>
          <label className={styles.field}>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={150} autoFocus placeholder="Company or person" />
          </label>
          <div className={styles.fieldRow}>
            <label className={styles.field}>
              Trade (optional)
              <input value={trade} onChange={(e) => setTrade(e.target.value)} maxLength={100} placeholder="e.g. Tiling" />
            </label>
            <label className={styles.field}>
              Phone (optional)
              <input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={50} inputMode="tel" />
            </label>
          </div>
          {error && <p className={styles.formError} role="alert">{error}</p>}
          <div className={styles.formActions}>
            <button type="submit" className={styles.scan} disabled={busy}>{busy ? 'Adding...' : 'Add supplier'}</button>
            <button type="button" className={styles.back} onClick={() => setAdding(false)} disabled={busy}>Cancel</button>
          </div>
        </form>
      )}

      {list && (
        <p className={styles.owedTotal}>
          Owed to suppliers in total <strong>{usd.format(Number(list.total_owed))}</strong>
        </p>
      )}

      {list && everyone.length > 0 && (
        <div className={styles.filters}>
          <input
            type="search"
            className={styles.filterFind}
            value={find}
            onChange={(e) => setFind(e.target.value)}
            placeholder="Filter this list: name, trade or phone"
            aria-label="Filter the suppliers"
          />
          <div className={styles.filterChips} role="group" aria-label="Show">
            {SHOW_WORDS.map((option) => (
              <button type="button" key={option.key} className={styles.filterChip} aria-pressed={show === option.key} onClick={() => setShow(option.key)}>
                {option.label}
              </button>
            ))}
          </div>
          <div className={styles.filterSelects}>
            <label className={styles.filterSelect}>
              Site
              <select value={site} onChange={(e) => setSite(e.target.value)}>
                <option value="">Every site</option>
                {siteNames.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label className={styles.filterSelect}>
              Order
              <select value={order} onChange={(e) => setOrder(e.target.value as Order)}>
                <option value="owed">Most owed first</option>
                <option value="name">Name, A to Z</option>
                <option value="latest">Latest bill first</option>
              </select>
            </label>
          </div>
          {filtered && (
            <p className={styles.filterCount} role="status">
              Showing {suppliers.length} of {everyone.length} suppliers, owed {usd.format(shownOwed)}.{' '}
              <button type="button" className={styles.filterClear} onClick={() => { setFind(''); setShow('all'); setSite('') }}>Show everyone</button>
            </p>
          )}
        </div>
      )}

      {list && everyone.length === 0 && !adding && (
        <p className={styles.placeholder}>No suppliers yet. They are added here, or on the spot while saving a receipt.</p>
      )}
      {list && everyone.length > 0 && suppliers.length === 0 && <p className={styles.placeholder}>No supplier matches these filters.</p>}

      <ul className={styles.supplierList}>
        {suppliers.map((supplier) => {
          const owed = owedLabel(supplier.owed)
          return (
            <li key={supplier.id}>
              <button type="button" className={styles.supplierRow} onClick={() => onOpen(supplier.id)}>
                <span className={styles.supplierWho}>
                  <span className={styles.supplierName}>{supplier.name}</span>
                  {supplier.trade && <span className={styles.divisionNote}>{supplier.trade}</span>}
                </span>
                <span className={styles.supplierFigure}>
                  <span className={styles.divisionNote}>Billed</span>
                  {usd.format(Number(supplier.billed))}
                </span>
                <span className={styles.supplierFigure}>
                  <span className={styles.divisionNote}>Paid</span>
                  {usd.format(Number(supplier.paid))}
                </span>
                <span className={`${styles.supplierFigure} ${styles.supplierOwed} ${styles[owed.tone]}`}>
                  <span className={styles.divisionNote}>{owed.note}</span>
                  {owed.text}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </>
  )
}

export default SuppliersView
