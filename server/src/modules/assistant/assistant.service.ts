import { RateLimiter } from '../../middleware/security'
import { HttpError, describeError } from '../../shared'
import { createLlmClientFromEnv } from './llm/openAiLlmClient'
import type { ChatMessage, LlmClient } from './llm/types'
import { askAssistant } from './orchestrator'
import * as assistantRepository from './assistant.repository'

// At most 20 questions per 10 minutes, per user: enough for real use, blocks abuse and runaway costs
const askRateLimiter = new RateLimiter(20, 10 * 60 * 1000)

export class RateLimitedError extends Error {
  constructor(public retryAfterSeconds: number) {
    super('Too many questions. Please wait a bit and try again.')
  }
}

// Tests can plug in the fake AI here. Outside tests this throws, so production can never be hijacked.
let testLlmClient: { llm: LlmClient; model: string } | null = null
export function setTestLlmClient(client: { llm: LlmClient; model: string } | null): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('setTestLlmClient is only for tests')
  testLlmClient = client
}
function currentLlmClient() {
  return testLlmClient ?? createLlmClientFromEnv()
}

// For the chat page: is it switched on, and is an AI set up?
export async function getStatus(organizationId: string) {
  const enabled = await assistantRepository.selectAssistantEnabled(organizationId)
  return { enabled, configured: currentLlmClient() !== null }
}

export async function setEnabled(organizationId: string, enabled: boolean): Promise<void> {
  await assistantRepository.updateAssistantEnabled(organizationId, enabled)
}

export async function listLogs(organizationId: string) {
  return assistantRepository.selectRecentLogs(organizationId, 100)
}

// Every question goes through here. Role and input were already checked by the route.
export async function ask(organizationId: string, userId: string, question: string, history: ChatMessage[]) {
  // 3. Did this company switch the assistant on?
  const enabled = await assistantRepository.selectAssistantEnabled(organizationId)
  if (!enabled) throw new HttpError(403, 'The assistant is turned off for your company. An admin can turn it on.')

  // 4. Is an AI provider set up?
  const clientInfo = currentLlmClient()
  if (!clientInfo) throw new HttpError(503, 'The assistant is not configured yet. Ask an admin to set up the AI provider.')

  // 5. Not too many questions?
  const wait = askRateLimiter.hit(`${organizationId}:${userId}`)
  if (wait > 0) throw new RateLimitedError(wait)

  // 6. Ask the AI, and log the question whatever happens
  const startedAt = Date.now()
  const promptSent = { history, question }
  try {
    const result = await askAssistant(clientInfo.llm, organizationId, question, history)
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
    // The admin never sees the provider's raw error (it can hold internal details). The real error is in the log.
    throw new HttpError(502, 'The assistant could not answer right now. Please try again.')
  }
}