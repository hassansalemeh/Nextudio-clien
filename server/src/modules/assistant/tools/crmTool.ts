import { tool, type ToolRuntime } from '@langchain/core/tools'
import type { z } from 'zod'
import type { AssistantContext } from '../context'
import type { ToolName } from './toolNames'

// Every tool MUST have these 4 parts. TypeScript refuses a tool that misses one.
type CrmToolParts<Input extends z.ZodObject> = {
  name: ToolName // what the AI calls it
  description: string // tells the AI WHEN to use it
  input: Input // the parameters it accepts, checked with Zod
  run(organizationId: string, args: z.infer<Input>): Promise<unknown> // gets the data, always for ONE company
}

// Turns our 4 parts into a standard LangChain tool that LangGraph can run.
// The two safety rules live HERE, once, so no tool can forget them.
export function crmTool<Input extends z.ZodObject>(parts: CrmToolParts<Input>) {
  return tool(
    async (args, runtime: ToolRuntime<unknown, AssistantContext>) => {
      try {
        // 1. The company comes from the session (the run's context), never from the AI
        return await parts.run(runtime.context.organizationId, args as z.infer<Input>)
      } catch {
        // 2. Never send the real error to the AI: it could contain internal details
        throw new Error('The tool failed to run')
      }
    },
    { name: parts.name, description: parts.description, schema: parts.input },
  )
}