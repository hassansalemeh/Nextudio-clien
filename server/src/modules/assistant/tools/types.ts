import type { z } from 'zod'
import type { ToolName } from './toolNames'

// Every tool MUST have these 4 parts. TypeScript refuses a tool that misses one.
export interface AssistantTool {
  name: ToolName // what the AI calls it
  description: string // tells the AI WHEN to use it
  input: z.ZodType // the parameters it accepts, checked with Zod
  run(organizationId: string, args: unknown): Promise<unknown> // gets the data, always for ONE company
}

