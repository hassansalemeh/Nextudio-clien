import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { dateOnly, type Db, idText, moneyText } from './books.shared'

const ENTRY_FACTS = { select: { entry_date: true, kind: true, amount: true, description: true, project_id: true, category: { select: { name: true } }, lines: { select: { debit: true, account: { select: { id: true, name: true, kind: true, money_type: true } } } } } } satisfies Prisma.books_vouchers$entryArgs

const VOUCHER_INCLUDE = {
  entry: ENTRY_FACTS,
  // the lines a receipt was made for afterwards (it recorded no money itself)
  entries: { select: { entry_id: true, entry: ENTRY_FACTS }, orderBy: { entry_id: 'asc' } },
  items: { orderBy: { position: 'asc' } },
  signatures: { select: { party: true, signer_name: true, signed_at: true } },
  photo: { select: { mime_type: true } },
} satisfies Prisma.books_vouchersInclude

type VoucherRow = Prisma.books_vouchersGetPayload<{ include: typeof VOUCHER_INCLUDE }>

// The entry whose date, project and account the voucher shows: its own, or the first line it was made for
const factsOf = (row: VoucherRow) => row.entry ?? row.entries[0].entry

// A move between accounts (a transfer, fees moved, a fee taken from site money): its paper is a transfer voucher
const TRANSFER_KINDS = ['transfer', 'fee_move', 'fee_from_site']

type Names = { projectNames: Map<string, string>; safeId: bigint | null }

function mapVoucher(row: VoucherRow, { projectNames, safeId }: Names) {
  const entry = factsOf(row)
  const isTransfer = TRANSFER_KINDS.includes(entry.kind)
  // the account the money came into or went out of; of a move, the account it left
  const place = (isTransfer ? entry.lines.find((line) => line.account.kind === 'money' && Number(line.debit) === 0) : undefined) ?? entry.lines.find((line) => line.account.kind === 'money')
  const projectId = row.project_id ?? entry.project_id
  const total = row.items.reduce((sum, item) => sum + Math.round(Number(item.amount) * 100), 0)
  const signer = (party: string) => row.signatures.find((s) => s.party === party) ?? null
  return {
    id: row.id.toString(),
    voucher_type: row.voucher_type,
    voucher_number: row.voucher_number,
    entry_id: (row.entry_id ?? row.entries[0].entry_id).toString(),
    entry_ids: row.entry_id !== null ? [row.entry_id.toString()] : row.entries.map((link) => link.entry_id.toString()),
    // false: made for lines already in the books, so cancelling it leaves the money where it is
    recorded_money: row.entry_id !== null,
    is_transfer: isTransfer,
    entry_date: dateOnly(entry.entry_date),
    amount: (total / 100).toFixed(2),
    party_name: row.party_name,
    party_phone: row.party_phone,
    service: row.service,
    category_name: entry.category?.name ?? null,
    money_account_name: place?.account.name ?? null,
    money_account_type: place?.account.money_type ?? null,
    // the safe: the first cash account of the company's own
    money_account_is_safe: place !== undefined && safeId !== null && place.account.id === safeId,
    project_id: idText(projectId),
    project_name: projectId === null ? null : projectNames.get(projectId.toString()) ?? null,
    items: row.items.map((item) => ({ description: item.description, amount: moneyText(item.amount) })),
    other_party_signed_by: signer('other_party')?.signer_name ?? null,
    company_signed_by: signer('company')?.signer_name ?? null,
    has_photo: row.photo !== null,
    photo_mime: row.photo?.mime_type ?? null,
    cancelled: row.cancelled_at !== null,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
    created_at: row.created_at,
  }
}

export type Voucher = ReturnType<typeof mapVoucher>

async function projectNamesFor(organizationId: string, rows: VoucherRow[], db: Db): Promise<Names> {
  const ids = [...new Set(rows.map((row) => row.project_id ?? factsOf(row).project_id).filter((id): id is bigint => id !== null))]
  const projects = ids.length === 0 ? [] : await db.projects.findMany({ where: { organization_id: BigInt(organizationId), id: { in: ids } }, select: { id: true, name: true } })
  const safe = await db.books_accounts.findFirst({ where: { organization_id: BigInt(organizationId), kind: 'money', money_type: 'cash', project_id: null }, orderBy: { id: 'asc' }, select: { id: true } })
  return { projectNames: new Map(projects.map((p) => [p.id.toString(), p.name])), safeId: safe?.id ?? null }
}

export async function selectVouchers(organizationId: string, filters: { voucher_type: string | null; limit: number }) {
  const rows = await prisma.books_vouchers.findMany({
    where: { organization_id: BigInt(organizationId), ...(filters.voucher_type ? { voucher_type: filters.voucher_type } : {}) },
    include: VOUCHER_INCLUDE,
    orderBy: { id: 'desc' },
    take: filters.limit,
  })
  const names = await projectNamesFor(organizationId, rows, prisma)
  return rows.map((row) => mapVoucher(row, names))
}

export async function selectVoucher(organizationId: string, id: string, db: Db = prisma) {
  const row = await db.books_vouchers.findFirst({ where: { organization_id: BigInt(organizationId), id: BigInt(id) }, include: VOUCHER_INCLUDE })
  if (!row) return null
  return mapVoucher(row, await projectNamesFor(organizationId, [row], db))
}

export async function selectSignature(organizationId: string, voucherId: string, party: string) {
  return prisma.books_voucher_signatures.findFirst({
    where: { organization_id: BigInt(organizationId), voucher_id: BigInt(voucherId), party },
    select: { image: true, mime_type: true, signer_name: true },
  })
}

export async function selectPhoto(organizationId: string, voucherId: string) {
  return prisma.books_voucher_photos.findFirst({
    where: { organization_id: BigInt(organizationId), voucher_id: BigInt(voucherId) },
    select: { file: true, mime_type: true },
  })
}

export async function insertPhoto(organizationId: string, voucherId: string, mimeType: string, file: Buffer) {
  await prisma.books_voucher_photos.create({
    data: { organization_id: BigInt(organizationId), voucher_id: BigInt(voucherId), mime_type: mimeType, file: new Uint8Array(file) },
  })
}

// The highest number already used in this company's series ("PV-0007" gives 7). Called under the numbering lock.
export async function selectLastNumber(tx: Prisma.TransactionClient, organizationId: string, voucherType: string, prefix: string) {
  const rows = await tx.$queryRaw<{ last: bigint | null }[]>`
    SELECT max(substring(voucher_number from ${`^${prefix}-(\\d{1,12})$`})::bigint) AS last
    FROM books_vouchers
    WHERE organization_id = ${BigInt(organizationId)} AND voucher_type = ${voucherType}`
  return Number(rows[0]?.last ?? 0)
}

export async function selectStoredSigner(tx: Prisma.TransactionClient, organizationId: string, signerId: string) {
  return tx.document_signers.findFirst({
    where: { organization_id: BigInt(organizationId), id: BigInt(signerId) },
    select: { id: true, display_name: true, image: true, mime_type: true, is_active: true },
  })
}

export async function insertVoucher(
  tx: Prisma.TransactionClient,
  organizationId: string,
  voucher: { voucher_type: string; voucher_number: string; entry_id: string | null; for_entry_ids?: string[]; party_name: string; party_phone: string | null; service: string | null; project_id?: string | null; company_signer_id: string | null; created_by: string | null },
  items: { description: string; amount: number }[],
  signatures: { party: string; signer_name: string; image: Buffer; mime_type: string }[]
) {
  const org = BigInt(organizationId)
  const created = await tx.books_vouchers.create({
    data: {
      organization_id: org,
      voucher_type: voucher.voucher_type,
      voucher_number: voucher.voucher_number,
      entry_id: voucher.entry_id === null ? null : BigInt(voucher.entry_id),
      party_name: voucher.party_name,
      party_phone: voucher.party_phone,
      service: voucher.service,
      project_id: voucher.project_id ? BigInt(voucher.project_id) : null,
      company_signer_id: voucher.company_signer_id === null ? null : BigInt(voucher.company_signer_id),
      created_by: voucher.created_by === null ? null : BigInt(voucher.created_by),
    },
    select: { id: true },
  })
  if (voucher.for_entry_ids && voucher.for_entry_ids.length > 0) {
    await tx.books_voucher_entries.createMany({ data: voucher.for_entry_ids.map((entryId) => ({ organization_id: org, voucher_id: created.id, entry_id: BigInt(entryId) })) })
  }
  await tx.books_voucher_items.createMany({
    data: items.map((item, index) => ({ organization_id: org, voucher_id: created.id, position: index + 1, description: item.description, amount: item.amount })),
  })
  for (const signature of signatures) {
    await tx.books_voucher_signatures.create({
      data: { organization_id: org, voucher_id: created.id, party: signature.party, signer_name: signature.signer_name, image: new Uint8Array(signature.image), mime_type: signature.mime_type },
    })
  }
  return created.id.toString()
}

export async function cancelVoucherOnly(organizationId: string, id: string, userId: string, reason: string) {
  await prisma.$executeRaw`UPDATE books_vouchers SET cancelled_at = now(), cancelled_by = ${BigInt(userId)}, cancel_reason = ${reason} WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)} AND cancelled_at IS NULL`
}

export async function selectCompany(organizationId: string) {
  return prisma.organizations.findUnique({ where: { id: BigInt(organizationId) }, select: { name: true, site_accounts_reader_enabled: true } })
}

// The names Books already knows, for the receipt reader to recognise who is on the paper
export async function selectKnownNames(organizationId: string) {
  const org = BigInt(organizationId)
  const [suppliers, clients, employees] = await Promise.all([
    prisma.suppliers.findMany({ where: { organization_id: org }, select: { name: true } }),
    prisma.clients.findMany({ where: { organization_id: org }, select: { name: true } }),
    prisma.employees.findMany({ where: { organization_id: org }, select: { full_name: true } }),
  ])
  return [...suppliers.map((r) => r.name), ...clients.map((r) => r.name), ...employees.map((r) => r.full_name)]
}

// Nextudio's own signature, saved once and filled in on every new receipt (null: none saved yet)
export async function selectSavedSignature(organizationId: string, db: Db = prisma) {
  const row = await db.books_settings.findUnique({ where: { organization_id: BigInt(organizationId) }, select: { saved_signature: true } })
  return row?.saved_signature ? Buffer.from(row.saved_signature) : null
}

export async function upsertSavedSignature(organizationId: string, image: Buffer) {
  const data = { saved_signature: new Uint8Array(image), updated_at: new Date() }
  await prisma.books_settings.upsert({ where: { organization_id: BigInt(organizationId) }, create: { organization_id: BigInt(organizationId), ...data }, update: data })
}

// A corrected line takes the place of the line first entered: the papers made for the old line follow to the new one
export async function moveVouchers(tx: Prisma.TransactionClient, organizationId: string, fromEntryId: bigint | string, toEntryId: bigint | string) {
  const org = BigInt(organizationId)
  await tx.books_vouchers.updateMany({ where: { organization_id: org, entry_id: BigInt(fromEntryId), cancelled_at: null }, data: { entry_id: BigInt(toEntryId) } })
  await tx.$executeRaw`UPDATE books_voucher_entries SET entry_id = ${BigInt(toEntryId)}
    WHERE organization_id = ${org} AND entry_id = ${BigInt(fromEntryId)} AND voucher_id IN (SELECT id FROM books_vouchers WHERE organization_id = ${org} AND cancelled_at IS NULL)`
}
