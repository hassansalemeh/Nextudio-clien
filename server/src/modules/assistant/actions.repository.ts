import { prisma } from '../../db'

export type ConfirmedActionEntry = {
  organizationId: string
  userId: string
  action: string
  args: unknown
  result: unknown
  error: string | null
}

export async function insertConfirmedAction(entry: ConfirmedActionEntry): Promise<void> {
  // select: { id: true } - same reason as assistant_logs' own insertLog: nothing here needs the created
  // row back, and a PGlite-backed test database returns a jsonb column already parsed into an object.
  await prisma.assistant_confirmed_actions.create({
    data: {
      organization_id: BigInt(entry.organizationId),
      user_id: BigInt(entry.userId),
      action: entry.action,
      args: entry.args as object,
      result: entry.result === null ? undefined : (entry.result as object),
      error: entry.error,
    },
    select: { id: true },
  })
}
