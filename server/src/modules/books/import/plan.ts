import type { EntryKind } from '../posting'
import { type ExportData, key, type LedgerRow } from './workbook'

// Turns the export's sheets into what Books must hold: the chart of accounts, the categories and one balanced entry
// per posting pair of the "General ledger" sheet. Pure: no database, and no name or code of its own. Every code and
// name comes from the export; what a control account is for comes from the key it has on the "Ledger codes" sheet.

// What each key of the "Ledger codes" sheet is for
const LEDGER_ROLES: Record<string, Role> = {
  c4192: 'client_money',
  c58: 'transit',
  c11: 'opening',
  c455: 'partners',
  c4671: 'pass_through',
  des: 'design_fee',
  con: 'contracting_fee',
  pm: 'income',
  ptin: 'partners',
  misc: 'other_costs',
  sub: 'sub_consultants',
  bank: 'bank',
}
// Accounts of the partners share the first digits of the partners control code (its class in the chart)
const PARTNERS_CLASS_DIGITS = 3

type Role = 'money' | 'project_account' | 'client_money' | 'transit' | 'opening' | 'partners' | 'pass_through' | 'design_fee' | 'contracting_fee' | 'income' | 'other_costs' | 'sub_consultants' | 'bank' | 'expense'

export type AccountSpec = {
  code: string
  name: string
  kind: 'money' | 'project' | 'income' | 'expense' | 'partners' | 'pass_through' | 'equity' | 'clearing'
  money_type: 'cash' | 'wallet' | 'bank' | 'card' | null
  report_group: string | null
  // for the money account of a project: the project's name in the export
  project: string | null
  client: string | null
  feePercent: number | null
}
export type CategorySpec = { name: string; direction: 'in' | 'out'; code: string | null; site: boolean; fee: 'design' | 'contracting' | null }
export type EntrySpec = {
  source: string
  date: string
  kind: EntryKind
  cents: number
  description: string
  category: { direction: 'in' | 'out'; name: string } | null
  project: string | null
  who: string | null
  // the employee a salary line without a name is for: the one employee its description names
  employee: string | null
  // a line posted to a staff cost account: when it names somebody who is both an employee and a supplier, it is the
  // employee's (a salary), as the demo reads it
  staff: boolean
  // the demo shows this money on another account too: this copy is left out of the money lists
  mirror: boolean
  partner: string | null
  // on the partners' statements although it is not posted to a partners account (shared when no partner is named)
  forPartners: boolean
  feeCents: number | null
  // how the source itself read the line (null when it does not say): the name it gives it by category, how it
  // counted it in the year's money, and whether it is a line of the year's books or one typed after them
  sourceLabel: string | null
  sourceCounted: SourceCounted | null
  sourcePart: 'history' | 'typed' | 'calculated' | null
  // the source's own name for the line, and for a fee charged on a site cost the name of that site cost's line
  lineId: string | null
  feeOf: string | null
  // the construction division the source keeps on the line: its two digits, '' for "none", null when never chosen
  division: string | null
  lines: { code: string; debit: number; credit: number; project: string | null }[]
}
// on a company account: in, out or none. On a project's own account: the other five.
export const COMPANY_COUNTED = ['in', 'out', 'none'] as const
export const PROJECT_COUNTED = ['opening', 'received', 'paid_out', 'moved', 'put_back'] as const
export type SourceCounted = (typeof COMPANY_COUNTED)[number] | (typeof PROJECT_COUNTED)[number]
export type Plan = {
  accounts: AccountSpec[]
  categories: CategorySpec[]
  entries: EntrySpec[]
  // projects whose fees taken from site money count as design fees
  designProjects: string[]
  ledger: { rows: number; debit: number; credit: number }
  problems: string[]
  notes: string[]
}

// "09" -> '09', "none" -> '' (set to none), anything else -> null (never chosen)
const divisionSaid = (said: string) => (/^\d{2}$/.test(said) ? said : said === 'none' ? '' : null)
const moneyType = (name: string): AccountSpec['money_type'] => (/bank/i.test(name) ? 'bank' : /card/i.test(name) ? 'card' : /wallet|whish|omt|mobile/i.test(name) ? 'wallet' : 'cash')
const expenseGroup = (name: string) => (/salar|nssf|staff|payroll/i.test(name) ? 'staff' : /sub-?consultant/i.test(name) ? 'sub_consultants' : 'office')

export function buildPlan(data: ExportData): Plan {
  const problems: string[] = []
  const notes: string[] = []
  const accounts = new Map<string, AccountSpec>()
  const roles = new Map<string, Role>()
  const add = (code: string, role: Role, spec: Omit<AccountSpec, 'code'>) => {
    if (code === '' || accounts.has(code)) return
    accounts.set(code, { code, ...spec })
    roles.set(code, role)
  }
  const plain = { money_type: null, report_group: null, project: null, client: null, feePercent: null }

  for (const account of data.moneyAccounts) add(account.code, 'money', { ...plain, name: account.name, kind: 'money', money_type: moneyType(account.name) })
  for (const account of data.projectAccounts) add(account.code, 'project_account', { ...plain, name: account.name, kind: 'money', money_type: 'cash', project: account.name, client: account.client || null, feePercent: account.feePercent })
  const ledgerCode = (role: Role) => data.ledgerCodes.find((row) => LEDGER_ROLES[row.key] === role)?.code ?? null
  for (const row of data.ledgerCodes) {
    const role = LEDGER_ROLES[row.key]
    if (!role) {
      problems.push(`the "Ledger codes" sheet has the key "${row.key}", which the import does not know`)
      continue
    }
    const spec: Record<string, Pick<AccountSpec, 'kind' | 'report_group'>> = {
      client_money: { kind: 'project', report_group: null },
      transit: { kind: 'clearing', report_group: null },
      opening: { kind: 'equity', report_group: null },
      partners: { kind: 'partners', report_group: null },
      pass_through: { kind: 'pass_through', report_group: null },
      design_fee: { kind: 'income', report_group: 'fees' },
      contracting_fee: { kind: 'income', report_group: 'fees' },
      income: { kind: 'income', report_group: 'fees' },
      other_costs: { kind: 'expense', report_group: 'other_costs' },
      sub_consultants: { kind: 'expense', report_group: 'sub_consultants' },
      bank: { kind: 'expense', report_group: 'bank' },
    }
    add(row.code, role, { ...plain, name: row.name, ...spec[role] })
  }
  for (const role of ['client_money', 'opening'] as const) if (ledgerCode(role) === null) problems.push(`the "Ledger codes" sheet has no code for ${role === 'opening' ? 'opening balances' : 'client money held'}`)
  const partnersClass = (ledgerCode('partners') ?? '').slice(0, PARTNERS_CLASS_DIGITS)
  const isPartners = (code: string) => partnersClass !== '' && code.startsWith(partnersClass)
  const clientMoney = ledgerCode('client_money')

  // ---- the categories, and the accounts they post to ----
  const categories: CategorySpec[] = []
  for (const type of data.inTypes) {
    const site = key(type.code) === 'site' || type.code === clientMoney
    if (!site) add(type.code, isPartners(type.code) ? 'partners' : 'income', { ...plain, name: type.name, kind: isPartners(type.code) ? 'partners' : 'income', report_group: isPartners(type.code) ? null : 'other_income' })
    const role = roles.get(type.code)
    categories.push({ name: type.name, direction: 'in', code: site ? null : type.code, site, fee: role === 'design_fee' ? 'design' : role === 'contracting_fee' ? 'contracting' : null })
  }
  for (const category of data.outCategories) {
    const site = key(category.code) === 'site' || category.code === clientMoney
    if (!site) add(category.code, isPartners(category.code) ? 'partners' : 'expense', { ...plain, name: category.name, kind: isPartners(category.code) ? 'partners' : 'expense', report_group: isPartners(category.code) ? null : expenseGroup(category.name) })
    categories.push({ name: category.name, direction: 'out', code: site ? null : category.code, site, fee: null })
  }
  // the money of a project account always has its two site categories
  if (!categories.some((category) => category.direction === 'in' && category.site)) categories.push({ name: 'Client site money', direction: 'in', code: null, site: true, fee: null })
  if (!categories.some((category) => category.direction === 'out' && category.site)) categories.push({ name: 'Site cost', direction: 'out', code: null, site: true, fee: null })
  for (const partner of data.partners) if (partner.code !== '' && !accounts.has(partner.code) && data.ledger.some((row) => row.code === partner.code)) add(partner.code, 'partners', { ...plain, name: partner.name, kind: 'partners' })

  // ---- the ledger: every code must be explained by the sheets above ----
  const unknown = new Set<string>()
  for (const row of data.ledger) for (const code of [row.code, row.counterCode]) if (code !== '' && !accounts.has(code)) unknown.add(code)
  for (const code of unknown) problems.push(`the General ledger uses account code ${code}, which none of the sheets "Money accounts", "Project accounts", "Ledger codes", "Money-in types" or "Money-out categories" explains`)
  const ledger = { rows: data.ledger.length, debit: data.ledger.reduce((sum, row) => sum + row.debit, 0), credit: data.ledger.reduce((sum, row) => sum + row.credit, 0) }
  if (ledger.debit !== ledger.credit) problems.push(`the General ledger does not balance: debits ${ledger.debit / 100}, credits ${ledger.credit / 100}`)
  if (problems.length > 0) return { accounts: [...accounts.values()], categories, entries: [], designProjects: [], ledger, problems, notes }

  // ---- pair every debit row with its credit row ----
  const waiting = new Map<string, LedgerRow[]>()
  const pairs: { debit: LedgerRow; credit: LedgerRow }[] = []
  const pairKey = (row: LedgerRow, withDescription: boolean) => {
    const [debitCode, creditCode] = row.debit > 0 ? [row.code, row.counterCode] : [row.counterCode, row.code]
    return [row.date, debitCode, creditCode, row.debit + row.credit, withDescription ? row.description : ''].join('|')
  }
  let left = data.ledger
  for (const withDescription of [true, false]) {
    waiting.clear()
    const unpaired = new Set(left)
    for (const row of left) {
      const queue = waiting.get(pairKey(row, withDescription)) ?? []
      const other = queue.findIndex((candidate) => candidate.debit > 0 !== row.debit > 0)
      if (other < 0) {
        queue.push(row)
        waiting.set(pairKey(row, withDescription), queue)
        continue
      }
      const [match] = queue.splice(other, 1)
      pairs.push(row.debit > 0 ? { debit: row, credit: match } : { debit: match, credit: row })
      unpaired.delete(row)
      unpaired.delete(match)
    }
    left = [...unpaired]
  }
  for (const row of left.slice(0, 20)) problems.push(`General ledger row ${row.row} has no matching ${row.debit > 0 ? 'credit' : 'debit'} row (same date, amount and mirrored codes)`)
  if (left.length > 20) problems.push(`... and ${left.length - 20} more General ledger rows without a matching row`)
  pairs.sort((a, b) => a.debit.date.localeCompare(b.debit.date) || Math.min(a.debit.row, a.credit.row) - Math.min(b.debit.row, b.credit.row))

  // ---- how the demo itself read each line: a transfer, or money in / out ----
  const lineKinds = new Map<string, string>()
  for (const line of data.bookLines) lineKinds.set([line.accountId, line.date, line.cents, line.description].join('|'), line.kind)
  // how many lines the demo marks as shown on another account too, per line
  const mirrors = new Map<string, number>()
  for (const line of data.bookLines) if (line.mirror) mirrors.set([line.accountId, line.date, line.cents, line.description].join('|'), (mirrors.get([line.accountId, line.date, line.cents, line.description].join('|')) ?? 0) + 1)
  const isMirror = (row: LedgerRow) => {
    const line = [row.accountId, row.date, row.debit + row.credit, row.description].join('|')
    const left = mirrors.get(line) ?? 0
    if (left > 0) mirrors.set(line, left - 1)
    return left > 0
  }
  // a salary line that names nobody is for the one employee whose name is in its description, as the demo reads it
  const words = (value: string) => ` ${value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
  // (by the full name; else by the first name, as long as it is the first name of one employee only)
  const firstName = (name: string) => words(name).trim().split(' ')[0] ?? ''
  const employeesNamed = (description: string) => {
    const named = data.employees.filter((employee) => employee.name.trim() !== '' && words(description).includes(words(employee.name)))
    if (named.length > 0) return named
    return data.employees.filter((employee) => firstName(employee.name) !== '' && words(description).includes(` ${firstName(employee.name)} `) && data.employees.filter((other) => firstName(other.name) === firstName(employee.name)).length === 1)
  }
  const unnamedStaff: string[] = []
  const namedStaff: string[] = []
  const typedKinds = new Map<string, Set<string>>()
  for (const entry of data.typedEntries) typedKinds.set(`${entry.date}|${entry.cents}`, (typedKinds.get(`${entry.date}|${entry.cents}`) ?? new Set()).add(entry.kind))
  const readAs = (row: LedgerRow) => {
    const line = lineKinds.get([row.accountId, row.date, row.debit + row.credit, row.description].join('|'))
    if (line) return line
    const typed = typedKinds.get(`${row.date}|${row.debit + row.credit}`)
    return typed && typed.size === 1 ? [...typed][0] : null
  }
  // The lines of the partners' statements, grouped per account, day and description. A line shared by the partners
  // is there once per partner, with its share and a longer description that starts with the ledger's.
  const partnerGroups = new Map<string, { description: string; cents: number; partners: Set<string>; used: boolean }[]>()
  for (const line of data.partnerLines) {
    const groups = partnerGroups.get(`${line.accountId}|${line.date}`) ?? []
    let group = groups.find((candidate) => candidate.description === line.description && !candidate.partners.has(line.partner))
    if (!group) {
      group = { description: line.description, cents: 0, partners: new Set(), used: false }
      groups.push(group)
    }
    group.cents += Math.abs(line.cents)
    group.partners.add(line.partner)
    partnerGroups.set(`${line.accountId}|${line.date}`, groups)
  }
  const partnersOf = (row: LedgerRow) => {
    const groups = partnerGroups.get(`${row.accountId}|${row.date}`) ?? []
    const fits = (group: (typeof groups)[number]) => !group.used && group.cents === row.debit + row.credit
    const group = groups.find((candidate) => fits(candidate) && candidate.description === row.description) ?? groups.find((candidate) => fits(candidate) && candidate.description.startsWith(row.description))
    if (group) group.used = true
    return group ?? null
  }
  const projectOfAccount = new Map([...data.projectAccounts.map((account) => [account.code, account.name] as const)])
  const projectOfAccountId = new Map(data.projectAccounts.map((account) => [account.id, account.name]))
  const categoryFor = (direction: 'in' | 'out', code: string, site: boolean) => {
    const found = categories.find((category) => category.direction === direction && (site ? category.site : category.code === code))
    return found ? { direction, name: found.name } : null
  }
  const isMoney = (role: Role | undefined) => role === 'money' || role === 'project_account'
  const isFeeIncome = (role: Role | undefined) => role === 'design_fee' || role === 'contracting_fee'

  const entries: EntrySpec[] = []
  const designProjects = new Set<string>()
  // lines the source counts in the year's money otherwise than Books would on its own
  const countedOtherwise: string[] = []
  const badCounted = new Set<string>()
  for (const { debit, credit } of pairs) {
    const [debitRole, creditRole] = [roles.get(debit.code), roles.get(credit.code)]
    const cents = debit.debit
    // the project: the project account's own, else the one the ledger names
    const accountProject = projectOfAccount.get(debit.code) ?? projectOfAccount.get(credit.code) ?? projectOfAccountId.get(debit.accountId) ?? null
    const project = accountProject ?? (debit.project || credit.project || null)
    const read = readAs(debit)
    let kind: EntryKind
    let category: EntrySpec['category'] = null
    let feeCents: number | null = null
    if (debit.opening || credit.opening || debitRole === 'opening' || creditRole === 'opening') kind = 'opening'
    else if (debitRole === 'client_money' && isFeeIncome(creditRole)) {
      // a fee charged on a site cost: income when charged, the cash stays in the project account
      kind = 'fee_adjust'
      feeCents = cents
    } else if (isFeeIncome(debitRole) && creditRole === 'client_money') kind = 'fee_adjust'
    else if (isMoney(debitRole) && isMoney(creditRole)) kind = 'transfer'
    else if (read === 'tr' || ((debitRole === 'transit' || creditRole === 'transit') && read === null)) {
      kind = isMoney(debitRole) && isFeeIncome(creditRole) ? 'fee_from_site' : 'transfer'
      if (kind === 'fee_from_site') {
        category = categoryFor('in', credit.code, false)
        if (creditRole === 'design_fee' && project) designProjects.add(project)
      }
    } else if (isMoney(debitRole)) {
      kind = 'money_in'
      category = categoryFor('in', credit.code, debitRole === 'project_account' && creditRole === 'client_money')
    } else if (isMoney(creditRole)) {
      kind = 'money_out'
      category = categoryFor('out', debit.code, creditRole === 'project_account' && debitRole === 'client_money')
    } else kind = 'correction'

    const partnerLine = kind === 'money_in' || kind === 'money_out' ? partnersOf(debit) : null
    // A line on a project's own account or on client money held belongs to that account's project. A line on an
    // income, cost or passed-on account carries the project the ledger names, as an entry typed in Books does (so
    // the per-project report sees its fees). The company's own money, transit, openings and partners carry none.
    const NO_PROJECT: (Role | undefined)[] = ['money', 'transit', 'opening', 'partners']
    const lineProject = (role: Role | undefined) => (role === 'client_money' || role === 'project_account' ? accountProject : NO_PROJECT.includes(role) ? null : project)
    const who = debit.who || credit.who || null
    let employee: string | null = null
    if (kind === 'money_out' && who === null && accounts.get(debit.code)?.report_group === 'staff') {
      const named = employeesNamed(debit.description)
      if (named.length === 1) {
        employee = named[0].name
        namedStaff.push(`row ${debit.row} to ${employee}`)
      } else unnamedStaff.push(`row ${debit.row} (${named.length === 0 ? 'its description names no employee' : `its description names ${named.map((row) => row.name).join(' and ')}`})`)
    }
    // ---- how the source itself read the line ----
    const moneyRole = isMoney(debitRole) ? debitRole : isMoney(creditRole) ? creditRole : undefined
    const said = debit.counted || credit.counted
    let sourceCounted: SourceCounted | null = null
    if (said !== '' && kind !== 'opening') {
      const allowed: readonly string[] = moneyRole === 'money' ? COMPANY_COUNTED : moneyRole === 'project_account' ? PROJECT_COUNTED : []
      if (allowed.includes(said)) sourceCounted = said as SourceCounted
      else badCounted.add(`row ${debit.row} ("${said}")`)
    }
    if (moneyRole === 'money' && sourceCounted !== null) {
      // Books on its own: money in and money out on a company account, unless the line goes through money in transit
      const transit = debitRole === 'transit' || creditRole === 'transit'
      const own = transit ? 'none' : kind === 'money_in' || kind === 'fee_from_site' ? 'in' : kind === 'money_out' ? 'out' : 'none'
      if (own !== sourceCounted) countedOtherwise.push(`row ${debit.row} (${debit.date}, ${(cents / 100).toFixed(2)}: ${sourceCounted === 'none' ? 'not counted' : `money ${sourceCounted}`})`)
    }
    const part = debit.part || credit.part
    entries.push({
      sourceLabel: debit.label || credit.label || null,
      sourceCounted,
      sourcePart: part === 'history' || part === 'typed' || part === 'calculated' ? part : null,
      lineId: debit.line || credit.line || null,
      feeOf: feeCents !== null ? debit.feeOf || credit.feeOf || null : null,
      division: kind === 'money_out' ? divisionSaid(debit.division || credit.division) : null,
      source: `General ledger rows ${debit.row} and ${credit.row}${debit.type ? `: ${debit.type}` : ''}`.slice(0, 300),
      date: debit.date,
      kind,
      cents,
      description: (debit.description || debit.type || 'Imported line').slice(0, 500),
      category,
      project,
      who,
      employee,
      staff: kind === 'money_out' && accounts.get(debit.code)?.report_group === 'staff',
      mirror: (kind === 'money_in' || kind === 'money_out') && isMirror(debit),
      partner: partnerLine && partnerLine.partners.size === 1 ? [...partnerLine.partners][0] : null,
      forPartners: partnerLine !== null,
      feeCents,
      lines: [
        { code: debit.code, debit: cents, credit: 0, project: lineProject(debitRole) },
        { code: credit.code, debit: 0, credit: cents, project: lineProject(creditRole) },
      ],
    })
    if ((debitRole === 'client_money' || creditRole === 'client_money') && accountProject === null) problems.push(`General ledger row ${debit.row} moves client money, but its account id is not a project account`)
  }
  if (badCounted.size > 0) problems.push(`the "counted" column of the General ledger must be ${COMPANY_COUNTED.join(', ')} on a company account and ${PROJECT_COUNTED.join(', ')} on a project's account: ${[...badCounted].slice(0, 10).join(', ')}`)
  if (countedOtherwise.length > 0) notes.push(`${countedOtherwise.length} line(s) are counted in the year's money in and money out as the imported books count them, not as Books would on its own: General ledger ${countedOtherwise.join(', ')}`)
  const unplaced = [...partnerGroups.values()].flat().filter((group) => !group.used).length
  if (unplaced > 0) notes.push(`${unplaced} line(s) of the "Partner lines" sheet match no money line of the General ledger`)
  const unplacedMirrors = [...mirrors.values()].reduce((sum, left) => sum + left, 0)
  if (unplacedMirrors > 0) notes.push(`${unplacedMirrors} line(s) the "2026 book lines" sheet marks as shown on another account too match no money line of the General ledger`)
  if (namedStaff.length > 0) notes.push(`${namedStaff.length} salary line(s) without a name were given to the employee their description names: General ledger ${namedStaff.join(', ')}`)
  if (unnamedStaff.length > 0) notes.push(`ASK: ${unnamedStaff.length} salary line(s) name nobody and could not be given to one employee: General ledger ${unnamedStaff.join(', ')}. They are loaded without an employee`)
  const uncategorised = entries.filter((entry) => (entry.kind === 'money_in' || entry.kind === 'money_out') && entry.category === null).length
  if (uncategorised > 0) notes.push(`${uncategorised} money lines post to an account that no money-in type or money-out category names: they are loaded without a category`)
  return { accounts: [...accounts.values()], categories, entries, designProjects: [...designProjects], ledger, problems, notes }
}
