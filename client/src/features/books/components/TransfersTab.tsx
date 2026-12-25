import { useRef, useState } from 'react'
import Spinner from '../../../shared/components/Spinner'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, booksPost } from '../api'
import styles from '../Books.module.css'
import { confirmNotDuplicate } from '../duplicates'
import { TRANSFER_KINDS } from '../entryRows'
import type { TransferKind } from '../entryRows'
import { money } from '../format'
import type { BooksData, Dashboard } from '../types'
import EntryList from './EntryList'

const [MOVE_FEES, TAKE_FEE, BETWEEN_OWN] = TRANSFER_KINDS

// Money moved between accounts. It is never new money, except a Nextudio fee taken from a project's site money,
// which is charged and moved in one step.
function TransfersTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const confirm = useConfirm()
  const form = useRef<HTMLFormElement | null>(null)
  // goes up after every save, so that the list and the fees waiting load again
  const [version, setVersion] = useState(0)
  const [date, setDate] = useState(localDateString())
  const [kind, setKind] = useState<TransferKind>(MOVE_FEES)
  const [fromId, setFromId] = useState('')
  const [toId, setToId] = useState('')
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const board = useLoadData(() => booksGet<Dashboard>('/dashboard', 'Could not load the fees waiting.'), [version], 'Could not load the fees waiting.')

  const places = data.accounts.filter((a) => a.kind === 'money' && a.is_active)
  const own = places.filter((a) => a.project_id === null)
  // until they are picked: from the first bank account, to the safe (the first cash account)
  const safe = own.find((a) => a.money_type === 'cash') ?? own[0] ?? null
  const from = places.find((a) => a.id === fromId) ?? own.find((a) => a.money_type === 'bank') ?? own[0] ?? null
  const to = places.find((a) => a.id === toId) ?? safe
  const value = Number(amount)
  const waiting = (board.data?.project_accounts ?? []).filter((account) => Number(account.fees_inside) > 0.004)

  async function refresh() {
    setVersion((current) => current + 1)
    await data.reload()
  }

  function moveToSafe(account: (typeof waiting)[number]) {
    setKind(MOVE_FEES)
    setFromId(account.account_id)
    setToId(safe?.id ?? '')
    setAmount(String(Number(account.fees_inside)))
    setMessage('')
    form.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    if (!from || !to) return setMessage('Choose both accounts.')
    if (from.id === to.id) return setMessage('Choose two different accounts.')
    if (!(value > 0)) return setMessage('Enter the amount (greater than 0).')
    const fee = kind === MOVE_FEES || kind === TAKE_FEE
    if (fee && !from.project_id) return setMessage('Under From, choose the project account the fee is in.')
    if (fee && to.project_id) return setMessage('Under To, choose one of Nextudio\'s own accounts.')
    if (kind === BETWEEN_OWN && (from.project_id || to.project_id)) return setMessage('Choose two of Nextudio\'s own accounts, or the kind "Move between any accounts".')
    if (!(await confirmNotDuplicate(confirm, from.id, value, date))) return
    setSaving(true)
    try {
      const body = { entry_date: date, from_account_id: from.id, to_account_id: to.id, amount: value }
      if (kind === MOVE_FEES) await booksPost('/fee-moves', { ...body, project_id: from.project_id, ...(description.trim() ? { description: description.trim() } : {}) }, 'Could not save the transfer.')
      else if (kind === TAKE_FEE) await booksPost('/fees-from-site', { ...body, project_id: from.project_id, description: description.trim() || kind }, 'Could not save the transfer.')
      else await booksPost('/transfers', { ...body, description: description.trim() || `Transfer from ${from.name} to ${to.name}` }, 'Could not save the transfer.')
      toast.success('Transfer saved.')
      setAmount('')
      setDescription('')
      await refresh()
    } catch (err) {
      const text = getErrorMessage(err, 'Could not save the transfer.')
      setMessage(text)
      toast.error(text)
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
        <form ref={form} className={styles.form} onSubmit={submit} noValidate>
          <label>
            Date
            <input type="date" value={date} max={localDateString()} onChange={(e) => setDate(e.target.value)} />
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
          <p className={`${styles.msg} ${styles.msgError}`} role="alert">{message}</p>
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

      <EntryList kind="tr" title="Transfers" data={data} version={version} onChanged={refresh} />
    </>
  )
}

export default TransfersTab
