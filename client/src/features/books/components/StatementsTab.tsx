import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksGet, booksPost, fileToBase64, query } from '../api'
import styles from '../Books.module.css'
import { ENTRY_KINDS, toRows, whoAndText } from '../entryRows'
import type { ListKind } from '../entryRows'
import { dayName, money } from '../format'
import { dayAfter } from '../listTools'
import { moneyAccounts } from '../moneyAccounts'
import type { BooksData, Entry, Locks, Mapping, Statement, StatementLine, StatementPreview, StatementSummary } from '../types'

const EMPTY_MAPPING: Mapping = { header_row: 1, date: 0, description: null, amount_mode: 'single', amount: null, money_in: null, money_out: null, flip_sign: false, date_format: 'dmy' }
const KIND_NAMES: Record<ListKind, string> = { in: 'Money in', out: 'Money out', tr: 'Transfer' }
const listKind = (entry: Entry): ListKind => (ENTRY_KINDS.in.includes(entry.kind) ? 'in' : ENTRY_KINDS.out.includes(entry.kind) ? 'out' : 'tr')

// Bank and Whish statements: upload the file, say which column is which, and the books check every line. What is
// on the statement and not in the books is added with the Money in or Money out form, already filled in.
function StatementsTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const navigate = useNavigate()
  const locks = useLoadData(() => booksGet<Locks>('/locks'), [], 'Could not load the locks.')
  const [accountId, setAccountId] = useState('')
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null)
  const [preview, setPreview] = useState<StatementPreview | null>(null)
  const [mapping, setMapping] = useState<Mapping>(EMPTY_MAPPING)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [open, setOpen] = useState<Statement | null>(null)
  // the lines of the books that are not on the statement, as the money lists show them
  const [extra, setExtra] = useState<Entry[]>([])

  const places = moneyAccounts(data.accounts)
  const own = places.filter((a) => a.project_id === null)
  // until one is picked: the first bank account
  const place = places.find((a) => a.id === accountId) ?? own.find((a) => a.money_type === 'bank') ?? own[0] ?? null
  const placeId = place?.id ?? ''
  const lockedThrough = locks.data?.locked_through ?? null
  // the first open day: statement lines before it belong to the locked books
  const start = lockedThrough ? dayAfter(lockedThrough) : ''
  const isLocked = (date: string) => (lockedThrough !== null && date <= lockedThrough) || (locks.data?.months ?? []).some((m) => m.month === date.slice(0, 7))
  const columns = preview ? Array.from({ length: Math.max(...preview.rows.map((row) => row.length)) }, (_, i) => i) : []
  const titles = preview?.rows[mapping.header_row - 1] ?? []

  async function show(statement: Statement | null) {
    setOpen(statement)
    setExtra([])
    if (!statement) return
    const ids = [...new Set(statement.not_on_statement.map((line) => line.entry_id))]
    const entries = await Promise.all(ids.map((id) => booksGet<Entry>(`/entries/${id}`).catch(() => null)))
    setExtra(entries.filter((entry): entry is Entry => entry !== null))
  }

  // The statement last matched for the account is checked against the books again when the screen opens, so that a
  // line added to the books since then shows as matched
  useEffect(() => {
    if (!placeId) return
    let current = true
    booksGet<StatementSummary[]>(`/statements${query({ account_id: placeId })}`)
      .then(async (saved) => {
        const latest = [...saved].sort((a, b) => b.period_to.localeCompare(a.period_to) || Number(b.id) - Number(a.id))[0]
        if (!latest) return current && show(null)
        const statement = await booksPost<Statement>(`/statements/${latest.id}/match`, {}).catch(() => booksGet<Statement>(`/statements/${latest.id}`))
        if (current) await show(statement)
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [placeId])

  async function chooseFile(chosen: File | null) {
    setMessage(null)
    setPreview(null)
    setFile(null)
    if (!chosen || !place) return
    setBusy(true)
    setMessage({ text: `Reading ${chosen.name}…`, error: false })
    try {
      const base64 = await fileToBase64(chosen)
      const result = await booksPost<StatementPreview>('/statements/preview', { account_id: place.id, file_base64: base64 }, 'Could not read the file.')
      // with no columns found by the books: the title row is the first row that names a date
      const titleRow = result.rows.findIndex((row) => row.some((cell) => /date/i.test(String(cell))))
      setFile({ name: chosen.name, base64 })
      setPreview(result)
      setMapping(result.mapping ?? { ...EMPTY_MAPPING, header_row: titleRow < 0 ? 1 : titleRow + 1 })
      setMessage({ text: `${result.found?.lines ?? result.total_rows} lines read. Check the columns, then press Match.`, error: false })
    } catch {
      setMessage({ text: "Couldn't read that file. Export the statement as Excel or CSV and try again.", error: true })
    } finally {
      setBusy(false)
    }
  }

  async function match() {
    if (!file || !place) return
    setBusy(true)
    try {
      // two columns (money in, money out) when either is picked, else the one amount column
      const twoColumns = mapping.money_in !== null || mapping.money_out !== null
      // matching the same days again replaces what was matched before
      const statement = await booksPost<Statement>('/statements', { replace: true, account_id: place.id, file_name: file.name, file_base64: file.base64, mapping: { ...mapping, amount_mode: twoColumns ? 'in_out' : 'single' } }, 'Could not match the statement.')
      await show(statement)
    } catch (err) {
      setMessage({ text: getErrorMessage(err, 'Could not match the statement.'), error: true })
    } finally {
      setBusy(false)
    }
  }

  // "Add to books": the Money in or Money out form opens with the statement line in it
  function add(line: StatementLine) {
    const amount = Number(line.amount)
    navigate(`/books/${amount > 0 ? 'money-in' : 'money-out'}${query({ date: line.line_date, account: open?.account_id ?? placeId, amount: String(Math.abs(amount)), description: (line.description ?? '').slice(0, 120) })}`)
  }

  async function remove(entry: Entry) {
    try {
      await booksPost(`/entries/${entry.id}/reverse`, { reason: 'Deleted', cancel_payment: true }, 'Could not delete the line.')
      await data.reload()
      if (open) await show(await booksPost<Statement>(`/statements/${open.id}/match`, {}))
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not delete the line.'))
    }
  }

  const pick = (label: string, value: number | null, onChange: (value: number | null) => void) => (
    <label>
      {label}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>
        <option value="">(none)</option>
        {columns.map((index) => <option key={index} value={index}>{titles[index] || `Column ${index + 1}`}</option>)}
      </select>
    </label>
  )

  const openAccount = open ? data.accounts.find((a) => a.id === open.account_id) : null
  const done = (line: StatementLine) => line.status === 'matched' || line.status === 'added'
  const missing = open ? open.lines.filter((line) => !done(line) && !(start && line.line_date < start)) : []
  const extraRows = (['in', 'out', 'tr'] as ListKind[]).flatMap((kind) => toRows(kind, extra.filter((entry) => listKind(entry) === kind), data.accounts).map((row) => ({ kind, row }))).sort((a, b) => b.row.date.localeCompare(a.row.date))

  return (
    <>
      <h1>Bank and Whish statements</h1>
      <p className={styles.sub}>
        Upload the monthly statement (Excel or CSV export) and the system checks every line against the books.
        {data.historyEnd && ` Lines on or before ${dayName(data.historyEnd)} are already reconciled and locked.`}
      </p>
      <div className="card">
        <form className={styles.form} onSubmit={(event) => event.preventDefault()}>
          <label>
            Account
            <select value={placeId} onChange={(e) => { setAccountId(e.target.value); setPreview(null); setFile(null); setMessage(null) }}>
              {places.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label>
            Statement file (.xlsx, .xls or .csv)
            <input type="file" accept=".xlsx,.xls,.csv" disabled={busy} onChange={(e) => { chooseFile(e.target.files?.[0] ?? null); e.target.value = '' }} />
          </label>
          <p className={`${styles.msg} ${message?.error ? styles.msgError : ''}`} role="status" data-statement-message>{busy && <Spinner />} {message?.text ?? ''}</p>
        </form>
        {preview && file && (
          <>
            <h3>Which column is which</h3>
            <div className={styles.form}>
              {pick('Date', mapping.date, (value) => setMapping({ ...mapping, date: value ?? 0 }))}
              {pick('Description', mapping.description, (value) => setMapping({ ...mapping, description: value }))}
              {pick('Money in (credit)', mapping.money_in, (value) => setMapping({ ...mapping, money_in: value }))}
              {pick('Money out (debit)', mapping.money_out, (value) => setMapping({ ...mapping, money_out: value }))}
              {pick('Or one amount column (+ in, - out)', mapping.amount, (value) => setMapping({ ...mapping, amount: value }))}
              <button type="button" className="btn-primary" disabled={busy} onClick={match}>{busy && <Spinner />} Match with the books</button>
            </div>
          </>
        )}
      </div>

      {open && (
        <div data-statement-result>
          <dl className="dashboard-metrics">
            <div><dt>Matched</dt><dd>{open.lines.filter(done).length}<span>Same amount, within 3 days</span></dd></div>
            <div><dt>On the statement, not in the books</dt><dd>{missing.length}<span>Add them below</span></dd></div>
            <div><dt>In the books, not on the statement</dt><dd>{open.not_on_statement.length}<span>Check these</span></dd></div>
            <div><dt>{open.account_name} in the books today</dt><dd>{money(openAccount?.balance ?? 0)}<span>Compare with the statement's last balance</span></dd></div>
          </dl>

          <div className="card">
            <h2>Statement lines</h2>
            <div className={styles.scroll}>
              <table className={`data-table ${styles.lines}`}>
                <thead><tr><th>Date</th><th>Description</th><th className="num">Amount</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  {open.lines.map((line) => {
                    const locked = !done(line) && Boolean(start) && line.line_date < start
                    return (
                      <tr key={line.id} className={locked ? styles.lockedRow : undefined}>
                        <td data-label="Date">{line.line_date}</td>
                        <td data-label="Description" className={styles.wrap}>{line.description}</td>
                        <td data-label="Amount" className={'num ' + (Number(line.amount) < 0 ? 'negative' : '')}>{money(line.amount)}</td>
                        <td data-label="Status">
                          {done(line) ? <span className={styles.pill}>Matched</span>
                            : locked ? <span className={`${styles.pill} ${styles.pillLocked}`}>{line.line_date.slice(0, 4)}, locked</span>
                              : <span className={`${styles.pill} ${styles.pillMissing}`}>Missing in books</span>}
                        </td>
                        <td data-label="Actions">{!done(line) && !locked && <button type="button" className="btn-sm btn-ghost" onClick={() => add(line)}>Add to books</button>}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {extraRows.length > 0 && (
            <div className="card">
              <h2>In the books, not on the statement</h2>
              <div className={styles.scroll}>
                <table className={`data-table ${styles.lines}`}>
                  <thead><tr><th>Date</th><th>Kind</th><th>Account</th><th>Type</th><th>Project</th><th>Who / description</th><th className="num">Amount</th><th>Receipt</th><th></th></tr></thead>
                  <tbody>
                    {extraRows.map(({ kind, row }) => {
                      const imported = row.entries.some((entry) => entry.source_part === 'history')
                      const voucher = row.entries.map((entry) => entry.voucher).find((paper) => paper && !paper.cancelled) ?? null
                      return (
                        <tr key={row.key}>
                          <td data-label="Date">{row.date}</td>
                          <td data-label="Kind">{KIND_NAMES[kind]}</td>
                          <td data-label="Account">{row.account}</td>
                          <td data-label="Type">{row.type}</td>
                          <td data-label="Project">{row.project}</td>
                          <td data-label="Who / description" className={styles.wrap}>{whoAndText(row)}</td>
                          <td data-label="Amount" className="num">{money(row.amount)}</td>
                          <td data-label="Receipt">
                            {imported ? '' : voucher
                              ? <button type="button" className="btn-sm btn-ghost" onClick={() => navigate(`/books/vouchers?show=${voucher.id}`)}>Receipt ✓</button>
                              : <button type="button" className="btn-sm btn-primary" onClick={() => navigate(`/books/vouchers?entries=${row.entries.map((entry) => entry.id).join(',')}`)}>Make receipt</button>}
                          </td>
                          <td data-label="Actions">
                            {imported || isLocked(row.date) ? <span className={`${styles.pill} ${styles.pillLocked}`}>Locked</span> : <button type="button" className="btn-sm btn-ghost" onClick={() => row.entries.forEach(remove)}>Delete</button>}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  )
}

export default StatementsTab
