import { z } from 'zod'
import { text } from '../../shared'

const historyMessage = z.object({
  role: z.enum(['user', 'assistant'], { error: 'history role must be user or assistant' }),
  content: text('message', { max: 4000 }),
})

export const askBody = z.object({
  question: text('question', { max: 1000 }),
  history: z.array(historyMessage).max(10, 'history can carry at most 10 messages').optional().default([]),
})

export const settingsBody = z.object({
  enabled: z.boolean({ error: 'enabled must be true or false' }),
})
