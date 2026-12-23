import type { AccountSheet, SheetLine } from './workbook'
import { usd } from './workbook'

// Turns the workbook's account sheets into balanced entries, using the mapping file. Pure: no database.
//
// Each sheet is the statement of one Books account. A company sheet (the safe, Whish, a bank, a card) is a money
// account: money in debits it. A project sheet is the client's money held for that project: money in credits the
// project account, and the cash itself sits in that project's own site cash box unless the same event also appears
// on a company sheet. One event written on two sheets (a transfer, client money that arrived in the bank, a fee
// taken from site money) is found by pairing: same amount, at most 3 days apart. It becomes one entry.

export type AccountDef = { code: string; name: string; kind: string; money_type?: string | null; report_group?: string | null; project_id?: string | null }

export type Rule =
  // not a movement of money (allowed only where it changes no balance)
  | { skip: true }
  // an opening balance written as a dated line
  | { opening: true }
  // the other side is this account (income, cost, partners, money passed on)
  | { post: string; category?: string }
  // project sheets: cash received or paid at the site itself
  | { site: true; category?: string }
  // the same event is on another sheet. fee: the income account, when the two sides are a fee taken from (or put
  // back into) site money. else: 'site' lets a project line with no partner be cash at the site.
  | { pair: string; fee?: string; else?: 'site'; category?: string }

export type SheetMapping =
  | { account: AccountDef }
  | { project_id: string; account: AccountDef; cash_account: AccountDef }
  | { check: true }
  | { ignore: true }

export type CategoryDef = { name: string; direction: 'in' | 'out'; account?: string; to_project_account?: boolean; needs_project?: boolean; records_payment?: boolean }

export type Mapping = {
  // the name of this import; a second import with the same name is refused
  label: string
  year: number
  // the date the opening balances are posted on (the day before the first line)
  opening_date: string
  equity_account: AccountDef
  accounts: AccountDef[]
  categories?: CategoryDef[]
  sheets: Record<string, SheetMapping>
  // "Sheet name|label" first, then "label". The label is a sheet's Category or Type; an empty one is "(blank)".
  rules: Record<string, Rule>
  // the project written on a company sheet's line: its project id, or null for the office (no project)
  projects: Record<string, string | null>
  who?: Record<string, { supplier_id?: string; supplier_name?: string; employee_id?: string; client_id?: string }>
  // "Sheet name!row": the date of a line the sheet left undated
  dates?: Record<string, string>
  export?: {
    fee_rates?: Record<string, string>
    // a supplier's id, or "create" to add it
    suppliers?: Record<string, string>
    employees?: Record<string, string>
    open_invoices?: Record<string, { client_id?: string; project_id?: string }>
  }
  checks?: {
    labelled?: { sheet: string; label_column: number; amount_column: number; rows: Record<string, { accounts?: string[]; figure?: string }> }[]
    by_project?: { sheet: string; project_column: number; columns: Record<string, string>; projects?: Record<string, string> }[]
    line_lists?: { sheet: string; amount_column: string; from: { sheets: string[]; direction: 'in' | 'out'; labels?: string[] } }[]
  }
}

export type PlannedLine = { account: string; debit?: number; credit?: number; project_id?: string | null }
export type PlannedEntry = {
  source: string
  date: string
  kind: 'money_in' | 'money_out' | 'transfer' | 'fee_from_site' | 'fee_adjust' | 'opening'
  cents: number
  description: string
  category: string | null
  project_id: string | null
  who: { supplier_id?: string; supplier_name?: string; employee_id?: string; client_id?: string } | null
  counterparty_name: string | null
  reference: string | null
  lines: PlannedLine[]
}

export type Plan = {
  entries: PlannedEntry[]
  // every account the entries post to, by code
  accounts: AccountDef[]
  // what each sheet's account must hold once everything is posted
  closing: { sheet: string; account: string; cents: number }[]
  // the sum of the opening balances posted against equity (credit positive)
  equityCents: number
  // anything that stops the import: labels with no rule, lines with no date, sides with no partner, sheets that do not add up
  problems: string[]
  notes: string[]
  // every line of every account sheet, for the checks that compare line lists
  lines: (SheetLine & { rule: Rule | null })[]
}

export const PAIR_DAYS = 3
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86400000)
const amount = (cents: number) => Math.abs(cents) / 100

type Side = { line: SheetLine; date: string; rule: Extract<Rule, { pair: string }>; isProject: boolean; account: string; cash: string | null; projectId: string | null }

export function buildPlan(sheets: AccountSheet[], mapping: Mapping, sheetNames: string[]): Plan {
  const problems: string[] = []
  const notes: string[] = []
  const entries: PlannedEntry[] = []
  const closing: Plan['closing'] = []
  const allLines: Plan['lines'] = []
  const accounts = new Map<string, AccountDef>()
  const sides: Side[] = []
  let equityCents = 0

  const declare = (def: AccountDef, where: string) => {
    const known = accounts.get(def.code)
    if (known && (known.kind !== def.kind || known.name !== def.name)) problems.push(`account code ${def.code} is described two different ways (${where})`)
    accounts.set(def.code, known ?? def)
  }
  declare({ ...mapping.equity_account, kind: 'equity' }, 'equity_account')
  for (const def of mapping.accounts) declare(def, 'accounts')
  const equity = mapping.equity_account.code

  for (const name of sheetNames) if (!mapping.sheets[name]) problems.push(`sheet "${name}" is not in the mapping (say which account it is, or mark it "check" or "ignore")`)
  for (const name of Object.keys(mapping.sheets)) if (!sheetNames.includes(name)) problems.push(`the mapping names a sheet "${name}" that is not in the workbook`)

  const unmapped = { rules: new Map<string, number>(), projects: new Map<string, number>() }
  const count = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)
  const who = (line: SheetLine) => (line.who && mapping.who?.[line.who]) || null
  const header = (line: SheetLine, date: string, rule: { category?: string }, projectId: string | null) => ({
    date,
    description: line.description.slice(0, 500),
    category: rule.category ?? null,
    project_id: projectId,
    who: who(line),
    counterparty_name: who(line) ? null : line.who,
    reference: line.reference,
  })

  for (const sheet of sheets) {
    const target = mapping.sheets[sheet.sheet]
    if (!target || 'ignore' in target || 'check' in target) {
      if (target && 'check' in target) problems.push(`sheet "${sheet.sheet}" is an account sheet (it has lines and a balance) and cannot be only a "check" sheet`)
      continue
    }
    for (const problem of sheet.problems) problems.push(`sheet "${sheet.sheet}": ${problem}`)
    const isProject = 'project_id' in target
    declare({ ...target.account, kind: isProject ? 'project' : 'money', project_id: isProject ? target.project_id : null }, `sheet "${sheet.sheet}"`)
    if (isProject) declare({ ...target.cash_account, kind: 'money', money_type: target.cash_account.money_type ?? 'cash', project_id: target.project_id }, `sheet "${sheet.sheet}" cash_account`)
    const account = target.account.code
    const cash = isProject ? target.cash_account.code : null
    const sheetProject = isProject ? target.project_id : null
    closing.push({ sheet: sheet.sheet, account, cents: sheet.closingCents })

    // An opening balance is posted against Opening Balance Equity. For a project it is two things at once: cash
    // in the site's box, and the same amount owed to the client; both go through equity so each account opens right.
    const opening = (cents: number, date: string, source: string) => {
      if (cents === 0) return
      const value = amount(cents)
      const up = cents > 0
      const lines: PlannedLine[] = isProject
        ? [
            { account: cash!, [up ? 'debit' : 'credit']: value },
            { account: equity, [up ? 'credit' : 'debit']: value },
            { account: equity, [up ? 'debit' : 'credit']: value },
            { account, [up ? 'credit' : 'debit']: value, project_id: sheetProject },
          ]
        : [
            { account, [up ? 'debit' : 'credit']: value },
            { account: equity, [up ? 'credit' : 'debit']: value },
          ]
      if (!isProject) equityCents += cents
      entries.push({ source, date, kind: 'opening', cents: Math.abs(cents), description: 'Opening balance', category: null, project_id: sheetProject, who: null, counterparty_name: null, reference: null, lines })
    }
    opening(sheet.openingCents, mapping.opening_date, `${sheet.sheet}!opening`)

    for (const line of sheet.lines) {
      const source = `${line.sheet}!${line.row}`
      const rule = mapping.rules[`${line.sheet}|${line.label}`] ?? mapping.rules[line.label] ?? null
      allLines.push({ ...line, rule })
      const date = line.date ?? mapping.dates?.[source] ?? null
      if (!rule) {
        count(unmapped.rules, `${isProject ? 'project sheet' : 'company sheet'} label "${line.label}"`)
        continue
      }
      if (!date) {
        problems.push(`${source} has no date (give it one under "dates")`)
        continue
      }
      let projectId = sheetProject
      if (!isProject && line.project !== null) {
        if (!(line.project in mapping.projects)) {
          count(unmapped.projects, line.project)
          continue
        }
        projectId = mapping.projects[line.project]
      }
      const value = amount(line.cents)
      const isIn = line.cents > 0
      if ('skip' in rule) {
        problems.push(`${source} moves ${usd(Math.abs(line.cents))} but its label "${line.label}" is marked skip, so the sheet's balance could not be reached`)
      } else if ('opening' in rule) {
        opening(line.cents, date, source)
      } else if ('post' in rule) {
        if (!accounts.has(rule.post)) {
          problems.push(`the rule for "${line.label}" posts to account ${rule.post}, which is not under "accounts"`)
          continue
        }
        const other = accounts.get(rule.post)!
        if (isProject && other.kind !== 'income') {
          problems.push(`${source}: on a project sheet "post" is only for a fee kept with no cash moving (an income account). Use "site" or "pair"`)
          continue
        }
        entries.push({
          source,
          ...header(line, date, rule, projectId),
          kind: isProject ? 'fee_from_site' : isIn ? 'money_in' : 'money_out',
          cents: Math.abs(line.cents),
          lines: isProject
            ? [{ account, [isIn ? 'credit' : 'debit']: value, project_id: projectId }, { account: rule.post, [isIn ? 'debit' : 'credit']: value, project_id: projectId }]
            : [{ account, [isIn ? 'debit' : 'credit']: value }, { account: rule.post, [isIn ? 'credit' : 'debit']: value, project_id: projectId }],
        })
      } else if ('site' in rule) {
        if (!isProject) {
          problems.push(`${source}: "site" is only for project sheets`)
          continue
        }
        entries.push(siteEntry(line, date, rule, account, cash!, projectId, header(line, date, rule, projectId)))
      } else {
        sides.push({ line, date, rule, isProject, account, cash, projectId })
      }
    }
  }

  // ---- pairing: one event written on two sheets ----
  const groups = new Map<string, Side[]>()
  for (const side of sides) groups.set(side.rule.pair, [...(groups.get(side.rule.pair) ?? []), side])
  for (const [group, members] of groups) {
    const candidates: { a: Side; b: Side; distance: number }[] = []
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const [a, b] = [members[i], members[j]]
        if (a.line.sheet === b.line.sheet || Math.abs(a.line.cents) !== Math.abs(b.line.cents)) continue
        const distance = Math.abs(dayNumber(a.date) - dayNumber(b.date))
        if (distance > PAIR_DAYS) continue
        const sameDirection = a.line.cents > 0 === b.line.cents > 0
        if (a.isProject === b.isProject) {
          // two company sheets: money left one and arrived in the other. Two project sheets are not paired.
          if (a.isProject || sameDirection) continue
        } else {
          const [company, project] = a.isProject ? [b, a] : [a, b]
          if (company.projectId !== null && company.projectId !== project.projectId) continue
          // opposite directions (in on the company sheet, out on the project sheet) is a fee: it needs its income account
          if (!sameDirection && !(company.rule.fee ?? project.rule.fee)) continue
        }
        candidates.push({ a, b, distance })
      }
    }
    candidates.sort((x, y) => x.distance - y.distance || x.a.line.row - y.a.line.row || x.b.line.row - y.b.line.row)
    const used = new Set<Side>()
    for (const { a, b } of candidates) {
      if (used.has(a) || used.has(b)) continue
      used.add(a)
      used.add(b)
      entries.push(pairedEntry(a, b, header))
    }
    for (const side of members) {
      if (used.has(side)) continue
      if (side.isProject && side.rule.else === 'site') {
        entries.push(siteEntry(side.line, side.date, side.rule, side.account, side.cash!, side.projectId, header(side.line, side.date, side.rule, side.projectId)))
      } else {
        problems.push(`${side.line.sheet}!${side.line.row} (${side.date}, ${usd(Math.abs(side.line.cents))} ${side.line.cents > 0 ? 'in' : 'out'}, "${side.line.label}") has no matching line on another sheet in pair group "${group}"`)
      }
    }
  }

  for (const [label, times] of unmapped.rules) problems.push(`no rule for ${label} (${times} line${times === 1 ? '' : 's'})`)
  for (const [label, times] of unmapped.projects) problems.push(`project label "${label}" is not under "projects" (${times} line${times === 1 ? '' : 's'}); give its project id, or null for the office`)
  for (const fee of sides.map((side) => side.rule.fee).filter((code): code is string => !!code)) {
    if (accounts.get(fee)?.kind !== 'income') problems.push(`a pair rule names fee account ${fee}, which is not an income account under "accounts"`)
  }
  const unknownWho = new Set(allLines.filter((line) => line.who && !mapping.who?.[line.who]).map((line) => line.who))
  if (unknownWho.size > 0) notes.push(`${unknownWho.size} name(s) in the "who" columns are not linked to a supplier, employee or client; they are kept as typed names`)

  entries.sort((x, y) => x.date.localeCompare(y.date))
  return { entries, accounts: [...accounts.values()], closing, equityCents, problems: [...new Set(problems)], notes, lines: allLines }
}

type Header = Pick<PlannedEntry, 'date' | 'description' | 'category' | 'project_id' | 'who' | 'counterparty_name' | 'reference'>

// Cash received or paid at the site: the project's cash box against the client's money held
function siteEntry(line: SheetLine, date: string, rule: { category?: string }, account: string, cash: string, projectId: string | null, head: Header): PlannedEntry {
  const value = amount(line.cents)
  const isIn = line.cents > 0
  return {
    source: `${line.sheet}!${line.row}`,
    ...head,
    kind: isIn ? 'money_in' : 'money_out',
    cents: Math.abs(line.cents),
    lines: [
      { account: cash, [isIn ? 'debit' : 'credit']: value },
      { account, [isIn ? 'credit' : 'debit']: value, project_id: projectId },
    ],
  }
}

function pairedEntry(a: Side, b: Side, header: (line: SheetLine, date: string, rule: { category?: string }, projectId: string | null) => Header): PlannedEntry {
  const value = amount(a.line.cents)
  const source = `${a.line.sheet}!${a.line.row}+${b.line.sheet}!${b.line.row}`
  if (!a.isProject && !b.isProject) {
    const [from, to] = a.line.cents < 0 ? [a, b] : [b, a]
    return {
      source,
      ...header(from.line, from.date, from.rule, null),
      kind: 'transfer',
      cents: Math.abs(a.line.cents),
      lines: [{ account: to.account, debit: value }, { account: from.account, credit: value }],
    }
  }
  const [company, project] = a.isProject ? [b, a] : [a, b]
  const companyIn = company.line.cents > 0
  const projectIn = project.line.cents > 0
  const head = header(company.line, company.date, { category: company.rule.category ?? project.rule.category }, project.projectId)
  if (companyIn === projectIn) {
    // the client's money came into (or a site cost was paid from) a company account
    return {
      source,
      ...head,
      kind: companyIn ? 'money_in' : 'money_out',
      cents: Math.abs(a.line.cents),
      lines: [
        { account: company.account, [companyIn ? 'debit' : 'credit']: value },
        { account: project.account, [companyIn ? 'credit' : 'debit']: value, project_id: project.projectId },
      ],
    }
  }
  // A fee taken from site money: the client's money held goes down and becomes income, and the cash moves from
  // the site's box to the company account. Put back, it is the same four lines the other way round.
  const fee = (company.rule.fee ?? project.rule.fee)!
  return {
    source,
    ...head,
    kind: 'fee_from_site',
    cents: Math.abs(a.line.cents),
    lines: [
      { account: project.account, [companyIn ? 'debit' : 'credit']: value, project_id: project.projectId },
      { account: fee, [companyIn ? 'credit' : 'debit']: value, project_id: project.projectId },
      { account: company.account, [companyIn ? 'debit' : 'credit']: value },
      { account: project.cash!, [companyIn ? 'credit' : 'debit']: value },
    ],
  }
}
