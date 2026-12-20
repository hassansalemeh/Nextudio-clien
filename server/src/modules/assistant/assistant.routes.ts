import type { Express } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { tooMany } from '../../middleware/security'
import { validate } from '../../middleware/validate'
import { HttpError, Role } from '../../shared'
import { askBody, settingsBody } from './assistant.schemas'
import * as assistantService from './assistant.service'
import { RateLimitedError } from './assistant.service'

export function registerAssistantRoutes(app: Express) {
  // Checks, in order: role (allow), request shape (validate), then inside ask(): company opt-in,
  // whether a provider is configured, rate limit, and only then does the question reach the model.
  app.post('/api/assistant/ask', allow(Role.Admin), validate({ body: askBody }), async (req, res) => {
    try {
      const result = await assistantService.ask(organizationIdOf(req), req.user!.id, req.body.question, req.body.history)
      res.json({ answer: result.answer, toolCalls: result.toolCalls.map((call) => call.name), sources: result.sources, charts: result.charts })
    } catch (err) {
      if (err instanceof RateLimitedError) return tooMany(res, err.retryAfterSeconds, err.message)
      if (err instanceof HttpError) return res.status(err.status).json({ error: err.message })
      res.status(500).json({ error: 'Failed to process your question' })
    }
  })

  app.get('/api/assistant/status', allow(Role.Admin), async (req, res) => {
    try {
      res.json(await assistantService.getStatus(organizationIdOf(req)))
    } catch {
      res.status(500).json({ error: 'Failed to load the assistant status' })
    }
  })

  app.put('/api/assistant/settings', allow(Role.Admin), validate({ body: settingsBody }), async (req, res) => {
    try {
      await assistantService.setEnabled(organizationIdOf(req), req.body.enabled)
      res.json(await assistantService.getStatus(organizationIdOf(req)))
    } catch {
      res.status(500).json({ error: 'Failed to update the assistant settings' })
    }
  })

  app.get('/api/assistant/logs', allow(Role.Admin), async (req, res) => {
    try {
      res.json(await assistantService.listLogs(organizationIdOf(req)))
    } catch {
      res.status(500).json({ error: 'Failed to load the assistant logs' })
    }
  })
}
