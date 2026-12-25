import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import Spinner from '../../../shared/components/Spinner'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, booksPost } from '../api'
import styles from '../Books.module.css'
import { confirmNotDuplicate } from '../duplicates'
import { TRANSFER_KINDS } from '../entryRows'
import type { ListRow, TransferKind } from '../entryRows'
import { dayName, money } from '../format'
import { dayAfter } from '../listTools'
import { moneyAccounts, safeOf } from '../moneyAccounts'
import type { BooksData, Dashboard, Locks } from '../types'
import EntryList from './EntryList'

const [MOVE_FEES, TAKE_FEE, BETWEEN_OWN, BETWEEN_ANY] = TRANSFER_KINDS

// Money moved between accounts. It is never new money, except a Nextudio fee taken from a project's site money,
// which is charged and moved in one step. Edit on a transfer made after the imported books opens it in the form.
function TransfersTab({ data }: { data: BooksData }) {
  const confirm = useConfirm()
  const form = useRef<HTMLFormElement | null>(null)
  // another screen can open the form filled in: the fee invoice's "Pay it" asks to move earned fees to the safe
  const [searchParams, setSearchParams] = useSearchParams()
  const [asked] = useState(() => ({ kind: searchParams.get('kind'), from: searchParams.get('from'), amount: searchParams.get('amount'), description: searchParams.get('description') }))
  // goes up after every save, so that the list and the fees waiting load again
  const [version, setVersion] = useState(0)
  const [date, setDate] = useState('')
  const [kind, setKind] = useState<TransferKind>(MOVE_FEES)
  const [fromId, setFromId] = useState(asked.from ?? '')
  const [toId, setToId] = useState('')
  const [amount, setAmount] = useState(asked.amount ?? '')
  const [description, setDescription] = useState(asked.description ?? '')
  const [editing, setEditing] = useState<ListRow | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean }>({ text: '', error: false })
  const board = useLoadData(() => booksGet<Dashboard>('/dashboard', 'Could not load the fees waiting.'), [version], 'Could not load the fees waiting.')
  const [locks, setLocks] = useState<Locks | null>(null)
  useEffect(() => {
    booksGet<Locks>('/locks').then(setLocks).catch(() => undefined)
  }, [version])

  const places = moneyAccounts(data.accounts)
  const own = places.filter((a) => a.project_id === null)
  // until they are picked: from the first bank account, to the safe (the first cash account)
  const safe = safeOf(data.accounts) ?? own[0] ?? null
  const from = places.find((a) => a.id === fromId) ?? own.find((a) => a.money_type === 'bank') ?? own[0] ?? null
  const to = places.find((a) => a.id === toId) ?? safe
  const value = Number(amount)
  const today = localDateString()
  // the first open day: dates before it are locked
  const start = locks?.locked_through ? dayAfter(locks.locked_through) : ''
  const day = date || (start && today < start ? start : today)
  const waiting = (board.data?.project_accounts ?? []).filter((account) => Number(account.fees_inside) > 0.004)
  const old = editing?.entries[0] ?? null

  async function refresh() {
    setVersion((current) => current + 1)
    await data.reload()
  }

  function empty() {
    setEditing(null)
    setDate('')
    setKind(MOVE_FEES)
    setFromId('')
    setToId('')
    setAmount('')
    setDescription('')
    if (asked.kind || asked.from || asked.amount || asked.description) setSearchParams({}, { replace: true })
  }

  function moveToSafe(account: (typeof waiting)[number]) {
    setKind(MOVE_FEES)
    setFromId(account.account_id)
    setToId(safe?.id ?? '')
    setAmount(String(Number(account.fees_inside)))
    setMessage({ text: '', error: false })
    form.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  // Edit on a row of the list: the transfer is put in the form
  function edit(row: ListRow) {
    const entry = row.entries[0]
    const lines = row.entries.flatMap((item) => item.lines.filter((line) => line.account_kind === 'money'))
    const was: TransferKind = (TRANSFER_KINDS as readonly string[]).includes(row.type) ? (row.type as TransferKind) : entry.kind === 'fee_move' ? MOVE_FEES : entry.kind === 'fee_from_site' ? TAKE_FEE : lines.every((line) => own.some((a) => a.id === line.account_id)) ? BETWEEN_OWN : BETWEEN_ANY
    setEditing(row)
    setDate(row.date)
    setKind(was)
    setFromId(lines.find((line) => Number(line.credit) > 0)?.account_id ?? '')
    setToId(lines.find((line) => Number(line.debit) > 0)?.account_id ?? '')
    setAmount(String(row.amount))
    setDescription(row.text)
    setMessage({ text: '', error: false })
    form.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    const fail = (text: string) => setMessage({ text, error: true })
    if (start && day < start) return fail(`Dates before ${dayName(start)} are locked. Pick ${dayName(start)} or later.`)
    if ((locks?.months ?? []).some((m) => m.month === day.slice(0, 7))) return fail('That month is locked.')
    if (!(value > 0)) return fail('Enter an amount.')
    if (!from || !to) return fail('Choose both accounts.')
    const fromOwn = from.project_id === null
    const toOwn = to.project_id === null
    if (kind === MOVE_FEES) {
      if (fromOwn) return fail('Earned fees are moved from a project account.')
      // the fees waiting in the account; the transfer being edited counts as still waiting
      const due = Number(waiting.find((account) => account.account_id === from.id)?.fees_inside ?? 0) + (old && old.kind === 'fee_move' && old.lines.some((line) => line.account_id === from.id && Number(line.credit) > 0) ? Number(old.amount) : 0)
      if (value > due + 0.004) return fail(`Only ${money(due)} of fees is waiting in ${from.name}.`)
      if (!toOwn) return fail('Move them to a Nextudio account.')
    }
    if (kind === BETWEEN_OWN && (!fromOwn || !toOwn)) return fail('Use this kind only between the safe, Whish, bank and card.')
    if (kind === TAKE_FEE && fromOwn) return fail('A fee taken from site money must come from a project account.')
    if (from.id === to.id) return fail('From and To must be different accounts.')
    if ((kind === MOVE_FEES || kind === TAKE_FEE) && !toOwn) return fail('A Nextudio fee must go to a Nextudio account (cash, Whish, petty cash or a bank). To move client money between other accounts, pick "Move between any accounts".')
    if (!old && !(await confirmNotDuplicate(confirm, from.id, value, day))) return
    setSaving(true)
    try {
      const base = { entry_date: day, from_account_id: from.id, to_account_id: to.id, amount: value }
      const words = description.trim()
      const move =
        kind === MOVE_FEES ? { path: '/fee-moves', kind: 'fee_move', values: { ...base, project_id: from.project_id, ...(words ? { description: words } : {}) } }
          : kind === TAKE_FEE ? { path: '/fees-from-site', kind: 'fee_from_site', values: { ...base, project_id: from.project_id, description: words || kind } }
            : { path: '/transfers', kind: 'transfer', values: { ...base, description: words || `Transfer from ${from.name} to ${to.name}` } }
      if (old && editing) await booksPost(`/entries/${old.id}/replace-move`, { also_reverse: editing.entries.slice(1).map((entry) => entry.id), move: { kind: move.kind, values: move.values } }, 'try again')
      else await booksPost(move.path, move.values, 'try again')
      empty()
      setMessage({ text: `${old ? 'Changes saved. ' : ''}Saved. Every report has been updated.`, error: false })
      await refresh()
    } catch (err) {
      fail(`Could not save: ${getErrorMessage(err, 'try again')}`)
    } finally {
      setSaving(false)
    }
  }

  const accountOptions = places.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)

  return (
    <>
      <h1>Transfers</h1>
      <p className={styles.sub}>Money moving between accounts. It is never counted as new money, except a Nextudio fee taken from a project account, which counts as a contracting fee.</p>
      <div className="card">
        <form ref={form} className={styles.form} onSubmit={submit} noValidate data-entry-form>
          {old && (
            <p className={`stat-note ${styles.wide}`} data-edit-note>
              <b>Editing the {old.entry_date} entry of {money(old.amount)}.</b> Change what you need and press Save.{' '}
              <button type="button" className="btn-sm btn-ghost" onClick={() => { empty(); setMessage({ text: '', error: false }) }}>Cancel</button>
            </p>
          )}
          <label>
            Date
            <input type="date" value={day} min={start || undefined} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label>
            Kind
            <select value={kind} onChange={(e) => setKind(e.target.value as TransferKind)}>
              {TRANSFER_KINDS.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label>
            From
            <select value={from?.id ?? ''} onChange={(e) => setFromId(e.target.value)}>{accountOptions}</select>
          </label>
          <label>
            To
            <select value={to?.id ?? ''} onChange={(e) => setToId(e.target.value)}>{accountOptions}</select>
          </label>
          <label>
            Amount (USD)
            <input type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label>
            Description
            <input value={description} placeholder="Optional" onChange={(e) => setDescription(e.target.value)} />
          </label>
          <button type="submit" className="btn-primary" disabled={saving}>{saving && <Spinner />} Save transfer</button>
          <p className={styles.post}>{from && to ? `Will post: Debit ${to.code} ${to.name}, credit ${from.code} ${from.name} · ${money(value > 0 ? value : 0)}` : ''}</p>
          <p className={`${styles.msg} ${message.error ? styles.msgError : ''}`} role="alert" data-entry-message>{message.text}</p>
        </form>
      </div>

      <div className="card">
        <h2>Nextudio fees waiting in project accounts</h2>
        {board.error ? <p className="error-message">{board.error}</p> : waiting.length === 0 ? <p className="stat-note">No fees waiting. Fees are charged automatically on each site cost paid from a project account.</p> : (
          <div className={styles.scroll}>
            <table className={`data-table ${styles.lines}`}>
              <thead><tr><th>Project account</th><th className="num">Fees charged, not yet moved</th><th></th></tr></thead>
              <tbody>
                {waiting.map((account) => (
                  <tr key={account.account_id}>
                    <td>{account.name}</td>
                    <td className="num">{money(account.fees_inside)}</td>
                    <td><button type="button" className="btn-sm btn-ghost" onClick={() => moveToSafe(account)}>Move to the safe</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="stat-note">
          {MOVE_FEES}: moves fees already charged; it is not counted as income again. {TAKE_FEE}: the old way, which charges and moves the fee in one step. {BETWEEN_OWN}: cash, Whish, petty cash and the banks. Move between any accounts: any account to any account, for example a bank account to a project account when you cash out project money; it is never counted as money in or out.
        </p>
      </div>

      <EntryList kind="tr" title="Transfers" data={data} version={version} onChanged={refresh} onEdit={edit} />
    </>
  )
}

export default TransfersTab
