export type AlertPriority = 'high' | 'medium' | 'low'

export type AssistantAlert = {
  id: string
  kind: string
  priority: AlertPriority
  title: string
  record_type: string
  record_id: string
  record_path: string
  created_at: string
  dismissed_at: string | null
}
