import { useEffect, useState } from 'react'
import { fetchDivisionReceipts, receiptFileUrl } from '../api'
import type { DivisionReceipts } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

// What opens when a division card is pressed: every receipt filed under that division of that site -
// when, to whom, how much, its note, and the photo or PDF if there is one.
function DivisionReceiptsView({ projectId, divisionId, onBack, onOpenSupplier }: { projectId: string; divisionId: string; onBack: () => void; onOpenSupplier: (supplierId: string) => void }) {
  const [data, setData] = useState<DivisionReceipts | null>(null)
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    fetchDivisionReceipts(projectId, divisionId)
      .then(setData)
      .catch((err) => setLoadError(err instanceof Error ? err.message : 'Could not load the receipts.'))
  }, [projectId, divisionId])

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
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}

export default DivisionReceiptsView
