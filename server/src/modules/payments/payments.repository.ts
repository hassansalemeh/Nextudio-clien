import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

type Db = typeof prisma | Prisma.TransactionClient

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

const PAYMENT_SELECT = {
  id: true,
  project_id: true,
  invoice_id: true,
  payment_date: true,
  amount: true,
  reason: true,
  method: true,
  reference: true,
  created_at: true,
  updated_at: true,
  cancelled_at: true,
  cancel_reason: true,
  projects_payments_project_idToprojects: { select: { name: true, clients_projects_client_idToclients: { select: { name: true } } } },
  invoices: { select: { invoice_number: true, invoice_type: true } },
  receipts: { select: { id: true, receipt_number: true } },
  _count: { select: { payment_revisions: true } },
} satisfies Prisma.paymentsSelect

type PaymentRow = Prisma.paymentsGetPayload<{ select: typeof PAYMENT_SELECT }>

function mapPaymentRow(row: PaymentRow) {
  return {
    id: row.id.toString(),
    project_id: row.project_id.toString(),
    project_name: row.projects_payments_project_idToprojects.name,
    client_name: row.projects_payments_project_idToprojects.clients_projects_client_idToclients.name,
    invoice_id: row.invoice_id === null ? null : row.invoice_id.toString(),
    invoice_number: row.invoices?.invoice_number ?? null,
    invoice_type: row.invoices?.invoice_type ?? null,
    payment_date: dateOnly(row.payment_date),
    amount: decimalToString(row.amount),
    reason: row.reason,
    method: row.method,
    reference: row.reference,
    created_at: row.created_at,
    updated_at: row.updated_at,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
    receipt_id: row.receipts?.id.toString() ?? null,
    receipt_number: row.receipts?.receipt_number ?? null,
    edits: row._count.payment_revisions,
  }
}

export async function selectPayments(organizationId: string, projectId: string | null) {
  const rows = await prisma.payments.findMany({
    where: { organization_id: BigInt(organizationId), ...(projectId ? { project_id: BigInt(projectId) } : {}) },
    select: PAYMENT_SELECT,
    orderBy: [{ payment_date: 'desc' }, { id: 'desc' }],
  })
  return rows.map(mapPaymentRow)
}

export async function selectPaymentById(organizationId: string, id: string | number, db: Db = prisma) {
  const row = await db.payments.findFirst({ where: { id: BigInt(id), organization_id: BigInt(organizationId) }, select: PAYMENT_SELECT })
  return row ? mapPaymentRow(row) : null
}

export async function selectProjectExists(tx: Db, organizationId: string, projectId: string) {
  const count = await tx.projects.count({ where: { id: BigInt(projectId), organization_id: BigInt(organizationId) } })
  return count > 0
}

// current_date is the DATABASE server's clock, not the app server's - kept as raw SQL so this check is
// never fooled by a difference between the two clocks.
export async function selectPaymentDateNotInFuture(tx: Prisma.TransactionClient, paymentDate: string) {
  const rows = await tx.$queryRaw<{ ok: boolean }[]>`SELECT ${paymentDate}::date <= current_date + 1 AS ok`
  return rows[0].ok
}

// Needs FOR UPDATE (so two simultaneous payments against the same invoice can't both pass the "not more
// than the amount due" check against a stale total) - kept raw.
export async function selectInvoiceForPaymentCheck(tx: Prisma.TransactionClient, organizationId: string, invoiceId: string, projectId: string) {
  // What can still be paid here: the total less what was paid before the app and what was written off (both 0
  // for an invoice made in the app).
  // The invoice must belong to this project. An invoice made by approving an estimate has no project_id of its own:
  // its project points back to it through projects.source_invoice_id, so that link is accepted too.
  const rows = await tx.$queryRaw<{ id: bigint; total: Prisma.Decimal }[]>`
    SELECT invoices.id, invoices.total - invoices.paid_before - invoices.written_off AS total FROM invoices
    WHERE invoices.id = ${BigInt(invoiceId)} AND invoices.organization_id = ${BigInt(organizationId)}
      AND (
        invoices.project_id = ${BigInt(projectId)}
        OR (invoices.project_id IS NULL AND EXISTS (
          SELECT 1 FROM projects
          WHERE projects.id = ${BigInt(projectId)}
            AND projects.organization_id = ${BigInt(organizationId)}
            AND projects.source_invoice_id = invoices.id))
      )
    FOR UPDATE OF invoices`
  const row = rows[0]
  return row ? { id: row.id.toString(), total: decimalToString(row.total) } : null
}

export async function selectOtherPaymentsTotalForInvoice(tx: Prisma.TransactionClient, invoiceId: string, excludePaymentId: string | null) {
  const result = await tx.payments.aggregate({
    where: {
      invoice_id: BigInt(invoiceId),
      cancelled_at: null,
      ...(excludePaymentId ? { id: { not: BigInt(excludePaymentId) } } : {}),
    },
    _sum: { amount: true },
  })
  return Number(result._sum.amount ?? 0)
}

export async function insertPayment(
  tx: Prisma.TransactionClient,
  organizationId: string,
  input: { project_id: string; invoice_id: string | null; payment_date: string; amount: number; reason: string; method: string | null; reference: string | null }
) {
  const row = await tx.payments.create({
    data: {
      organization_id: BigInt(organizationId),
      project_id: BigInt(input.project_id),
      invoice_id: input.invoice_id === null ? null : BigInt(input.invoice_id),
      payment_date: dateOnlyInput(input.payment_date),
      amount: input.amount,
      reason: input.reason,
      method: input.method,
      reference: input.reference,
    },
    select: { id: true },
  })
  return row.id.toString()
}

// Needs FOR UPDATE, and to_jsonb(payments) to capture every column of the row exactly as Postgres encodes
// it - both have no Prisma query-builder equivalent. The raw row is stored as-is in payment_revisions
// below, so it must stay byte-for-byte what to_jsonb would have produced before this change.
export async function selectPaymentRowForUpdate(tx: Prisma.TransactionClient, organizationId: string, id: string) {
  const rows = await tx.$queryRaw<{ row: Record<string, unknown> }[]>`
    SELECT to_jsonb(payments) AS row FROM payments WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  return rows[0] ?? null
}

// A payment with an ACTIVE receipt can't be corrected or cancelled directly - the receipt was signed and
// handed over based on these values, so the receipt has to be cancelled first (which cancels the payment
// along with it). A cancelled receipt's payment is already cancelled too, so it never shows up here.
export async function selectActiveReceiptForPayment(tx: Prisma.TransactionClient, paymentId: string) {
  const row = await tx.receipts.findFirst({ where: { payment_id: BigInt(paymentId), cancelled_at: null }, select: { id: true, receipt_number: true } })
  return row ? { id: row.id.toString(), receipt_number: row.receipt_number } : null
}

export async function insertPaymentRevision(tx: Prisma.TransactionClient, id: string, previous: unknown) {
  await tx.payment_revisions.create({ data: { payment_id: BigInt(id), previous: previous as Prisma.InputJsonValue } })
}

// updated_at = now() is the DATABASE server's clock - kept raw so a correction's timestamp is never
// computed on the app server's clock instead.
export async function updatePayment(
  tx: Prisma.TransactionClient,
  organizationId: string,
  id: string,
  input: { project_id: string; invoice_id: string | null; payment_date: string; amount: number; reason: string; method: string | null; reference: string | null }
) {
  await tx.$executeRaw`
    UPDATE payments SET project_id = ${BigInt(input.project_id)}, invoice_id = ${input.invoice_id === null ? null : BigInt(input.invoice_id)},
                         payment_date = ${dateOnlyInput(input.payment_date)}, amount = ${input.amount}, reason = ${input.reason},
                         method = ${input.method}, reference = ${input.reference}, updated_at = now()
     WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)}`
}

// Needs FOR UPDATE - kept raw.
export async function lockPaymentForCancel(tx: Prisma.TransactionClient, organizationId: string, id: string) {
  const rows = await tx.$queryRaw<{ id: bigint; cancelled_at: Date | null }[]>`
    SELECT id, cancelled_at FROM payments WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  const row = rows[0]
  return row ? { id: row.id.toString(), cancelled_at: row.cancelled_at } : null
}

// Used both for a direct "Cancel payment" action and from receipts.service when cancelling a receipt
// cancels its payment along with it - either way, the same three columns move together. cancelled_at =
// now() is the DATABASE server's clock - kept raw.
export async function updatePaymentCancelled(tx: Prisma.TransactionClient, id: string, cancelledBy: string, reason: string) {
  await tx.$executeRaw`UPDATE payments SET cancelled_at = now(), cancelled_by = ${BigInt(cancelledBy)}, cancel_reason = ${reason} WHERE id = ${BigInt(id)}`
}
