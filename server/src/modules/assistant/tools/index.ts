import { z } from 'zod'
import { listProjectsTool } from './listProjects'
import type { AssistantTool } from './types'

// The ONLY tools the AI can use. Adding a tool = import it + add it here.
export const tools: AssistantTool[] = [listProjectsTool]

// The AI sends us a tool name as text. We look it up in OUR list.
// If it's not in the list, we return null and nothing runs.
export function findTool(name: string) {
  return tools.find((tool) => tool.name === name) ?? null
}

// What we send to the AI so it knows which tools exist:
// name + description + the allowed inputs (as JSON Schema). Never our code, never data.
export function toolDefinitionsForModel() {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: z.toJSONSchema(tool.input),
  }))
}