import { apiDelete, apiFetch, apiGet, apiPatch, apiPut } from '../../shared/api/client'
import type { AskResponse, AssistantStatus, Conversation, ConversationSummary } from './types'

// The server sends { error: "..." } with a clear message: show that one, else a fallback
async function errorFrom(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => null)
  return new Error(typeof body?.error === 'string' ? body.error : fallback)
}

async function readJson<T>(response: Response, fallback: string): Promise<T> {
  if (!response.ok) throw await errorFrom(response, fallback)
  return (await response.json()) as T
}

export async function fetchAssistantStatus(): Promise<AssistantStatus> {
  return readJson(await apiGet('/api/assistant/status'), 'Failed to load the assistant')
}

export async function setAssistantEnabled(enabled: boolean): Promise<void> {
  await readJson(await apiPut('/api/assistant/settings', { enabled }), 'Failed to save the setting')
}

export async function fetchConversations(): Promise<ConversationSummary[]> {
  return readJson(await apiGet('/api/assistant/conversations'), 'Failed to load the chats')
}

export async function fetchConversation(id: string): Promise<Conversation> {
  return readJson(await apiGet(`/api/assistant/conversations/${id}`), 'Failed to open this chat')
}

export async function renameConversation(id: string, title: string): Promise<void> {
  await readJson(await apiPatch(`/api/assistant/conversations/${id}`, { title }), 'Failed to rename the chat')
}

export async function deleteConversation(id: string): Promise<void> {
  const response = await apiDelete(`/api/assistant/conversations/${id}`)
  if (!response.ok) throw await errorFrom(response, 'Failed to delete the chat')
}

// conversationId null = start a new chat. signal = lets the Stop button cancel the request.
export async function askAssistant(question: string, conversationId: string | null, signal: AbortSignal): Promise<AskResponse> {
  const response = await apiFetch('/api/assistant/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, conversationId }),
    signal,
  })
  return readJson(response, 'The assistant could not answer right now. Please try again.')
}