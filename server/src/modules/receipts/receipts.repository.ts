import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import type { DocumentLanguage } from '../../shared/i18n/documentLabels'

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
function idOrNull(value: bigint | null): string | null {
  return value === null ? null : value.toString()
}
// Prisma.Decimal#toString() drops trailing zeros (1000.00 -> "1000"), unlike Postgres's numeric-to-text
// cast or node-pg's own numeric parsing - toFixed(2) matches the column's fixed Decimal(_, 2) scale.
function decimalToString(value: Prisma.Decimal): string {
  return value.toFixed(2)
}

const RECEIPT_SELECT = {
  id: true,
  receipt_number: true,
  receipt_date: true,
  client_id: true,
  project_id: true,
  receiver_name: true,
  receiver_email: true,
  amount: true,
  currency: true,
  reason: true,
  issued_by_admin: true,
  issued_by_signer_id: true,
  received_by_admin: true,
  received_by_signer_id: true,
  show_paid_stamp: true,
  show_company_stamp: true,
  document_language: true,
  payment_id: true,
  cancelled_at: true,
  cancel_reason: true,
} satisfies Prisma.receiptsSelect

function mapReceipt(row: Prisma.receiptsGetPayload<{ select: typeof RECEIPT_SELECT }>) {
  return {
    id: row.id.toString(),
    receipt_number: row.receipt_number,
    receipt_date: dateOnly(row.receipt_date),
    client_id: idOrNull(row.client_id),
    project_id: idOrNull(row.project_id),
    receiver_name: row.receiver_name,
    receiver_email: row.receiver_email,
    amount: decimalToString(row.amount),
    currency: row.currency,
    reason: row.reason,
    issued_by_admin: row.issued_by_admin,
    issued_by_signer_id: idOrNull(row.issued_by_signer_id),
    received_by_admin: row.received_by_admin,
    received_by_signer_id: idOrNull(row.received_by_signer_id),
    show_paid_stamp: row.show_paid_stamp,
    show_company_stamp: row.show_company_stamp,
    // Enforced by Zod at the write path (DOCUMENT_LANGUAGES), not by a DB enum - same "any"-level trust
    // the hand-written SQL's untyped pg row gave this field before.
    document_language: row.document_language as DocumentLanguage,
    payment_id: idOrNull(row.payment_id),
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
  }
}

export async function selectReceipts(organizationId: string) {
  const rows = await prisma.receipts.findMany({
    where: { organization_id: BigInt(organizationId) },
    select: RECEIPT_SELECT,
    orderBy: [{ receipt_date: 'desc' }, { id: 'desc' }],
  })
  return rows.map(mapReceipt)
}

export async function selectReceiptById(organizationId: string, id: string | number, db: Db = prisma) {
  const row = await db.receipts.findFirst({ where: { id: BigInt(id), organization_id: BigInt(organizationId) }, select: RECEIPT_SELECT })
  return row ? mapReceipt(row) : null
}

export async function selectAllReceiptNumbers(organizationId: string, db: Db = prisma) {
  const rows = await db.receipts.findMany({ where: { organization_id: BigInt(organizationId) }, select: { receipt_number: true } })
  return rows
}

// Case-insensitive comparison via lower() (not Prisma's `mode: 'insensitive'`, which on Postgres uses
// ILIKE and would treat a receipt number containing '%' or '_' as a wildcard) - kept raw to match the
// original exact-equality semantics.
export async function selectReceiptNumberTaken(organizationId: string, number: string, db: Db = prisma) {
  const rows = await db.$queryRaw<{ exists: boolean }[]>`
    SELECT EXISTS(SELECT 1 FROM receipts WHERE organization_id = ${BigInt(organizationId)} AND lower(receipt_number) = lower(${number})) AS exists`
  return rows[0].exists
}

export async function assertClientExists(db: Db, organizationId: string, clientId: unknown) {
  if (!clientId) return true
  const count = await db.clients.count({ where: { id: BigInt(clientId as string), organization_id: BigInt(organizationId) } })
  return count > 0
}

export async function assertProjectExists(db: Db, organizationId: string, projectId: unknown) {
  if (!projectId) return true
  const count = await db.projects.count({ where: { id: BigInt(projectId as string), organization_id: BigInt(organizationId) } })
  return count > 0
}

export async function selectClientIdForProject(db: Db, organizationId: string, projectId: string) {
  const row = await db.projects.findFirst({ where: { id: BigInt(projectId), organization_id: BigInt(organizationId) }, select: { client_id: true } })
  return row ? row.client_id.toString() : null
}

// Locks the payment being linked to a new receipt, together with the project it belongs to - those
// become the receipt's own project_id/client_id/amount/receipt_date. cancelled_at is included so
// createReceipt can refuse to attach a new receipt to a cancelled payment. Needs FOR UPDATE - kept raw.
export async function lockPaymentForLinking(tx: Prisma.TransactionClient, organizationId: string, paymentId: string) {
  const rows = await tx.$queryRaw<{ id: bigint; project_id: bigint; client_id: bigint; amount: Prisma.Decimal; cancelled_at: Date | null; payment_date: string }[]>`
    SELECT payments.id, payments.project_id, projects.client_id, payments.amount, payments.cancelled_at,
           to_char(payments.payment_date, 'YYYY-MM-DD') AS payment_date
    FROM payments JOIN projects ON projects.id = payments.project_id
    WHERE payments.id = ${BigInt(paymentId)} AND payments.organization_id = ${BigInt(organizationId)} FOR UPDATE OF payments`
  const row = rows[0]
  return row
    ? { id: row.id.toString(), project_id: row.project_id.toString(), client_id: row.client_id.toString(), amount: decimalToString(row.amount), cancelled_at: row.cancelled_at, payment_date: row.payment_date }
    : null
}

// A payment can have at most one receipt - this is how createReceipt checks before linking.
export async function selectReceiptForPayment(tx: Prisma.TransactionClient, paymentId: string) {
  const row = await tx.receipts.findFirst({ where: { payment_id: BigInt(paymentId) }, select: { id: true, receipt_number: true } })
  return row ? { id: row.id.toString(), receipt_number: row.receipt_number } : null
}

// document_signers has no Prisma-backed module of its own yet - this mirrors
// signatures-and-stamps' selectSignerNameIfActive exactly, reached through the same `tx` as the rest of
// this transaction instead of a separate pool client (never mix the two in one flow).
export async function selectActiveSignerName(tx: Prisma.TransactionClient, organizationId: string, signerId: string) {
  const row = await tx.document_signers.findFirst({
    where: { id: BigInt(signerId), organization_id: BigInt(organizationId), is_active: true },
    select: { display_name: true },
  })
  return row?.display_name ?? null
}

export type ReceiptHeader = {
  receipt_number: string
  receipt_date: string
  client_id: unknown
  project_id: unknown
  receiver_name: string
  receiver_email: string | null
  amount: number
  currency: string
  reason: string
  // issued_by_admin/received_by_admin are text SNAPSHOTS of the chosen signer's display_name at the
  // moment of this save - renaming or deactivating that signer later never changes these
  issued_by_admin: string
  issued_by_signer_id: unknown
  received_by_admin: string
  received_by_signer_id: unknown
  show_paid_stamp: boolean
  show_company_stamp: boolean
  document_language: string
  payment_id: unknown
}

function optionalBigInt(value: unknown): bigint | null {
  return value ? BigInt(value as string) : null
}

export async function insertReceipt(tx: Prisma.TransactionClient, organizationId: string, header: ReceiptHeader) {
  const row = await tx.receipts.create({
    data: {
      organization_id: BigInt(organizationId),
      receipt_number: header.receipt_number,
      receipt_date: dateOnlyInput(header.receipt_date),
      client_id: optionalBigInt(header.client_id),
      project_id: optionalBigInt(header.project_id),
      receiver_name: header.receiver_name,
      receiver_email: header.receiver_email,
      amount: header.amount,
      currency: header.currency,
      reason: header.reason,
      issued_by_admin: header.issued_by_admin,
      issued_by_signer_id: optionalBigInt(header.issued_by_signer_id),
      received_by_admin: header.received_by_admin,
      received_by_signer_id: optionalBigInt(header.received_by_signer_id),
      show_paid_stamp: header.show_paid_stamp,
      show_company_stamp: header.show_company_stamp,
      document_language: header.document_language,
      payment_id: optionalBigInt(header.payment_id),
    },
    select: { id: true },
  })
  return row.id.toString()
}

// payment_id is never updated - a receipt's linked payment can't be swapped after creation. updated_at
// = now() is the DATABASE server's clock - kept raw.
export async function updateReceipt(tx: Prisma.TransactionClient, organizationId: string, id: string, header: ReceiptHeader) {
  await tx.$executeRaw`
    UPDATE receipts SET receipt_number = ${header.receipt_number}, receipt_date = ${dateOnlyInput(header.receipt_date)},
                         client_id = ${optionalBigInt(header.client_id)}, project_id = ${optionalBigInt(header.project_id)},
                         receiver_name = ${header.receiver_name}, receiver_email = ${header.receiver_email},
                         amount = ${header.amount}, currency = ${header.currency}, reason = ${header.reason},
                         issued_by_admin = ${header.issued_by_admin}, issued_by_signer_id = ${optionalBigInt(header.issued_by_signer_id)},
                         received_by_admin = ${header.received_by_admin}, received_by_signer_id = ${optionalBigInt(header.received_by_signer_id)},
                         show_paid_stamp = ${header.show_paid_stamp}, show_company_stamp = ${header.show_company_stamp},
                         document_language = ${header.document_language}, updated_at = now()
     WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)}`
}

// Needs FOR UPDATE - kept raw.
export async function lockReceiptForUpdate(tx: Prisma.TransactionClient, organizationId: string, id: string) {
  const rows = await tx.$queryRaw<{ id: bigint; payment_id: bigint | null; amount: Prisma.Decimal; receipt_date: string; project_id: bigint | null; client_id: bigint | null; cancelled_at: Date | null }[]>`
    SELECT id, payment_id, amount, to_char(receipt_date, 'YYYY-MM-DD') AS receipt_date, project_id, client_id, cancelled_at
    FROM receipts WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  const row = rows[0]
  return row
    ? {
        id: row.id.toString(),
        payment_id: idOrNull(row.payment_id),
        amount: decimalToString(row.amount),
        receipt_date: row.receipt_date,
        project_id: idOrNull(row.project_id),
        client_id: idOrNull(row.client_id),
        cancelled_at: row.cancelled_at,
      }
    : null
}

// Needs FOR UPDATE - kept raw.
export async function lockReceiptForCancel(tx: Prisma.TransactionClient, organizationId: string, id: string) {
  const rows = await tx.$queryRaw<{ id: bigint; payment_id: bigint | null; cancelled_at: Date | null }[]>`
    SELECT id, payment_id, cancelled_at FROM receipts WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
  const row = rows[0]
  return row ? { id: row.id.toString(), payment_id: idOrNull(row.payment_id), cancelled_at: row.cancelled_at } : null
}

// Cancelling a receipt always cancels its payment too, in the same transaction. cancelled_at = now() is
// the DATABASE server's clock - kept raw.
export async function updateReceiptCancelled(tx: Prisma.TransactionClient, id: string, cancelledBy: string, reason: string) {
  await tx.$executeRaw`UPDATE receipts SET cancelled_at = now(), cancelled_by = ${BigInt(cancelledBy)}, cancel_reason = ${reason} WHERE id = ${BigInt(id)}`
}
