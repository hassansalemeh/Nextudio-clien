import { prisma } from '../../db'
import { MessageRole } from './messageRole'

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

// ===== Saved chats: one shared list per company. Each chat shows who started it, each question who asked it =====

type MemberForName = {
  user_id: bigint
  display_name: string | null
  employees: { full_name: string } | null
  app_users: { email: string }
}

const FORMER_MEMBER = 'Former member'

// Same rule as site visits: the employee's name, else the display name, else the email before "@"
function nameOf(member: MemberForName): string {
  if (member.employees) return member.employees.full_name
  if (member.display_name) return member.display_name
  return member.app_users.email.split('@')[0]
}

// The names of several users of THIS company in ONE query (user id -> name)
async function selectMemberNames(organizationId: string, userIds: bigint[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map()
  const members = await prisma.organization_members.findMany({
    where: { organization_id: BigInt(organizationId), user_id: { in: userIds } },
    select: { user_id: true, display_name: true, employees: { select: { full_name: true } }, app_users: { select: { email: true } } },
  })
  return new Map(members.map((member) => [member.user_id.toString(), nameOf(member)]))
}

// The left panel: this company's latest chats, newest activity first (deleted ones hidden)
export async function selectConversations(organizationId: string, limit: number) {
  const rows = await prisma.assistant_conversations.findMany({
    where: { organization_id: BigInt(organizationId), deleted_at: null },
    orderBy: { updated_at: 'desc' },
    take: limit,
    select: { id: true, title: true, created_by_user_id: true, updated_at: true },
  })
  const names = await selectMemberNames(organizationId, rows.map((row) => row.created_by_user_id))
  return rows.map((row) => ({
    id: row.id.toString(),
    title: row.title,
    created_by: names.get(row.created_by_user_id.toString()) ?? FORMER_MEMBER,
    updated_at: row.updated_at.toISOString(),
  }))
}

// One chat with all its messages, or null if it isn't THIS company's or was deleted
export async function selectConversation(organizationId: string, conversationId: string) {
  const row = await prisma.assistant_conversations.findFirst({
    where: { id: BigInt(conversationId), organization_id: BigInt(organizationId), deleted_at: null },
    select: { id: true, title: true, created_by_user_id: true },
  })
  if (!row) return null

  const messages = await prisma.assistant_messages.findMany({
    where: { conversation_id: row.id },
    orderBy: { id: 'asc' },
    select: { id: true, role: true, content: true, sources: true, user_id: true, created_at: true },
  })
  const askers = messages.flatMap((message) => (message.user_id ? [message.user_id] : []))
  const names = await selectMemberNames(organizationId, [row.created_by_user_id, ...askers])

  return {
    id: row.id.toString(),
    title: row.title,
    created_by: names.get(row.created_by_user_id.toString()) ?? FORMER_MEMBER,
    messages: messages.map((message) => ({
      id: message.id.toString(),
      role: message.role as MessageRole,
      content: message.content,
      sources: message.sources,
      asked_by: message.user_id ? (names.get(message.user_id.toString()) ?? FORMER_MEMBER) : null,
      created_at: message.created_at.toISOString(),
    })),
  }
}

// Saves a question AND its answer together (both or neither). Creates the chat first if it's new.
// Called only AFTER the AI answered, so a failed question never leaves an empty chat behind.
export async function saveExchange(entry: {
  organizationId: string
  userId: string
  conversationId: string | null
  newTitle: string
  question: string
  answer: string
  sources: unknown
}): Promise<string> {
  return prisma.$transaction(async (tx) => {
    let id: bigint
    if (entry.conversationId) {
      id = BigInt(entry.conversationId)
      // moves the chat to the top of the list
      await tx.assistant_conversations.update({ where: { id }, data: { updated_at: new Date() }, select: { id: true } })
    } else {
      const created = await tx.assistant_conversations.create({
        data: { organization_id: BigInt(entry.organizationId), created_by_user_id: BigInt(entry.userId), title: entry.newTitle },
        select: { id: true },
      })
      id = created.id
    }
    await tx.assistant_messages.create({
      data: { conversation_id: id, role: MessageRole.User, content: entry.question, user_id: BigInt(entry.userId) },
      select: { id: true },
    })
    await tx.assistant_messages.create({
      data: { conversation_id: id, role: MessageRole.Assistant, content: entry.answer, sources: entry.sources as object },
      select: { id: true },
    })
    return id.toString()
  })
}

// Rename a chat of THIS company. false = not found (another company's, or deleted)
export async function updateConversationTitle(organizationId: string, conversationId: string, title: string): Promise<boolean> {
  const result = await prisma.assistant_conversations.updateMany({
    where: { id: BigInt(conversationId), organization_id: BigInt(organizationId), deleted_at: null },
    data: { title },
  })
  return result.count > 0
}

// "Delete" = hide. The rows stay, so the logs can still trace every question
export async function softDeleteConversation(organizationId: string, conversationId: string): Promise<boolean> {
  const result = await prisma.assistant_conversations.updateMany({
    where: { id: BigInt(conversationId), organization_id: BigInt(organizationId), deleted_at: null },
    data: { deleted_at: new Date() },
  })
  return result.count > 0
}