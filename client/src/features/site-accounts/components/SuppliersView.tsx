import { useEffect, useState } from 'react'
import { createSupplier, fetchSuppliers } from '../api'
import { owedLabel } from '../balance'
import type { SupplierBalance, SupplierList } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

// The Suppliers page: every supplier with what the company owes them right now
// (their bills minus the payments made to them), the most owed first.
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

  const suppliers: SupplierBalance[] = list?.suppliers ?? []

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

      {list && suppliers.length === 0 && !adding && (
        <p className={styles.placeholder}>No suppliers yet. They are added here, or on the spot while saving a receipt.</p>
      )}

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
