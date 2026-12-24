import { useState } from 'react'
import CancelWithReasonDialog from '../../../shared/components/CancelWithReasonDialog'
import PageLoader from '../../../shared/components/PageLoader'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { apiPost } from '../../../shared/api/client'
import { booksGet, booksPost, booksPut } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import type { Correction, Locks } from '../types'

const CHANGE_LABELS: Record<string, string> = { entry_date: 'date', category_id: 'type', amount: 'amount', project_id: 'project', description: 'description', client_id: 'who', supplier_id: 'who', employee_id: 'who', counterparty_name: 'who' }

// The twelve months before this one, newest first
function recentMonths(): string[] {
  const now = new Date()
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - 1 - i, 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  })
}

// Month close: once a month's statements are matched, lock it; nothing dated in a locked month can change.
// Everything before the start date is locked too. Every correction made to a line is listed here, with Undo.
function MonthCloseTab() {
  const toast = useToast()
  const confirm = useConfirm()
  const locks = useLoadData(() => booksGet<Locks>('/locks'), [], 'Could not load the locks.')
  const [startDate, setStartDate] = useState('')
  const [reopening, setReopening] = useState('')
  const corrections = useLoadData(() => booksGet<Correction[]>('/corrections'), [], 'Could not load the corrections.')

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
      locks.setData(body)
      toast.success(`${month} is locked.`)
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not lock the month.'))
    }
  }

  // Reopening needs a written reason; it is kept in the lock log, which nobody can change or delete
  async function reopen(reason: string) {
    if (!reopening) return
    locks.setData(await booksPost<Locks>(`/locks/${reopening}/reopen`, { reason }, 'Could not reopen the month.'))
    toast.success(`${reopening} is open again.`)
    setReopening('')
  }

  async function setStart(date: string | null) {
    const done = await confirm({
      title: date ? `Lock everything before ${date}?` : 'Remove the start date?',
      message: date ? 'Nothing dated before this day can be added, corrected or reversed.' : 'Nothing will be locked except the months locked one by one.',
      confirmLabel: date ? 'Set the start date' : 'Remove it',
      tone: 'danger',
      onConfirm: async () => locks.setData(await booksPut<Locks>('/locked-through', { locked_before: date }, 'Could not move the start date.')),
    })
    if (done) toast.success(date ? 'Start date set.' : 'Start date removed.')
  }

  async function undo(correction: Correction) {
    const done = await confirm({
      title: 'Undo this correction?',
      message: `The line goes back to ${correction.before.entry_date} · ${correction.before.description} · ${money(correction.before.amount)}.`,
      confirmLabel: 'Undo',
      onConfirm: async () => {
        await booksPost(`/corrections/${correction.id}/undo`, {}, 'Could not undo the correction.')
        await corrections.reload()
      },
    })
    if (done) toast.success('Correction undone.')
  }

  if (locks.loading && !locks.data) return <PageLoader label="Loading..." />
  if (!locks.data) return <p className="error-message">{locks.error}</p>
  const lockedMonths = new Set(locks.data.months.map((m) => m.month))
  const through = locks.data.locked_through

  return (
    <>
      <div className="card">
        <h2>Months</h2>
        <p className="empty-state">Lock a month after its bank and Whish statements are matched. A locked month refuses every change.</p>
        <table className="data-table">
          <thead><tr><th>Month</th><th className="num">Lines</th><th className="num">Money in (company)</th><th className="num">Money out (company)</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {recentMonths().map((month) => {
              const [year, number] = month.split('-').map(Number)
              const lastDay = `${month}-${String(new Date(year, number, 0).getDate()).padStart(2, '0')}`
              const history = through !== null && lastDay <= through
              const locked = lockedMonths.has(month)
              // an open month: its number of lines and the company's money, as the dashboard counts them
              const open = locks.data?.open_months?.find((row) => row.month === month)
              return (
                <tr key={month} className={history || locked ? styles.lockedRow : undefined}>
                  <td data-label="Month">{month}</td>
                  <td data-label="Lines" className="num">{open ? open.lines : ''}</td>
                  <td data-label="Money in (company)" className="num">{open ? money(open.money_in) : ''}</td>
                  <td data-label="Money out (company)" className="num">{open ? money(open.money_out) : ''}</td>
                  <td data-label="Status">
                    {history ? <span className="status-badge">Locked history</span> : locked ? <span className="status-badge status-paid">Locked</span> : <span className="status-badge status-draft">Open</span>}
                  </td>
                  <td data-label="Actions">
                    {!history && (locked
                      ? <button type="button" className="btn-sm btn-ghost-danger" onClick={() => setReopening(month)}>Reopen…</button>
                      : <button type="button" className="btn-sm btn-ghost" onClick={() => lock(month)}>Lock</button>)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <p className="stat-note">A mistake in a locked month is fixed with a correction entry in the open month (the "Correction entry" button on the locked line), never by changing the locked line.</p>
      </div>

      <div className="card">
        <h2>Lock log</h2>
        <p className="empty-state">Every lock, reopening and change of the start date, with its date, time and reason. This log can only grow: nothing in it can be changed or deleted.</p>
        {locks.data.log.length === 0 ? <p className="stat-note">Nothing has been locked yet.</p> : (
          <table className="data-table" data-lock-log>
            <thead><tr><th>When</th><th>What</th><th>Reason</th><th>By</th></tr></thead>
            <tbody>
              {locks.data.log.map((row) => (
                <tr key={row.id}>
                  <td data-label="When">{new Date(row.at).toLocaleString()}</td>
                  <td data-label="What">{row.action === 'lock' ? `Locked ${row.month}` : row.action === 'reopen' ? `Reopened ${row.month}` : row.locked_through ? `Start date: everything up to ${row.locked_through} is locked` : 'Start date removed'}</td>
                  <td data-label="Reason">{row.reason ?? '—'}</td>
                  <td data-label="By">{row.by ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {reopening && (
        <CancelWithReasonDialog
          title={`Reopen ${reopening}`}
          message="Entries in this month can then be reversed and added again. The reopening is kept in the lock log with your reason."
          confirmLabel="Reopen the month"
          onConfirm={reopen}
          onClose={() => setReopening('')}
        />
      )}

      <div className="card">
        <h2>Start date</h2>
        <p className="empty-state">
          {through ? `Everything dated on or before ${through} is locked.` : 'No start date is set: nothing is locked except the months locked above.'}
        </p>
        <div className={styles.toolbar}>
          <label>Lock everything before<input type="date" value={startDate} max={localDateString()} onChange={(e) => setStartDate(e.target.value)} /></label>
          <button type="button" className="btn-sm btn-outline-danger" disabled={!startDate} onClick={() => setStart(startDate)}>Set the start date</button>
          <button type="button" className="btn-sm btn-ghost" onClick={() => setStart(`${localDateString().slice(0, 7)}-01`)}>The 1st of this month</button>
          {through && <button type="button" className="btn-sm btn-ghost-danger" onClick={() => setStart(null)}>Remove</button>}
        </div>
        <p className="stat-note">Once history has been imported, the start date can only move forward.</p>
        {locks.data.site_accounts_archived && <p className="stat-note">Site Accounts is archived: it can be read, not changed.</p>}
      </div>

      <div className="card">
        <h2>Corrections</h2>
        <p className="empty-state">Every line that was corrected. The line as first entered is kept in the books, reversed; Undo brings it back.</p>
        {corrections.error && <p className="error-message">{corrections.error}</p>}
        {(corrections.data ?? []).length === 0 ? <p className="stat-note">No line has been corrected.</p> : (
          <table className="data-table">
            <thead><tr><th>Corrected on</th><th>First entered</th><th>Corrected to</th><th>What changed</th><th></th></tr></thead>
            <tbody>
              {(corrections.data ?? []).map((correction) => (
                <tr key={correction.id} className={correction.undone ? 'row-cancelled' : undefined}>
                  <td data-label="Corrected on">{String(correction.corrected_at).slice(0, 10)}</td>
                  <td data-label="First entered">{correction.before.entry_date} · {correction.before.description} · {money(correction.before.amount)}</td>
                  <td data-label="Corrected to">{correction.after.entry_date} · {correction.after.description} · {money(correction.after.amount)}</td>
                  <td data-label="What changed">{Object.keys(correction.changes).map((field) => CHANGE_LABELS[field] ?? field).join(', ')}</td>
                  <td data-label="Actions">
                    {correction.undone ? <span className="status-badge">Undone</span> : correction.can_undo ? <button type="button" className="btn-sm btn-ghost" onClick={() => undo(correction)}>Undo</button> : <span className="stat-note">Corrected again since</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}

export default MonthCloseTab
