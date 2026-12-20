import type { Express } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { Role, sendError } from '../../shared'
import { alertIdParams } from './assistant-alerts.schemas'
import { dismissAlert, listOpenAlerts } from './assistant-alerts.service'

// Admin-only, like the rest of the assistant feature. Detection itself runs on a schedule
// (assistant-alerts.scheduler.ts); these routes only read the open alerts and dismiss one.
export function registerAssistantAlertsRoutes(app: Express) {
  app.get('/api/assistant-alerts', allow(Role.Admin), async (req, res) => {
    try {
      res.json(await listOpenAlerts(organizationIdOf(req)))
    } catch (err) {
      sendError(res, err, 'Failed to load alerts')
    }
  })

  app.post('/api/assistant-alerts/:alertId/dismiss', allow(Role.Admin), validate({ params: alertIdParams }), async (req, res) => {
    try {
      await dismissAlert(organizationIdOf(req), req.params.alertId)
      res.json(await listOpenAlerts(organizationIdOf(req)))
    } catch (err) {
      sendError(res, err, 'Failed to dismiss the alert')
    }
  })
}
