import { Fragment, useState } from 'react'
import CancelWithReasonDialog from '../../../shared/components/CancelWithReasonDialog'
import EmptyState from '../../../shared/components/EmptyState'
import { useToast } from '../../../shared/components/Toast'
import { booksPost } from '../api'
import styles from '../Books.module.css'
import { KIND_LABELS, money, rowsFromLines } from '../format'
import type { BooksData, Entry } from '../types'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { booksGet } from '../api'
import type { Locks } from '../types'
import CorrectDialog from './CorrectDialog'
import CorrectionEntryDialog from './CorrectionEntryDialog'
import PostingLines from './PostingLines'
import ReceiptDialog from './ReceiptDialog'

// data: when given, money in and money out lines of the open period can be corrected from the list
type Props = { entries: Entry[]; onChanged: () => void; showKind?: boolean; emptyMessage?: string; data?: BooksData }

// A list of entries. Each one can show the double-entry posting it made, be corrected (the original is kept,
// reversed, and the corrected version shows as Edited) or be reversed.
function EntriesTable({ entries, onChanged, showKind = false, emptyMessage = 'Nothing recorded yet.', data }: Props) {
  const toast = useToast()
  const [open, setOpen] = useState<string[]>([])
  const [reversing, setReversing] = useState<Entry | null>(null)
  const [correcting, setCorrecting] = useState<Entry | null>(null)
  const [fixing, setFixing] = useState<Entry | null>(null)
  // "Make receipt": a paper for lines already in the books; several money-in lines picked make a combined receipt
  const [receiptFor, setReceiptFor] = useState<Entry[] | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  // a line in a locked period never changes: it gets a correction entry in the open month instead
  const locks = useLoadData(() => (data ? booksGet<Locks>('/locks') : Promise.resolve(null)), [Boolean(data)], 'Could not load the locks.')
  const isLocked = (date: string) => locks.data !== null && locks.data !== undefined && ((locks.data.locked_through !== null && date <= locks.data.locked_through) || locks.data.months.some((m) => m.month === date.slice(0, 7)))

  if (entries.length === 0) return <EmptyState message={emptyMessage} />

  const canHavePaper = (entry: Entry) => Boolean(data) && entry.reversed_at === null && entry.reversal_of_id === null && !entry.voucher && (entry.kind === 'money_in' || entry.kind === 'money_out')
  const pickedEntries = entries.filter((entry) => picked.includes(entry.id) && canHavePaper(entry))
  const pick = (id: string) => setPicked((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]))
  const toggle = (id: string) => setOpen((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]))

  async function reverse(reason: string) {
    if (!reversing) return
    await booksPost(`/entries/${reversing.id}/reverse`, { reason }, 'Could not reverse the entry.')
    setReversing(null)
    toast.success('Entry reversed.')
    onChanged()
  }

  return (
    <>
      {pickedEntries.length > 1 && (
        <div className="form-actions">
          <button type="button" className="btn-primary" onClick={() => setReceiptFor(pickedEntries)}>Combined receipt for {pickedEntries.length} lines</button>
          <button type="button" className="btn-ghost" onClick={() => setPicked([])}>Clear</button>
        </div>
      )}
      <table className="data-table">
        <thead>
          <tr>
            <th>Date</th>
            {showKind && <th>Type</th>}
            <th>Description</th>
            <th>Project</th>
            <th className="num">Amount</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => {
            const dead = entry.reversed_at !== null || entry.reversal_of_id !== null
            return (
              <Fragment key={entry.id}>
                <tr className={[dead && 'row-cancelled', isLocked(entry.entry_date) && styles.lockedRow].filter(Boolean).join(' ') || undefined}>
                  <td data-label="Date">{entry.entry_date}</td>
                  {showKind && <td data-label="Type">{KIND_LABELS[entry.kind]}</td>}
                  <td data-label="Description">
                    {entry.description}
                    <div className="stat-note">
                      {[entry.category_name, entry.who, entry.fee_amount && Number(entry.fee_amount) > 0 ? `Fee ${Number(entry.fee_percent)}%: ${money(entry.fee_amount)} charged` : entry.fee_charged && Number(entry.fee_charged) > 0 && `Fee ${money(entry.fee_charged)} charged`, entry.invoice_number && `Invoice ${entry.invoice_number}`, entry.open_item_ref && `Invoice ${entry.open_item_ref}`, entry.voucher?.voucher_number ?? entry.external_ref]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                    {entry.reversed_at && <span className="status-badge status-rejected" title={entry.reverse_reason ?? ''}>Reversed</span>}
                    {entry.reversal_of_id && <span className="status-badge status-draft">Reversal</span>}
                    {entry.imported && <span className="status-badge">Imported</span>}
                    {entry.voucher && !entry.voucher.cancelled && <span className="status-badge status-approved" title={entry.voucher.recorded_money ? 'Saved with its signed voucher' : 'A receipt was made for this line; it recorded nothing again'}>{entry.voucher.voucher_number}</span>}
                    {entry.corrects_entry_id && <span className="status-badge status-draft" title="Corrects a line of a locked month; that line itself is unchanged.">Correction entry</span>}
                    {entry.edited && <span className="status-badge status-draft" title="This line was corrected. The line first entered is kept; see Month close.">Edited</span>}
                  </td>
                  <td data-label="Project">{entry.project_name ?? '—'}</td>
                  <td data-label="Amount" className="num">{money(entry.amount)}</td>
                  <td data-label="Actions">
                    <button type="button" className="btn-sm btn-ghost" aria-expanded={open.includes(entry.id)} onClick={() => toggle(entry.id)}>
                      {open.includes(entry.id) ? 'Hide posting' : 'Posting'}
                    </button>
                    {canHavePaper(entry) && <button type="button" className="btn-sm btn-ghost" onClick={() => setReceiptFor([entry])}>{entry.kind === 'money_in' ? 'Make receipt' : 'Payment voucher'}</button>}
                    {canHavePaper(entry) && entry.kind === 'money_in' && (
                      <label className="btn-sm btn-ghost" title="Pick several lines of the same project and account for one combined receipt">
                        <input type="checkbox" checked={picked.includes(entry.id)} onChange={() => pick(entry.id)} /> Combine
                      </label>
                    )}
                    {data && !dead && !isLocked(entry.entry_date) && !entry.voucher && (entry.kind === 'money_in' || entry.kind === 'money_out') && <button type="button" className="btn-sm btn-ghost" onClick={() => setCorrecting(entry)}>Correct</button>}
                    {data && !dead && isLocked(entry.entry_date) && entry.kind !== 'opening' && <button type="button" className="btn-sm btn-ghost" onClick={() => setFixing(entry)}>Correction entry</button>}
                    {!dead && !entry.voucher && !isLocked(entry.entry_date) && <button type="button" className="btn-sm btn-ghost-danger" onClick={() => setReversing(entry)}>Reverse</button>}
                  </td>
                </tr>
                {open.includes(entry.id) && (
                  <tr>
                    <td colSpan={showKind ? 6 : 5}><PostingLines rows={rowsFromLines(entry.lines)} /></td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
      {receiptFor && <ReceiptDialog entries={receiptFor} onClose={() => setReceiptFor(null)} onSaved={() => { setReceiptFor(null); setPicked([]); onChanged() }} />}
      {fixing && <CorrectionEntryDialog entry={fixing} onClose={() => setFixing(null)} onSaved={() => { setFixing(null); onChanged() }} />}
      {correcting && data && <CorrectDialog entry={correcting} data={data} onClose={() => setCorrecting(null)} onSaved={() => { setCorrecting(null); onChanged() }} />}
      {reversing && (
        <CancelWithReasonDialog
          title="Reverse this entry"
          message={`${reversing.entry_date} · ${reversing.description} · ${money(reversing.amount)}. The entry stays in the books, marked as reversed, with an opposite entry on the same date.`}
          confirmLabel="Reverse it"
          onConfirm={reverse}
          onClose={() => setReversing(null)}
        />
      )}
    </>
  )
}

export default EntriesTable
