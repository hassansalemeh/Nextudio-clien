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
} satisfies Prisma.receipt_emailsSelect

function mapEmail(row: Prisma.receipt_emailsGetPayload<{ select: typeof EMAIL_SELECT }>) {
  return { ...row, id: row.id.toString() }
}

export async function selectReceiptEmailHistory(receiptId: string) {
  const rows = await prisma.receipt_emails.findMany({
    where: { receipt_id: BigInt(receiptId) },
    select: EMAIL_SELECT,
    orderBy: [{ sent_at: 'desc' }, { id: 'desc' }],
  })
  return rows.map(mapEmail)
}

export async function insertFailedReceiptEmail(
  id: string,
  to: string,
  cc: string | null,
  subject: string,
  message: string,
  error: string,
  sentByUserId: string,
  sentByEmail: string
) {
  await prisma.receipt_emails.create({
    data: {
      receipt_id: BigInt(id),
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

// A single insert is already atomic on its own - no transaction needed here (unlike estimate-emails'
// equivalent, which also advances the estimate's status in the same write).
export async function insertSentReceiptEmail(id: string, to: string, cc: string | null, subject: string, message: string, sentByUserId: string, sentByEmail: string) {
  const row = await prisma.receipt_emails.create({
    data: {
      receipt_id: BigInt(id),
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
  return mapEmail(row)
}
