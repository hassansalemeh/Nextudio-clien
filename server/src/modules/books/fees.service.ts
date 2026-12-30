import type { z } from 'zod'
import type { Prisma } from '../../generated/prisma/client'
import { lockForNumberingTx, prisma, retryOnUniqueViolation } from '../../db'
import { HttpError } from '../../shared'
import * as accountsRepository from './accounts.repository'
import { cents, dateInput, fromCents, roundCents } from './books.shared'
import type { booksSettingsBody, companyDetailsBody, feeInvoiceBody, feeInvoicePayBody, projectFeeSettingsBody } from './books.schemas'
import { clientMoneyAccount } from './accounts.service'
import { createFeeMoveWithinTransaction } from './entries.service'
import * as feesRepository from './fees.repository'
import { postEntry, reverseEntry } from './posting'

// Fees on site costs. Every site cost is charged the project's rate when it is entered (entries.service), and the
// fee is income from that moment. Here the charges are gathered into the project's cumulative fee invoice: a live
// preview, made official under a number, then paid by one "Move earned fees" transfer (cash only).

const FEE_INVOICE_PREFIX = 'FEE'

export async function loadCompanyDetails(organizationId: string) {
  return feesRepository.selectCompanyDetails(organizationId)
}

export async function saveCompanyDetails(organizationId: string, input: z.infer<typeof companyDetailsBody>) {
  await feesRepository.upsertCompanyDetails(organizationId, input)
  return feesRepository.selectCompanyDetails(organizationId)
}

export async function restoreCompanyDetails(organizationId: string) {
  if (!(await feesRepository.restoreCompanyDetails(organizationId))) throw new HttpError(400, 'There are no original details to go back to yet.')
  return feesRepository.selectCompanyDetails(organizationId)
}

export async function loadSettings(organizationId: string) {
  return feesRepository.selectSettings(organizationId)
}

export async function saveSettings(organizationId: string, input: z.infer<typeof booksSettingsBody>) {
  for (const [label, id] of [['contracting', input.contracting_fee_category_id], ['design', input.design_fee_category_id]] as const) {
    if (!id) continue
    const category = await accountsRepository.selectCategoryRow(organizationId, id)
    if (!category || category.direction !== 'in' || category.account?.kind !== 'income') throw new HttpError(400, `The ${label} fee category must be a money-in category that posts to an income account`)
  }
  if (input.default_signer_id) {
    const signer = await prisma.document_signers.findFirst({ where: { organization_id: BigInt(organizationId), id: BigInt(input.default_signer_id) }, select: { is_active: true, image: true } })
    if (!signer || !signer.is_active) throw new HttpError(400, 'That stored signature does not exist or is switched off')
    if (!signer.image) throw new HttpError(400, 'That signer has no signature image saved in Signatures & Stamps')
  }
  await feesRepository.upsertSettings(organizationId, input)
  return feesRepository.selectSettings(organizationId)
}

async function projectOrThrow(organizationId: string, projectId: string) {
  const project = await accountsRepository.selectProject(organizationId, projectId)
  if (!project) throw new HttpError(404, 'Project not found')
  return project
}

// Everything the project's fee panel shows: the rate, what was charged, discounted, collected and is outstanding,
// the live preview of the next fee invoice, and the fee invoices made so far
export async function projectFees(organizationId: string, projectId: string) {
  const project = await projectOrThrow(organizationId, projectId)
  const totals = await feesRepository.selectFeeTotals(organizationId, projectId)
  const preview = await feesRepository.selectUninvoicedCharges(organizationId, projectId, null)
  const previewTotal = preview.reduce((sum, line) => sum + cents(line.fee_amount), 0)
  return {
    project_id: projectId,
    project_name: project.name,
    fee_percent: project.nextudio_share_percent.toFixed(2),
    fees_count_as: await feesRepository.selectFeesCountAs(organizationId, projectId),
    project_type: await feesRepository.selectProjectType(organizationId, projectId),
    charged: fromCents(totals.charged),
    discounted: fromCents(totals.discounted),
    // already moved to the company with "Move earned fees"
    collected: fromCents(totals.moved),
    outstanding: fromCents(totals.charged - totals.discounted - totals.moved),
    // the cumulative invoice: fees on earlier invoices, then this period's
    invoiced_before: fromCents(totals.invoiced),
    preview: { lines: preview, total: fromCents(previewTotal), rounded_down_to_5: fromCents(Math.floor(previewTotal / 500) * 500) },
    invoices: await feesRepository.selectFeeInvoices(organizationId, projectId),
  }
}

export const projectSettings = (organizationId: string) => feesRepository.selectProjectSettings(organizationId)

export async function saveProjectFeeSettings(organizationId: string, projectId: string, input: z.infer<typeof projectFeeSettingsBody>) {
  await projectOrThrow(organizationId, projectId)
  await prisma.$transaction((tx) => feesRepository.upsertProjectFeeSettings(tx, organizationId, projectId, input))
  return projectFees(organizationId, projectId)
}

// What the Invoices screen adds when it makes a fee invoice official: the number comes from the invoices' own
// series, and the fee invoice gets its invoice in the list of invoices (see papers.service)
export type OfficialFeeInvoice = {
  number: (tx: Prisma.TransactionClient) => Promise<string>
  saved: (tx: Prisma.TransactionClient, feeInvoice: { id: bigint; number: string; total: number; discount: number }) => Promise<void>
}

// "Make it official": the charges in the preview are frozen under a number, less the discount
export async function makeFeeInvoice(organizationId: string, projectId: string, input: z.infer<typeof feeInvoiceBody>, userId: string, official: OfficialFeeInvoice | null = null) {
  await projectOrThrow(organizationId, projectId)
  const id = await retryOnUniqueViolation(() =>
    prisma.$transaction(async (tx) => {
      await lockForNumberingTx(tx, organizationId, 'books_fee_invoice')
      const lines = await feesRepository.selectUninvoicedCharges(organizationId, projectId, input.through, tx)
      const charged = lines.reduce((sum, line) => sum + cents(line.fee_amount), 0)
      if (charged <= 0) throw new HttpError(400, 'There is no charged fee to invoice for this project yet')
      const discount = input.discount_kind === 'round5' ? charged - Math.floor(charged / 500) * 500 : input.discount_kind === 'amount' ? cents(roundCents(input.discount_amount ?? 0)) : 0
      if (input.discount_kind === 'amount' && discount <= 0) throw new HttpError(400, 'Enter the discount amount')
      if (discount >= charged) throw new HttpError(400, 'The discount must be less than the fee')

      // A discount is a negative fee: it comes off the fee income and goes back to what is held for the client
      let discountEntryId: string | null = null
      if (discount > 0) {
        const feeCategory = await feesRepository.selectFeeCategory(organizationId, projectId, tx)
        if (!feeCategory?.account || feeCategory.account.kind !== 'income') throw new HttpError(400, 'Choose the fee categories on the Fees page first')
        discountEntryId = await postEntry(
          tx,
          organizationId,
          { entry_date: input.issued_on, kind: 'fee_adjust', amount: discount / 100, description: 'Fee discount', project_id: projectId, created_by: userId },
          [
            { account_id: feeCategory.account.id.toString(), debit: discount / 100, project_id: projectId },
            { account_id: await clientMoneyAccount(tx, organizationId), credit: discount / 100, project_id: projectId },
          ]
        )
      }

      const number = official ? await official.number(tx) : `${FEE_INVOICE_PREFIX}-${String((await feesRepository.selectLastFeeInvoiceNumber(tx, organizationId, FEE_INVOICE_PREFIX)) + 1).padStart(4, '0')}`
      const org = BigInt(organizationId)
      const invoice = await tx.books_fee_invoices.create({
        data: {
          organization_id: org,
          project_id: BigInt(projectId),
          invoice_number: number,
          issued_on: dateInput(input.issued_on),
          charged_total: fromCents(charged),
          discount_kind: discount > 0 ? input.discount_kind : 'none',
          discount_amount: fromCents(discount),
          total: fromCents(charged - discount),
          discount_entry_id: discountEntryId ? BigInt(discountEntryId) : null,
          created_by: BigInt(userId),
          entries: { create: lines.map((line) => ({ organization_id: org, entry_id: BigInt(line.entry_id), base_amount: line.base_amount, fee_percent: line.fee_percent, fee_amount: line.fee_amount })) },
        },
        select: { id: true },
      })
      if (official) await official.saved(tx, { id: invoice.id, number, total: (charged - discount) / 100, discount: discount / 100 })
      return invoice.id.toString()
    }),
    3
  )
  return (await feesRepository.selectFeeInvoice(organizationId, id))!
}

// "Pay it": one "Move earned fees" transfer for the invoice's total, from the project's account to the company
export async function payFeeInvoice(organizationId: string, id: string, input: z.infer<typeof feeInvoicePayBody>, userId: string) {
  await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM books_fee_invoices WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
    if (locked.length === 0) throw new HttpError(404, 'Fee invoice not found')
    const invoice = (await feesRepository.selectFeeInvoice(organizationId, id, tx))!
    if (invoice.status === 'cancelled') throw new HttpError(400, 'This fee invoice is cancelled')
    if (invoice.status === 'paid') throw new HttpError(400, 'This fee invoice is already paid')
    const entryId = await createFeeMoveWithinTransaction(
      tx,
      organizationId,
      {
        entry_date: input.entry_date,
        project_id: invoice.project_id,
        from_account_id: input.from_account_id,
        to_account_id: input.to_account_id,
        amount: Number(invoice.total),
        description: input.description ?? `Fee invoice ${invoice.invoice_number}`,
        external_ref: invoice.invoice_number,
      },
      userId
    )
    await tx.books_fee_invoices.update({ where: { id: BigInt(id) }, data: { payment_entry_id: BigInt(entryId) } })
  })
  return (await feesRepository.selectFeeInvoice(organizationId, id))!
}

// Cancelling puts its site costs back in the preview. A paid one must have its payment reversed first.
export async function cancelFeeInvoice(organizationId: string, id: string, userId: string, reason: string) {
  await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM books_fee_invoices WHERE id = ${BigInt(id)} AND organization_id = ${BigInt(organizationId)} FOR UPDATE`
    if (locked.length === 0) throw new HttpError(404, 'Fee invoice not found')
    const invoice = (await feesRepository.selectFeeInvoice(organizationId, id, tx))!
    if (invoice.status === 'cancelled') throw new HttpError(400, 'This fee invoice is already cancelled')
    if (invoice.status === 'paid') throw new HttpError(400, 'This fee invoice is paid. Reverse its "Move earned fees" transfer first')
    if (invoice.discount_entry_id) await reverseEntry(tx, organizationId, invoice.discount_entry_id, userId, `Fee invoice ${invoice.invoice_number} cancelled`)
    await tx.books_fee_invoice_entries.deleteMany({ where: { organization_id: BigInt(organizationId), fee_invoice_id: BigInt(id) } })
    await tx.books_fee_invoices.update({ where: { id: BigInt(id) }, data: { cancelled_at: new Date(), cancelled_by: BigInt(userId), cancel_reason: reason } })
  })
  return (await feesRepository.selectFeeInvoice(organizationId, id))!
}
