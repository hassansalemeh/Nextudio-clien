import { pool, prisma } from '../../db'

export async function selectAssistantEnabled(organizationId: string): Promise<boolean> {
  const result = await pool.query('SELECT assistant_enabled FROM organizations WHERE id = $1', [organizationId])
  return result.rows[0]?.assistant_enabled === true
}

export async function updateAssistantEnabled(organizationId: string, enabled: boolean): Promise<void> {
  await pool.query('UPDATE organizations SET assistant_enabled = $1 WHERE id = $2', [enabled, organizationId])
}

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

export async function insertLog(entry: LogEntry): Promise<void> {
  // select: { id: true } - nothing here needs the created row back, and a PGlite-backed test database
  // returns a jsonb column already parsed into an object (unlike real Postgres through node-pg, which
  // hands Prisma raw text to parse itself); asking for only a scalar column back sidesteps that.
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
    select: { id: true },
  })
}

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
