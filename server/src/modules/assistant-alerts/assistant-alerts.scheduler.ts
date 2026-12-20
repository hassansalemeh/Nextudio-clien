import { describeError } from '../../shared'
import { runScheduledAlertDetection } from './assistant-alerts.service'

const CHECK_INTERVAL_MS = 60 * 60_000 // hourly - alerts are not time-critical to the minute like the reminder window

// Mirrors reminders.scheduler.ts: a simple interval tick, safe to call as often as it likes, since
// detectAlertsForOrganization never creates a second OPEN alert for the same finding.
export function startAssistantAlertsScheduler(): void {
  const timer = setInterval(() => {
    runScheduledAlertDetection().catch((err) => {
      console.error('[assistant-alerts] scheduler tick failed:', describeError(err))
    })
  }, CHECK_INTERVAL_MS)
  timer.unref()
}
