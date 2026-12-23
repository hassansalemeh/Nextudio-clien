import { Link } from 'react-router-dom'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { fetchEstimates } from '../../estimates/api'
import { ESTIMATE_STATUS_LABELS } from '../../estimates/constants'
import styles from '../Books.module.css'
import { money } from '../format'

// The open estimates, as a list. Estimates are written and sent in Control (its Estimates page is not
// duplicated here): opening one, or starting a new one, goes there.
function EstimatesTab() {
  const { data, loading, error } = useLoadData(fetchEstimates, [], 'Could not load the estimates.')
  if (loading) return <PageLoader label="Loading the estimates..." />
  if (error || !data) return <p className="error-message">{error}</p>

  return (
    <div className="card">
      <div className={styles.toolbar}>
        <Link className="btn-primary" to="/estimates/new">New estimate</Link>
      </div>
      <p className="stat-note">Estimates are written in Control: opening one leaves Books. An estimate turned into an invoice moves to Invoices.</p>
      {data.length === 0 ? <p className="empty-state">No open estimates.</p> : (
        <table className="data-table">
          <thead><tr><th>Estimate</th><th>Customer</th><th>Project / title</th><th>Date</th><th className="num">Total</th><th>Status</th></tr></thead>
          <tbody>
            {data.map((estimate) => (
              <tr key={estimate.id}>
                <td data-label="Estimate"><Link to={`/estimates/${estimate.id}`}>{estimate.estimate_number}</Link></td>
                <td data-label="Customer">{estimate.client_name || '—'}</td>
                <td data-label="Project / title">{estimate.summary || estimate.title}</td>
                <td data-label="Date">{estimate.estimate_date}</td>
                <td data-label="Total" className="num">{money(estimate.total)}{estimate.currency !== 'USD' ? ` ${estimate.currency}` : ''}</td>
                <td data-label="Status"><span className={`status-badge status-${estimate.status}`}>{ESTIMATE_STATUS_LABELS[estimate.status] ?? estimate.status}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

export default EstimatesTab
