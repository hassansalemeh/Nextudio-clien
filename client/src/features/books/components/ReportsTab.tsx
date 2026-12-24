import { Fragment, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import EmptyState from '../../../shared/components/EmptyState'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, query } from '../api'
import styles from '../Books.module.css'
import { isNegative, money } from '../format'
import DocumentView, { PdfButton } from './DocumentView'
import type { AccountStatement, BooksData, ProfitAndLoss, ProjectsReport, TrialBalance } from '../types'

type Report = 'account' | 'pl' | 'trial' | 'balance' | 'cash' | 'balances' | 'ledger' | 'projects'
// the printable document behind each report (the PDF is made from the same rows)
const DOCUMENTS: Partial<Record<Report, string>> = { account: 'account-statement', pl: 'profit-and-loss', trial: 'trial-balance', balance: 'balance-sheet', cash: 'cash-flow', balances: 'account-balances', ledger: 'general-ledger' }
const AS_OF: Report[] = ['trial', 'balance']
const REPORTS: { key: Report; label: string }[] = [
  { key: 'account', label: 'Account statement' },
  { key: 'pl', label: 'Profit and loss' },
  { key: 'trial', label: 'Trial balance' },
  { key: 'balance', label: 'Balance sheet' },
  { key: 'cash', label: 'Cash flow' },
  { key: 'balances', label: 'Account balances' },
  { key: 'ledger', label: 'General ledger' },
  { key: 'projects', label: 'Per project' },
]
const red = (value: string) => (isNegative(value) ? ' negative' : '')

function AccountReport({ data, from, to, accountId }: { data: BooksData; from: string; to: string; accountId: string }) {
  const report = useLoadData(() => (accountId ? booksGet<AccountStatement>(`/reports/account-statement${query({ account_id: accountId, from, to })}`) : Promise.resolve(null)), [accountId, from, to], 'Could not load the statement.')
  if (!accountId) return <EmptyState message={data.accounts.length === 0 ? 'Add accounts first.' : 'Choose an account.'} />
  if (report.loading && !report.data) return <PageLoader label="Loading..." />
  if (!report.data) return <p className="error-message">{report.error}</p>
  const r = report.data
  return (
    <table className="data-table">
      <thead><tr><th>Date</th><th>Description</th><th className="num">In</th><th className="num">Out</th><th className="num">Balance</th></tr></thead>
      <tbody>
        <tr className={styles.groupRow}><td></td><td>Opening balance</td><td></td><td></td><td className={'num' + red(r.opening_balance)}>{money(r.opening_balance)}</td></tr>
        {r.lines.map((line) => (
          <tr key={line.line_id} className={line.reversed || line.is_reversal ? 'row-cancelled' : undefined}>
            <td data-label="Date">{line.entry_date}</td>
            <td data-label="Description">{line.description}<div className="stat-note">{[line.category_name, line.reference, line.reversed && 'Reversed', line.is_reversal && 'Reversal'].filter(Boolean).join(' · ')}</div></td>
            <td data-label="In" className="num">{Number(line.money_in) > 0 ? money(line.money_in) : ''}</td>
            <td data-label="Out" className="num">{Number(line.money_out) > 0 ? money(line.money_out) : ''}</td>
            <td data-label="Balance" className={'num' + red(line.balance)}>{money(line.balance)}</td>
          </tr>
        ))}
        <tr className={styles.totalRow}><td></td><td>Closing balance</td><td className="num">{money(r.total_in)}</td><td className="num">{money(r.total_out)}</td><td className={'num' + red(r.closing_balance)}>{money(r.closing_balance)}</td></tr>
      </tbody>
    </table>
  )
}

function ProfitAndLossReport({ from, to }: { from: string; to: string }) {
  const report = useLoadData(() => booksGet<ProfitAndLoss>(`/reports/profit-and-loss${query({ from, to })}`), [from, to], 'Could not load the profit and loss.')
  if (report.loading && !report.data) return <PageLoader label="Loading..." />
  if (!report.data) return <p className="error-message">{report.error}</p>
  const r = report.data
  const section = (groups: ProfitAndLoss['income']) => groups.filter((group) => group.accounts.length > 0).map((group) => (
    <Fragment key={group.key}>
      <tr className={styles.groupRow}><td>{group.label}</td><td className="num">{money(group.total)}</td></tr>
      {group.accounts.map((account) => <tr key={account.account_id} className={styles.subRow}><td>{account.code} · {account.name}</td><td className="num">{money(account.amount)}</td></tr>)}
    </Fragment>
  ))
  return (
    <table className="data-table">
      <tbody>
        {section(r.income)}
        <tr className={styles.totalRow}><td>Total income</td><td className="num">{money(r.income_total)}</td></tr>
        {section(r.costs)}
        <tr className={styles.totalRow}><td>Total costs</td><td className="num">{money(r.costs_total)}</td></tr>
        <tr className={styles.totalRow}><td>Result before partners</td><td className={'num' + red(r.result_before_partners)}>{money(r.result_before_partners)}</td></tr>
        <tr className={styles.groupRow}><td>Paid to partners (salaries, commissions, drawings)</td><td className="num">{money(r.partners.paid)}</td></tr>
        {r.partners.accounts.map((account) => <tr key={account.account_id} className={styles.subRow}><td>{account.code} · {account.name}</td><td className="num">{money(account.paid)}</td></tr>)}
        <tr className={styles.totalRow}><td>Result after partners</td><td className={'num' + red(r.result_after_partners)}>{money(r.result_after_partners)}</td></tr>
        {Number(r.partners.received) > 0 && <tr className={styles.subRow}><td>Money put in by partners (not income, not counted above)</td><td className="num">{money(r.partners.received)}</td></tr>}
      </tbody>
    </table>
  )
}

function TrialBalanceReport({ to }: { to: string }) {
  const report = useLoadData(() => booksGet<TrialBalance>(`/reports/trial-balance${query({ as_of: to })}`), [to], 'Could not load the trial balance.')
  if (report.loading && !report.data) return <PageLoader label="Loading..." />
  if (!report.data) return <p className="error-message">{report.error}</p>
  const r = report.data
  return (
    <>
      <p className={r.balanced ? 'doc-saved' : 'error-message'}>{r.balanced ? 'The books balance: total debits equal total credits.' : 'The books do NOT balance. Tell the developer before doing anything else.'}</p>
      <table className="data-table">
        <thead><tr><th>Code</th><th>Account</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
        <tbody>
          {r.accounts.map((account) => (
            <tr key={account.account_id}>
              <td data-label="Code">{account.code}</td>
              <td data-label="Account">{account.name}</td>
              <td data-label="Debit" className="num">{Number(account.debit) > 0 ? money(account.debit) : ''}</td>
              <td data-label="Credit" className="num">{Number(account.credit) > 0 ? money(account.credit) : ''}</td>
            </tr>
          ))}
          <tr className={styles.totalRow}><td></td><td>Total</td><td className="num">{money(r.total_debit)}</td><td className="num">{money(r.total_credit)}</td></tr>
        </tbody>
      </table>
    </>
  )
}

function ProjectsReportView({ from, to }: { from: string; to: string }) {
  const report = useLoadData(() => booksGet<ProjectsReport>(`/reports/projects${query({ from, to })}`), [from, to], 'Could not load the projects.')
  if (report.loading && !report.data) return <PageLoader label="Loading..." />
  if (!report.data) return <p className="error-message">{report.error}</p>
  const r = report.data
  if (r.projects.length === 0) return <EmptyState message="Nothing recorded against a project in these dates." />
  const blank = (value: string | null) => (value === null || Number(value) === 0 ? '' : money(value))
  const received = r.projects.filter((p) => [p.imported.received, p.since_import, p.project_account ?? '0'].some((value) => Number(value) !== 0))
  return (
    <>
    <table className="data-table">
      <thead>
        <tr><th>Project</th><th className="num">Fees</th><th className="num">Paid back</th><th className="num">Sub-consultants</th><th className="num">Client costs</th><th className="num">Earned</th><th className="num">Site money in</th><th className="num">Site costs</th><th className="num">Fee taken</th><th className="num">Client money held</th></tr>
      </thead>
      <tbody>
        {r.projects.map((p) => (
          <tr key={p.project_id}>
            <td data-label="Project">{p.project_name}<div className="stat-note">{[p.client_name, Number(p.fee_percent) > 0 && `fee rate ${Number(p.fee_percent)}%`].filter(Boolean).join(' · ')}</div></td>
            <td data-label="Fees" className="num">{money(p.fees)}</td>
            <td data-label="Paid back" className="num">{money(p.paid_back)}</td>
            <td data-label="Sub-consultants" className="num">{money(p.sub_consultants)}</td>
            <td data-label="Client costs" className="num">{money(p.client_costs)}</td>
            <td data-label="Earned" className={'num' + red(p.earnings)}><strong>{money(p.earnings)}</strong></td>
            <td data-label="Site money in" className="num">{money(p.site_money_received)}</td>
            <td data-label="Site costs" className="num">{money(p.site_costs_paid)}</td>
            <td data-label="Fee taken" className="num">{money(p.fees_taken_from_site)}</td>
            <td data-label="Client money held" className={'num' + red(p.site_money_held)}>{money(p.site_money_held)}</td>
          </tr>
        ))}
        <tr className={styles.totalRow}><td>Total</td><td className="num">{money(r.totals.fees)}</td><td></td><td></td><td></td><td className="num">{money(r.totals.earnings)}</td><td></td><td></td><td></td><td className="num">{money(r.totals.site_money_held)}</td></tr>
      </tbody>
    </table>
    {received.length > 0 && (
      <>
        <h3>Money received per project</h3>
        <p className="stat-note">Cash into the company's own accounts. "Received" and the fees in it are the lines of the imported books, as those books counted them; "New entries" is what was entered since (cash in, and fees charged whose cash is still in the project's account).</p>
        <table className="data-table" data-received>
          <thead>
            <tr><th>Project</th><th className="num">Received</th><th className="num">Design fees</th><th className="num">Contracting fees</th><th className="num">Other fees</th><th className="num">Paid back</th><th className="num">New entries</th><th className="num">Project account today</th></tr>
          </thead>
          <tbody>
            {received.map((p) => (
              <tr key={p.project_id}>
                <td data-label="Project">{p.project_name}</td>
                <td data-label="Received" className="num">{money(p.imported.received)}</td>
                <td data-label="Design fees" className="num">{blank(p.imported.design_fees)}</td>
                <td data-label="Contracting fees" className="num">{blank(p.imported.contracting_fees)}</td>
                <td data-label="Other fees" className="num">{blank(p.imported.other_fees)}</td>
                <td data-label="Paid back" className="num">{blank(p.imported.paid_back)}</td>
                <td data-label="New entries" className="num">{blank(p.since_import)}</td>
                <td data-label="Project account today" className={'num' + red(p.project_account ?? '0')}>{p.project_account === null ? '' : money(p.project_account)}</td>
              </tr>
            ))}
            <tr className={styles.totalRow}><td>Total (with money that names no project)</td><td className="num">{money(r.totals.imported.received)}</td><td className="num">{money(r.totals.imported.design_fees)}</td><td className="num">{money(r.totals.imported.contracting_fees)}</td><td className="num">{money(r.totals.imported.other_fees)}</td><td className="num">{money(r.totals.imported.paid_back)}</td><td className="num">{money(r.totals.since_import)}</td><td></td></tr>
          </tbody>
        </table>
      </>
    )}
    </>
  )
}

// The reports, over the dates chosen at the top. Each one also prints as a PDF.
function ReportsTab({ data }: { data: BooksData }) {
  const [searchParams] = useSearchParams()
  const [report, setReport] = useState<Report>(searchParams.get('account') ? 'account' : 'pl')
  const [from, setFrom] = useState(`${localDateString().slice(0, 4)}-01-01`)
  const [to, setTo] = useState(localDateString())
  const [accountId, setAccountId] = useState(searchParams.get('account') ?? '')
  const documentName = DOCUMENTS[report]
  const documentParams = AS_OF.includes(report) ? { as_of: to } : { from, to, account_id: report === 'account' ? accountId : null }

  return (
    <div className="card">
      <div className={styles.tabs}>
        {REPORTS.map((item) => <button key={item.key} type="button" className={styles.tab + (report === item.key ? ' ' + styles.tabActive : '')} onClick={() => setReport(item.key)}>{item.label}</button>)}
      </div>
      <div className={styles.toolbar}>
        {report === 'account' && (
          <label>
            Account
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Select an account</option>
              {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </select>
          </label>
        )}
        {!AS_OF.includes(report) && <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>}
        <label>{AS_OF.includes(report) ? 'As of' : 'To'}<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        {documentName && (report !== 'account' || accountId) ? <PdfButton name={documentName} params={documentParams} /> : <button type="button" className="btn-sm btn-ghost" onClick={() => window.print()}>Print</button>}
      </div>
      {report === 'account' && <AccountReport data={data} from={from} to={to} accountId={accountId} />}
      {report === 'pl' && <ProfitAndLossReport from={from} to={to} />}
      {report === 'trial' && <TrialBalanceReport to={to} />}
      {(report === 'balance' || report === 'cash' || report === 'balances' || report === 'ledger') && documentName && <DocumentView key={report} name={documentName} params={documentParams} />}
      {report === 'projects' && <ProjectsReportView from={from} to={to} />}
    </div>
  )
}

export default ReportsTab
