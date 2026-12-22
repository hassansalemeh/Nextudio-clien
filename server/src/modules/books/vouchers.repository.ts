import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { dateOnly, type Db, idText, moneyText } from './books.shared'

const VOUCHER_INCLUDE = {
  entry: { select: { entry_date: true, amount: true, description: true, project_id: true, category: { select: { name: true } }, lines: { select: { debit: true, account: { select: { name: true, kind: true } } } } } },
  items: { orderBy: { position: 'asc' } },
  signatures: { select: { party: true, signer_name: true, signed_at: true } },
  photo: { select: { mime_type: true } },
} satisfies Prisma.books_vouchersInclude

type VoucherRow = Prisma.books_vouchersGetPayload<{ include: typeof VOUCHER_INCLUDE }>

function mapVoucher(row: VoucherRow, projectNames: Map<string, string>) {
  const place = row.entry.lines.find((line) => line.account.kind === 'money')
  const signer = (party: string) => row.signatures.find((s) => s.party === party) ?? null
  return {
    id: row.id.toString(),
    voucher_type: row.voucher_type,
    voucher_number: row.voucher_number,
    entry_id: row.entry_id.toString(),
    entry_date: dateOnly(row.entry.entry_date),
    amount: moneyText(row.entry.amount),
    party_name: row.party_name,
    party_phone: row.party_phone,
    service: row.service,
    category_name: row.entry.category?.name ?? null,
    money_account_name: place?.account.name ?? null,
    project_id: idText(row.entry.project_id),
    project_name: row.entry.project_id === null ? null : projectNames.get(row.entry.project_id.toString()) ?? null,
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

async function projectNamesFor(organizationId: string, rows: VoucherRow[], db: Db) {
  const ids = [...new Set(rows.map((row) => row.entry.project_id).filter((id): id is bigint => id !== null))]
  const projects = ids.length === 0 ? [] : await db.projects.findMany({ where: { organization_id: BigInt(organizationId), id: { in: ids } }, select: { id: true, name: true } })
  return new Map(projects.map((p) => [p.id.toString(), p.name]))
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
  voucher: { voucher_type: string; voucher_number: string; entry_id: string; party_name: string; party_phone: string | null; service: string | null; company_signer_id: string | null; created_by: string },
  items: { description: string; amount: number }[],
  signatures: { party: string; signer_name: string; image: Buffer; mime_type: string }[]
) {
  const org = BigInt(organizationId)
  const created = await tx.books_vouchers.create({
    data: {
      organization_id: org,
      voucher_type: voucher.voucher_type,
      voucher_number: voucher.voucher_number,
      entry_id: BigInt(voucher.entry_id),
      party_name: voucher.party_name,
      party_phone: voucher.party_phone,
      service: voucher.service,
      company_signer_id: voucher.company_signer_id === null ? null : BigInt(voucher.company_signer_id),
      created_by: BigInt(voucher.created_by),
    },
    select: { id: true },
  })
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
