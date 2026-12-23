import EmptyState from '../../../shared/components/EmptyState'
import PageLoader from '../../../shared/components/PageLoader'
import { useToast } from '../../../shared/components/Toast'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksBlob, booksGet, query } from '../api'
import styles from '../Books.module.css'
import type { ReportDocument } from '../types'

type Params = Record<string, string | null | undefined>

// Opens the PDF of a report in a new tab. The PDF is made from the same rows the screen shows.
export function PdfButton({ name, params, label = 'PDF' }: { name: string; params: Params; label?: string }) {
  const toast = useToast()
  async function open() {
    try {
      const url = URL.createObjectURL(await booksBlob(`/documents/${name}${query({ ...params, format: 'pdf' })}`, 'Could not make the PDF.'))
      window.open(url, '_blank', 'noopener')
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not make the PDF.'))
    }
  }
  return <button type="button" className="btn-sm btn-ghost" onClick={open}>{label}</button>
}

// One report document on the screen: a heading, a table and a total per section
function DocumentView({ name, params, showTitle = false }: { name: string; params: Params; showTitle?: boolean }) {
  const path = `/documents/${name}${query(params)}`
  const report = useLoadData(() => booksGet<ReportDocument>(path, 'Could not load the report.'), [path], 'Could not load the report.')
  if (report.loading && !report.data) return <PageLoader label="Loading..." />
  if (!report.data) return <p className="error-message">{report.error}</p>
  const doc = report.data
  if (doc.sections.length === 0) return <EmptyState message="Nothing to show for these dates." />
  return (
    <div data-document={doc.name}>
      {showTitle && <p className="stat-note"><strong>{doc.title}</strong> · {doc.subtitle}</p>}
      {doc.sections.map((section, index) => (
        <div key={index}>
          {section.heading && <h3>{section.heading}</h3>}
          <table className="data-table">
            <thead><tr>{section.columns.map((column, i) => <th key={i} className={column.right ? 'num' : undefined}>{column.label}</th>)}</tr></thead>
            <tbody>
              {section.rows.map((row, r) => (
                <tr key={r}>{row.map((cell, i) => <td key={i} data-label={section.columns[i]?.label} className={(section.columns[i]?.right ? 'num' : '') + (cell.startsWith('-') && section.columns[i]?.right ? ' negative' : '')}>{cell}</td>)}</tr>
              ))}
              {section.rows.length === 0 && <tr><td colSpan={section.columns.length} className="empty-state">Nothing in these dates.</td></tr>}
              {section.total && <tr className={styles.totalRow}>{section.total.map((cell, i) => <td key={i} className={section.columns[i]?.right ? 'num' : undefined}>{cell}</td>)}</tr>}
            </tbody>
          </table>
          {section.note && <p className="stat-note">{section.note}</p>}
        </div>
      ))}
    </div>
  )
}

export default DocumentView
