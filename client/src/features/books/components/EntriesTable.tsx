import { useState } from 'react'
import CancelWithReasonDialog from '../../../shared/components/CancelWithReasonDialog'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksBlob, booksPost } from '../api'
import styles from '../Books.module.css'
import { whoAndText } from '../entryRows'
import type { ListKind, ListRow } from '../entryRows'
import { money } from '../format'
import type { BooksData, Entry } from '../types'
import CorrectDialog from './CorrectDialog'
import ReceiptDialog from './ReceiptDialog'

type Props = { kind: ListKind; rows: ListRow[]; data: BooksData; isLocked: (date: string) => boolean; onChanged: () => void }

const cents = (value: number) => Math.round(value * 100)

// The lines of a money list, oldest first, with their total. A line of the open books can get a receipt, be edited
// (the line first entered is kept) or deleted (it stays in the books, reversed). A locked line only shows.
function EntriesTable({ kind, rows, data, isLocked, onChanged }: Props) {
  const toast = useToast()
  const [deleting, setDeleting] = useState<ListRow | null>(null)
  const [editing, setEditing] = useState<Entry | null>(null)
  const [receiptFor, setReceiptFor] = useState<Entry[] | null>(null)
  const [ticked, setTicked] = useState<string[]>([])

  const paper = (row: ListRow) => row.entries.map((entry) => entry.voucher).find((voucher) => voucher && !voucher.cancelled) ?? null
  const canHavePaper = (row: ListRow) => kind !== 'tr' && row.entries.length === 1 && !row.entries[0].voucher
  const tickedRows = rows.filter((row) => ticked.includes(row.key) && canHavePaper(row))
  const tick = (key: string) => setTicked((current) => (current.includes(key) ? current.filter((x) => x !== key) : [...current, key]))
  const total = rows.reduce((sum, row) => sum + cents(row.amount), 0) / 100
  const fees = rows.reduce((sum, row) => sum + cents(row.fee), 0) / 100

  async function openPaper(id: string) {
    try {
      const url = URL.createObjectURL(await booksBlob(`/vouchers/${id}/pdf`))
      window.open(url, '_blank', 'noopener')
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not open the receipt.'))
    }
  }

  async function remove(reason: string) {
    if (!deleting) return
    for (const entry of deleting.entries) await booksPost(`/entries/${entry.id}/reverse`, { reason }, 'Could not delete the line.')
    setDeleting(null)
    toast.success('Line deleted. It stays in the books, marked as reversed.')
    onChanged()
  }

  function combine() {
    if (tickedRows.length < 2) return toast.error('Tick 2 or more lines from the same project and account.')
    setReceiptFor(tickedRows.map((row) => row.entries[0]))
  }

  return (
    <>
      {kind === 'in' && (
        <div className={styles.actions} style={{ margin: '0 0 8px', alignItems: 'center' }}>
          <button type="button" className="btn-primary" onClick={combine}>One combined receipt for the ticked lines</button>
          <span className="stat-note">Tick 2 or more lines from the same project and account (lines without a receipt yet).</span>
        </div>
      )}
      <div className={styles.scroll}>
        <table className={`data-table ${styles.lines}`}>
          <thead>
            <tr>
              {kind === 'in' && <th></th>}
              <th>Date</th>
              <th>Account</th>
              <th>Type</th>
              <th>Project</th>
              <th>Who / description</th>
              <th className="num">Amount</th>
              {kind === 'out' && <th className="num">Nextudio fee charged</th>}
              <th>Receipt</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const locked = isLocked(row.date) || row.closed
              const voucher = paper(row)
              const single = row.entries.length === 1 ? row.entries[0] : null
              return (
                <tr key={row.key} className={locked ? styles.lockedRow : undefined}>
                  {kind === 'in' && <td>{canHavePaper(row) && <input type="checkbox" className={styles.tick} aria-label="Tick for a combined receipt" checked={ticked.includes(row.key)} onChange={() => tick(row.key)} />}</td>}
                  <td data-label="Date">{row.date}</td>
                  <td data-label="Account">{row.account}</td>
                  <td data-label="Type">{row.type}</td>
                  <td data-label="Project">{row.project}</td>
                  <td data-label="Who / description" className={styles.wrap}>{whoAndText(row)}</td>
                  <td data-label="Amount" className="num">{money(row.amount)}</td>
                  {kind === 'out' && <td data-label="Nextudio fee charged" className="num">{row.fee ? money(row.fee) : ''}</td>}
                  <td data-label="Receipt">
                    {voucher
                      ? <button type="button" className="btn-sm btn-ghost" title={voucher.voucher_number} onClick={() => openPaper(voucher.id)}>Receipt ✓</button>
                      : canHavePaper(row) && <button type="button" className="btn-sm btn-primary" onClick={() => setReceiptFor(row.entries)}>Make receipt</button>}
                  </td>
                  <td data-label="Actions">
                    {locked ? <span className={`${styles.pill} ${styles.pillLocked}`}>Locked</span> : !voucher && (
                      <div className={styles.inlineActions}>
                        {single?.edited && <span className={styles.pill}>Edited</span>}
                        {single && kind !== 'tr' && <button type="button" className="btn-sm btn-ghost" onClick={() => setEditing(single)}>Edit</button>}
                        <button type="button" className="btn-sm btn-ghost" onClick={() => setDeleting(row)}>Delete</button>
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
            {kind !== 'tr' && (
              <tr className={styles.totalRow} data-total>
                {kind === 'in' && <td></td>}
                <td></td>
                <td>Total</td>
                <td></td>
                <td></td>
                <td>{rows.length} lines</td>
                <td className="num">{money(total)}</td>
                {kind === 'out' && <td className="num">{money(fees)}</td>}
                <td></td>
                <td></td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {receiptFor && <ReceiptDialog entries={receiptFor} onClose={() => setReceiptFor(null)} onSaved={() => { setReceiptFor(null); setTicked([]); onChanged() }} />}
      {editing && <CorrectDialog entry={editing} data={data} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChanged() }} />}
      {deleting && (
        <CancelWithReasonDialog
          title="Delete this line"
          message={`${deleting.date} · ${whoAndText(deleting)} · ${money(deleting.amount)}. The line stays in the books, marked as reversed, with an opposite line on the same date.`}
          confirmLabel="Delete"
          onConfirm={remove}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  )
}

export default EntriesTable
