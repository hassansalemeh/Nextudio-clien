import type { Prisma } from '../../../generated/prisma/client'
import { prisma } from '../../../db'
import { plainService } from '../divisions'
import { type ExportData, key, parseExport, type Sheets } from './workbook'

// Construction divisions: the facts that are the company's own and never in the code.
//   - which project accounts sort their site costs by division ("Project accounts", optional column "by division")
//   - who is left without a division ("Source facts", the fact "division unassigned": names separated by commas)
//   - the service of each supplier ("Suppliers 2026", column "service"), for a card of the app that says none
// The import writes them with everything else. Books that were loaded before get them with
// `import-books --divisions`, which writes these facts and nothing else: no line is read or written again.

type Facts = Pick<ExportData, 'projectAccounts' | 'divisionUnassigned'>
export type DivisionFacts = { notes: string[]; problems: string[]; accounts: number; changed: number }

export async function applyDivisionFacts(tx: Prisma.TransactionClient, organizationId: string, data: Facts): Promise<DivisionFacts> {
  const org = BigInt(organizationId)
  const result: DivisionFacts = { notes: [], problems: [], accounts: 0, changed: 0 }
  const said = data.projectAccounts.filter((account) => account.byDivision !== null)
  if (said.length > 0) {
    const accounts = await tx.books_accounts.findMany({ where: { organization_id: org, kind: 'money', project_id: { not: null } }, select: { id: true, code: true, name: true, by_division: true } })
    const byCode = new Map(accounts.map((account) => [key(account.code), account]))
    const sorted: string[] = []
    for (const account of said) {
      const mine = byCode.get(key(account.code))
      if (!mine) {
        if (account.byDivision) result.problems.push(`the project account ${account.code} ${account.name} sorts its site costs by division in the source, and the books have no project account with that code`)
        continue
      }
      if (account.byDivision) sorted.push(mine.name)
      if ((mine.by_division === true) === account.byDivision) continue
      await tx.books_accounts.update({ where: { id: mine.id }, data: { by_division: account.byDivision ? true : null } })
      result.changed++
    }
    result.accounts = sorted.length
    result.notes.push(sorted.length > 0 ? `site costs are sorted by construction division on ${sorted.length} project account(s): ${sorted.join(', ')}` : 'no project account sorts its site costs by construction division')
  }
  if (data.divisionUnassigned !== null) {
    const names = data.divisionUnassigned.slice(0, 200)
    const now = await tx.books_settings.findUnique({ where: { organization_id: org }, select: { division_unassigned: true } })
    if ((now?.division_unassigned ?? null) !== names) {
      await tx.books_settings.upsert({ where: { organization_id: org }, create: { organization_id: org, division_unassigned: names }, update: { division_unassigned: names } })
      result.changed++
    }
    result.notes.push(`a site cost paid to, or typed under, "${names}" is left without a division ("Not assigned")`)
  }
  return result
}

// The service on a supplier's card is what the rule reads first, so a card without one sends its payments to the
// words of the line and then to "01", where the source sorts them by the supplier's service. A supplier the app
// already had before the books were loaded keeps its own card: where that card says no service, the source's is
// written on it, as the import does for the phone and the note. A service the app's card already says is never
// changed, also when the source says another: it is listed, and stays the admin's to decide.
// `names`: source supplier name -> the app's supplier name, for a supplier the app spells otherwise (the map file).
export async function fillSupplierServices(tx: Prisma.TransactionClient, organizationId: string, cards: { name: string; service: string }[], names: Record<string, string> = {}): Promise<{ notes: string[]; filled: number; kept: number }> {
  const org = BigInt(organizationId)
  const suppliers = await tx.suppliers.findMany({ where: { organization_id: org }, select: { id: true, name: true, trade: true }, orderBy: { id: 'asc' } })
  const byName = new Map(suppliers.map((supplier) => [key(supplier.name), supplier]))
  for (const [name, live] of Object.entries(names)) {
    const found = byName.get(key(live))
    if (found) byName.set(key(name), found)
  }
  const filled: string[] = []
  const kept: string[] = []
  for (const card of cards) {
    const service = card.service.trim()
    const mine = card.name === '' || service === '' ? undefined : byName.get(key(card.name))
    if (!mine) continue
    if (plainService(mine.trade ?? '') === '') {
      await tx.suppliers.update({ where: { id: mine.id }, data: { trade: service } })
      mine.trade = service
      filled.push(`${mine.name}: ${service}`)
    } else if (plainService(mine.trade ?? '') !== plainService(service)) kept.push(`${mine.name}: "${mine.trade}" (the source says "${service}")`)
  }
  const list = (rows: string[]) => rows.map((row) => `\n      ${row}`).join('')
  const notes: string[] = []
  if (filled.length > 0) notes.push(`${filled.length} supplier card(s) had no service: the source's is written on each${list(filled)}`)
  if (kept.length > 0) notes.push(`${kept.length} supplier card(s) keep their own service, which is not the source's; change it on the supplier's card if the source is right${list(kept)}`)
  return { notes, filled: filled.length, kept: kept.length }
}

class RolledBack extends Error {}

// Only the facts above, for books that are already loaded: the sorted accounts, who is left unassigned, and the
// service of the supplier cards that have none. Without `apply` everything is rolled back.
export async function runDivisionFacts(exportBook: Sheets, options: { organizationId: string; apply: boolean; names?: Record<string, string> }): Promise<DivisionFacts & { applied: boolean; said: boolean; services: number }> {
  const { data } = parseExport(exportBook)
  const said = data.projectAccounts.some((account) => account.byDivision !== null) || data.divisionUnassigned !== null
  let result: DivisionFacts = { notes: [], problems: [], accounts: 0, changed: 0 }
  let services = 0
  try {
    await prisma.$transaction(async (tx) => {
      result = await applyDivisionFacts(tx, options.organizationId, data)
      // a source that says nothing about divisions is not asked about services either
      if (said && result.problems.length === 0) {
        const cards = await fillSupplierServices(tx, options.organizationId, data.suppliers, options.names)
        result.notes.push(...cards.notes)
        result.changed += cards.filled
        services = cards.filled
      }
      if (!options.apply || result.problems.length > 0) throw new RolledBack()
    })
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error
    return { ...result, applied: false, said, services }
  }
  return { ...result, applied: true, said, services }
}
