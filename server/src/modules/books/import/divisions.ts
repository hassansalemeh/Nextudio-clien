import type { Prisma } from '../../../generated/prisma/client'
import { prisma } from '../../../db'
import { type ExportData, key, parseExport, type Sheets } from './workbook'

// Construction divisions: the two facts that are the company's own and never in the code.
//   - which project accounts sort their site costs by division ("Project accounts", optional column "by division")
//   - who is left without a division ("Source facts", the fact "division unassigned": names separated by commas)
// The import writes them with everything else. Books that were loaded before the divisions existed get them with
// `import-books --divisions`, which writes these two facts and nothing else: no line is read or written again.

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

class RolledBack extends Error {}

// Only the two facts above, for books that are already loaded. Without `apply` everything is rolled back.
export async function runDivisionFacts(exportBook: Sheets, options: { organizationId: string; apply: boolean }): Promise<DivisionFacts & { applied: boolean; said: boolean }> {
  const { data } = parseExport(exportBook)
  const said = data.projectAccounts.some((account) => account.byDivision !== null) || data.divisionUnassigned !== null
  let result: DivisionFacts = { notes: [], problems: [], accounts: 0, changed: 0 }
  try {
    await prisma.$transaction(async (tx) => {
      result = await applyDivisionFacts(tx, options.organizationId, data)
      if (!options.apply || result.problems.length > 0) throw new RolledBack()
    })
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error
    return { ...result, applied: false, said }
  }
  return { ...result, applied: true, said }
}
