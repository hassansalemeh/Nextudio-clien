import { useState } from 'react'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksDelete, booksGet, booksPost, fileToBase64 } from '../api'
import styles from '../Books.module.css'
import { dayName, money } from '../format'
import type { BooksData, Locks, Mapping, Statement, StatementLine, StatementPreview, StatementSummary } from '../types'

const EMPTY_MAPPING: Mapping = { header_row: 1, date: 0, description: null, amount_mode: 'single', amount: null, money_in: null, money_out: null, flip_sign: false, date_format: 'dmy' }

// Bank and Whish statements: upload the file, say which column is which, and the books check every line. What is
// on the statement and not in the books can be added from here.
function StatementsTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const confirm = useConfirm()
  const list = useLoadData(() => booksGet<StatementSummary[]>('/statements'), [], 'Could not load the statements.')
  const locks = useLoadData(() => booksGet<Locks>('/locks'), [], 'Could not load the locks.')
  const [accountId, setAccountId] = useState('')
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null)
  const [preview, setPreview] = useState<StatementPreview | null>(null)
  const [mapping, setMapping] = useState<Mapping>(EMPTY_MAPPING)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [open, setOpen] = useState<Statement | null>(null)
  const [adding, setAdding] = useState<StatementLine | null>(null)
  const [addChoice, setAddChoice] = useState('')
  const [addProject, setAddProject] = useState('')

  const places = data.accounts.filter((a) => a.kind === 'money' && a.is_active)
  const own = places.filter((a) => a.project_id === null)
  // until one is picked: the first bank account
  const place = places.find((a) => a.id === accountId) ?? own.find((a) => a.money_type === 'bank') ?? own[0] ?? null
  const lockedThrough = locks.data?.locked_through ?? null
  const columns = preview ? Array.from({ length: Math.max(...preview.rows.map((row) => row.length)) }, (_, i) => i) : []
  const titles = preview?.rows[mapping.header_row - 1] ?? []

  async function chooseFile(chosen: File | null) {
    setMessage(null)
    setPreview(null)
    setFile(null)
    if (!chosen) return
    if (!place) return setMessage({ text: 'Choose the account first.', error: true })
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
    } catch (err) {
      setMessage({ text: getErrorMessage(err, "Couldn't read that file. Export the statement as Excel or CSV and try again."), error: true })
    } finally {
      setBusy(false)
    }
  }

  async function upload() {
    if (!file || !place) return
    setBusy(true)
    setMessage(null)
    try {
      // two columns (money in, money out) when either is picked, else the one amount column
      const twoColumns = mapping.money_in !== null || mapping.money_out !== null
      const statement = await booksPost<Statement>('/statements', { account_id: place.id, file_name: file.name, file_base64: file.base64, mapping: { ...mapping, amount_mode: twoColumns ? 'in_out' : 'single' } }, 'Could not save the statement.')
      toast.success(`Statement saved: ${statement.lines.length - statement.not_in_books.length} of ${statement.lines.length} lines matched.`)
      setFile(null)
      setPreview(null)
      setOpen(statement)
      await list.reload()
    } catch (err) {
      setMessage({ text: getErrorMessage(err, 'Could not save the statement.'), error: true })
    } finally {
      setBusy(false)
    }
  }

  async function act(path: string, body: unknown = {}, done = '') {
    if (!open) return
    try {
      setOpen(await booksPost<Statement>(`/statements/${open.id}${path}`, body, 'Could not change the line.'))
      if (done) toast.success(done)
      await Promise.all([list.reload(), data.reload()])
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not change the line.'))
    }
  }

  async function confirmAdd() {
    if (!adding || !addChoice) return
    const [kind, id] = addChoice.split(':')
    await act(`/lines/${adding.id}/add`, kind === 'transfer' ? { transfer_account_id: id } : { category_id: id, project_id: addProject || null }, 'Added to the books.')
    setAdding(null)
    setAddChoice('')
    setAddProject('')
  }

  async function remove(statement: StatementSummary) {
    const done = await confirm({
      title: 'Delete this statement?',
      message: `${statement.file_name} (${statement.period_from} to ${statement.period_to}). Its lines and matches go; nothing in the books changes.`,
      confirmLabel: 'Delete',
      tone: 'danger',
      onConfirm: () => booksDelete(`/statements/${statement.id}`, 'Could not delete the statement.'),
    })
    if (!done) return
    if (open?.id === statement.id) setOpen(null)
    toast.success('Statement deleted. Nothing in the books changed.')
    await list.reload()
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

  const addCategories = adding ? data.categories.filter((c) => c.is_active && c.direction === (Number(adding.amount) > 0 ? 'in' : 'out')) : []
  const addCategory = addChoice.startsWith('category:') ? addCategories.find((c) => c.id === addChoice.slice(9)) : null
  const openAccount = open ? data.accounts.find((a) => a.id === open.account_id) : null
  const matched = open ? open.lines.filter((line) => line.status === 'matched' || line.status === 'added').length : 0
  const saved = list.data ?? []

  return (
    <>
      <h1>Bank and Whish statements</h1>
      <p className={styles.sub}>
        Upload the monthly statement (Excel or CSV export) and the system checks every line against the books.
        {lockedThrough && ` Lines on or before ${dayName(lockedThrough)} are already reconciled and locked.`}
      </p>
      <div className="card">
        <form className={styles.form} onSubmit={(event) => event.preventDefault()}>
          <label>
            Account
            <select value={place?.id ?? ''} onChange={(e) => { setAccountId(e.target.value); setPreview(null); setFile(null); setMessage(null) }}>
              {places.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label>
            Statement file (.xlsx or .csv)
            <input type="file" accept=".xlsx,.csv,text/csv" disabled={busy} onChange={(e) => { chooseFile(e.target.files?.[0] ?? null); e.target.value = '' }} />
          </label>
          <p className={`${styles.msg} ${message?.error ? styles.msgError : ''}`} role="status">{busy && <Spinner />} {message?.text ?? ''}</p>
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
              <button type="button" className="btn-primary" disabled={busy} onClick={upload}>{busy && <Spinner />} Match with the books</button>
            </div>
          </>
        )}
      </div>

      {open && (
        <>
          <dl className="dashboard-metrics">
            <div><dt>Matched</dt><dd>{matched}<span>Same amount, within 3 days</span></dd></div>
            <div><dt>On the statement, not in the books</dt><dd>{open.not_in_books.length}<span>Add them below</span></dd></div>
            <div><dt>In the books, not on the statement</dt><dd>{open.not_on_statement.length}<span>Check these</span></dd></div>
            <div><dt>{open.account_name} in the books today</dt><dd>{money(openAccount?.balance ?? 0)}<span>Compare with the statement's last balance</span></dd></div>
          </dl>

          <div className="card">
            <h2>Statement lines</h2>
            <p className="stat-note">{open.account_name} · {open.period_from} to {open.period_to} · {open.file_name}</p>
            <div className={styles.scroll}>
              <table className={`data-table ${styles.lines}`}>
                <thead><tr><th>Date</th><th>Description</th><th className="num">Amount</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  {open.lines.map((line) => {
                    const locked = line.status === 'unmatched' && lockedThrough !== null && line.line_date <= lockedThrough
                    return (
                      <tr key={line.id} className={locked ? styles.lockedRow : undefined}>
                        <td data-label="Date">{line.line_date}</td>
                        <td data-label="Description" className={styles.wrap}>{line.description}{line.entry && <div className="stat-note">In the books: {line.entry.entry_date} · {line.entry.description}</div>}</td>
                        <td data-label="Amount" className={'num ' + (Number(line.amount) < 0 ? 'negative' : '')}>{money(line.amount)}</td>
                        <td data-label="Status">
                          {locked ? <span className={`${styles.pill} ${styles.pillLocked}`}>{line.line_date.slice(0, 4)}, locked</span>
                            : line.status === 'unmatched' ? <span className={`${styles.pill} ${styles.pillMissing}`}>Missing in books</span>
                              : <span className={styles.pill}>{line.status === 'ignored' ? 'Set aside' : 'Matched'}</span>}
                        </td>
                        <td data-label="Actions">
                          <div className={styles.inlineActions}>
                            {line.status === 'unmatched' && !locked && <button type="button" className="btn-sm btn-ghost" onClick={() => { setAdding(line); setAddChoice(''); setAddProject('') }}>Add to books</button>}
                            {line.status === 'unmatched' && <button type="button" className="btn-sm btn-ghost" onClick={() => act(`/lines/${line.id}/ignore`)}>Set aside</button>}
                            {(line.status === 'matched' || line.status === 'added') && <button type="button" className="btn-sm btn-ghost" onClick={() => act(`/lines/${line.id}/unmatch`)}>Undo match</button>}
                            {line.status === 'ignored' && <button type="button" className="btn-sm btn-ghost" onClick={() => act(`/lines/${line.id}/unignore`)}>Bring back</button>}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className={styles.actions}>
              <button type="button" className="btn-sm btn-ghost" onClick={() => act('/match', {}, 'Matched again.')}>Match again</button>
              <button type="button" className="btn-sm btn-ghost" onClick={() => setOpen(null)}>Close</button>
            </div>
          </div>

          {open.not_on_statement.length > 0 && (
            <div className="card">
              <h2>In the books, not on the statement</h2>
              <div className={styles.scroll}>
                <table className={`data-table ${styles.lines}`}>
                  <thead><tr><th>Date</th><th>Description</th><th className="num">Amount</th><th></th></tr></thead>
                  <tbody>
                    {open.not_on_statement.map((line) => {
                      const same = open.not_in_books.find((statementLine) => Number(statementLine.amount) === Number(line.amount))
                      return (
                        <tr key={line.entry_line_id}>
                          <td data-label="Date">{line.entry_date}</td>
                          <td data-label="Description" className={styles.wrap}>{line.description}</td>
                          <td data-label="Amount" className={'num ' + (Number(line.amount) < 0 ? 'negative' : '')}>{money(line.amount)}</td>
                          <td data-label="Actions">
                            {same && <button type="button" className="btn-sm btn-ghost" onClick={() => act(`/lines/${same.id}/match`, { entry_line_id: line.entry_line_id }, 'Matched.')}>Match with {same.line_date}</button>}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {list.error && <p className="error-message">{list.error}</p>}
      {saved.length > 0 && (
        <div className="card">
          <h2>Saved statements</h2>
          <div className={styles.scroll}>
            <table className={`data-table ${styles.lines}`}>
              <thead><tr><th>Account</th><th>Dates</th><th>File</th><th className="num">Matched</th><th className="num">Not in the books</th><th></th></tr></thead>
              <tbody>
                {saved.map((statement) => (
                  <tr key={statement.id}>
                    <td data-label="Account">{statement.account_name}</td>
                    <td data-label="Dates">{statement.period_from} to {statement.period_to}</td>
                    <td data-label="File">{statement.file_name}</td>
                    <td data-label="Matched" className="num">{statement.matched} of {statement.lines}</td>
                    <td data-label="Not in the books" className="num">{statement.unmatched}</td>
                    <td data-label="Actions">
                      <div className={styles.inlineActions}>
                        <button type="button" className="btn-sm btn-ghost" onClick={async () => setOpen(await booksGet<Statement>(`/statements/${statement.id}`))}>Open</button>
                        <button type="button" className="btn-sm btn-ghost" onClick={() => remove(statement)}>Delete</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {adding && (
        <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && setAdding(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="add-line-title">
            <div className="modal-header"><h2 id="add-line-title">Add to books</h2></div>
            <p className="modal-message">{adding.line_date} · {adding.description || 'No description'} · {money(adding.amount)}</p>
            <label className="form-field">
              What is it?
              <select value={addChoice} onChange={(e) => setAddChoice(e.target.value)}>
                <option value="">Choose</option>
                <optgroup label={Number(adding.amount) > 0 ? 'Money in' : 'Money out'}>{addCategories.map((c) => <option key={c.id} value={`category:${c.id}`}>{c.name}</option>)}</optgroup>
                <optgroup label={Number(adding.amount) > 0 ? 'Transfer from' : 'Transfer to'}>{places.filter((a) => a.id !== open?.account_id).map((a) => <option key={a.id} value={`transfer:${a.id}`}>{a.name}</option>)}</optgroup>
              </select>
            </label>
            {addCategory && (addCategory.needs_project || addCategory.to_project_account) && (
              <label className="form-field">
                Project
                <select value={addProject} onChange={(e) => setAddProject(e.target.value)}>
                  <option value="">Select a project</option>
                  {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            )}
            <div className="modal-actions">
              <button type="button" className="btn-sm btn-ghost" onClick={() => setAdding(null)}>Close</button>
              <button type="button" className="btn-sm btn-solid" disabled={!addChoice} onClick={confirmAdd}>Add</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

export default StatementsTab
