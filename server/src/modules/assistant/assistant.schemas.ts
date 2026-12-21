import { z } from 'zod'
import { multilineText } from '../../shared'

// One earlier message, sent back so follow-up questions work ("make it a pie chart")
const historyMessage = z.object({
  role: z.enum(['user', 'assistant'], { error: 'history role must be user or assistant' }),
  content: multilineText('message', { max: 4000, min: 1 }),
})

// What the chat page sends when the admin asks a question
export const askBody = z.object({
  question: multilineText('question', { max: 1000, min: 1 }),
  history: z.array(historyMessage).max(10, 'history can carry at most 10 messages').optional().default([]),
})

// An admin switching the assistant on or off for their company
export const settingsBody = z.object({
  enabled: z.boolean({ error: 'enabled must be true or false' }),
})
