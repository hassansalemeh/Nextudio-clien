import { findTool } from './index'

export type ToolResult = { ok: true; data: unknown } | { ok: false; error: string }

// The ONLY way a tool is ever run. Never throws: errors go back to the AI as text.
export async function runTool(organizationId: string, name: string, rawArgs: unknown): Promise<ToolResult> {
  // 1. Is it one of OUR tools?
  const tool = findTool(name)
  if (!tool) return { ok: false, error: `Unknown tool: ${name}` }

  // 2. Are the parameters valid? (Zod, same idea as TECH-04)
  const parsed = tool.input.safeParse(rawArgs ?? {})
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid parameters' }
  }

  // 3. Run it for THIS company only (organizationId comes from the session)
  try {
    return { ok: true, data: await tool.run(organizationId, parsed.data) }
  } catch {
    return { ok: false, error: 'The tool failed to run' }
  }
}