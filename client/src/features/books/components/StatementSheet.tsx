import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksBlob, booksGet, query } from '../api'
import styles from '../Books.module.css'

// The "STATEMENT OF ACCOUNT" paper of one money account (over the dates) or of one partner (the whole account):
// the sheet of paper on the screen, and the same paper saved as a PDF. The server hands the paper over ready to
// show: its words, its facts, its columns and its lines.

type Sheet = {
  file_name: string
  about: string
  for_name: string
  for_line: string
  facts: { label: string; value: string; strong?: boolean }[]
  columns: { label: string; number?: boolean }[]
  rows: { cells: string[]; muted?: string[]; bold?: boolean }[]
  empty: string | null
  totals: { label: string; value: string; big?: boolean }[]
  company: { name: string | null; address: string | null; phone: string | null; mobile: string | null; website: string | null }
}

export type StatementSheetOf = { kind: 'account' | 'partner'; id: string; from?: string | null; to?: string | null }

const pathOf = (of: StatementSheetOf, format?: 'pdf') => `/statement-paper${query({ kind: of.kind, id: of.id, from: of.from ?? null, to: of.to ?? null, today: localDateString(), format: format ?? null })}`

// The button that saves the paper as a PDF file, with what it says while it works
export function StatementSheetPdfButton({ of }: { of: StatementSheetOf }) {
  const [message, setMessage] = useState('')
  async function save() {
    setMessage('Making the PDF…')
    try {
      const sheet = await booksGet<Sheet>(pathOf(of), 'Could not make the PDF.')
      const url = URL.createObjectURL(await booksBlob(pathOf(of, 'pdf'), 'Could not make the PDF.'))
      const link = document.createElement('a')
      link.href = url
      link.download = sheet.file_name
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      setMessage('PDF saved.')
    } catch {
      setMessage("Couldn't make the PDF here.")
    }
  }
  return (
    <>
      <button type="button" className="btn-primary" onClick={save}>Save statement as PDF</button>
      {message && <span className="stat-note" role="status">{message}</span>}
    </>
  )
}

function StatementSheet({ of }: { of: StatementSheetOf }) {
  const path = pathOf(of)
  const loaded = useLoadData(() => booksGet<Sheet>(path, 'Could not load the statement.'), [path], 'Could not load the statement.')
  const sheet = loaded.data
  if (loaded.loading && !sheet) return <PageLoader label="Loading the statement..." />
  if (!sheet) return <p className="error-message">{loaded.error}</p>
  const c = sheet.company
  const contact = [c.phone, c.mobile, c.website].filter(Boolean).join('\n')
  // the lines are a grid, not a table: a table inside a list's own table would take the list's look
  const grid = { gridTemplateColumns: `max-content minmax(220px, 1fr) repeat(${sheet.columns.length - 2}, max-content)` }
  const lines = sheet.empty ? sheet.rows.filter((row) => row.bold) : sheet.rows
  return (
    <div className={styles.paper + ' ' + styles.party} data-statement={of.kind}>
      <div className={styles.paperHead}>
        <img src="/nextudio-logo.webp" alt="Nextudio" />
        <div>
          <h3>STATEMENT OF ACCOUNT</h3>
          <div className={styles.paperProject}>{sheet.about}</div>
          <div className={styles.paperCompany}><b>{c.name}</b>{c.address ? `\n${c.address}` : ''}{contact ? `\n\n${contact}` : ''}</div>
        </div>
      </div>
      <div className={styles.paperParty}>
        <div><span>STATEMENT FOR</span><b>{sheet.for_name}</b><br />{sheet.for_line}</div>
        <dl>
          {sheet.facts.map((fact) => [
            <dt key={fact.label} className={fact.strong ? styles.partyTotal : undefined}>{fact.label}</dt>,
            <dd key={fact.label + '-value'} className={fact.strong ? styles.partyTotal : undefined}>{fact.strong ? <b>{fact.value}</b> : fact.value}</dd>,
          ])}
        </dl>
      </div>
      <div className={styles.scroll}>
        <div className={styles.partyLines} style={grid} role="table">
          <div role="row">
            {sheet.columns.map((column) => <b key={column.label} role="columnheader" className={column.number ? styles.partyNum : undefined}>{column.label}</b>)}
          </div>
          {sheet.empty && <div role="row"><span role="cell" className={styles.partyAll}>{sheet.empty}</span></div>}
          {lines.map((row, index) => (
            <div role="row" key={index}>
              {row.cells.map((text, at) => {
                const words = at === 1 && row.muted && row.muted.length > 0 ? <>{text} <span className={styles.partyMuted}>{row.muted.join(' ')}</span></> : text
                return <span key={at} role="cell" className={sheet.columns[at]?.number ? styles.partyNum : undefined}>{row.bold ? <strong>{words}</strong> : words}</span>
              })}
            </div>
          ))}
        </div>
      </div>
      {sheet.totals.length > 0 && (
        <div className={styles.paperTotals}>
          {sheet.totals.map((total) => [
            <b key={total.label} className={total.big ? styles.paperBig : undefined}>{total.label}</b>,
            total.big ? <b key={total.label + '-value'} className={styles.paperBig}>{total.value}</b> : <span key={total.label + '-value'}>{total.value}</span>,
          ])}
        </div>
      )}
      <div className={styles.paperFoot}>Thank you for your cooperation</div>
    </div>
  )
}

export default StatementSheet
