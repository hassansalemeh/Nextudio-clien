import { z } from 'zod'
import { multilineText, optionalMultilineText } from '../../shared'

const historyMessage = z.object({
  role: z.enum(['user', 'assistant'], { error: 'history role must be user or assistant' }),
  content: multilineText('message', { max: 4000, min: 1 }),
})

export const askBody = z.object({
  question: multilineText('question', { max: 1000, min: 1 }),
  history: z.array(historyMessage).max(10, 'history can carry at most 10 messages').optional().default([]),
  // Text already extracted (by POST /api/assistant/document) from one attached PDF. The file itself
  // never reaches this endpoint - only the text it contains, already capped there to 20000 characters.
  document: optionalMultilineText('document', { max: 20000 }),
})

export const settingsBody = z.object({
  enabled: z.boolean({ error: 'enabled must be true or false' }),
})