import { prisma } from '../../db'
import { cents, type Db, LIVE_ENTRY } from './books.shared'

// A fee invoice made official on the Invoices screen has its own invoice in the list. It is paid by the
// "Move earned fees" transfers that name its number, never by a payment of a client.
// Answers, for each such invoice, what those transfers moved (whole cents).
export async function selectFeeInvoicePaid(organizationId: string, db: Db = prisma): Promise<Map<string, number>> {
  const org = BigInt(organizationId)
  const links = await db.books_paper_details.findMany({ where: { organization_id: org, fee_invoice_id: { not: null }, invoice_id: { not: null } }, select: { invoice_id: true } })
  const paid = new Map<string, number>()
  if (links.length === 0) return paid
  const invoices = await db.invoices.findMany({ where: { organization_id: org, id: { in: links.map((link) => link.invoice_id!) } }, select: { id: true, invoice_number: true, project_id: true } })
  const projects = [...new Set(invoices.map((invoice) => invoice.project_id).filter((id): id is bigint => id !== null))]
  const moves = await db.books_entries.findMany({ where: { organization_id: org, kind: 'fee_move', project_id: { in: projects }, ...LIVE_ENTRY }, select: { project_id: true, amount: true, description: true, external_ref: true } })
  for (const invoice of invoices) {
    const number = invoice.invoice_number.toLowerCase()
    // the number as a whole: "..._27" is not named by a transfer for "..._277"
    const named = new RegExp(number.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?!\\d)')
    const mine = moves.filter((move) => move.project_id === invoice.project_id && (move.external_ref?.toLowerCase() === number || named.test(move.description.toLowerCase())))
    paid.set(invoice.id.toString(), mine.reduce((sum, move) => sum + cents(move.amount), 0))
  }
  return paid
}
