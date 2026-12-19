import { useCallback, useEffect, useState } from 'react'
import { cancelEntry, fetchDivisionReceipts, receiptFileUrl } from '../api'
import type { DivisionReceipt, DivisionReceipts } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

// What opens when a division card is pressed: every receipt filed under that division of that site -
// when, to whom, how much, its note, and the photo or PDF if there is one.
function DivisionReceiptsView({ projectId, divisionId, onBack, onOpenSupplier }: { projectId: string; divisionId: string; onBack: () => void; onOpenSupplier: (supplierId: string) => void }) {
  const [data, setData] = useState<DivisionReceipts | null>(null)
  const [loadError, setLoadError] = useState('')
  const [cancelTarget, setCancelTarget] = useState<DivisionReceipt | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setData(await fetchDivisionReceipts(projectId, divisionId))
      setLoadError('')
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load the receipts.')
    }
  }, [projectId, divisionId])

  useEffect(() => {
    load()
  }, [load])

  // Cancelling a receipt also cancels the payment that was made with it, if there was one
  async function handleCancel(event: React.FormEvent) {
    event.preventDefault()
    if (!cancelTarget) return
    if (!reason.trim()) return setError('Say why it is being cancelled.')
    setError('')
    setBusy(true)
    try {
      await cancelEntry('bill', cancelTarget.id, reason)
      setCancelTarget(null)
      setReason('')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel it.')
    } finally {
      setBusy(false)
    }
  }

  if (!data) {
    return (
      <>
        <button type="button" className={styles.textButton} onClick={onBack}>← All sites</button>
        {loadError ? <p className={styles.formError} role="alert">{loadError}</p> : <p className={styles.empty} role="status">Loading the receipts...</p>}
      </>
    )
  }

  const counted = data.receipts.filter((receipt) => !receipt.cancelled_at).length

  return (
    <>
      <button type="button" className={styles.textButton} onClick={onBack}>← All sites</button>

      <div className={styles.intro}>
        <div>
          <h1 className={styles.title}>{data.division.name}</h1>
          <p className={styles.lead}>{data.site.name} · {data.site.client_name}</p>
        </div>
      </div>

      <dl className={`${styles.facts} ${styles.supplierFacts}`}>
        <div>
          <dt>Spent on this division</dt>
          <dd>{usd.format(Number(data.spent))}</dd>
        </div>
        <div>
          <dt>Receipts</dt>
          <dd>{counted}</dd>
        </div>
      </dl>

      {cancelTarget && (
        <form className={styles.addSite} onSubmit={handleCancel} noValidate>
          <h2 className={styles.panelTitle}>Cancel the {usd.format(Number(cancelTarget.amount))} of {cancelTarget.date}{cancelTarget.supplier_name ? `, ${cancelTarget.supplier_name}` : ''}?</h2>
          <p className={styles.empty}>It stays in the list, marked as cancelled, and stops counting. If it was paid when it was entered, that payment is cancelled with it.</p>
          <label className={styles.field}>
            Why is it being cancelled?
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />
          </label>
          {error && <p className={styles.formError} role="alert">{error}</p>}
          <div className={styles.formActions}>
            <button type="submit" className={styles.scan} disabled={busy}>{busy ? 'Cancelling...' : 'Cancel it'}</button>
            <button type="button" className={styles.back} onClick={() => setCancelTarget(null)} disabled={busy}>Keep it</button>
          </div>
        </form>
      )}

      {data.receipts.length === 0 ? (
        <p className={styles.placeholder}>No receipts under this division yet.</p>
      ) : (
        <table className={styles.statement}>
          <thead>
            <tr>
              <th>Date</th>
              <th>Paid to</th>
              <th>Details</th>
              <th className={styles.num}>Amount</th>
              <th><span className={styles.srOnly}>Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {data.receipts.map((receipt) => (
              <tr key={receipt.id} className={receipt.cancelled_at ? styles.cancelledRow : undefined}>
                <td data-label="Date">{receipt.date}</td>
                <td data-label="Paid to">
                  {receipt.supplier_id ? (
                    <button type="button" className={styles.textButton} onClick={() => onOpenSupplier(receipt.supplier_id!)}>{receipt.supplier_name}</button>
                  ) : (
                    <span>No supplier named</span>
                  )}
                </td>
                <td data-label="Details">
                  {receipt.note && <span>{receipt.note}</span>}
                  {receipt.reference && <span className={styles.divisionNote}>No. {receipt.reference}</span>}
                  {receipt.has_file && <a className={styles.textButton} href={receiptFileUrl(receipt.id)} target="_blank" rel="noreferrer">View the receipt</a>}
                  {receipt.cancelled_at && <span className={styles.cancelledTag}>Cancelled: {receipt.cancel_reason}</span>}
                </td>
                <td className={styles.num} data-label="Amount">{usd.format(Number(receipt.amount))}</td>
                <td data-label="">
                  {!receipt.cancelled_at && (
                    <button type="button" className={styles.textButton} onClick={() => { setError(''); setReason(''); setCancelTarget(receipt) }}>Cancel</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}

export default DivisionReceiptsView
