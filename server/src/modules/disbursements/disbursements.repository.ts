import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

// pg returns bigint/numeric/date columns as strings (never native bigint or Decimal, which res.json()
// can't serialize); Prisma returns native BigInt/Decimal/Date instead, so every read below converts
// back to the same shape the hand-written SQL produced.
function dateOnly(value: Date): string {
  return value.toISOString().slice(0, 10)
}
function dateOnlyInput(value: string): Date {
  return new Date(`${value}T00:00:00Z`)
}
// Prisma.Decimal#toString() drops trailing zeros (1000.00 -> "1000"), unlike Postgres's numeric-to-text
// cast or node-pg's own numeric parsing - toFixed(2) matches the column's fixed Decimal(_, 2) scale.
function decimalToString(value: Prisma.Decimal): string {
  return value.toFixed(2)
}

const DISBURSEMENT_SELECT = {
  id: true,
  invoice_id: true,
  disbursement_date: true,
  payee: true,
  description: true,
  category: true,
  amount: true,
  reference: true,
  created_at: true,
} satisfies Prisma.invoice_disbursementsSelect

function mapDisbursement(row: Prisma.invoice_disbursementsGetPayload<{ select: typeof DISBURSEMENT_SELECT }>) {
  return {
    id: row.id.toString(),
    invoice_id: row.invoice_id.toString(),
    disbursement_date: dateOnly(row.disbursement_date),
    payee: row.payee,
    description: row.description,
    category: row.category,
    amount: decimalToString(row.amount),
    reference: row.reference,
    created_at: row.created_at,
  }
}

export async function selectDisbursements(invoiceId: string) {
  const rows = await prisma.invoice_disbursements.findMany({
    where: { invoice_id: BigInt(invoiceId) },
    select: DISBURSEMENT_SELECT,
    orderBy: [{ disbursement_date: 'desc' }, { id: 'desc' }],
  })
  return rows.map(mapDisbursement)
}

// invoice_disbursements has no organization_id of its own, so every caller reaches it through its
// invoice, which does - this is the one place that check happens.
export async function selectInvoiceTypeById(organizationId: string, invoiceId: string) {
  const row = await prisma.invoices.findFirst({
    where: { id: BigInt(invoiceId), organization_id: BigInt(organizationId) },
    select: { invoice_type: true },
  })
  return row ?? null
}

export async function insertDisbursement(
  invoiceId: string,
  input: { disbursement_date: string; payee: string; description: string | null; category: string | null; amount: number; reference: string | null },
  userId: string
) {
  const row = await prisma.invoice_disbursements.create({
    data: {
      invoice_id: BigInt(invoiceId),
      disbursement_date: dateOnlyInput(input.disbursement_date),
      payee: input.payee,
      description: input.description,
      category: input.category,
      amount: input.amount,
      reference: input.reference,
      created_by_user_id: BigInt(userId),
    },
    select: DISBURSEMENT_SELECT,
  })
  return mapDisbursement(row)
}

export async function deleteDisbursement(invoiceId: string, disbursementId: string) {
  const result = await prisma.invoice_disbursements.deleteMany({
    where: { id: BigInt(disbursementId), invoice_id: BigInt(invoiceId) },
  })
  return result.count
}
