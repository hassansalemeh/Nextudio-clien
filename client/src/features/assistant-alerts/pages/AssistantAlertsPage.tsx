import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import PageHeader from '../../../shared/components/PageHeader'
import PageLoader from '../../../shared/components/PageLoader'
import EmptyState from '../../../shared/components/EmptyState'
import Spinner from '../../../shared/components/Spinner'
import { CloseIcon } from '../../../shared/components/icons'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { dismissAssistantAlert, fetchAssistantAlerts } from '../api'
import type { AssistantAlert } from '../types'

const PRIORITY_LABELS: Record<string, string> = { high: 'High', medium: 'Medium', low: 'Low' }

function formatAlertDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// Alerts come from a scheduled detector (overdue invoices, projects past their end date, projects with
// no hours logged in 30 days, Site Accounts expenses missing a receipt), already sorted high priority first.
function AssistantAlertsPage({ onPendingCountChange }: { onPendingCountChange?: (count: number) => void }) {
  const toast = useToast()
  const [alerts, setAlerts] = useState<AssistantAlert[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const loaded = await fetchAssistantAlerts()
      setAlerts(loaded)
      onPendingCountChange?.(loaded.length)
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load alerts.'))
    } finally {
      setLoading(false)
    }
  }, [onPendingCountChange])

  useEffect(() => {
    load()
  }, [load])

  async function dismiss(alert: AssistantAlert) {
    setBusyId(alert.id)
    try {
      const remaining = await dismissAssistantAlert(alert.id)
      setAlerts(remaining)
      onPendingCountChange?.(remaining.length)
      toast.success('Alert dismissed.')
    } catch (err) {
      const message = getErrorMessage(err, 'Could not dismiss this alert.')
      setError(message)
      toast.error(message)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <PageHeader title="Alerts" description="Prioritised, automatically detected issues worth a look." />

      <div className="card">
        {error && <p className="error-message">{error}</p>}

        {loading ? (
          <PageLoader label="Loading alerts..." />
        ) : alerts.length === 0 ? (
          <EmptyState message="Nothing needs your attention right now." />
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Priority</th>
                <th>Alert</th>
                <th>Raised</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {alerts.map((alert) => (
                <tr key={alert.id}>
                  <td data-label="Priority">
                    <span className={`status-badge status-alert-${alert.priority}`}>{PRIORITY_LABELS[alert.priority] ?? alert.priority}</span>
                  </td>
                  <td data-label="Alert">
                    <Link to={alert.record_path}>{alert.title}</Link>
                  </td>
                  <td data-label="Raised">{formatAlertDate(alert.created_at)}</td>
                  <td data-label="">
                    <div className="edit-actions">
                      <button type="button" className="btn-sm btn-ghost" disabled={busyId === alert.id} onClick={() => dismiss(alert)}>
                        {busyId === alert.id ? <Spinner /> : <CloseIcon />} Dismiss
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}

export default AssistantAlertsPage
