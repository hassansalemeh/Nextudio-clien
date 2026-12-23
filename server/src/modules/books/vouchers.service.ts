import type { z } from 'zod'
import { lockForNumberingTx, prisma, retryOnUniqueViolation } from '../../db'
import { HttpError } from '../../shared'
import { renderHtmlPdf } from '../documents/documents.pdf'
import { readReceipt } from '../site-accounts/reader'
import { detectReceiptMimeType } from '../site-accounts/site-accounts.files'
import { cents, fromCents, roundCents } from './books.shared'
import type { voucherBody } from './books.schemas'
import { createMoneyInWithinTransaction, createMoneyOutWithinTransaction } from './entries.service'
import { reverseEntry } from './posting'
import { voucherHtml } from './vouchers.pdf'
import * as vouchersRepository from './vouchers.repository'

// A voucher is the signed paper for one payment (the company paid someone) or one receipt (someone paid the
// company). Saving it also records the money: the voucher and its entry are written together or not at all, and
// cancelling the voucher reverses the entry.

type VoucherInput = z.infer<typeof voucherBody>

const PREFIX: Record<string, string> = { payment: 'PV', receipt: 'RV' }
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

export async function createVoucher(organizationId: string, input: VoucherInput, userId: string) {
  const totalCents = input.items.reduce((sum, item) => sum + cents(roundCents(item.amount)), 0)
  const total = Number(fromCents(totalCents))
  const otherPartySignature = drawnSignature(input.other_party_signature, "The other party's signature")
  if (input.company_signer_id && input.company_signature) throw new HttpError(400, 'Sign for the company on the pad or with a stored signature, not both')
  if (!input.company_signer_id && !input.company_signature) throw new HttpError(400, 'The company must sign the voucher too')
  if (input.company_signature && !input.company_signer_name) throw new HttpError(400, 'Say who signed for the company')
  const drawnCompanySignature = input.company_signature ? drawnSignature(input.company_signature, "The company's signature") : null
  const prefix = PREFIX[input.voucher_type]

  const id = await retryOnUniqueViolation(
    () =>
      prisma.$transaction(async (tx) => {
        let company: { signer_name: string; image: Buffer; mime_type: string }
        if (input.company_signer_id) {
          const stored = await vouchersRepository.selectStoredSigner(tx, organizationId, input.company_signer_id)
          if (!stored || !stored.is_active) throw new HttpError(400, 'That stored signature does not exist or is switched off')
          if (!stored.image || !stored.mime_type || !SIGNATURE_TYPES.includes(stored.mime_type)) throw new HttpError(400, `${stored.display_name} has no signature image saved in Signatures & Stamps`)
          if (stored.image.length > MAX_SIGNATURE_BYTES) throw new HttpError(400, `The signature saved for ${stored.display_name} is too large to put on a voucher`)
          // a copy, so the voucher keeps the signature it was signed with even if the stored one changes later
          company = { signer_name: stored.display_name, image: Buffer.from(stored.image), mime_type: stored.mime_type }
        } else {
          company = { signer_name: input.company_signer_name!, image: drawnCompanySignature!, mime_type: 'image/png' }
        }

        await lockForNumberingTx(tx, organizationId, `books_voucher_${input.voucher_type}`)
        const number = `${prefix}-${String((await vouchersRepository.selectLastNumber(tx, organizationId, input.voucher_type, prefix)) + 1).padStart(4, '0')}`

        const description = (input.service ?? input.items.map((item) => item.description).join(', ')).slice(0, 500)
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
            company_signer_id: input.company_signer_id,
            created_by: userId,
          },
          input.items.map((item) => ({ description: item.description, amount: roundCents(item.amount) })),
          [
            { party: 'other_party', signer_name: input.other_party_signer_name ?? input.party_name, image: otherPartySignature, mime_type: 'image/png' },
            { party: 'company', ...company },
          ]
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
  await prisma.$transaction((tx) => reverseEntry(tx, organizationId, voucher.entry_id, userId, reason))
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
  const company = await vouchersRepository.selectCompany(organizationId)
  const dataUri = async (party: string) => {
    const signature = await vouchersRepository.selectSignature(organizationId, id, party)
    return signature ? `data:${signature.mime_type};base64,${Buffer.from(signature.image).toString('base64')}` : null
  }
  return { voucher, companyName: company?.name ?? '', otherPartySignature: await dataUri('other_party'), companySignature: await dataUri('company') }
}

export async function voucherPdf(organizationId: string, id: string) {
  const data = await voucherForPrinting(organizationId, id)
  return { pdf: await renderHtmlPdf(voucherHtml(data)), fileName: `${data.voucher.voucher_number}.pdf` }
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
