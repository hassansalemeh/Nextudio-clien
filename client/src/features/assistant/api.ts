import { apiFetch, apiGet, apiPut } from '../../shared/api/client'

export type ChatRole = 'user' | 'assistant'

export function fetchAssistantStatus() {
  return apiGet('/api/assistant/status')
}

export function updateAssistantSettings(enabled: boolean) {
  return apiPut('/api/assistant/settings', { enabled })
}

// Not apiPost: an in-flight question must be cancellable (the page's Stop button and its own 60s timeout).
export function askAssistant(question: string, history: { role: ChatRole; content: string }[], document: string | null, signal: AbortSignal) {
  return apiFetch('/api/assistant/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, history, document }),
    signal,
  })
}

// Sends the raw file bytes (checked server-side from the bytes, not from this content type or the
// file name) and gets back the text extracted from it. The file itself is never stored.
export function uploadAssistantDocument(file: File) {
  return apiFetch('/api/assistant/document', {
    method: 'POST',
    headers: { 'Content-Type': 'application/pdf' },
    body: file,
  })
}
