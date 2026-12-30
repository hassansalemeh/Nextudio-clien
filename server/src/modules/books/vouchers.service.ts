import type { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client'
import { lockForNumberingTx, prisma, retryOnUniqueViolation } from '../../db'
import { HttpError } from '../../shared'
import { renderHtmlPageJpeg, renderHtmlPagePdf } from '../documents/documents.pdf'
import { readReceipt } from '../site-accounts/reader'
import { detectReceiptMimeType } from '../site-accounts/site-accounts.files'
import { cents, fromCents, roundCents } from './books.shared'
import type { moveReplaceBody, voucherBody, voucherForEntriesBody } from './books.schemas'
import { createFeeFromSiteWithinTransaction, createFeeMoveWithinTransaction, createMoneyInWithinTransaction, createMoneyOutWithinTransaction, createTransferWithinTransaction, loadEntry } from './entries.service'
import * as feesRepository from './fees.repository'
import { reverseEntry } from './posting'
import { voucherHtml } from './vouchers.pdf'
import * as vouchersRepository from './vouchers.repository'

// A voucher is the signed paper for one payment (the company paid someone) or one receipt (someone paid the
// company). Saving it also records the money: the voucher and its entry are written together or not at all, and
// cancelling the voucher reverses the entry.
//
// A receipt can also be made afterwards for money that is already in the books ("Make receipt"): that one records
// nothing, points at its lines, and cancelling it leaves the money where it is. Receipt vouchers and payment
// vouchers are numbered apart, each with the prefix the company chose in settings.

type VoucherInput = z.infer<typeof voucherBody>

const MAX_SIGNATURE_BYTES = 1024 * 1024
const SIGNATURE_TYPES = ['image/png', 'image/jpeg', 'image/webp']

// A signature drawn on the pad arrives as a PNG data URL. What it really is, is decided from its bytes.
function drawnSignature(dataUrl: string, label: string): Buffer {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
  if (!match) throw new HttpError(400, `${label} is not a signature drawn on the pad`)
  const image = Buffer.from(match[1], 'base64')
  if (image.length > MAX_SIGNATURE_BYTES) throw new HttpError(400, `${label} is too large`)
  if (detectReceiptMimeType(image) !== 'image/png') throw new HttpError(400, `${label} is not a signature drawn on the pad`)
  return image
}

export async function listVouchers(organizationId: string, filters: { voucher_type: string | null; limit: number }) {
  return vouchersRepository.selectVouchers(organizationId, filters)
}

export async function loadVoucher(organizationId: string, id: string) {
  const voucher = await vouchersRepository.selectVoucher(organizationId, id)
  if (!voucher) throw new HttpError(404, 'Voucher not found')
  return voucher
}

// A move between accounts: a transfer, fees moved to the company, a fee taken from site money
const MOVE_KINDS = ['transfer', 'fee_move', 'fee_from_site']

type CompanySigning = { company_signer_id: string | null; company_signature: string | null; company_signer_name: string | null }

// Who signs for the company: the signature in the company's box of the form (drawn, uploaded or the saved one), else
// a stored signature when one is named or set as the default. A voucher may be saved without it: only the other
// party must sign.
function checkCompanySigning(input: CompanySigning) {
  if (input.company_signer_id && input.company_signature) throw new HttpError(400, 'Sign for the company on the pad or with a stored signature, not both')
  return input.company_signature ? drawnSignature(input.company_signature, "The company's signature") : null
}

async function companySignature(tx: Prisma.TransactionClient, organizationId: string, input: CompanySigning, drawn: Buffer | null, defaultSignerId: string | null) {
  if (drawn) {
    const signerName = input.company_signer_name ?? (await tx.organizations.findUnique({ where: { id: BigInt(organizationId) }, select: { name: true } }))?.name ?? 'The company'
    return { signer_id: null, signature: { signer_name: signerName, image: drawn, mime_type: 'image/png' } }
  }
  const signerId = input.company_signer_id ?? defaultSignerId
  if (!signerId) return { signer_id: null, signature: null }
  const stored = await vouchersRepository.selectStoredSigner(tx, organizationId, signerId)
  if (!stored || !stored.is_active) throw new HttpError(400, 'That stored signature does not exist or is switched off')
  if (!stored.image || !stored.mime_type || !SIGNATURE_TYPES.includes(stored.mime_type)) throw new HttpError(400, `${stored.display_name} has no signature image saved in Signatures & Stamps`)
  if (stored.image.length > MAX_SIGNATURE_BYTES) throw new HttpError(400, `The signature saved for ${stored.display_name} is too large to put on a voucher`)
  // a copy, so the voucher keeps the signature it was signed with even if the stored one changes later
  return { signer_id: signerId, signature: { signer_name: stored.display_name, image: Buffer.from(stored.image), mime_type: stored.mime_type } }
}

// The next number of the series, under the numbering lock: PREFIX-0001
async function nextNumber(tx: Prisma.TransactionClient, organizationId: string, voucherType: string, settings: { receipt_voucher_prefix: string; payment_voucher_prefix: string }) {
  const prefix = voucherType === 'receipt' ? settings.receipt_voucher_prefix : settings.payment_voucher_prefix
  await lockForNumberingTx(tx, organizationId, `books_voucher_${voucherType}`)
  return `${prefix}-${String((await vouchersRepository.selectLastNumber(tx, organizationId, voucherType, prefix)) + 1).padStart(4, '0')}`
}

export async function createVoucher(organizationId: string, input: VoucherInput, userId: string) {
  const totalCents = input.items.reduce((sum, item) => sum + cents(roundCents(item.amount)), 0)
  const total = Number(fromCents(totalCents))
  const otherPartySignature = drawnSignature(input.other_party_signature, "The other party's signature")
  const drawnCompanySignature = checkCompanySigning(input)

  const id = await retryOnUniqueViolation(
    () =>
      prisma.$transaction(async (tx) => {
        const settings = await feesRepository.selectSettings(organizationId, tx)
        const company = await companySignature(tx, organizationId, input, drawnCompanySignature, settings.default_signer_id)
        const number = await nextNumber(tx, organizationId, input.voucher_type, settings)

        // the line in the books names its paper
        const description = `Receipt ${number} · ${input.service ?? input.items.map((item) => item.description).join(', ')}`.slice(0, 500)
        const linked = input.client_id || input.supplier_id || input.employee_id
        const common = {
          entry_date: input.entry_date,
          money_account_id: input.money_account_id,
          category_id: input.category_id,
          amount: total,
          project_id: input.project_id,
          description,
          external_ref: number,
          client_id: input.client_id,
          supplier_id: input.supplier_id,
          employee_id: input.employee_id,
          counterparty_name: linked ? null : input.party_name,
        }
        const entryId =
          input.voucher_type === 'receipt'
            ? await createMoneyInWithinTransaction(tx, organizationId, { ...common, invoice_id: input.invoice_id, open_item_id: input.open_item_id }, userId)
            : await createMoneyOutWithinTransaction(tx, organizationId, common, userId)

        return vouchersRepository.insertVoucher(
          tx,
          organizationId,
          {
            voucher_type: input.voucher_type,
            voucher_number: number,
            entry_id: entryId,
            party_name: input.party_name,
            party_phone: input.party_phone,
            service: input.service,
            company_signer_id: company.signer_id,
            created_by: userId,
          },
          input.items.map((item) => ({ description: item.description, amount: roundCents(item.amount) })),
          [
            { party: 'other_party', signer_name: input.other_party_signer_name ?? input.party_name, image: otherPartySignature, mime_type: 'image/png' },
            ...(company.signature ? [{ party: 'company', ...company.signature }] : []),
          ]
        )
      }),
    3
  )
  return loadVoucher(organizationId, id)
}

// "Make receipt" on money that is already in the books: a receipt for money in, a payment voucher for money out,
// a transfer voucher for a move between accounts. Nothing is posted. Several money-in lines of the same project and
// the same account make one combined receipt.
export async function createVoucherForEntries(organizationId: string, input: z.infer<typeof voucherForEntriesBody>, userId: string) {
  const ids = [...new Set(input.entry_ids)]
  const otherPartySignature = input.other_party_signature ? drawnSignature(input.other_party_signature, "The other party's signature") : null
  const drawnCompanySignature = checkCompanySigning(input)

  const id = await retryOnUniqueViolation(
    () =>
      prisma.$transaction(async (tx) => {
        const org = BigInt(organizationId)
        const entries = await tx.books_entries.findMany({
          where: { organization_id: org, id: { in: ids.map((entryId) => BigInt(entryId)) } },
          include: { lines: { include: { account: { select: { id: true, kind: true } } } }, voucher: { select: { voucher_number: true, cancelled_at: true } } },
          orderBy: [{ entry_date: 'asc' }, { id: 'asc' }],
        })
        if (entries.length !== ids.length) throw new HttpError(404, 'One of the lines does not exist')
        if (entries.some((entry) => entry.reversal_of_id !== null || entry.reversed_at !== null)) throw new HttpError(400, 'A reversed line cannot have a receipt')
        const kinds = new Set(entries.map((entry) => entry.kind))
        const isMove = entries.every((entry) => MOVE_KINDS.includes(entry.kind))
        if (!isMove && (kinds.size !== 1 || (!kinds.has('money_in') && !kinds.has('money_out')))) throw new HttpError(400, 'A receipt is made for money in lines, a payment voucher for a money out line')
        const voucherType = kinds.has('money_in') ? 'receipt' : 'payment'
        // a move the imported books hold as one line may be several entries here: they are one paper
        const oneImportedLine = entries[0].source_line !== null && entries.every((entry) => entry.source_line === entries[0].source_line)
        if (isMove && entries.length > 1 && !oneImportedLine) throw new HttpError(400, 'A transfer voucher is made for one transfer')
        if (!isMove && voucherType === 'payment' && entries.length > 1) throw new HttpError(400, 'A payment voucher is made for one money out line')
        const place = (entry: (typeof entries)[number]) => entry.lines.find((line) => line.account.kind === 'money')?.account.id.toString() ?? null
        if (!isMove && entries.some((entry) => place(entry) !== place(entries[0]) || entry.project_id !== entries[0].project_id)) throw new HttpError(400, 'A combined receipt is for lines of the same project and the same account')
        const linesTotal = entries.reduce((sum, entry) => sum + cents(entry.amount), 0)
        const items = input.items ? input.items.map((item) => ({ description: item.description, amount: roundCents(item.amount) })) : entries.map((entry) => ({ description: `${entry.entry_date.toISOString().slice(0, 10)}  ${entry.description}`.slice(0, 300), amount: Number(entry.amount) }))
        if (items.reduce((sum, item) => sum + cents(item.amount), 0) !== linesTotal) throw new HttpError(400, `The lines must add up to $${Number(fromCents(linesTotal)).toLocaleString('en-US', { minimumFractionDigits: 2 })}, the amount already in the books.`)
        if (input.project_id && !(await tx.projects.findFirst({ where: { organization_id: org, id: BigInt(input.project_id) }, select: { id: true } }))) throw new HttpError(400, 'That project does not exist')
        // the project is kept on the paper only when it is not the line's own
        const ownProject = input.project_id !== null && input.project_id !== (entries[0].project_id?.toString() ?? null) ? input.project_id : null

        const settings = await feesRepository.selectSettings(organizationId, tx)
        const number = await nextNumber(tx, organizationId, voucherType, settings)
        // under the numbering lock: no line gets two live receipts
        const signed = entries.find((entry) => entry.voucher && entry.voucher.cancelled_at === null)
        if (signed) throw new HttpError(400, `A line already has the signed voucher ${signed.voucher!.voucher_number}`)
        const taken = await tx.books_voucher_entries.findFirst({ where: { organization_id: org, entry_id: { in: entries.map((entry) => entry.id) }, voucher: { cancelled_at: null } }, select: { voucher: { select: { voucher_number: true } } } })
        if (taken) throw new HttpError(400, `Receipt ${taken.voucher.voucher_number} was already made for one of these lines`)

        const first = entries[0]
        const known =
          first.counterparty_name ??
          (first.client_id ? (await tx.clients.findUnique({ where: { id: first.client_id }, select: { name: true } }))?.name : null) ??
          (first.supplier_id ? (await tx.suppliers.findUnique({ where: { id: first.supplier_id }, select: { name: true } }))?.name : null) ??
          (first.employee_id ? (await tx.employees.findUnique({ where: { id: first.employee_id }, select: { full_name: true } }))?.full_name : null)
        const partyName = input.party_name ?? known ?? null
        if (!partyName) throw new HttpError(400, 'Enter who is paid or who paid.')
        const company = await companySignature(tx, organizationId, input, drawnCompanySignature, settings.default_signer_id)

        return vouchersRepository.insertVoucher(
          tx,
          organizationId,
          { voucher_type: voucherType, voucher_number: number, entry_id: null, for_entry_ids: entries.map((entry) => entry.id.toString()), party_name: partyName, party_phone: input.party_phone, service: input.service, project_id: ownProject, company_signer_id: company.signer_id, created_by: userId },
          items,
          [...(otherPartySignature ? [{ party: 'other_party', signer_name: input.other_party_signer_name ?? partyName, image: otherPartySignature, mime_type: 'image/png' }] : []), ...(company.signature ? [{ party: 'company', ...company.signature }] : [])]
        )
      }),
    3
  )
  return loadVoucher(organizationId, id)
}

// Cancelling the voucher takes its money back out of the books (a reversing entry on the same date)
export async function cancelVoucher(organizationId: string, id: string, userId: string, reason: string) {
  const voucher = await loadVoucher(organizationId, id)
  if (voucher.cancelled) throw new HttpError(400, 'This voucher is already cancelled')
  if (voucher.recorded_money) await prisma.$transaction((tx) => reverseEntry(tx, organizationId, voucher.entry_id, userId, reason))
  // a receipt made for lines already in the books: only the paper is cancelled, the money stays
  else await vouchersRepository.cancelVoucherOnly(organizationId, id, userId, reason)
  return loadVoucher(organizationId, id)
}

export async function loadSignature(organizationId: string, id: string, party: string) {
  const signature = await vouchersRepository.selectSignature(organizationId, id, party)
  if (!signature) throw new HttpError(404, 'Signature not found')
  return signature
}

export async function loadPhoto(organizationId: string, id: string) {
  const photo = await vouchersRepository.selectPhoto(organizationId, id)
  if (!photo) throw new HttpError(404, 'This voucher has no photo')
  return photo
}

// The photo or PDF of the paper the voucher was made from. Saved once; never replaced.
export async function attachPhoto(organizationId: string, id: string, file: Buffer) {
  const voucher = await loadVoucher(organizationId, id)
  if (voucher.has_photo) throw new HttpError(400, 'This voucher already has its photo')
  const mimeType = detectReceiptMimeType(file)
  if (!mimeType) throw new HttpError(400, 'This file is not a photo or a PDF')
  await vouchersRepository.insertPhoto(organizationId, id, mimeType, file)
  return loadVoucher(organizationId, id)
}

async function voucherForPrinting(organizationId: string, id: string) {
  const voucher = await loadVoucher(organizationId, id)
  const company = await feesRepository.selectCompanyDetails(organizationId)
  const dataUri = async (party: string) => {
    const signature = await vouchersRepository.selectSignature(organizationId, id, party)
    return signature ? `data:${signature.mime_type};base64,${Buffer.from(signature.image).toString('base64')}` : null
  }
  return { voucher, companyName: company.name ?? '', company, otherPartySignature: await dataUri('other_party'), companySignature: await dataUri('company') }
}

// The file is named after its number and the other party, as the paper is filed
const fileBase = (voucher: { voucher_number: string; party_name: string }) => `${voucher.voucher_number} ${voucher.party_name}`.replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim()

export async function voucherPdf(organizationId: string, id: string) {
  const data = await voucherForPrinting(organizationId, id)
  return { pdf: await renderHtmlPagePdf(voucherHtml(data)), fileName: `${fileBase(data.voucher)}.pdf` }
}

// The same paper as one picture, to send on WhatsApp
export async function voucherJpeg(organizationId: string, id: string) {
  const data = await voucherForPrinting(organizationId, id)
  return { jpeg: await renderHtmlPageJpeg(voucherHtml(data)), fileName: `${fileBase(data.voucher)}.jpg` }
}

// What the receipt form needs before anything is typed: the number the next receipt and the next payment voucher
// will get (shown on the form; the real one is given under the numbering lock when saving), Nextudio's saved
// signature, and whether the company's receipt reader is switched on.
export async function receiptForm(organizationId: string) {
  const [numbers, saved, company] = await Promise.all([
    prisma.$transaction(async (tx) => {
      const settings = await feesRepository.selectSettings(organizationId, tx)
      const next = async (voucherType: string, prefix: string) => `${prefix}-${String((await vouchersRepository.selectLastNumber(tx, organizationId, voucherType, prefix)) + 1).padStart(4, '0')}`
      return { receipt: await next('receipt', settings.receipt_voucher_prefix), payment: await next('payment', settings.payment_voucher_prefix) }
    }),
    loadSavedSignature(organizationId),
    vouchersRepository.selectCompany(organizationId),
  ])
  return { next_receipt_number: numbers.receipt, next_payment_number: numbers.payment, saved_signature: saved.image, reader_enabled: Boolean(company?.site_accounts_reader_enabled) }
}

// Nextudio's own signature, saved once from the Receipts screen and filled in on every new receipt
export async function loadSavedSignature(organizationId: string) {
  const image = await vouchersRepository.selectSavedSignature(organizationId)
  return { image: image ? `data:image/png;base64,${image.toString('base64')}` : null }
}

export async function saveSavedSignature(organizationId: string, dataUrl: string) {
  await vouchersRepository.upsertSavedSignature(organizationId, drawnSignature(dataUrl, 'The signature'))
  return loadSavedSignature(organizationId)
}

// Editing a move between accounts that was made in Books: the old move is reversed and the new one is posted in the
// same step, and a transfer voucher made for the old move follows to the new one.
export async function replaceMove(organizationId: string, entryId: string, input: z.infer<typeof moveReplaceBody>, userId: string) {
  const newId = await prisma.$transaction(async (tx) => {
    const ids = [...new Set([entryId, ...input.also_reverse])]
    const olds = await tx.books_entries.findMany({ where: { organization_id: BigInt(organizationId), id: { in: ids.map((id) => BigInt(id)) } }, select: { kind: true, source_line: true } })
    if (olds.length !== ids.length) throw new HttpError(404, 'Entry not found')
    if (olds.some((old) => !MOVE_KINDS.includes(old.kind))) throw new HttpError(400, 'This line is not a transfer')
    if (olds.length > 1 && (olds[0].source_line === null || olds.some((old) => old.source_line !== olds[0].source_line))) throw new HttpError(400, 'These lines are not one transfer')
    // each reversal checks that its date is open and that the move is not of the imported closed books
    for (const id of ids) await reverseEntry(tx, organizationId, id, userId, 'Edited', { keepVouchers: true })
    const move = input.move
    const created =
      move.kind === 'transfer'
        ? await createTransferWithinTransaction(tx, organizationId, move.values, userId)
        : move.kind === 'fee_move'
          ? await createFeeMoveWithinTransaction(tx, organizationId, move.values, userId)
          : await createFeeFromSiteWithinTransaction(tx, organizationId, move.values, userId)
    for (const id of ids) await vouchersRepository.moveVouchers(tx, organizationId, id, created)
    return created
  })
  return loadEntry(organizationId, newId)
}

// The words to send on WhatsApp, and the link that opens the chat with them typed in (straight to the other
// party when their number is known). The PDF itself is shared from the phone's own share sheet.
export async function voucherShare(organizationId: string, id: string) {
  const voucher = await loadVoucher(organizationId, id)
  const company = await vouchersRepository.selectCompany(organizationId)
  const title = voucher.voucher_type === 'payment' ? 'Payment voucher' : 'Receipt voucher'
  const line = voucher.voucher_type === 'payment' ? `Paid to ${voucher.party_name}` : `Received from ${voucher.party_name}`
  const message = [
    `${company?.name ?? ''} - ${title} ${voucher.voucher_number}${voucher.cancelled ? ' (CANCELLED)' : ''}`.trim(),
    `Date: ${voucher.entry_date}`,
    `${line}: $${voucher.amount}`,
    ...(voucher.service ? [`For: ${voucher.service}`] : []),
    ...(voucher.project_name ? [`Project: ${voucher.project_name}`] : []),
  ].join('\n')
  const digits = (voucher.party_phone ?? '').replace(/\D/g, '').replace(/^00/, '')
  const url = digits.length >= 8 ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}` : `https://wa.me/?text=${encodeURIComponent(message)}`
  return { message, url }
}

// The existing receipt reader, with the names Books knows. It only reads: the admin still checks the voucher and
// both parties still sign it. Uses the company's same reader switch as Site Accounts (its consent to send photos out).
export async function readPaper(organizationId: string, file: Buffer) {
  const company = await vouchersRepository.selectCompany(organizationId)
  if (!company?.site_accounts_reader_enabled) throw new HttpError(403, 'The receipt reader is switched off for this company')
  const mediaType = detectReceiptMimeType(file)
  if (!mediaType) throw new HttpError(400, 'This file is not a photo or a PDF')
  if (mediaType === 'image/heic' || mediaType === 'image/heif') {
    throw new HttpError(400, 'This photo is in the iPhone format (HEIC), which cannot be read from this device. Type the details.')
  }
  return readReceipt(file, mediaType, await vouchersRepository.selectKnownNames(organizationId))
}
