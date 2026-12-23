import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

// A company can choose the pattern of its NEW invoice and estimate numbers. Tokens: {YY} or {YYYY} for the
// year, and {N}, {NN}, {NNN}... for the counter (as many digits as there are N). A company without a pattern
// keeps the app's own numbering, and a document that already has a number is never renumbered.
type Db = typeof prisma | Prisma.TransactionClient
export type NumberedDocument = 'invoice' | 'estimate'

export function formatNumberPattern(pattern: string, counter: number, year: number) {
  return pattern
    .replace(/\{YYYY\}/g, String(year))
    .replace(/\{YY\}/g, String(year % 100).padStart(2, '0'))
    .replace(/\{(N+)\}/g, (_match, digits: string) => String(counter).padStart(digits.length, '0'))
}

async function numberTaken(organizationId: string, document: NumberedDocument, number: string, db: Db) {
  const where = { organization_id: BigInt(organizationId) }
  const row =
    document === 'invoice'
      ? await db.invoices.findFirst({ where: { ...where, invoice_number: number }, select: { id: true } })
      : await db.estimates.findFirst({ where: { ...where, estimate_number: number }, select: { id: true } })
  return row !== null
}

// The next number from the company's pattern, or null when it has none. `take` (inside the creating
// transaction, under the numbering lock) moves the counter on; without it this is only a suggestion.
export async function nextPatternNumber(organizationId: string, document: NumberedDocument, db: Db, take: boolean): Promise<string | null> {
  const key = { organization_id_document: { organization_id: BigInt(organizationId), document } }
  const row = await db.document_number_patterns.findUnique({ where: key })
  if (!row) return null
  const year = new Date().getFullYear()
  let counter = row.next_number
  // never give a number that is already used
  for (;;) {
    const number = formatNumberPattern(row.pattern, counter, year)
    if (!(await numberTaken(organizationId, document, number, db))) {
      if (take) await db.document_number_patterns.update({ where: key, data: { next_number: counter + 1, updated_at: new Date() } })
      return number
    }
    counter++
  }
}

export async function selectNumberPatterns(organizationId: string) {
  const rows = await prisma.document_number_patterns.findMany({ where: { organization_id: BigInt(organizationId) } })
  const of = (document: NumberedDocument) => {
    const row = rows.find((r) => r.document === document)
    return row ? { pattern: row.pattern, next_number: row.next_number } : null
  }
  return { invoice: of('invoice'), estimate: of('estimate') }
}

// null removes the pattern: new numbers go back to the app's own numbering
export async function saveNumberPattern(organizationId: string, document: NumberedDocument, value: { pattern: string; next_number: number } | null) {
  const key = { organization_id_document: { organization_id: BigInt(organizationId), document } }
  if (!value) {
    await prisma.document_number_patterns.deleteMany({ where: { organization_id: BigInt(organizationId), document } })
    return
  }
  await prisma.document_number_patterns.upsert({
    where: key,
    create: { organization_id: BigInt(organizationId), document, pattern: value.pattern, next_number: value.next_number },
    update: { pattern: value.pattern, next_number: value.next_number, updated_at: new Date() },
  })
}
