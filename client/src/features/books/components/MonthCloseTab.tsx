import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { apiPost } from '../../../shared/api/client'
import { booksGet, booksPost } from '../api'
import styles from '../Books.module.css'
import { dayName, money, monthName } from '../format'
import type { BooksData, Correction, Locks } from '../types'

const nextMonth = (month: string) => (month.endsWith('-12') ? `${Number(month.slice(0, 4)) + 1}-01` : `${month.slice(0, 5)}${String(Number(month.slice(5, 7)) + 1).padStart(2, '0')}`)
const shortMonth = (month: string) => `${monthName(month).slice(0, 3)} ${month.slice(0, 4)}`
const lastDayOf = (month: string) => `${month}-${String(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate()).padStart(2, '0')}`

// Month close: once a month's statements are matched, lock it; nothing dated in a locked month can change.
// Reopening a month needs a written reason, kept in the lock log.
function MonthCloseTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const confirm = useConfirm()
  const today = localDateString()
  const locks = useLoadData(() => booksGet<Locks>('/locks'), [], 'Could not load the locks.')
  const corrections = useLoadData(() => booksGet<Correction[]>('/corrections'), [], 'Could not load the corrections.')
  // the month being reopened, and the reason typed for it
  const [reopening, setReopening] = useState('')
  const [reason, setReason] = useState('')
  const [reopenError, setReopenError] = useState('')

  async function lock(month: string, confirmUnmatched = false) {
    try {
      // a 409 here is a question (statement lines are still not in the books), not a failure
      const response = await apiPost(`/api/books/locks/${month}`, { confirm_unmatched: confirmUnmatched })
      const body = await response.json().catch(() => null)
      if (response.status === 409 && !confirmUnmatched) {
        if (await confirm({ title: `Lock ${month} anyway?`, message: `${body?.error ?? 'Some statement lines are not in the books'}.`, confirmLabel: 'Lock anyway', tone: 'danger' })) await lock(month, true)
        return
      }
      if (!response.ok) throw new Error(body?.error || 'Could not lock the month.')
      await locks.reload()
      // locking the last month of a year moves every screen on to the next year
      await data.reload()
      toast.success(`${month} is locked.`)
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not lock the month.'))
    }
  }

  // Reopening needs a written reason; it is kept in the lock log, which nobody can change or delete
  async function reopen() {
    if (!reason.trim()) return setReopenError('Write why the month needs to be reopened.')
    try {
      await booksPost<Locks>(`/locks/${reopening}/reopen`, { reason }, 'Could not reopen the month.')
      await locks.reload()
      await data.reload()
      toast.success(`${reopening} is open again.`)
      setReopening('')
      setReason('')
      setReopenError('')
    } catch (err) {
      setReopenError(getErrorMessage(err, 'Could not reopen the month.'))
    }
  }

  async function undo(correction: Correction) {
    const done = await confirm({
      title: 'Undo this change?',
      message: `The line goes back to ${correction.before.entry_date} · ${correction.before.description} · ${money(correction.before.amount)}.`,
      confirmLabel: 'Undo',
      onConfirm: async () => {
        await booksPost(`/corrections/${correction.id}/undo`, {}, 'Could not undo the change.')
        await corrections.reload()
      },
    })
    if (done) toast.success('Change undone.')
  }

  if (locks.loading && !locks.data) return <><h1>Month close</h1><PageLoader label="Loading..." /></>
  if (!locks.data) return <><h1>Month close</h1><p className="error-message">{locks.error}</p></>
  const lockedMonths = new Set(locks.data.months.map((m) => m.month))
  const through = locks.data.locked_through
  const isLocked = (month: string) => lockedMonths.has(month) || (through !== null && lastDayOf(month) <= through)
  const thisMonth = today.slice(0, 7)
  // the year the screens show: a year that still has an open month stays, also after the next one has started
  const year = data.year
  // its months so far (all twelve once the year is over)
  const yearMonths = Array.from({ length: year === thisMonth.slice(0, 4) ? Number(thisMonth.slice(5, 7)) : 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`)
  // the first month after the locked history, and from there to three months on (or to this month, if later).
  // Without locked history: from the start of the year, so that the months that are over can be locked.
  const firstOpen = through ? nextMonth(through.slice(0, 7)) : yearMonths[0]
  let end = firstOpen
  for (let i = 0; i < 3; i++) end = nextMonth(end)
  if (thisMonth > end) end = thisMonth
  const months: string[] = []
  for (let month = firstOpen; month <= end; month = nextMonth(month)) months.push(month)
  const openMonth = yearMonths.find((month) => !isLocked(month)) ?? firstOpen
  const openName = monthName(openMonth).split(' ')[0]
  const made = (corrections.data ?? []).filter((correction) => !correction.undone)

  return (
    <>
      <h1>Month close</h1>
      <p className={styles.sub}>Each month: match the bank and Whish statements to the accounts, then lock it. A locked month can't be changed.</p>

      <div className="card">
        <h2>{year}</h2>
        <p className={styles.pills}>{yearMonths.map((month) => <span key={month} className={styles.pill + (isLocked(month) ? ' ' + styles.pillLocked : '')}>{shortMonth(month)} · {isLocked(month) ? 'locked' : 'open'}</span>)}</p>
        <p className="stat-note">{through ? `${dayName(`${through.slice(0, 4)}-01-01`).replace(`, ${through.slice(0, 4)}`, '')} to ${dayName(through)} are reconciled and locked. ` : ''}{openName} is open: you can add, edit or delete any {openName} line until you lock the month below.</p>
      </div>

      {made.length > 0 && (
        <div className="card">
          <h2>Changes to {openName} lines</h2>
          <div className={styles.scroll}>
            <table className="data-table">
              <thead><tr><th>Line</th><th>Change</th><th></th></tr></thead>
              <tbody>
                {made.map((correction) => (
                  <tr key={correction.id}>
                    <td>{correction.before.entry_date} · {correction.before.description} · {money(correction.before.amount)}</td>
                    <td>Edited to {correction.after.entry_date} · {correction.after.description} · {money(correction.after.amount)}</td>
                    <td>{correction.can_undo ? <button type="button" className="btn-sm btn-ghost" onClick={() => undo(correction)}>Undo</button> : <span className="stat-note">Edited again since</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card">
        <h2>Open months</h2>
        <div className={styles.scroll}>
          <table className="data-table">
            <thead><tr><th>Month</th><th className="num">Lines</th><th className="num">Money in (Nextudio)</th><th className="num">Money out (Nextudio)</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {months.map((month) => {
                const locked = isLocked(month)
                const figures = locks.data?.open_months?.find((row) => row.month === month)
                return [
                  <tr key={month}>
                    <td>{month}</td>
                    <td className="num">{figures?.lines ?? 0}</td>
                    <td className="num">{money(figures?.money_in ?? 0)}</td>
                    <td className="num">{money(figures?.money_out ?? 0)}</td>
                    <td><span className={styles.pill + (locked ? ' ' + styles.pillLocked : '')}>{locked ? 'Locked' : 'Open'}</span></td>
                    <td>
                      {locked
                        ? <button type="button" className="btn-sm btn-ghost" onClick={() => { setReopening(reopening === month ? '' : month); setReason(''); setReopenError('') }}>Reopen…</button>
                        : <button type="button" className="btn-sm btn-primary" onClick={() => lock(month)}>Lock month</button>}
                    </td>
                  </tr>,
                  reopening === month && (
                    <tr key={month + '-reopen'}>
                      <td colSpan={6} className={styles.wrap}>
                        <div className={styles.form + ' ' + styles.reopenForm}>
                          <label>Why does {month} need to be reopened? This reason is saved permanently in the log below.<input value={reason} maxLength={500} placeholder="e.g. Bank statement shows a missing line on the 12th" onChange={(e) => setReason(e.target.value)} /></label>
                          <span className={styles.inlineActions}>
                            <button type="button" className="btn-primary" onClick={reopen}>Reopen {month}</button>
                            <button type="button" className="btn-primary btn-ghost" onClick={() => setReopening('')}>Cancel</button>
                          </span>
                        </div>
                        <p className={styles.msg + ' ' + styles.msgError}>{reopenError}</p>
                      </td>
                    </tr>
                  ),
                ]
              })}
            </tbody>
          </table>
        </div>
        <p className="stat-note">Good practice: a locked month stays locked. To fix a mistake in a locked month, record a correction in the open month (for example "Correction of Nov 12 receipt") instead of reopening it.</p>
        <h3>Before you lock a month</h3>
        <ol>
          <li>Get the bank, Whish and card statements for the month.</li>
          <li>Open Accounts and check that each balance matches its statement on the last day.</li>
          <li>Fix any missing line, then press Lock month.</li>
        </ol>
      </div>

      <div className="card">
        <h2>Lock log</h2>
        {locks.data.log.length === 0 ? <p className="stat-note">No lock or reopen yet. Every lock and every reopen (with its reason) is kept here and can't be deleted from the page.</p> : (
          <div className={styles.scroll}>
            <table className="data-table" data-lock-log>
              <thead><tr><th>When</th><th>Month</th><th>Action</th><th>Reason</th></tr></thead>
              <tbody>
                {locks.data.log.map((row) => (
                  <tr key={row.id}>
                    <td>{String(row.at).slice(0, 16).replace('T', ' ')}</td>
                    <td>{row.month ?? ''}</td>
                    <td>{row.action === 'lock' ? 'Locked' : row.action === 'reopen' ? 'Reopened' : row.locked_through ? `Everything up to ${row.locked_through} locked` : 'Start date removed'}{row.by ? ` by ${row.by}` : ''}</td>
                    <td className={styles.wrap}>{row.reason ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}

export default MonthCloseTab
