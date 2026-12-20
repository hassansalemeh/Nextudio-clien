import { apiGet, apiPost } from '../../shared/api/client'
import type { AssistantAlert } from './types'

export async function fetchAssistantAlerts(): Promise<AssistantAlert[]> {
  const response = await apiGet('/api/assistant-alerts')
  if (!response.ok) throw new Error()
  return response.json()
}

export async function dismissAssistantAlert(id: string): Promise<AssistantAlert[]> {
  const response = await apiPost(`/api/assistant-alerts/${id}/dismiss`)
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(body?.error || 'Could not dismiss this alert.')
  }
  return response.json()
}
