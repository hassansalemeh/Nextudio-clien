import type { MessageRole } from './messageRole'

// A link under an answer to the record it came from (e.g. a project)
export type Source = { type: string; id: string; label: string; path: string }

// One chat in the left panel
export type ConversationSummary = {
  id: string
  title: string
  created_by: string // the admin who started it
  updated_at: string
}

// One message as the server saved it
export type SavedMessage = {
  id: string
  role: MessageRole
  content: string
  sources: Source[]
  asked_by: string | null // who asked (only on questions)
  created_at: string
}

// One chat, opened
export type Conversation = {
  id: string
  title: string
  created_by: string
  messages: SavedMessage[]
}

// One bubble on the screen: a saved message, the question being asked right now, or a failed answer
export type ChatBubble = {
  key: string
  role: MessageRole
  content: string
  sources?: Source[]
  askedBy?: string | null
  failed?: boolean
}

export type AskResponse = {
  conversationId: string
  answer: string
  toolCalls: string[]
  sources: Source[]
}

export type AssistantStatus = { enabled: boolean; configured: boolean }