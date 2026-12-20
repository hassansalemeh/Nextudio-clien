import { RateLimiter } from '../../middleware/security'
import { HttpError, describeError } from '../../shared'
import { createLlmClientFromEnv } from './llm/openAiLlmClient'
import type { ChatMessage, LlmClient } from './llm/types'
import { askAssistant } from './orchestrator'
import * as assistantRepository from './assistant.repository'

// 20 questions per 10 minutes, per user - enough for real use, not enough for a runaway loop or a
// shared login being hammered. Keyed by organization+user so one company's heavy use never throttles another.
const askRateLimiter = new RateLimiter(20, 10 * 60 * 1000)

export class RateLimitedError extends Error {
  constructor(public retryAfterSeconds: number) {
    super('Too many questions. Please wait a bit and try again.')
  }
}

// The real AI client is read from .env on every call (createLlmClientFromEnv is cheap - it only reads
// process.env and builds a thin wrapper). Tests substitute their own FakeLlmClient here instead; outside
// NODE_ENV=test this throws, so production can never be made to answer with a hijacked client.
let testLlmClient: { llm: LlmClient; model: string } | null = null

export function setTestLlmClient(client: { llm: LlmClient; model: string } | null): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('setTestLlmClient is only for tests')
  testLlmClient = client
}

function currentLlmClient() {
  return testLlmClient ?? createLlmClientFromEnv()
}

export async function getStatus(organizationId: string) {
  const [enabled, clientInfo] = await Promise.all([assistantRepository.selectAssistantEnabled(organizationId), currentLlmClient()])
  return { enabled, configured: clientInfo !== null }
}

export async function setEnabled(organizationId: string, enabled: boolean): Promise<void> {
  await assistantRepository.updateAssistantEnabled(organizationId, enabled)
}

export async function listLogs(organizationId: string) {
  return assistantRepository.selectRecentLogs(organizationId, 100)
}

// Order matters: role (checked by the route's allow(...)), request shape (validate(...)), then here -
// company opt-in, configured, rate limit, and only then does a question ever reach the model.
export async function ask(organizationId: string, userId: string, question: string, history: ChatMessage[], document: string | null = null) {
  const enabled = await assistantRepository.selectAssistantEnabled(organizationId)
  if (!enabled) throw new HttpError(403, 'The assistant is turned off for your company. An admin can turn it on in Assistant settings.')

  const clientInfo = currentLlmClient()
  if (!clientInfo) throw new HttpError(503, 'The assistant is not configured yet. Ask an admin to set up the AI provider.')

  const wait = askRateLimiter.hit(`${organizationId}:${userId}`)
  if (wait > 0) throw new RateLimitedError(wait)

  const startedAt = Date.now()
  const promptSent = { history, question, document }
  try {
    const result = await askAssistant(clientInfo.llm, organizationId, question, history, document)
    await assistantRepository.insertLog({
      organizationId,
      userId,
      question,
      promptSent,
      toolCalls: result.toolCalls,
      answer: result.answer,
      model: clientInfo.model,
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
      latencyMs: Date.now() - startedAt,
      error: null,
    })
    return result
  } catch (err) {
    await assistantRepository.insertLog({
      organizationId,
      userId,
      question,
      promptSent,
      toolCalls: [],
      answer: null,
      model: clientInfo.model,
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: Date.now() - startedAt,
      error: describeError(err),
    })
    // Never show the admin the provider's own error text (it can carry request/account details) - just
    // that something went wrong. The real error is in the log above.
    throw new HttpError(502, 'The assistant could not answer right now. Please try again.')
  }
}
