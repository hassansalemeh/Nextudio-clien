import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

const EMAIL_SELECT = {
  id: true,
  recipient: true,
  cc: true,
  subject: true,
  message: true,
  status: true,
  error: true,
  sent_by_email: true,
  sent_at: true,
} satisfies Prisma.estimate_emailsSelect

function mapEmail(row: Prisma.estimate_emailsGetPayload<{ select: typeof EMAIL_SELECT }>) {
  return { ...row, id: row.id.toString() }
}

export async function selectEstimateEmailHistory(estimateId: string) {
  const rows = await prisma.estimate_emails.findMany({
    where: { estimate_id: BigInt(estimateId) },
    select: EMAIL_SELECT,
    orderBy: [{ sent_at: 'desc' }, { id: 'desc' }],
  })
  return rows.map(mapEmail)
}

export async function insertFailedEstimateEmail(
  id: string,
  to: string,
  cc: string | null,
  subject: string,
  message: string,
  error: string,
  sentByUserId: string,
  sentByEmail: string
) {
  await prisma.estimate_emails.create({
    data: {
      estimate_id: BigInt(id),
      recipient: to,
      cc,
      subject,
      message,
      status: 'failed',
      error,
      sent_by_user_id: BigInt(sentByUserId),
      sent_by_email: sentByEmail,
    },
  })
}

// Success: record it, and move Draft -> Pending (never auto-approve). Both happen together, so this is
// the one email-history insert of the three that still needs a real transaction.
export async function insertSentEstimateEmailAndAdvanceStatus(
  id: string,
  to: string,
  cc: string | null,
  subject: string,
  message: string,
  sentByUserId: string,
  sentByEmail: string
) {
  return prisma.$transaction(async (tx) => {
    const inserted = await tx.estimate_emails.create({
      data: {
        estimate_id: BigInt(id),
        recipient: to,
        cc,
        subject,
        message,
        status: 'sent',
        sent_by_user_id: BigInt(sentByUserId),
        sent_by_email: sentByEmail,
      },
      select: EMAIL_SELECT,
    })
    await tx.estimates.updateMany({ where: { id: BigInt(id), status: 'draft' }, data: { status: 'pending', updated_at: new Date() } })
    return mapEmail(inserted)
  })
}
