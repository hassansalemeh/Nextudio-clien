import { Link } from 'react-router-dom'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { booksGet } from '../api'
import styles from '../Books.module.css'
import { isNegative, money, MONEY_TYPE_LABELS } from '../format'
import type { Overview } from '../types'

// Where the money is, whose it is, how the month and the year are going, and what is waiting to be dealt with
function OverviewTab() {
  const { data, loading, error } = useLoadData(() => booksGet<Overview>('/overview'), [], 'Could not load the overview.')
  if (loading) return <PageLoader label="Loading the books..." />
  if (error || !data) return <p className="error-message">{error}</p>
  const negative = (value: string) => (isNegative(value) ? 'negative' : undefined)

  return (
    <>
      <dl className="dashboard-metrics">
        <div className={styles.kpiMain}><dt>The company's own money</dt><dd className={negative(data.own_money_in_company_accounts)}>{money(data.own_money_in_company_accounts)}<span>In its own accounts (safe, Whish, banks and cards), without clients' money</span></dd></div>
        <div><dt>Client money held</dt><dd className={negative(data.client_money_held)}>{money(data.client_money_held)}<span>For site work, not the company's. Never added to the company's money</span></dd></div>
        <div><dt>Still to collect</dt><dd>{money(data.to_collect)}<span><Link to="/books/to-collect">Invoices to collect</Link></span></dd></div>
      </dl>

      {(data.payments_to_post > 0 || data.statement_lines_not_in_books > 0) && (
        <div className="card">
          <h2>Waiting</h2>
          {data.payments_to_post > 0 && <p><Link to="/books/money-in">{data.payments_to_post} payment(s)</Link> saved on the Payments page are not in the books yet.</p>}
          {data.statement_lines_not_in_books > 0 && <p><Link to="/books/statements">{data.statement_lines_not_in_books} statement line(s)</Link> are not in the books.</p>}
        </div>
      )}

      {[
        { title: "The company's accounts", accounts: data.money_accounts.filter((account) => account.project_id === null), total: data.company_accounts_total, own: true },
        { title: 'Project accounts (client money)', accounts: data.money_accounts.filter((account) => account.project_id !== null), total: data.project_accounts_total, own: false },
      ].filter((group) => group.accounts.length > 0).map((group) => (
        <div className="card" key={group.title}>
          <h2>{group.title}</h2>
          <table className="data-table">
            <thead><tr><th>Code</th><th>Account</th><th>Type</th><th className="num">Balance</th></tr></thead>
            <tbody>
              {group.accounts.map((account) => (
                <tr key={account.id} className={account.is_active ? undefined : 'row-cancelled'}>
                  <td data-label="Code">{account.code}</td>
                  <td data-label="Account"><Link to={`/books/reports?account=${account.id}`}>{account.name}</Link></td>
                  <td data-label="Type">{MONEY_TYPE_LABELS[account.money_type ?? ''] ?? '—'}</td>
                  <td data-label="Balance" className={'num ' + (negative(account.balance) ?? '')}>{money(account.balance)}</td>
                </tr>
              ))}
              <tr className={styles.totalRow}><td></td><td><strong>Total</strong></td><td></td><td className={'num ' + (negative(group.total) ?? '')}><strong>{money(group.total)}</strong></td></tr>
              {group.own && Number(data.clients_money_in_company_accounts) !== 0 && <tr><td></td><td>Less clients' money in these accounts (worked out from the lines)</td><td></td><td className="num">{money(data.clients_money_in_company_accounts)}</td></tr>}
              {group.own && Number(data.clients_money_in_company_accounts) !== 0 && <tr className={styles.totalRow}><td></td><td><strong>The company's own money</strong></td><td></td><td className={'num ' + (negative(data.own_money_in_company_accounts) ?? '')}><strong>{money(data.own_money_in_company_accounts)}</strong></td></tr>}
            </tbody>
          </table>
        </div>
      ))}

      <div className="card">
        <h2>Result</h2>
        <table className="data-table">
          <thead><tr><th></th><th className="num">This month ({data.month})</th><th className="num">This year</th></tr></thead>
          <tbody>
            <tr><td>Income</td><td className="num">{money(data.this_month.income)}</td><td className="num">{money(data.this_year.income)}</td></tr>
            <tr><td>Costs</td><td className="num">{money(data.this_month.costs)}</td><td className="num">{money(data.this_year.costs)}</td></tr>
            <tr><td><strong>Result before partners</strong></td><td className={'num ' + (negative(data.this_month.result_before_partners) ?? '')}><strong>{money(data.this_month.result_before_partners)}</strong></td><td className={'num ' + (negative(data.this_year.result_before_partners) ?? '')}><strong>{money(data.this_year.result_before_partners)}</strong></td></tr>
            <tr><td>Paid to partners</td><td className="num">{money(data.this_month.paid_to_partners)}</td><td className="num">{money(data.this_year.paid_to_partners)}</td></tr>
            <tr><td><strong>Result after partners</strong></td><td className={'num ' + (negative(data.this_month.result_after_partners) ?? '')}><strong>{money(data.this_month.result_after_partners)}</strong></td><td className={'num ' + (negative(data.this_year.result_after_partners) ?? '')}><strong>{money(data.this_year.result_after_partners)}</strong></td></tr>
          </tbody>
        </table>
      </div>
    </>
  )
}

export default OverviewTab
