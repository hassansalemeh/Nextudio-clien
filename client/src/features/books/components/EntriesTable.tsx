import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksPost } from '../api'
import styles from '../Books.module.css'
import { whoAndText } from '../entryRows'
import type { ListKind, ListRow } from '../entryRows'
import { money } from '../format'

type Props = {
  kind: ListKind
  rows: ListRow[]
  isLocked: (date: string) => boolean
  // the first open day (empty: nothing is locked)
  openFrom: string
  onChanged: () => void
  // Edit: the form on top of the page opens with the line in it
  onEdit: (row: ListRow) => void
}

const cents = (value: number) => Math.round(value * 100)

// The lines of a money list, oldest first, with their total. A line of the open books can get a receipt, be edited
// (the line first entered is kept, reversed) or deleted (it stays in the books, reversed). A locked line only shows.
function EntriesTable({ kind, rows, isLocked, openFrom, onChanged, onEdit }: Props) {
  const toast = useToast()
  const navigate = useNavigate()
  const [ticked, setTicked] = useState<string[]>([])
  const [combineNote, setCombineNote] = useState('Tick 2 or more lines from the same project and account (lines without a receipt yet).')
  // an imported line asks once more before it is deleted: the row whose button reads "Sure? Delete"
  const [sure, setSure] = useState('')
  const sureTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (sureTimer.current) clearTimeout(sureTimer.current)
  }, [])

  const paper = (row: ListRow) => row.entries.map((entry) => entry.voucher).find((voucher) => voucher && !voucher.cancelled) ?? null
  // a line of the imported closed books (the others were typed after them, or made in Books)
  const imported = (row: ListRow) => row.entries.some((entry) => entry.source_part === 'history')
  const afterStart = (row: ListRow) => !openFrom || row.date >= openFrom
  const canHavePaper = (row: ListRow) => !paper(row) && (!imported(row) || afterStart(row))
  const tick = (key: string) => setTicked((current) => (current.includes(key) ? current.filter((x) => x !== key) : [...current, key]))
  const total = rows.reduce((sum, row) => sum + cents(row.amount), 0) / 100
  const fees = rows.reduce((sum, row) => sum + cents(row.fee), 0) / 100

  const makeReceipt = (list: ListRow[]) => navigate(`/books/vouchers?entries=${list.flatMap((row) => row.entries.map((entry) => entry.id)).join(',')}`)

  async function remove(row: ListRow) {
    // a line typed after the imported books is deleted at once; an imported line asks once more, for 4 seconds
    if (imported(row) && sure !== row.key) {
      setSure(row.key)
      if (sureTimer.current) clearTimeout(sureTimer.current)
      sureTimer.current = setTimeout(() => setSure(''), 4000)
      return
    }
    setSure('')
    try {
      // the line stays in the books, reversed; a receipt made for it is cancelled with it, in the same step
      for (const entry of row.entries) await booksPost(`/entries/${entry.id}/reverse`, { reason: 'Deleted', cancel_payment: true }, 'Could not delete the line.')
      onChanged()
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not delete the line.'))
      onChanged()
    }
  }

  // a fee listed on its own is taken off on its own: the site cost stays
  async function removeFee(row: ListRow) {
    try {
      if (row.feeEntry) await booksPost(`/entries/${row.entries[0].id}/reverse`, { reason: 'Deleted' }, 'Could not delete the fee.')
      else await booksPost(`/entries/${row.entries[0].id}/correct`, { remove_fee: true }, 'Could not delete the fee.')
      onChanged()
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not delete the fee.'))
      onChanged()
    }
  }

  function combine() {
    const chosen = rows.filter((row) => ticked.includes(row.key) && canHavePaper(row))
    if (chosen.length < 2) return setCombineNote('Tick at least two lines.')
    if (new Set(chosen.map((row) => row.project)).size > 1) return setCombineNote('All ticked lines must be for the same project.')
    if (new Set(chosen.map((row) => row.accountIds.join(','))).size > 1) return setCombineNote('All ticked lines must be in the same account.')
    makeReceipt(chosen)
  }

  return (
    <>
      {kind === 'in' && (
        <div className={styles.actions} style={{ margin: '0 0 8px', alignItems: 'center' }}>
          <button type="button" className="btn-primary" onClick={combine}>One combined receipt for the ticked lines</button>
          <span className="stat-note" data-combine-note>{combineNote}</span>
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
              const old = imported(row)
              const locked = isLocked(row.date)
              // an imported line can change from the first open day on; an imported transfer never
              const open = old ? afterStart(row) && !locked && kind !== 'tr' : !locked
              const voucher = paper(row)
              // a fee on its own: no amount of its own, no receipt, never edited
              if (row.feeOf) {
                return (
                  <tr key={row.key} data-fee-row>
                    <td data-label="Date">{row.date}</td>
                    <td data-label="Account">{row.account}</td>
                    <td data-label="Type">{row.type}</td>
                    <td data-label="Project">{row.project}</td>
                    <td data-label="Who / description" className={styles.wrap}>{whoAndText(row)}</td>
                    <td data-label="Amount" className="num"></td>
                    <td data-label="Nextudio fee charged" className="num">{money(row.fee)}</td>
                    <td data-label="Receipt"></td>
                    <td data-label="Actions">
                      {old ? <span className={`${styles.pill} ${styles.pillLocked}`}>Auto fee</span> : locked ? <span className={`${styles.pill} ${styles.pillLocked}`}>Locked</span> : <button type="button" className="btn-sm btn-ghost" onClick={() => removeFee(row)}>Delete</button>}
                    </td>
                  </tr>
                )
              }
              return (
                <tr key={row.key} className={old && !open ? styles.lockedRow : undefined}>
                  {kind === 'in' && <td>{canHavePaper(row) && <input type="checkbox" className={styles.tick} title="Tick for a combined receipt" checked={ticked.includes(row.key)} onChange={() => tick(row.key)} />}</td>}
                  <td data-label="Date">{row.date}</td>
                  <td data-label="Account">{row.account}</td>
                  <td data-label="Type">{row.type}</td>
                  <td data-label="Project">{row.project}</td>
                  <td data-label="Who / description" className={styles.wrap}>{whoAndText(row)}</td>
                  <td data-label="Amount" className="num">{money(row.amount)}</td>
                  {kind === 'out' && <td data-label="Nextudio fee charged" className="num">{row.fee ? money(row.fee) : ''}</td>}
                  <td data-label="Receipt">
                    {voucher
                      ? <button type="button" className="btn-sm btn-ghost" title={voucher.voucher_number} onClick={() => navigate(`/books/vouchers?show=${voucher.id}`)}>Receipt ✓</button>
                      : canHavePaper(row) && <button type="button" className="btn-sm btn-primary" onClick={() => makeReceipt([row])}>Make receipt</button>}
                  </td>
                  <td data-label="Actions">
                    {!open ? <span className={`${styles.pill} ${styles.pillLocked}`}>Locked</span> : (
                      <div className={styles.inlineActions}>
                        {old && row.entries.some((entry) => entry.edited) && <span className={styles.pill}>Edited</span>}
                        <button type="button" className="btn-sm btn-ghost" onClick={() => onEdit(row)}>Edit</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => remove(row)}>{sure === row.key ? 'Sure? Delete' : 'Delete'}</button>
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
    </>
  )
}

export default EntriesTable
