import type { Prisma } from '../../../generated/prisma/client'
import { dateOnly } from '../books.shared'
import { insertVoucher } from '../vouchers.repository'

// What the admin's demo holds besides its books, loaded by the import in the same all-or-nothing transaction:
// the receipts and payment vouchers saved in the demo, the series their numbers are in, the saved signature, and
// where the numbers of new invoices and estimates go on. The export file has none of this; it is only there when
// the import reads the demo itself (import-books --demo-live, and the in-memory demo of the test harness).

type Tx = Prisma.TransactionClient

// one receipt or payment voucher as the demo keeps it (see pageReceipts in tools/test-harness/books-demo-live.cjs)
export type DemoReceipt = {
  number: string
  // 'in' is a receipt (money received), anything else a payment voucher
  kind: string
  total: number
  party: string
  signedBy: string
  project: string
  category: string
  service: string
  phone: string
  // pictures as data URLs ("data:image/png;base64,..."), or ''
  signature: string
  companySignature: string
  // the demo's own id of the line the receipt was made for
  entry: string | null
  items: { amount: number; description: string }[]
}

export type ImportExtras = {
  receipts?: DemoReceipt[]
  // the e-signature saved in the demo, as a data URL
  savedSignature?: string
  // the demo's own next numbers of a new invoice and a new estimate ("ABC_INV_26_277")
  nextNumbers?: { invoice?: string; estimate?: string }
  // add the employees the books name and the app does not have (asked for explicitly, never by default)
  addMissingEmployees?: boolean
  // the user the receipts are saved by, when there is one
  createdBy?: string | null
}

export type LoadedReceipts = { loaded: number; made: { number: string; id: string }[]; skipped: { number: string; total: number; reason: string }[] }

// a 1x1 PNG, for a signature the demo keeps in a form that is not a PNG picture
const BLANK_SIGNATURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const png = (dataUrl: string) => (/^data:image\/png;base64,/.test(dataUrl || '') ? Buffer.from(dataUrl.split(',')[1], 'base64') : null)

// The receipts and payment vouchers saved in the demo, saved in Books for the same lines with the numbers they have
// in the demo (as "Make receipt" does: nothing is posted). A receipt whose line is no longer in the demo cannot be
// saved: Books keeps no receipt without a line. Those are handed back in `skipped`.
export async function loadDemoReceipts(tx: Tx, organizationId: string, receipts: DemoReceipt[], options: { savedSignature?: string; createdBy?: string | null } = {}): Promise<LoadedReceipts> {
  const org = BigInt(organizationId)
  const made: LoadedReceipts['made'] = []
  const skipped: LoadedReceipts['skipped'] = []
  for (const receipt of [...receipts].sort((a, b) => String(a.number).localeCompare(String(b.number)))) {
    const wanted = receipt.kind === 'in' ? 'money_in' : 'money_out'
    const lines = receipt.entry
      ? await tx.books_entries.findMany({
          where: { organization_id: org, source_line: receipt.entry, kind: wanted, reversed_at: null, reversal_of_id: null, is_mirror: false },
          orderBy: { id: 'asc' },
          select: { id: true, entry_date: true, description: true, amount: true, project_id: true },
        })
      : []
    if (lines.length === 0) {
      skipped.push({ number: receipt.number, total: receipt.total, reason: 'the line it was made for is no longer in the demo' })
      continue
    }
    const party = receipt.party || 'Not named'
    // the receipt keeps its own service, phone, lines and signatures, as the demo shows and prints them
    const own = (receipt.items || []).filter((item) => item.amount > 0).map((item) => ({ description: (item.description || receipt.service || 'Payment').slice(0, 300), amount: item.amount }))
    const cents = (list: { amount: unknown }[]) => list.reduce((sum, item) => sum + Math.round(Number(item.amount) * 100), 0)
    const ownItems = own.length > 0 && cents(own) === cents(lines) ? own : null
    const project = receipt.project ? await tx.projects.findFirst({ where: { organization_id: org, name: receipt.project }, orderBy: { id: 'asc' }, select: { id: true } }) : null
    const lineProject = lines[0].project_id
    const id = await insertVoucher(
      tx,
      organizationId,
      {
        voucher_type: receipt.kind === 'in' ? 'receipt' : 'payment',
        voucher_number: receipt.number,
        entry_id: null,
        for_entry_ids: lines.map((line) => line.id.toString()),
        party_name: party,
        party_phone: receipt.phone || null,
        service: receipt.service || receipt.category || null,
        project_id: project && project.id.toString() !== (lineProject?.toString() ?? '') ? project.id.toString() : null,
        company_signer_id: null,
        created_by: options.createdBy ?? null,
      },
      ownItems ?? lines.map((line) => ({ description: `${dateOnly(line.entry_date)}  ${line.description ?? ''}`.slice(0, 300), amount: Number(line.amount) })),
      [
        // "Signed" in the list says whether the other party signed: a receipt the demo holds unsigned stays unsigned
        ...(receipt.signature ? [{ party: 'other_party', signer_name: receipt.signedBy || party, image: png(receipt.signature) ?? BLANK_SIGNATURE, mime_type: 'image/png' }] : []),
        ...(receipt.companySignature ? [{ party: 'company', signer_name: 'Nextudio', image: png(receipt.companySignature) ?? BLANK_SIGNATURE, mime_type: 'image/png' }] : []),
      ]
    )
    made.push({ number: receipt.number, id })
  }
  // new receipts go on in the series of the loaded ones: the prefix their numbers share
  const prefixOf = (kind: 'in' | 'out') => {
    const numbers = receipts
      .filter((receipt) => (receipt.kind === 'in') === (kind === 'in'))
      .map((receipt) => /^(.+)-\d+$/.exec(String(receipt.number)))
      .filter((match): match is RegExpExecArray => match !== null)
    return numbers.length > 0 && numbers.every((match) => match[1] === numbers[0][1]) && /^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/.test(numbers[0][1]) ? numbers[0][1] : null
  }
  const receiptPrefix = prefixOf('in')
  const paymentPrefix = prefixOf('out')
  if (receiptPrefix) await tx.books_settings.upsert({ where: { organization_id: org }, create: { organization_id: org, receipt_voucher_prefix: receiptPrefix }, update: { receipt_voucher_prefix: receiptPrefix } })
  if (paymentPrefix) await tx.books_settings.upsert({ where: { organization_id: org }, create: { organization_id: org, payment_voucher_prefix: paymentPrefix }, update: { payment_voucher_prefix: paymentPrefix } })
  // the demo's saved e-signature becomes Books' saved signature
  const saved = png(options.savedSignature ?? '')
  if (saved) await tx.books_settings.upsert({ where: { organization_id: org }, create: { organization_id: org, saved_signature: new Uint8Array(saved) }, update: { saved_signature: new Uint8Array(saved) } })
  return { loaded: made.length, made, skipped }
}

// "ABC_INV_26_277" -> { pattern: "ABC_INV_{YY}_{NNN}", next_number: 277 }: the last digits count, and two digits
// that are this year's stand for the year. null when the example has no counter.
export function numberPattern(example: string | undefined, year = new Date().getFullYear()) {
  const match = /^(.*?)(\d+)$/.exec(String(example ?? '').trim())
  if (!match) return null
  const yy = String(year % 100).padStart(2, '0')
  const head = match[1].replace(new RegExp(`(^|\\D)${yy}(\\D)`), '$1{YY}$2')
  return { pattern: `${head}{${'N'.repeat(match[2].length)}}`, next_number: Number(match[2]) }
}

// The numbers of new invoices and estimates go on where the demo's own numbering stands. With one of the two the
// other goes back to the app's own numbering, as the numbering screen does when one pattern is left empty.
export async function saveNextNumbers(tx: Tx, organizationId: string, nextNumbers: { invoice?: string; estimate?: string }) {
  const org = BigInt(organizationId)
  const patterns = { invoice: numberPattern(nextNumbers.invoice), estimate: numberPattern(nextNumbers.estimate) }
  if (!patterns.invoice && !patterns.estimate) return patterns
  for (const document of ['invoice', 'estimate'] as const) {
    const value = patterns[document]
    if (!value) await tx.document_number_patterns.deleteMany({ where: { organization_id: org, document } })
    else {
      await tx.document_number_patterns.upsert({
        where: { organization_id_document: { organization_id: org, document } },
        create: { organization_id: org, document, pattern: value.pattern, next_number: value.next_number },
        update: { pattern: value.pattern, next_number: value.next_number, updated_at: new Date() },
      })
    }
  }
  return patterns
}
