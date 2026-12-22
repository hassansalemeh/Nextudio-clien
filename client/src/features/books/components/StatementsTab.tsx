import { useState } from 'react'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import EmptyState from '../../../shared/components/EmptyState'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksDelete, booksGet, booksPost, fileToBase64 } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import type { BooksData, Mapping, Statement, StatementLine, StatementPreview, StatementSummary } from '../types'

const EMPTY_MAPPING: Mapping = { header_row: 1, date: 0, description: null, amount_mode: 'single', amount: null, money_in: null, money_out: null, flip_sign: false, date_format: 'dmy' }

// Bank and Whish statements: upload the file, say which column is which, then deal with what did not match
function StatementsTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const confirm = useConfirm()
  const list = useLoadData(() => booksGet<StatementSummary[]>('/statements'), [], 'Could not load the statements.')
  const [accountId, setAccountId] = useState('')
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null)
  const [preview, setPreview] = useState<StatementPreview | null>(null)
  const [mapping, setMapping] = useState<Mapping>(EMPTY_MAPPING)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<Statement | null>(null)
  const [adding, setAdding] = useState<StatementLine | null>(null)
  const [addChoice, setAddChoice] = useState('')
  const [addProject, setAddProject] = useState('')

  const places = data.accounts.filter((a) => a.kind === 'money' && a.is_active)
  const columns = preview ? Array.from({ length: Math.max(...preview.rows.map((row) => row.length)) }, (_, i) => i) : []
  const titles = preview?.rows[mapping.header_row - 1] ?? []
  const columnName = (index: number) => `${String.fromCharCode(65 + (index % 26))}${titles[index] ? ` · ${titles[index]}` : ''}`

  async function chooseFile(chosen: File | null) {
    setError('')
    setPreview(null)
    setFile(null)
    if (!chosen) return
    if (!accountId) return setError('Choose the account first.')
    setBusy(true)
    try {
      const base64 = await fileToBase64(chosen)
      const result = await booksPost<StatementPreview>('/statements/preview', { account_id: accountId, file_base64: base64 }, 'Could not read the file.')
      setFile({ name: chosen.name, base64 })
      setPreview(result)
      setMapping(result.mapping ?? EMPTY_MAPPING)
    } catch (err) {
      setError(getErrorMessage(err, 'Could not read the file.'))
    } finally {
      setBusy(false)
    }
  }

  async function upload() {
    if (!file) return
    setBusy(true)
    setError('')
    try {
      const statement = await booksPost<Statement>('/statements', { account_id: accountId, file_name: file.name, file_base64: file.base64, mapping }, 'Could not save the statement.')
      toast.success(`Statement saved: ${statement.lines.length - statement.not_in_books.length} of ${statement.lines.length} lines matched.`)
      setFile(null)
      setPreview(null)
      setOpen(statement)
      await list.reload()
    } catch (err) {
      setError(getErrorMessage(err, 'Could not save the statement.'))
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

  const pick = (label: string, value: number | null, onChange: (value: number | null) => void, optional = false) => (
    <label>
      {label}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>
        {(optional || value === null) && <option value="">{optional ? 'None' : 'Choose'}</option>}
        {columns.map((index) => <option key={index} value={index}>{columnName(index)}</option>)}
      </select>
    </label>
  )

  const addCategories = adding ? data.categories.filter((c) => c.is_active && c.direction === (Number(adding.amount) > 0 ? 'in' : 'out')) : []
  const addCategory = addChoice.startsWith('category:') ? addCategories.find((c) => c.id === addChoice.slice(9)) : null

  return (
    <>
      <div className="card entry-panel">
        <h2>Upload a statement</h2>
        <div className={styles.toolbar}>
          <label>
            Account
            <select value={accountId} onChange={(e) => { setAccountId(e.target.value); setPreview(null); setFile(null) }}>
              <option value="">Select an account</option>
              {places.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label>
            File (.xlsx or .csv)
            <input type="file" accept=".xlsx,.csv,text/csv" disabled={!accountId || busy} onChange={(e) => { chooseFile(e.target.files?.[0] ?? null); e.target.value = '' }} />
          </label>
          {busy && <Spinner />}
        </div>
        {error && <p className="error-message">{error}</p>}
        {preview && file && (
          <>
            <p className="empty-state">
              {file.name}: {preview.total_rows} rows. {preview.remembered ? 'The columns are the ones used last time for this account.' : preview.mapping ? 'The columns were guessed from the titles. Check them.' : 'Choose the title row and the columns.'}
            </p>
            <div className={styles.toolbar}>
              <label>
                Title row
                <input type="number" min={1} max={preview.rows.length} value={mapping.header_row} onChange={(e) => setMapping({ ...mapping, header_row: Math.max(1, Number(e.target.value) || 1) })} />
              </label>
              {pick('Date', mapping.date, (value) => setMapping({ ...mapping, date: value ?? 0 }))}
              {pick('Description', mapping.description, (value) => setMapping({ ...mapping, description: value }), true)}
              <label>
                Amounts
                <select value={mapping.amount_mode} onChange={(e) => setMapping({ ...mapping, amount_mode: e.target.value as Mapping['amount_mode'] })}>
                  <option value="single">One column (out is negative)</option>
                  <option value="in_out">Money in and money out columns</option>
                </select>
              </label>
              {mapping.amount_mode === 'single'
                ? pick('Amount', mapping.amount, (value) => setMapping({ ...mapping, amount: value }))
                : <>{pick('Money in', mapping.money_in, (value) => setMapping({ ...mapping, money_in: value }))}{pick('Money out', mapping.money_out, (value) => setMapping({ ...mapping, money_out: value }))}</>}
              <label>
                Dates written as
                <select value={mapping.date_format} onChange={(e) => setMapping({ ...mapping, date_format: e.target.value as Mapping['date_format'] })}>
                  <option value="dmy">Day / month / year</option>
                  <option value="mdy">Month / day / year</option>
                </select>
              </label>
              {mapping.amount_mode === 'single' && (
                <label>
                  <span><input type="checkbox" checked={mapping.flip_sign} onChange={(e) => setMapping({ ...mapping, flip_sign: e.target.checked })} /> Spending is written as a positive number</span>
                </label>
              )}
            </div>
            <div className={styles.previewGrid}>
              <table>
                <tbody>
                  {preview.rows.map((row, index) => (
                    <tr key={index} className={index === mapping.header_row - 1 ? styles.headerRow : undefined}>
                      <td>{index + 1}</td>
                      {columns.map((column) => <td key={column}>{row[column] ?? ''}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="edit-actions">
              <button type="button" className="btn-primary" disabled={busy} onClick={upload}>{busy && <Spinner />} Save and match</button>
            </div>
          </>
        )}
      </div>

      <div className="card">
        <h2>Statements</h2>
        {list.loading && !list.data ? <PageLoader label="Loading statements..." /> : (list.data ?? []).length === 0 ? <EmptyState message="No statements uploaded yet." /> : (
          <table className="data-table">
            <thead><tr><th>Account</th><th>Dates</th><th>File</th><th className="num">Matched</th><th className="num">Not in the books</th><th></th></tr></thead>
            <tbody>
              {(list.data ?? []).map((statement) => (
                <tr key={statement.id}>
                  <td data-label="Account">{statement.account_name}</td>
                  <td data-label="Dates">{statement.period_from} to {statement.period_to}</td>
                  <td data-label="File">{statement.file_name}</td>
                  <td data-label="Matched" className="num">{statement.matched} of {statement.lines}</td>
                  <td data-label="Not in the books" className="num">{statement.unmatched}</td>
                  <td data-label="Actions">
                    <div className={styles.inlineActions}>
                      <button type="button" className="btn-sm btn-ghost" onClick={async () => setOpen(await booksGet<Statement>(`/statements/${statement.id}`))}>Open</button>
                      <button type="button" className="btn-sm btn-ghost-danger" onClick={() => remove(statement)}>Delete</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {open && (
        <>
          <div className="card">
            <h2>On the statement, not in the books ({open.not_in_books.length})</h2>
            <p className="empty-state">{open.account_name} · {open.period_from} to {open.period_to} · {open.file_name}</p>
            <div className={styles.inlineActions}>
              <button type="button" className="btn-sm btn-ghost" onClick={() => act('/match', {}, 'Matched again.')}>Match again</button>
              <button type="button" className="btn-sm btn-ghost" onClick={() => setOpen(null)}>Close</button>
            </div>
            {open.not_in_books.length === 0 ? <EmptyState message="Every line of this statement is dealt with." /> : (
              <table className="data-table">
                <thead><tr><th>Date</th><th>Description</th><th className="num">Amount</th><th></th></tr></thead>
                <tbody>
                  {open.not_in_books.map((line) => (
                    <tr key={line.id}>
                      <td data-label="Date">{line.line_date}</td>
                      <td data-label="Description">{line.description || '—'}</td>
                      <td data-label="Amount" className={'num ' + (Number(line.amount) < 0 ? 'negative' : '')}>{money(line.amount)}</td>
                      <td data-label="Actions">
                        <div className={styles.inlineActions}>
                          <button type="button" className="btn-sm btn-ghost" onClick={() => { setAdding(line); setAddChoice(''); setAddProject('') }}>Add to the books</button>
                          <button type="button" className="btn-sm btn-ghost" onClick={() => act(`/lines/${line.id}/ignore`)}>Set aside</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="card">
            <h2>In the books, not on the statement ({open.not_on_statement.length})</h2>
            {open.not_on_statement.length === 0 ? <EmptyState message="Everything in the books for these dates is on the statement." /> : (
              <table className="data-table">
                <thead><tr><th>Date</th><th>Description</th><th className="num">Amount</th><th></th></tr></thead>
                <tbody>
                  {open.not_on_statement.map((line) => {
                    const same = open.not_in_books.find((statementLine) => Number(statementLine.amount) === Number(line.amount))
                    return (
                      <tr key={line.entry_line_id}>
                        <td data-label="Date">{line.entry_date}</td>
                        <td data-label="Description">{line.description}</td>
                        <td data-label="Amount" className={'num ' + (Number(line.amount) < 0 ? 'negative' : '')}>{money(line.amount)}</td>
                        <td data-label="Actions">
                          {same && <button type="button" className="btn-sm btn-ghost" onClick={() => act(`/lines/${same.id}/match`, { entry_line_id: line.entry_line_id }, 'Matched.')}>Match with {same.line_date}</button>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>

          <div className="card">
            <h2>Every line of the statement</h2>
            <table className="data-table">
              <thead><tr><th>Date</th><th>Description</th><th className="num">Amount</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {open.lines.map((line) => (
                  <tr key={line.id}>
                    <td data-label="Date">{line.line_date}</td>
                    <td data-label="Description">{line.description || '—'}{line.entry && <div className="stat-note">In the books: {line.entry.entry_date} · {line.entry.description}</div>}</td>
                    <td data-label="Amount" className={'num ' + (Number(line.amount) < 0 ? 'negative' : '')}>{money(line.amount)}</td>
                    <td data-label="Status">
                      <span className={'status-badge ' + (line.status === 'unmatched' ? 'status-unpaid' : line.status === 'ignored' ? 'status-draft' : 'status-paid')}>
                        {line.status === 'unmatched' ? 'Not in the books' : line.status === 'ignored' ? 'Set aside' : line.status === 'added' ? 'Added' : 'Matched'}
                      </span>
                    </td>
                    <td data-label="Actions">
                      {(line.status === 'matched' || line.status === 'added') && <button type="button" className="btn-sm btn-ghost" onClick={() => act(`/lines/${line.id}/unmatch`)}>Undo match</button>}
                      {line.status === 'ignored' && <button type="button" className="btn-sm btn-ghost" onClick={() => act(`/lines/${line.id}/unignore`)}>Bring back</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {adding && (
        <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && setAdding(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="add-line-title">
            <div className="modal-header"><h2 id="add-line-title">Add to the books</h2></div>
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
