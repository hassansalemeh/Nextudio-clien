import type { Express, Response } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { tooMany } from '../../middleware/security'
import { validate } from '../../middleware/validate'
import { HttpError, Role } from '../../shared'
import { askBody, conversationIdParams, renameBody, settingsBody } from './assistant.schemas'
import * as assistantService from './assistant.service'
import { RateLimitedError } from './assistant.service'

// Our own HttpError keeps its status and message (403, 404...). Anything else is a generic 500:
// the admin never sees a raw error, it can hold internal details.
function fail(res: Response, err: unknown, fallback: string) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message })
  console.error(`[assistant] ${fallback}:`, err) // the real error goes to the server log, never to the browser
  return res.status(500).json({ error: fallback })
}

export function registerAssistantRoutes(app: Express) {
  // Ask a question, in a new chat (conversationId null) or an existing one.
  // Checks in order: admin (allow) -> valid body (validate) -> opt-in, configured, chat exists, rate limit (service)
  app.post('/api/assistant/ask', allow(Role.Admin), validate({ body: askBody }), async (req, res) => {
    try {
      const result = await assistantService.ask(organizationIdOf(req), req.user!.id, req.body.question, req.body.conversationId)
      res.json({
        conversationId: result.conversationId,
        answer: result.answer,
        toolCalls: result.toolCalls.map((call) => call.name),
        sources: result.sources,
      })
    } catch (err) {
      if (err instanceof RateLimitedError) return tooMany(res, err.retryAfterSeconds, err.message)
      fail(res, err, 'Failed to process your question')
    }
  })

  // The left panel: this company's chats, newest first, each with the name of who started it
  app.get('/api/assistant/conversations', allow(Role.Admin), async (req, res) => {
    try {
      res.json(await assistantService.listConversations(organizationIdOf(req)))
    } catch (err) {
      fail(res, err, 'Failed to load the conversations')
    }
  })

  // Open one chat: all its messages, each question with the name of who asked it
  app.get('/api/assistant/conversations/:conversationId', allow(Role.Admin), validate({ params: conversationIdParams }), async (req, res) => {
    try {
      res.json(await assistantService.getConversation(organizationIdOf(req), req.params.conversationId))
    } catch (err) {
      fail(res, err, 'Failed to load the conversation')
    }
  })

  // Rename a chat
  app.patch(
    '/api/assistant/conversations/:conversationId',
    allow(Role.Admin),
    validate({ params: conversationIdParams, body: renameBody }),
    async (req, res) => {
      try {
        await assistantService.renameConversation(organizationIdOf(req), req.params.conversationId, req.body.title)
        res.json({ title: req.body.title })
      } catch (err) {
        fail(res, err, 'Failed to rename the conversation')
      }
    },
  )

  // Delete a chat (hidden, never erased: the logs still trace every question)
  app.delete('/api/assistant/conversations/:conversationId', allow(Role.Admin), validate({ params: conversationIdParams }), async (req, res) => {
    try {
      await assistantService.deleteConversation(organizationIdOf(req), req.params.conversationId)
      res.status(204).end()
    } catch (err) {
      fail(res, err, 'Failed to delete the conversation')
    }
  })

  // Is the assistant switched on, and is an AI set up? (the page uses this to show the right screen)
  app.get('/api/assistant/status', allow(Role.Admin), async (req, res) => {
    try {
      res.json(await assistantService.getStatus(organizationIdOf(req)))
    } catch (err) {
      fail(res, err, 'Failed to load the assistant status')
    }
  })

  // Switch the assistant on or off for the admin's own company (the opt-in)
  app.put('/api/assistant/settings', allow(Role.Admin), validate({ body: settingsBody }), async (req, res) => {
    try {
      await assistantService.setEnabled(organizationIdOf(req), req.body.enabled)
      res.json({ enabled: req.body.enabled })
    } catch (err) {
      fail(res, err, 'Failed to save the assistant setting')
    }
  })

  // The latest 100 questions of this company (traceability)
  app.get('/api/assistant/logs', allow(Role.Admin), async (req, res) => {
    try {
      res.json(await assistantService.listLogs(organizationIdOf(req)))
    } catch (err) {
      fail(res, err, 'Failed to load the assistant logs')
    }
  })
}