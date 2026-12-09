import type { z } from 'zod'
import type { ToolName } from './toolNames'

// Every tool MUST have these 4 parts. TypeScript refuses a tool that misses one.
export interface AssistantTool {
  name: ToolName
  description: string
  input: z.ZodType
  run(organizationId: string, args: unknown): Promise<unknown>
}