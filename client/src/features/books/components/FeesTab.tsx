import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksGet, booksPut } from '../api'
import styles from '../Books.module.css'
import { isNegative, money } from '../format'
import { PROJECT_TYPE_LABELS } from '../types'
import type { BooksData, ProjectFees, ProjectSetting, ProjectsReport, ProjectType } from '../types'
import DivisionTable from './DivisionTable'
import NewProjectCard from './NewProjectCard'

// an amount, or nothing when it is zero
const amount = (value: string | number) => (Number(value) !== 0 ? money(value) : '')
const addUp = (values: (string | number)[]) => values.reduce<number>((sum, value) => sum + Math.round(Number(value) * 100), 0) / 100

type Row = Pick<ProjectsReport['projects'][number], 'project_id' | 'project_name' | 'imported' | 'since_import' | 'project_account'>
const NOTHING = { received: '0', design_fees: '0', contracting_fees: '0', other_fees: '0', paid_back: '0' }

// Projects: a new project with its client, what Nextudio earned from each project this year (the locked history
// and the new entries), the client money left in each project account, and the fee rate of every project account.
function FeesTab({ data }: { data: BooksData }) {
  const year = data.year
  const [filter, setFilter] = useState<ProjectType | ''>('')
  const [rates, setRates] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState({ text: '', error: false })

  const report = useLoadData(() => booksGet<ProjectsReport>(`/reports/projects?from=${year}-01-01&to=${year}-12-31`, 'Could not load the projects.'), [year], 'Could not load the projects.')
  const types = useLoadData(() => booksGet<ProjectSetting[]>('/project-settings', 'Could not load the project types.'), [], 'Could not load the project types.')
  // every project account with its project's fee rate and the fees still inside it
  const accounts = data.accounts.filter((account) => account.kind === 'money' && account.project_id !== null && account.is_active).sort((a, b) => Number(a.id) - Number(b.id))
  const accountKey = accounts.map((account) => account.project_id).join(',')
  const fees = useLoadData(
    async () => {
      const ids = [...new Set(accounts.map((account) => String(account.project_id)))]
      const loaded = await Promise.all(ids.map((id) => booksGet<ProjectFees>(`/projects/${id}/fees`, 'Could not load the fee rates.')))
      return new Map(loaded.map((row) => [String(row.project_id), row]))
    },
    [accountKey],
    'Could not load the fee rates.'
  )

  const typeOf = new Map((types.data ?? []).map((row) => [String(row.project_id), row.project_type]))
  // the projects the report has money for, and the ones given a type here that have none yet (a new project is
  // listed at once). The project the books call the office is Nextudio itself, not a project: it has no row here
  // (the total still counts it).
  const reported = report.data?.projects ?? []
  const all: Row[] = [
    ...reported,
    ...data.projects
      .filter((project) => !reported.some((row) => String(row.project_id) === String(project.id)) && typeOf.get(String(project.id)))
      .map((project) => ({ project_id: String(project.id), project_name: project.name, imported: NOTHING, since_import: '0', project_account: accounts.find((account) => String(account.project_id) === String(project.id))?.balance ?? null })),
  ].filter((row) => !/office/i.test(row.project_name))
  // the projects with an account of their own first, then the others; in each group the most received first
  const rows = all
    .filter((row) => !filter || typeOf.get(String(row.project_id)) === filter)
    .sort((a, b) => Number(b.project_account !== null) - Number(a.project_account !== null) || Number(b.imported.received) - Number(a.imported.received) || a.project_name.localeCompare(b.project_name))
  const shownRate = (projectId: string) => rates[projectId] ?? (fees.data?.get(projectId) && Number(fees.data.get(projectId)!.fee_percent) !== 0 ? String(Number(fees.data.get(projectId)!.fee_percent)) : '')

  async function saveRates(event: React.FormEvent) {
    event.preventDefault()
    setMessage({ text: '', error: false })
    const changed = Object.entries(rates).filter(([projectId, value]) => fees.data?.has(projectId) && (Number(value) || 0) !== Number(fees.data.get(projectId)!.fee_percent))
    for (const [, value] of changed) {
      const rate = value === '' ? 0 : Number(value)
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) return setMessage({ text: 'A fee rate must be between 0 and 100.', error: true })
    }
    if (changed.length === 0) return setMessage({ text: 'Nothing to save: no fee rate was changed.', error: false })
    setBusy(true)
    try {
      for (const [projectId, value] of changed) {
        const current = fees.data!.get(projectId)!
        await booksPut(`/projects/${projectId}/fee-settings`, { fee_percent: value === '' ? 0 : Number(value), fees_count_as: current.fees_count_as, project_type: current.project_type }, 'Could not save the fee rates.')
      }
      setRates({})
      await Promise.all([fees.reload(), report.reload()])
      setMessage({ text: 'Fee rates saved. They apply to site costs entered from now on.', error: false })
    } catch (err) {
      setMessage({ text: getErrorMessage(err, 'Could not save the fee rates.'), error: true })
    } finally {
      setBusy(false)
    }
  }

  const total = report.data?.totals
  const shownTotal = filter
    ? { received: addUp(rows.map((row) => row.imported.received)), design_fees: addUp(rows.map((row) => row.imported.design_fees)), contracting_fees: addUp(rows.map((row) => row.imported.contracting_fees)), other_fees: addUp(rows.map((row) => row.imported.other_fees)), paid_back: addUp(rows.map((row) => row.imported.paid_back)), since_import: addUp(rows.map((row) => row.since_import)) }
    : total ? { ...total.imported, since_import: total.since_import } : null

  return (
    <>
      <h1>Projects</h1>
      <p className={styles.sub}>What Nextudio earned from each project in {year} (locked), what came in from new entries, and the client money left in each project account.</p>

      <DivisionTable title="Site costs by division, all projects" />

      <NewProjectCard data={data} onCreated={() => { report.reload(); types.reload() }} />

      <div className="card">
        <div className={styles.chips}>
          <button type="button" className={styles.chip + (filter === '' ? ' ' + styles.chipOn : '')} aria-pressed={filter === ''} onClick={() => setFilter('')}>All</button>
          {Object.entries(PROJECT_TYPE_LABELS).map(([value, label]) => (
            <button key={value} type="button" className={styles.chip + (filter === value ? ' ' + styles.chipOn : '')} aria-pressed={filter === value} onClick={() => setFilter(value as ProjectType)}>{label}</button>
          ))}
        </div>
        {report.loading && !report.data ? <PageLoader label="Loading the projects..." /> : !report.data ? <p className="error-message">{report.error}</p> : (
          <div className={styles.scroll}>
            <table className={'data-table ' + styles.lines}>
              <thead><tr><th>Project</th><th>Type</th><th className="num">Received {year}</th><th className="num">Design fees</th><th className="num">Contracting</th><th className="num">PM</th><th className="num">Paid back</th><th className="num">New entries</th><th className="num">Project account today</th></tr></thead>
              <tbody>
                {rows.map((row) => {
                  const type = typeOf.get(String(row.project_id))
                  return (
                    <tr key={row.project_id}>
                      <td>{row.project_name}</td>
                      <td>{type ? PROJECT_TYPE_LABELS[type] : ''}</td>
                      <td className="num">{row.imported === NOTHING ? '' : money(row.imported.received)}</td>
                      <td className="num">{amount(row.imported.design_fees)}</td>
                      <td className="num">{amount(row.imported.contracting_fees)}</td>
                      <td className="num">{amount(row.imported.other_fees)}</td>
                      <td className="num">{amount(row.imported.paid_back)}</td>
                      <td className="num">{amount(row.since_import)}</td>
                      <td className={'num' + (row.project_account !== null && isNegative(row.project_account) ? ' negative' : '')}>{row.project_account !== null ? money(row.project_account) : ''}</td>
                    </tr>
                  )
                })}
                {shownTotal && (
                  <tr className={styles.totalRow}>
                    <td>{filter ? `Total ${PROJECT_TYPE_LABELS[filter]} (${rows.length})` : 'Total'}</td>
                    <td></td>
                    <td className="num">{money(shownTotal.received)}</td>
                    <td className="num">{money(shownTotal.design_fees)}</td>
                    <td className="num">{money(shownTotal.contracting_fees)}</td>
                    <td className="num">{money(shownTotal.other_fees)}</td>
                    <td className="num">{money(shownTotal.paid_back)}</td>
                    <td className="num">{money(shownTotal.since_import)}</td>
                    <td></td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Nextudio fee % on site costs</h2>
        <p className="stat-note">Each site cost paid from a project account charges this fee automatically. Leave it empty for no automatic fee.</p>
        {fees.loading && !fees.data ? <PageLoader label="Loading the fee rates..." /> : !fees.data ? <p className="error-message">{fees.error}</p> : (
          <form onSubmit={saveRates} noValidate>
            <div className={styles.scroll}>
              <table className={'data-table ' + styles.lines}>
                <thead><tr><th>Project account</th><th>Fee %</th><th className="num">Fees waiting to move</th></tr></thead>
                <tbody>
                  {accounts.map((account) => {
                    const projectId = String(account.project_id)
                    const waiting = fees.data!.get(projectId)?.outstanding ?? '0'
                    return (
                      <tr key={account.id}>
                        <td>{account.name}{account.note && <div className="stat-note">{account.note}</div>}</td>
                        <td><input type="number" min="0" max="100" step="0.1" className={styles.rateInput} aria-label={`Fee percent for ${account.name}`} value={shownRate(projectId)} onChange={(e) => setRates({ ...rates, [projectId]: e.target.value })} /></td>
                        <td className="num">{amount(waiting)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className={styles.actions}><button type="submit" className="btn-primary" disabled={busy}>{busy && <Spinner />} Save fee rates</button></div>
            <p className={styles.msg + (message.error ? ' ' + styles.msgError : '')} role="status">{message.text}</p>
          </form>
        )}
      </div>

      <p className="stat-note">Clients, their contact details and what each one still owes are on the Customers page.</p>
    </>
  )
}

export default FeesTab
