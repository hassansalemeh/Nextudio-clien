import { z } from 'zod'
import { listProjectsTool } from './listProjects'

// The ONLY tools the AI can use. Adding a tool = import it + add it here.
// LangGraph's tools node is built from this list: a name that is not here never runs.
export const tools = [listProjectsTool]

// What we send to the AI so it knows which tools exist:
// name + description + the allowed inputs (as JSON Schema). Never our code, never data.
export function toolDefinitionsForModel() {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: z.toJSONSchema(tool.schema),
  }))
}