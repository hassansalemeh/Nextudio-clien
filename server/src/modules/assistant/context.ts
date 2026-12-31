import { z } from 'zod'
import type { LlmClient } from './llm/types'

// THE CONTEXT: what one question carries with it from start to end.
// It is set by OUR server from the logged-in session. The AI cannot read it or change it.
export const AssistantContextSchema = z.object({
  organizationId: z.string(), // which company is asking
  llm: z.custom<LlmClient>(), // which AI we talk to (the real one, or the fake one in tests)
})

export type AssistantContext = z.infer<typeof AssistantContextSchema>