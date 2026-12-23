import { z } from 'zod'
import { idString, multilineText, optionalIdString, text } from '../../shared'

// What the chat page sends when the admin asks a question.
// conversationId: null (or missing) starts a NEW chat; an id continues that chat.
// There is no "history" any more: the server reads it from the database, so it can't be faked.
export const askBody = z.object({
  question: multilineText('question', { max: 1000, min: 1 }),
  conversationId: optionalIdString('conversation id'),
})

// The chat id in the URL (/api/assistant/conversations/12) must be a positive whole number
export const conversationIdParams = z.object({ conversationId: idString('conversation id') })

// Renaming a chat: one line, at most 60 characters
export const renameBody = z.object({ title: text('title', { max: 60 }) })

// An admin switching the assistant on or off for their company
export const settingsBody = z.object({
  enabled: z.boolean({ error: 'enabled must be true or false' }),
})