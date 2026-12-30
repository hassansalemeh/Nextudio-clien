import { RateLimiter } from '../../middleware/security'
import { HttpError, describeError } from '../../shared'
import { createLlmClientFromEnv } from './llm/openAiLlmClient'
import type { ChatMessage, LlmClient } from './llm/types'
import { MessageRole } from './messageRole'
import { askAssistant } from './orchestrator'
import * as assistantRepository from './assistant.repository'

// At most 20 questions per 10 minutes, per user: enough for real use, blocks abuse and runaway costs
const askRateLimiter = new RateLimiter(20, 10 * 60 * 1000)

const MAX_HISTORY_MESSAGES = 10 // the AI sees the last 10 messages of the chat (5 questions + 5 answers)
const MAX_TITLE_LENGTH = 60
const MAX_CONVERSATIONS_LISTED = 50
const CONVERSATION_NOT_FOUND = 'This conversation was not found. It may have been deleted.'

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

// ===== Saved chats (shared by the company's admins) =====

export async function listConversations(organizationId: string) {
  return assistantRepository.selectConversations(organizationId, MAX_CONVERSATIONS_LISTED)
}

export async function getConversation(organizationId: string, conversationId: string) {
  const conversation = await assistantRepository.selectConversation(organizationId, conversationId)
  if (!conversation) throw new HttpError(404, CONVERSATION_NOT_FOUND)
  return conversation
}

export async function renameConversation(organizationId: string, conversationId: string, title: string): Promise<void> {
  const found = await assistantRepository.updateConversationTitle(organizationId, conversationId, title)
  if (!found) throw new HttpError(404, CONVERSATION_NOT_FOUND)
}

export async function deleteConversation(organizationId: string, conversationId: string): Promise<void> {
  const found = await assistantRepository.softDeleteConversation(organizationId, conversationId)
  if (!found) throw new HttpError(404, CONVERSATION_NOT_FOUND)
}

// A new chat is named after its first question: on one line, cut to 60 characters
function titleFrom(question: string): string {
  const oneLine = question.replace(/\s+/g, ' ').trim()
  return oneLine.length > MAX_TITLE_LENGTH ? `${oneLine.slice(0, MAX_TITLE_LENGTH - 1)}…` : oneLine
}

// Every question goes through here. Role and input were already checked by the route.
// conversationId = null starts a NEW chat; otherwise the question continues that chat.
export async function ask(organizationId: string, userId: string, question: string, conversationId: string | null) {
  // 3. Did this company switch the assistant on?
  const enabled = await assistantRepository.selectAssistantEnabled(organizationId)
  if (!enabled) throw new HttpError(403, 'The assistant is turned off for your company. An admin can turn it on.')

  // 4. Is an AI provider set up?
  const clientInfo = currentLlmClient()
  if (!clientInfo) throw new HttpError(503, 'The assistant is not configured yet. Ask an admin to set up the AI provider.')

  // 5. Continuing a chat? It must belong to THIS company. The SERVER rebuilds the history from the
  //    database, so nobody can slip fake "earlier answers" to the AI from the browser.
  let history: ChatMessage[] = []
  if (conversationId) {
    const conversation = await assistantRepository.selectConversation(organizationId, conversationId)
    if (!conversation) throw new HttpError(404, CONVERSATION_NOT_FOUND)
    history = conversation.messages
      .slice(-MAX_HISTORY_MESSAGES)
      .map((message): ChatMessage =>
        message.role === MessageRole.User ? { role: MessageRole.User, content: message.content } : { role: MessageRole.Assistant, content: message.content },
      )
  }

  // 6. Not too many questions?
  const wait = askRateLimiter.hit(`${organizationId}:${userId}`)
  if (wait > 0) throw new RateLimitedError(wait)

  // 7. Ask the AI, and log the question whatever happens
  const startedAt = Date.now()
  const promptSent = { conversationId, history, question }
  let result: Awaited<ReturnType<typeof askAssistant>>
  try {
    result = await askAssistant(clientInfo.llm, organizationId, question, history)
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

  // 8. Save the question and answer in the chat (creates the chat if it's new)
  const savedConversationId = await assistantRepository.saveExchange({
    organizationId,
    userId,
    conversationId,
    newTitle: titleFrom(question),
    question,
    answer: result.answer,
    sources: result.sources,
  })

  return { ...result, conversationId: savedConversationId }
}