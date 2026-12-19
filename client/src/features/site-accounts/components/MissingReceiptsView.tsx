import { useEffect, useRef, useState } from 'react'
import { fetchMissingReceipts, uploadReceiptFile } from '../api'
import type { MissingReceipt } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const MAX_FILE_BYTES = 10 * 1024 * 1024

// Receipts that were entered without their paper. Each one waits here until its photo or PDF is
// added, so that at the end of the month nothing paid is left without proof.
function MissingReceiptsView({ onBack }: { onBack: () => void }) {
  const [receipts, setReceipts] = useState<MissingReceipt[] | null>(null)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState('')
  const [done, setDone] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const target = useRef<MissingReceipt | null>(null)

  useEffect(() => {
    fetchMissingReceipts()
      .then((data) => setReceipts(data.receipts))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load the missing receipts.'))
  }, [])

  function pickFor(receipt: MissingReceipt) {
    target.current = receipt
    setError('')
    setDone('')
    picker.current?.click()
  }

  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    const receipt = target.current
    if (!file || !receipt) return
    if (file.size > MAX_FILE_BYTES) return setError('That file is larger than 10 MB, the most a receipt can be.')
    setBusyId(receipt.id)
    try {
      await uploadReceiptFile(receipt.id, file)
      setReceipts((current) => (current ? current.filter((item) => item.id !== receipt.id) : current))
      setDone(`Receipt added to the ${usd.format(Number(receipt.amount))}${receipt.who ? ` paid to ${receipt.who}` : ''}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the receipt.')
    } finally {
      setBusyId('')
    }
  }

  return (
    <>
      <button type="button" className={styles.textButton} onClick={onBack}>← All sites</button>
      <div className={styles.intro}>
        <div>
          <h1 className={styles.title}>Missing receipts</h1>
          <p className={styles.lead}>Entered without a photo or PDF. Add the paper here when it arrives; the amount is already counted, so nothing is added twice.</p>
        </div>
      </div>

      {error && <p className={styles.formError} role="alert">{error}</p>}
      {done && <p className={styles.savedNote} role="status">{done}</p>}
      {!receipts && !error && <p className={styles.empty} role="status">Loading...</p>}
      {receipts && receipts.length === 0 && <p className={styles.placeholder}>Nothing is missing. Every receipt entered has its photo or PDF.</p>}

      {receipts && receipts.length > 0 && (
        <table className={styles.statement}>
          <thead>
            <tr>
              <th>Date</th>
              <th>Paid to</th>
              <th>Where</th>
              <th className={styles.num}>Amount</th>
              <th><span className={styles.srOnly}>Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {receipts.map((receipt) => (
              <tr key={receipt.id}>
                <td data-label="Date">
                  <span>{receipt.date}</span>
                  <span className={styles.divisionNote}>{receipt.days <= 0 ? 'today' : receipt.days === 1 ? '1 day ago' : `${receipt.days} days ago`}</span>
                </td>
                <td data-label="Paid to">
                  <span>{receipt.who ?? 'No supplier named'}</span>
                  {receipt.note && <span className={styles.divisionNote}>{receipt.note}</span>}
                </td>
                <td data-label="Where">{receipt.where}</td>
                <td className={styles.num} data-label="Amount">{usd.format(Number(receipt.amount))}</td>
                <td data-label="">
                  <button type="button" className={styles.back} disabled={busyId !== ''} onClick={() => pickFor(receipt)}>
                    {busyId === receipt.id ? 'Adding...' : 'Add the receipt'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <input ref={picker} type="file" accept="image/*,application/pdf" hidden onChange={handleFile} />
    </>
  )
}

export default MissingReceiptsView
