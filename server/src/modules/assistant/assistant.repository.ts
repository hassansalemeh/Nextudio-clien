import { prisma } from '../../db'

// Is the assistant switched on for this company? (organizations.assistant_enabled, off by default)
export async function selectAssistantEnabled(organizationId: string): Promise<boolean> {
  const row = await prisma.organizations.findUnique({
    where: { id: BigInt(organizationId) },
    select: { assistant_enabled: true },
  })
  return row?.assistant_enabled === true
}

// An admin switches the assistant on or off for their own company
export async function updateAssistantEnabled(organizationId: string, enabled: boolean): Promise<void> {
  await prisma.organizations.update({
    where: { id: BigInt(organizationId) },
    data: { assistant_enabled: enabled },
  })
}

// Everything we keep about one question, for traceability
export type LogEntry = {
  organizationId: string
  userId: string
  question: string
  promptSent: unknown
  toolCalls: unknown
  answer: string | null
  model: string
  promptTokens: number
  completionTokens: number
  latencyMs: number
  error: string | null
}

// One row per question, on success AND on failure
export async function insertLog(entry: LogEntry): Promise<void> {
  await prisma.assistant_logs.create({
    data: {
      organization_id: BigInt(entry.organizationId),
      user_id: BigInt(entry.userId),
      question: entry.question,
      prompt_sent: entry.promptSent as object,
      tool_calls: entry.toolCalls as object,
      answer: entry.answer,
      model: entry.model,
      prompt_tokens: entry.promptTokens,
      completion_tokens: entry.completionTokens,
      latency_ms: entry.latencyMs,
      error: entry.error,
    },
    select: { id: true }, // we don't need the row back
  })
}

// The latest questions of THIS company only (for the admin's traceability view)
export async function selectRecentLogs(organizationId: string, limit: number) {
  const rows = await prisma.assistant_logs.findMany({
    where: { organization_id: BigInt(organizationId) },
    orderBy: { created_at: 'desc' },
    take: limit,
  })
  return rows.map((row) => ({
    id: row.id.toString(),
    user_id: row.user_id.toString(),
    question: row.question,
    answer: row.answer,
    tool_calls: row.tool_calls,
    model: row.model,
    prompt_tokens: row.prompt_tokens,
    completion_tokens: row.completion_tokens,
    latency_ms: row.latency_ms,
    error: row.error,
    created_at: row.created_at.toISOString(),
  }))
}