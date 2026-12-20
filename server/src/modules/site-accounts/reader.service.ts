import { prisma } from '../../db'
import { HttpError } from '../../shared'
import { detectReceiptMimeType } from './site-accounts.files'
import { readReceipt } from './reader'

// Reads one receipt for one company: checks the company allowed it, gathers the names it already
// knows, and asks the reader. Saves nothing.
export async function readReceiptFor(organizationId: string, file: Buffer) {
  const org = BigInt(organizationId)

  // 1. the switch: off until this company's admin agrees
  const company = await prisma.organizations.findUnique({ where: { id: org }, select: { site_accounts_reader_enabled: true } })
  if (!company?.site_accounts_reader_enabled) throw new HttpError(403, 'The receipt reader is switched off for this company')

  // 2. what kind of file is it? (decided from the file itself, not from its name)
  const mediaType = detectReceiptMimeType(file)
  if (!mediaType) throw new HttpError(400, 'This file is not a photo or a PDF')
  // the reader opens JPEG, PNG, GIF and WebP. The app redraws iPhone photos (HEIC) as JPEG before they
  // get here; one that still arrives as HEIC came from a browser that could not open it.
  if (mediaType === 'image/heic' || mediaType === 'image/heif') {
    throw new HttpError(400, 'This photo is in the iPhone format (HEIC), which cannot be read from this device. Type the details.')
  }

  // 3. the names this company already knows
  const clients = await prisma.clients.findMany({ where: { organization_id: org }, select: { name: true } })
  const suppliers = await prisma.suppliers.findMany({ where: { organization_id: org }, select: { name: true } })
  const knownNames = [...suppliers, ...clients].map((row) => row.name)

  return readReceipt(file, mediaType, knownNames)
}