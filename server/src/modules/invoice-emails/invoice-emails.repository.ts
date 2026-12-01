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
} satisfies Prisma.invoice_emailsSelect

function mapEmail(row: Prisma.invoice_emailsGetPayload<{ select: typeof EMAIL_SELECT }>) {
  return { ...row, id: row.id.toString() }
}

export async function selectInvoiceEmailHistory(invoiceId: string) {
  const rows = await prisma.invoice_emails.findMany({
    where: { invoice_id: BigInt(invoiceId) },
    select: EMAIL_SELECT,
    orderBy: [{ sent_at: 'desc' }, { id: 'desc' }],
  })
  return rows.map(mapEmail)
}

export async function insertFailedInvoiceEmail(
  id: string,
  to: string,
  cc: string | null,
  subject: string,
  message: string,
  error: string,
  sentByUserId: string,
  sentByEmail: string
) {
  await prisma.invoice_emails.create({
    data: {
      invoice_id: BigInt(id),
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
export async function insertSentInvoiceEmail(id: string, to: string, cc: string | null, subject: string, message: string, sentByUserId: string, sentByEmail: string) {
  const row = await prisma.invoice_emails.create({
    data: {
      invoice_id: BigInt(id),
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
