import { useLoadData } from '../../../shared/hooks/useLoadData'
import { booksGet } from '../api'
import styles from '../Books.module.css'
import type { CompanyDetails } from '../types'

// A statement of account as the server hands it over: who it is for, and every payment with the running total.
// The amounts and dates come ready to show.
export type AccountStatement = {
  role: string
  name: string
  code: string | null
  period: string
  statement_date: string
  payments: number
  total_paid: string
  lines: { date: string; description: string; type: string; project: string; paid_from: string; amount: string; total_paid: string }[]
}

// The "STATEMENT OF ACCOUNT" sheet of paper of a supplier, an employee, a monthly service provider or a partner:
// the logo, Nextudio's details as saved in Settings, who the statement is for, and the payments.
// kind is written on the paper (data-statement) so that a screen or a test can find it.
function StatementPaper({ statement, kind }: { statement: AccountStatement; kind: string }) {
  const company = useLoadData(() => booksGet<CompanyDetails>('/company', 'Could not load the company details.'), [], 'Could not load the company details.')
  const s = statement
  const c = company.data
  const contact = c ? [c.phone, c.mobile, c.website].filter(Boolean).join('\n') : ''
  return (
    <div className={styles.paper + ' ' + styles.party} data-statement={kind}>
      <div className={styles.paperHead}>
        <img src="/nextudio-logo.webp" alt="Nextudio" />
        <div>
          <h3>STATEMENT OF ACCOUNT</h3>
          <div className={styles.paperProject}>{s.role} · {s.name}</div>
          {c && <div className={styles.paperCompany}><b>{c.name}</b>{c.address ? `\n${c.address}` : ''}{contact ? `\n\n${contact}` : ''}</div>}
        </div>
      </div>
      <div className={styles.paperParty}>
        <div><span>STATEMENT FOR</span><b>{s.name}</b><br />{s.role}{s.code ? ` · account ${s.code}` : ''}</div>
        <dl>
          <dt>Period:</dt><dd>{s.period}</dd>
          <dt>Statement Date:</dt><dd>{s.statement_date}</dd>
          <dt>Payments:</dt><dd>{s.payments}</dd>
          <dt className={styles.partyTotal}>Total Paid (USD):</dt><dd className={styles.partyTotal}><b>{s.total_paid}</b></dd>
        </dl>
      </div>
      {/* the lines are a grid, not a table: a table inside a list's own table would take the list's look */}
      <div className={styles.scroll}>
        <div className={styles.partyLines} role="table">
          <div role="row">
            <b role="columnheader">Date</b><b role="columnheader">Description</b><b role="columnheader">Project</b><b role="columnheader">Paid from</b><b role="columnheader" className={styles.partyNum}>Amount</b><b role="columnheader" className={styles.partyNum}>Total paid</b>
          </div>
          {s.lines.map((line, index) => (
            <div role="row" key={index}>
              <span role="cell">{line.date}</span>
              <span role="cell">{line.description} <span className={styles.partyMuted}>({line.type})</span></span>
              <span role="cell">{line.project}</span>
              <span role="cell">{line.paid_from}</span>
              <span role="cell" className={styles.partyNum}>{line.amount}</span>
              <span role="cell" className={styles.partyNum}>{line.total_paid}</span>
            </div>
          ))}
          {s.lines.length === 0 && <div role="row"><span role="cell" className={styles.partyAll}>No payments yet.</span></div>}
          <div role="row">
            <span role="cell"></span><span role="cell"><strong>Total paid</strong></span><span role="cell"></span><span role="cell"></span><span role="cell"></span><span role="cell" className={styles.partyNum}><strong>{s.total_paid}</strong></span>
          </div>
        </div>
      </div>
      <div className={styles.paperFoot}>Thank you for your cooperation</div>
    </div>
  )
}

export default StatementPaper
