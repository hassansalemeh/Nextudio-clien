import { apiFetch, apiGet, apiPut } from '../../shared/api/client'

export type ChatRole = 'user' | 'assistant'

export function fetchAssistantStatus() {
  return apiGet('/api/assistant/status')
}

export function updateAssistantSettings(enabled: boolean) {
  return apiPut('/api/assistant/settings', { enabled })
}

// Not apiPost: an in-flight question must be cancellable (the page's Stop button and its own 60s timeout).
export function askAssistant(question: string, history: { role: ChatRole; content: string }[], signal: AbortSignal) {
  return apiFetch('/api/assistant/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, history }),
    signal,
  })
}
