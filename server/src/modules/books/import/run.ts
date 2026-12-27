import type { Prisma } from '../../../generated/prisma/client'
import { prisma } from '../../../db'
import { dateInput, dateOnly, fromCents } from '../books.shared'
import { isDivision } from '../divisions'
import { postEntry } from '../posting'
import { type CheckRow, computeChecks, customerChecks } from './checks'
import { type ClientMap, settledClients } from './clientMap'
import { applyDivisionFacts, fillSupplierServices } from './divisions'
import { type ImportExtras, loadDemoReceipts, type LoadedReceipts, saveNextNumbers } from './extras'
import { type CancelledPayment, invoiceChecks, type InvoiceNumberDecisions, loadedInvoiceNumbers, loadInvoices, type MergedInvoice } from './invoices'
import { applyLedgerDecisions, type LedgerDecisions } from './ledgerDecisions'
import { buildPlan, type Plan } from './plan'
import { mapKey, type ProjectMap, settledNames } from './projectMap'
import { type ExportData, key, parseExport, parseProjectOverview, type Sheets } from './workbook'

// Loads the export of the admin's demo into Books, once per company: the chart of accounts, the categories, the
// suppliers, the partners, the fee rates, the company details and every posting of its "General ledger" sheet.
//
// - Without `apply` it changes nothing: it loads everything inside a transaction, runs every check, and rolls back.
// - With `apply` it is all or nothing: one transaction, kept only if every required check passes.
// - A second load with the same label is refused.
// - Only after a load that passed its checks are the books locked through the lock date and Site Accounts archived.
// It never reads or changes Site Accounts data, and never adds an employee by itself (they are added by hand first,
// or the import is asked to add them).

// The optional file kept with the admin's files: names of the export that differ from the names in the app
export type NameMap = {
  // export project name -> the app's project name, or null for "no project"
  projects?: Record<string, string | null>
  // export employee name -> the app's employee name
  employees?: Record<string, string>
  // export supplier name -> the app's supplier name, for a supplier the app already has under another spelling
  suppliers?: Record<string, string>
}

export type ImportOptions = {
  organizationId: string
  // everything up to and including this day is locked history afterwards; later lines stay open
  lockedThrough: string
  label: string
  apply: boolean
  // add the projects (and their clients) the export names and the app does not have
  createMissingProjects?: boolean
  names?: NameMap
  // the project map (see projectMap.ts): every project name goes through it, and missing projects are added with
  // their official name. Any open question in it stops the import.
  projectMap?: ProjectMap
  // give the app's own projects their official name (asked for explicitly, never by default)
  renameProjects?: boolean
  // ONLY for a demo on a throw-away database: names the map has not settled go to one project of this name
  unmappedProject?: string
  // ONLY for a demo on a throw-away database: load what still waits for the admin's decision (two invoices that
  // share a number, a project on the cards of two customers, an open line of the client map). The real import
  // refuses, and decides nothing by itself.
  allowPending?: boolean
  // the client map (see clientMap.ts): every client name goes through it, so that a client the app already has
  // under another spelling is never added twice. Any open question in it stops the import.
  clientMap?: ClientMap
  // the admin's decision for every number two invoices of the export share (see invoices.ts)
  invoiceNumbers?: InvoiceNumberDecisions
  // the app's user (id) who cancels the app's payments that the books replace on an invoice both have
  cancelledBy?: string | null
  // the admin's decisions about single lines of the ledger (see ledgerDecisions.ts)
  ledgerDecisions?: LedgerDecisions
  // the admin's workbook (not the export): only its "Projects overview" sheet is read, for the project types
  workbook?: Sheets
  // what the demo holds besides its books (see extras.ts): its saved receipts, numbering and signature, loaded in
  // the same transaction; and whether the employees the app does not have are added
  extras?: ImportExtras
}

export type ImportResult = {
  applied: boolean
  // true when the books would be (or were) loaded with every required check passing
  ok: boolean
  problems: string[]
  notes: string[]
  checks: CheckRow[]
  counts: { postings: number; entries: number; accounts: number; categories: number; suppliers_added: number; projects_added: number; projects_renamed?: number; partners: number; fee_rates: number; invoices?: number; customers?: number; customers_added?: number; project_types?: number; employees_added?: number }
  // the demo's saved receipts, when the import was given them
  receipts?: LoadedReceipts
  // the invoices the app already had that became one with an invoice of the books, and the app's payments on them
  // that the import cancels (in a dry run: would cancel)
  invoicesMerged?: MergedInvoice[]
  paymentsCancelled?: CancelledPayment[]
}

const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))

// Everything that can be worked out, and refused, without a database
export function prepare(exportBook: Sheets, options: Pick<ImportOptions, 'lockedThrough' | 'ledgerDecisions'>): { plan: Plan; data: ExportData; problems: string[] } {
  const { data, problems } = parseExport(exportBook)
  // the admin's decisions change the ledger first, so that the plan and every check read one ledger
  const decided = problems.length === 0 && options.ledgerDecisions ? applyLedgerDecisions(data, options.ledgerDecisions) : { problems: options.ledgerDecisions?.problems ?? [], notes: [] }
  problems.push(...decided.problems)
  if (!isDate(options.lockedThrough)) problems.push('the lock date must be a date like 2026-01-31')
  if (problems.length > 0) return { plan: { accounts: [], categories: [], entries: [], designProjects: [], ledger: { rows: 0, debit: 0, credit: 0 }, problems, notes: [] }, data, problems }
  const plan = buildPlan(data)
  plan.notes.unshift(...decided.notes)
  return { plan, data, problems: [...new Set([...problems, ...plan.problems])] }
}

const emptyCounts = (plan: Plan) => ({ postings: plan.ledger.rows, entries: plan.entries.length, accounts: plan.accounts.length, categories: plan.categories.length, suppliers_added: 0, projects_added: 0, partners: 0, fee_rates: 0 })

// the notes of the "Screen notes" sheet that a screen shows inside one of its sentences
const SCREEN_NOTES = ['partners shared lines', 'cash flow accounts']

// how the export writes a project's type -> how Books keeps it
const PROJECT_TYPES: Record<string, 'design' | 'contracting' | 'design_build' | 'project_management'> = {
  design: 'design',
  contracting: 'contracting',
  'design & build': 'design_build',
  'design and build': 'design_build',
  'design + contracting': 'design_build',
  'project management': 'project_management',
}
// the workbook's "Projects overview" is read more strictly: only these four types, written exactly so
const WORKBOOK_TYPES: Record<string, 'design' | 'contracting' | 'design_build' | 'project_management'> = {
  design: 'design',
  contracting: 'contracting',
  'design & build': 'design_build',
  'project management': 'project_management',
}

class RolledBack extends Error {
  constructor(public result: ImportResult) {
    super('rolled back')
  }
}

export async function runImport(exportBook: Sheets, options: ImportOptions): Promise<ImportResult> {
  const { plan, data, problems } = prepare(exportBook, options)
  const result: ImportResult = { applied: false, ok: false, problems, notes: [...plan.notes], checks: [], counts: emptyCounts(plan) }
  if (problems.length > 0) return result

  const org = BigInt(options.organizationId)
  if (!(await prisma.organizations.findUnique({ where: { id: org }, select: { id: true } }))) return { ...result, problems: ['this company does not exist'] }
  if (await prisma.books_import_batches.findFirst({ where: { organization_id: org, label: options.label }, select: { id: true } })) {
    return { ...result, problems: [`an import named "${options.label}" was already loaded for this company`] }
  }
  try {
    await prisma.$transaction((tx) => load(tx, plan, data, options, result), { timeout: 30 * 60 * 1000, maxWait: 60 * 1000 })
    return { ...result, applied: true, ok: true }
  } catch (error) {
    if (error instanceof RolledBack) return error.result
    throw error
  }
}

async function load(tx: Prisma.TransactionClient, plan: Plan, data: ExportData, options: ImportOptions, result: ImportResult) {
  const organizationId = options.organizationId
  const org = BigInt(organizationId)
  const problems: string[] = []
  const stop = () => {
    throw new RolledBack({ ...result, problems: [...new Set(problems)] })
  }
  // lets this one transaction write into the months that are, or are about to be, locked
  await tx.$executeRawUnsafe("SET LOCAL books.import_in_progress = 'on'")

  // ---- projects and clients: matched by name, added only when asked ----
  const projectIds = new Map<string, string | null>()
  const projects = await tx.projects.findMany({ where: { organization_id: org }, select: { id: true, name: true } })
  const clients = await tx.clients.findMany({ where: { organization_id: org }, select: { id: true, name: true } })

  // ---- customers: the app's clients, each with its own code. A customer who is also a supplier keeps one card of
  // each: nothing here reads or changes the suppliers. What the app already says about a client is never changed. ----
  // With the client map every client name of the export means one customer card, and a card is one client of the
  // app: the client the map names, else a client of exactly the card's name, else (action create) a new one.
  const lenient = options.allowPending === true
  const strictClients = options.clientMap !== undefined && !lenient && data.customers !== null
  const settledMap = options.clientMap ? settledClients(options.clientMap) : null
  // everything that still waits for the admin, in whichever file, is said at once and before anything is loaded
  if (options.projectMap && !(options.unmappedProject !== undefined && options.unmappedProject !== '')) problems.push(...options.projectMap.problems)
  if (options.invoiceNumbers && !lenient) problems.push(...options.invoiceNumbers.problems)
  if (strictClients) {
    problems.push(...options.clientMap!.problems)
    const cardNames = new Set(data.customers!.map((row) => mapKey(row.name)))
    for (const row of options.clientMap!.rows) if (row.official !== '' && !cardNames.has(mapKey(row.official))) problems.push(`client map line ${row.line}: "${row.official}" is not a name of the export's "Customers" sheet`)
  }
  if (problems.length > 0) stop()
  // the app's client of each customer card
  const cardClient = new Map<string, bigint>()
  if (data.customers) {
    const codes = new Map<string, string>()
    const seenNames = new Set<string>()
    for (const row of data.customers) {
      if (row.name === '') problems.push(`Customers row ${row.row}: a customer needs a name`)
      else if (seenNames.has(key(row.name))) problems.push(`Customers row ${row.row}: "${row.name}" is on the sheet twice`)
      else if (row.code !== '' && codes.has(row.code)) problems.push(`Customers row ${row.row}: the code ${row.code} is already used by "${codes.get(row.code)}"`)
      seenNames.add(key(row.name))
      if (row.code !== '' && !codes.has(row.code)) codes.set(row.code, row.name)
    }
    if (problems.length > 0) stop()
    const select = { id: true, name: true, contact_name: true, email: true, phone: true, address: true } as const
    const cards = await tx.clients.findMany({ where: { organization_id: org }, select })
    let known = 0
    let added = 0
    const notAdded: string[] = []
    const usedBy = new Map<string, string>()
    for (const row of data.customers) {
      const live = settledMap?.liveOf.get(mapKey(row.name))
      let card = live === undefined ? undefined : cards.find((client) => mapKey(client.name) === mapKey(live))
      if (live !== undefined && !card && strictClients) {
        problems.push(`the client map says the customer "${row.name}" is in the app as "${live}", but the app has no such client`)
        continue
      }
      if (strictClients && !settledMap!.cardOf.has(mapKey(row.name))) {
        problems.push(`the customer "${row.name}" of the export is not in the client map: add a line for it`)
        continue
      }
      if (!card) card = cards.find((client) => key(client.name) === key(row.name))
      if (!card && !(strictClients ? settledMap!.toCreate.has(mapKey(row.name)) : options.createMissingProjects)) {
        notAdded.push(row.name)
        continue
      }
      if (card && usedBy.has(card.id.toString())) {
        problems.push(`the customers "${usedBy.get(card.id.toString())}" and "${row.name}" would be the same client of the app ("${card.name}"): a client has one customer code`)
        continue
      }
      if (!card) {
        card = await tx.clients.create({ data: { organization_id: org, name: row.name, contact_name: row.contact || null, email: row.email || null, phone: row.phone || null, address: row.address || null }, select })
        cards.push(card)
        clients.push({ id: card.id, name: card.name })
        added++
      } else {
        const fill = { contact_name: card.contact_name || row.contact || null, email: card.email || row.email || null, phone: card.phone || row.phone || null, address: card.address || row.address || null }
        if (fill.contact_name !== card.contact_name || fill.email !== card.email || fill.phone !== card.phone || fill.address !== card.address) await tx.clients.updateMany({ where: { organization_id: org, id: card.id }, data: fill })
      }
      known++
      usedBy.set(card.id.toString(), row.name)
      cardClient.set(mapKey(row.name), card.id)
      const details = await tx.books_customer_details.findUnique({ where: { client_id: card.id } })
      if (!details) await tx.books_customer_details.create({ data: { client_id: card.id, organization_id: org, code: row.code || null } })
      else if (!details.code && row.code !== '') await tx.books_customer_details.update({ where: { client_id: card.id }, data: { code: row.code } })
    }
    result.counts.customers = known
    result.counts.customers_added = added
    if (notAdded.length > 0 && strictClients) problems.push(`${notAdded.length} customer(s) of the client map have no client in the app: ${notAdded.map((name) => `"${name}"`).join(', ')}. Name the app's client in live_app_client, or set the action create`)
    else if (notAdded.length > 0) problems.push(`${notAdded.length} customer(s) of the export are not clients of the app: ${notAdded.map((name) => `"${name}"`).join(', ')}. Add them on the Clients page, or run with --create-missing-projects`)
  }
  // the app's client of a client name of the export: the client of its customer card
  const clientIdOf = (name: string): bigint | undefined => cardClient.get(mapKey(settledMap?.cardOf.get(mapKey(name)) ?? name))
  // the client of a project is the customer whose card names the project, when exactly one does. A project on the
  // cards of two customers waits for the admin (answered in the client map with a project_client line): the real
  // import refuses, and chooses neither.
  const cardsOf = new Map<string, string[]>()
  const spelled = new Map<string, string>()
  for (const row of data.customers ?? []) {
    for (const project of row.projects) {
      cardsOf.set(key(project), [...(cardsOf.get(key(project)) ?? []), row.name])
      spelled.set(key(project), project)
    }
  }
  for (const [project, names] of cardsOf) {
    if (names.length < 2 || settledMap?.projectClient.has(mapKey(project))) continue
    const cards = names.map((name) => `${data.customers!.find((row) => row.name === name)?.code ?? ''} "${name}"`.trim()).join(' and ')
    const waiting = `PENDING: the project "${spelled.get(project)}" is named on the cards of two customers (${cards}), and the admin has not said which one is its client`
    if (lenient) result.notes.push(`${waiting}; here its client is taken from "Projects and clients"`)
    else problems.push(`${waiting}. Answer in the client map with a line: name_in_files = the project, official_name = the customer, action = project_client`)
  }
  const clientOf = new Map<string, string>([
    ...data.invoices.filter((invoice) => invoice.project !== '' && invoice.client !== '').map((invoice) => [key(invoice.project), invoice.client] as const),
    ...data.projects.map((row) => [key(row.project), row.client] as const),
    ...plan.accounts.filter((account) => account.project && account.client).map((account) => [key(account.project!), account.client!] as const),
    ...[...cardsOf.entries()].filter(([, names]) => names.length === 1).map(([project, names]) => [project, names[0]] as const),
    ...[...(settledMap?.projectClient ?? [])].map(([project, card]) => [project, card] as const),
  ])
  const wanted = [...new Set([...plan.accounts.map((account) => account.project), ...plan.entries.map((entry) => entry.project), ...data.invoices.map((invoice) => invoice.project)].filter((name): name is string => name !== null && name !== ''))]
  const missingProjects: string[] = []
  // the app's project of each official (or, without a project map, each mapped) name
  const officialIds = new Map<string, bigint>()
  const addProject = async (name: string, clientName: string | undefined) => {
    let clientId = clientName === undefined ? undefined : clientIdOf(clientName)
    if (clientId === undefined && strictClients && clientName !== undefined) {
      problems.push(`the client "${clientName}" of the project "${name}" is not in the client map: add a line for it`)
      return null
    }
    if (clientId === undefined) {
      // without a client map: a client of that name, added when missing. A project the export gives no client
      // gets a client of its own name.
      let client = clients.find((row) => key(row.name) === key(clientName ?? name))
      if (!client) {
        client = await tx.clients.create({ data: { organization_id: org, name: clientName ?? name }, select: { id: true, name: true } })
        clients.push(client)
        if (clientName === undefined) result.notes.push(`the project "${name}" has no client in the export: a client of the same name was added with it`)
      }
      clientId = client.id
    }
    const added = await tx.projects.create({ data: { organization_id: org, client_id: clientId, name }, select: { id: true, name: true } })
    projects.push(added)
    result.counts.projects_added++
    return added
  }
  if (options.projectMap) {
    // ---- with the project map: every name becomes its official project ----
    const map = options.projectMap
    const demo = options.unmappedProject !== undefined && options.unmappedProject !== ''
    if (!demo) problems.push(...map.problems)
    const official = new Set(data.projects.map((row) => row.project))
    if (!demo) for (const row of map.rows) if (row.official !== '' && !official.has(row.official)) problems.push(`project map line ${row.line}: "${row.official}" is not a name of the export's "Projects and clients" sheet`)
    if (problems.length > 0) stop()
    const officialOf = settledNames(map)
    const liveOf = new Map(map.rows.filter((row) => row.official !== '' && row.live !== '').map((row) => [row.official, row.live] as const))
    const renamed = new Set(map.rows.filter((row) => row.action === 'rename_live').map((row) => row.official))
    const resolved = new Map<string, { id: bigint; name: string }>()
    const projectFor = async (name: string, from: string) => {
      const known = resolved.get(name)
      if (known) return known
      const live = liveOf.get(name)
      const same = projects.filter((project) => mapKey(project.name) === mapKey(name) || (live !== undefined && mapKey(project.name) === mapKey(live)))
      if (same.length > 1) {
        problems.push(`the app has ${same.length} projects for "${name}" (${same.map((project) => `"${project.name}"`).join(', ')}): keep one before the import`)
        return null
      }
      let found: { id: bigint; name: string } | undefined = same[0]
      if (!found && renamed.has(name) && !demo) {
        problems.push(`the project map says "${name}" is in the app as "${live}", but the app has no such project`)
        return null
      }
      if (!found) {
        const added = await addProject(name, clientOf.get(key(name)) || clientOf.get(key(from)) || undefined)
        if (!added) return null
        found = added
      } else if (found.name !== name && options.renameProjects) {
        await tx.projects.updateMany({ where: { organization_id: org, id: found.id }, data: { name } })
        found.name = name
        result.counts.projects_renamed = (result.counts.projects_renamed ?? 0) + 1
      } else if (found.name !== name) result.notes.push(`the app's project "${found.name}" keeps its name; run with --rename-projects to name it "${name}"`)
      resolved.set(name, found)
      officialIds.set(mapKey(name), found.id)
      return found
    }
    for (const name of wanted) {
      const mapped = officialOf.get(mapKey(name)) ?? (demo ? options.unmappedProject! : undefined)
      if (mapped === undefined || (demo && !official.has(mapped) && mapped !== options.unmappedProject)) {
        if (!demo) problems.push(`the project name "${name}" of the export is not in the project map: add a line for it`)
        if (!demo) continue
      }
      const found = await projectFor(demo && mapped !== undefined && !official.has(mapped) ? options.unmappedProject! : mapped!, name)
      if (found) projectIds.set(name, found.id.toString())
    }
    // official projects the files never name are still wanted in the app
    if (demo) for (const row of data.projects) await projectFor(row.project, row.project)
    if (!demo) {
      for (const row of map.rows) if (row.official !== '' && (row.action === 'create' || row.action === 'rename_live')) await projectFor(row.official, row.official)
      const others = projects.filter((project) => !official.has(project.name))
      if (others.length > 0) result.notes.push(`${others.length} project(s) of the app do not have an official name: ${others.map((project) => `"${project.name}"`).join(', ')}`)
    }
  }
  for (const name of options.projectMap ? [] : wanted) {
    const mapped = options.names?.projects && name in options.names.projects ? options.names.projects[name] : name
    if (mapped === null) {
      projectIds.set(name, null)
      continue
    }
    let found = projects.find((project) => key(project.name) === key(mapped))
    if (!found && options.createMissingProjects) found = (await addProject(mapped, clientOf.get(key(name)) || undefined)) ?? undefined
    if (found) projectIds.set(name, found.id.toString())
    else missingProjects.push(name)
    if (found) officialIds.set(mapKey(mapped), found.id)
  }
  if (missingProjects.length > 0) {
    problems.push(
      `${missingProjects.length} project(s) of the export are not in the app: ${missingProjects.map((name) => `"${name}"`).join(', ')}. Add them, name them in the map file (to a project of the app, or null for no project), or run with --create-missing-projects`
    )
  }
  for (const account of plan.accounts) if (account.project && projectIds.get(account.project) === null) problems.push(`the project account ${account.code} needs a project: "${account.project}" cannot be mapped to null`)

  // ---- the projects on each customer's card, in the card's own order. A project named on two cards is listed on
  // both; which of the two is its client in the app is decided above (or waits for the admin) ----
  const projectOfCard = (name: string): bigint | undefined => {
    const direct = projectIds.get(name)
    if (direct) return BigInt(direct)
    return officialIds.get(mapKey(name)) ?? projects.find((project) => key(project.name) === key(name))?.id
  }
  let cardProjectsMissing = 0
  for (const row of data.customers ?? []) {
    const clientId = cardClient.get(mapKey(row.name))
    if (clientId === undefined) continue
    let position = (await tx.books_customer_projects.aggregate({ where: { client_id: clientId }, _max: { position: true } }))._max.position ?? 0
    for (const name of row.projects) {
      const projectId = projectOfCard(name)
      if (projectId === undefined) {
        cardProjectsMissing++
        continue
      }
      if (await tx.books_customer_projects.findUnique({ where: { client_id_project_id: { client_id: clientId, project_id: projectId } } })) continue
      await tx.books_customer_projects.create({ data: { client_id: clientId, project_id: projectId, organization_id: org, position: ++position } })
    }
  }
  if (cardProjectsMissing > 0) result.notes.push(`${cardProjectsMissing} project name(s) on the customers' cards are not projects of the app: they are not listed on those cards`)

  // ---- employees are never added here, unless asked: then with the role and the salary their card says ----
  const employees = await tx.employees.findMany({ where: { organization_id: org }, select: { id: true, full_name: true } })
  const employeeIds = new Map<string, string>()
  for (const employee of data.employees) {
    const mapped = options.names?.employees?.[employee.name] ?? employee.name
    let found = employees.find((row) => key(row.full_name) === key(mapped))
    if (!found && options.extras?.addMissingEmployees && mapped === employee.name && employee.name !== '') {
      found = await tx.employees.create({ data: { organization_id: org, full_name: employee.name, position: employee.role || '', monthly_salary: (employee.salary || 0) / 100 }, select: { id: true, full_name: true } })
      employees.push(found)
      result.counts.employees_added = (result.counts.employees_added ?? 0) + 1
      result.notes.push(`the employee "${employee.name}" was not in the app: added`)
    }
    if (found) employeeIds.set(key(employee.name), found.id.toString())
    else problems.push(`employee "${employee.name}" of the export is not in the app: add the employee first, name the app's employee in the map file, or run with --add-missing-employees`)
  }
  if (problems.length > 0) stop()

  // ---- the chart of accounts: used as it is when the code exists, added when it does not ----
  const accountIds = new Map<string, string>()
  const existing = await tx.books_accounts.findMany({ where: { organization_id: org }, select: { id: true, code: true, kind: true, project_id: true, is_active: true } })
  for (const account of plan.accounts) {
    const found = existing.find((row) => key(row.code) === key(account.code))
    const projectId = account.project ? (projectIds.get(account.project) ?? null) : null
    if (found) {
      if (found.kind !== account.kind) problems.push(`account ${account.code} is already in Books as "${found.kind}", but the export uses it as "${account.kind}"`)
      else if ((found.project_id?.toString() ?? null) !== projectId) problems.push(`account ${account.code} is already in Books for another project`)
      else if (!found.is_active) problems.push(`account ${account.code} is switched off in Books`)
      accountIds.set(account.code, found.id.toString())
      continue
    }
    const single = account.kind === 'project' || account.kind === 'clearing' ? existing.find((row) => row.kind === account.kind) : undefined
    if (single) {
      problems.push(`Books already has account ${single.code} for ${account.kind === 'project' ? 'client money held' : 'money in transit'}, and the export uses ${account.code}: change the code of that account in Books first`)
      continue
    }
    const created = await tx.books_accounts.create({
      data: { organization_id: org, code: account.code, name: account.name || account.code, kind: account.kind, money_type: account.money_type, report_group: account.report_group, project_id: projectId === null ? null : BigInt(projectId) },
      select: { id: true },
    })
    accountIds.set(account.code, created.id.toString())
  }
  if (problems.length > 0) stop()
  // clients' money the source states is in one of the company's accounts: kept as stated (never changed when the
  // account already states one)
  for (const account of data.moneyAccounts) {
    if (account.kept === null) continue
    const id = BigInt(accountIds.get(account.code)!)
    const now = await tx.books_accounts.findUniqueOrThrow({ where: { id }, select: { clients_money_kept: true } })
    if (now.clients_money_kept === null) await tx.books_accounts.update({ where: { id }, data: { clients_money_kept: account.kept / 100 } })
    result.notes.push(`${(account.kept / 100).toFixed(2)} in ${account.code} ${account.name} is stated as clients' money kept there: it is taken off the company's own money as stated, not worked out from the lines`)
  }

  // the few words the source keeps with an account (never changed when the account already has a note)
  for (const account of [...data.moneyAccounts, ...data.projectAccounts]) {
    if (!account.note || !accountIds.has(account.code)) continue
    await tx.books_accounts.updateMany({ where: { id: BigInt(accountIds.get(account.code)!), organization_id: org, note: null }, data: { note: account.note.slice(0, 500) } })
  }

  // client money of a project that the source states is still in one of the company's accounts (never changed when
  // the project's account already states it)
  for (const account of data.projectAccounts) {
    if (account.keptElsewhere === null || account.keptElsewhere <= 0 || !accountIds.has(account.code)) continue
    const holder = data.moneyAccounts.find((one) => one.name.trim().toLowerCase() === account.keptIn.trim().toLowerCase())
    if (!holder || !accountIds.has(holder.code)) {
      result.notes.push(`${account.name}: the account "${account.keptIn}" said to still hold ${(account.keptElsewhere / 100).toFixed(2)} of its client money is not one of the company's accounts: not kept`)
      continue
    }
    await tx.books_accounts.updateMany({
      where: { id: BigInt(accountIds.get(account.code)!), organization_id: org, kept_elsewhere: null },
      data: { kept_elsewhere: account.keptElsewhere / 100, kept_in_account_id: BigInt(accountIds.get(holder.code)!), kept_label: account.keptLabel.slice(0, 100) || null },
    })
  }

  // the accounts whose site costs the source sorts by construction division, and who it leaves without one
  const divisions = await applyDivisionFacts(tx, organizationId, data)
  const divisionCodes = new Set(data.projectAccounts.filter((account) => account.byDivision === true).map((account) => account.code))
  result.notes.push(...divisions.notes)
  problems.push(...divisions.problems)

  // the statement sheet of an account, as the source's workbook has it (a sheet Books already keeps stays)
  for (const sheet of data.accountSheets) {
    const accountId = accountIds.get(sheet.code)
    if (!accountId || sheet.rows.length === 0) continue
    await tx.books_account_sheets.upsert({ where: { organization_id_account_id: { organization_id: org, account_id: BigInt(accountId) } }, create: { organization_id: org, account_id: BigInt(accountId), rows: sheet.rows }, update: {} })
  }

  // ---- the categories ----
  const categories = await tx.books_categories.findMany({ where: { organization_id: org }, select: { id: true, name: true, direction: true, position: true } })
  const categoryIds = new Map(categories.map((category) => [`${category.direction}|${key(category.name)}`, category.id]))
  let position = categories.reduce((highest, category) => Math.max(highest, category.position), 0)
  for (const category of plan.categories) {
    const name = `${category.direction}|${key(category.name)}`
    if (categoryIds.has(name)) continue
    const created = await tx.books_categories.create({
      data: {
        organization_id: org,
        name: category.name,
        direction: category.direction,
        account_id: category.site ? null : BigInt(accountIds.get(category.code!)!),
        to_project_account: category.site,
        needs_project: category.site || category.fee !== null,
        records_payment: category.direction === 'in' && category.fee !== null,
        position: ++position,
      },
      select: { id: true },
    })
    categoryIds.set(name, created.id)
  }
  // which categories the automatic fee and the fees taken from site money post to
  const feeCategory = (fee: 'design' | 'contracting') => {
    const found = plan.categories.find((category) => category.fee === fee)
    return found ? (categoryIds.get(`in|${key(found.name)}`) ?? null) : null
  }
  const settings = await tx.books_settings.findUnique({ where: { organization_id: org } })
  // the admin's own words that the screens show inside their sentences (a note Books already has is kept)
  for (const note of data.screenNotes) {
    if (!SCREEN_NOTES.includes(note.key)) continue
    await tx.books_screen_notes.upsert({ where: { organization_id_key: { organization_id: org, key: note.key } }, create: { organization_id: org, key: note.key, text: note.text.slice(0, 500) }, update: {} })
  }
  await tx.books_settings.upsert({
    where: { organization_id: org },
    create: { organization_id: org, contracting_fee_category_id: feeCategory('contracting'), design_fee_category_id: feeCategory('design') },
    update: { contracting_fee_category_id: settings?.contracting_fee_category_id ?? feeCategory('contracting'), design_fee_category_id: settings?.design_fee_category_id ?? feeCategory('design') },
  })

  // ---- suppliers (with their code, service and email) and monthly service providers ----
  const suppliers = await tx.suppliers.findMany({ where: { organization_id: org }, select: { id: true, name: true } })
  const supplierIds = new Map(suppliers.map((supplier) => [key(supplier.name), supplier.id]))
  // a supplier the map file names under the app's spelling is that supplier of the app, never a second one; two
  // suppliers of the books cannot be one supplier of the app (a supplier has one code)
  const supplierOfApp = new Map<string, string>()
  for (const [name, live] of Object.entries(options.names?.suppliers ?? {})) {
    const found = supplierIds.get(key(live))
    if (!data.suppliers.some((row) => key(row.name) === key(name)) && !data.providers.some((row) => key(row.name) === key(name))) problems.push(`the map file names the supplier "${name}", which the books do not have`)
    else if (!found) problems.push(`the map file says the supplier "${name}" is in the app as "${live}", but the app has no such supplier`)
    else if (supplierOfApp.has(found.toString())) problems.push(`the suppliers "${supplierOfApp.get(found.toString())}" and "${name}" would be the same supplier of the app ("${live}"): a supplier has one code`)
    else if (key(name) !== key(live) && supplierIds.has(key(name))) problems.push(`the map file says the supplier "${name}" is in the app as "${live}", but the app also has a supplier named "${name}"`)
    else {
      supplierOfApp.set(found.toString(), name)
      supplierIds.set(key(name), found)
    }
  }
  if (problems.length > 0) stop()
  const supplier = async (name: string, trade: string) => {
    const found = supplierIds.get(key(name))
    if (found) return found
    const created = await tx.suppliers.create({ data: { organization_id: org, name, trade: trade || null }, select: { id: true } })
    supplierIds.set(key(name), created.id)
    result.counts.suppliers_added++
    return created.id
  }
  for (const row of data.suppliers) {
    if (row.name === '') continue
    const id = await supplier(row.name, row.service)
    const details = await tx.books_supplier_details.findUnique({ where: { supplier_id: id } })
    // a card of the imported books: what the app already says about the supplier is never changed
    if (!details) await tx.books_supplier_details.create({ data: { supplier_id: id, organization_id: org, code: row.code || null, email: row.email || null, origin: 'import' } })
    else await tx.books_supplier_details.update({ where: { supplier_id: id }, data: { code: details.code ?? (row.code || null), email: details.email ?? (row.email || null), origin: details.origin ?? 'import' } })
    if (row.phone !== '' || row.note !== '') {
      const shared = await tx.suppliers.findFirst({ where: { organization_id: org, id }, select: { phone: true, notes: true } })
      await tx.suppliers.updateMany({ where: { organization_id: org, id }, data: { phone: shared?.phone || row.phone || null, notes: shared?.notes || row.note || null } })
    }
  }
  // a supplier the app already had keeps its card; where the card says no service, the books' own is written on it
  // (the construction divisions read it first)
  result.notes.push(...(await fillSupplierServices(tx, organizationId, data.suppliers, options.names?.suppliers)).notes)
  for (const row of data.providers) {
    if (row.name === '') continue
    // a provider keeps the service of its supplier card; what it does every month is said apart
    const id = await supplier(row.name, row.service)
    const monthly = { is_monthly_provider: true, monthly_amount: row.monthly > 0 ? fromCents(row.monthly) : null, category_id: categoryIds.get(`out|${key(row.category)}`) ?? null, monthly_service: row.service || null }
    await tx.books_supplier_details.upsert({ where: { supplier_id: id }, create: { supplier_id: id, organization_id: org, origin: 'import', ...monthly }, update: monthly })
  }

  // ---- what the imported books say about each employee: the code, and the card when it holds anything ----
  for (const employee of data.employees) {
    const id = employeeIds.get(key(employee.name))
    if (!id) continue
    const status = ['Active', 'On leave', 'Left'].find((name) => key(name) === key(employee.status)) ?? null
    const start = /^\d{4}-\d{2}-\d{2}$/.test(employee.start) ? new Date(`${employee.start}T00:00:00Z`) : null
    const card = { code: employee.code || null, status, start_date: start, phone: employee.phone || null, nssf_number: employee.nssf || null }
    const details = await tx.books_employee_details.findUnique({ where: { employee_id: BigInt(id) } })
    if (!details) await tx.books_employee_details.create({ data: { employee_id: BigInt(id), organization_id: org, origin: 'import', ...card } })
    else await tx.books_employee_details.update({ where: { employee_id: BigInt(id) }, data: { code: details.code ?? card.code, status: details.status ?? card.status, start_date: details.start_date ?? card.start_date, phone: details.phone ?? card.phone, nssf_number: details.nssf_number ?? card.nssf_number, origin: details.origin ?? 'import' } })
  }
  if (data.waveCustomers !== null && Number.isFinite(data.waveCustomers)) {
    await tx.books_settings.upsert({ where: { organization_id: org }, create: { organization_id: org, wave_customers: data.waveCustomers }, update: { wave_customers: data.waveCustomers } })
  }

  // ---- partners, in the export's order (the order decides who takes the odd cent of a shared line) ----
  const partners = await tx.books_partners.findMany({ where: { organization_id: org }, select: { id: true, name: true, position: true } })
  const partnerIds = new Map(partners.map((partner) => [key(partner.name), partner.id.toString()]))
  let partnerPosition = partners.reduce((highest, partner) => Math.max(highest, partner.position), 0)
  for (const partner of data.partners) {
    if (partner.name === '' || partnerIds.has(key(partner.name))) continue
    const created = await tx.books_partners.create({ data: { organization_id: org, name: partner.name, code: partner.code || null, position: ++partnerPosition }, select: { id: true } })
    partnerIds.set(key(partner.name), created.id.toString())
  }
  result.counts.partners = partnerIds.size

  // ---- fee rates, and which projects' fees count as design fees ----
  for (const account of plan.accounts) {
    const projectId = account.project ? projectIds.get(account.project) : null
    if (!projectId || account.feePercent === null) continue
    if (account.feePercent < 0 || account.feePercent > 100) {
      problems.push(`the fee rate of "${account.project}" is not between 0 and 100`)
      continue
    }
    await tx.projects.updateMany({ where: { organization_id: org, id: BigInt(projectId) }, data: { nextudio_share_percent: account.feePercent } })
    result.counts.fee_rates++
  }
  for (const name of plan.designProjects) {
    const projectId = projectIds.get(name)
    if (!projectId) continue
    await tx.books_project_settings.upsert({
      where: { organization_id_project_id: { organization_id: org, project_id: BigInt(projectId) } },
      create: { organization_id: org, project_id: BigInt(projectId), fees_count_as: 'design' },
      update: { fees_count_as: 'design' },
    })
  }
  // ---- the type (and fee rate) of the projects that say one: the projects added in the demo ----
  // a project by a name of the files: through the project map when there is one, else by its name in the app
  const officialOf = options.projectMap ? settledNames(options.projectMap) : new Map<string, string>()
  const projectOf = (name: string) => {
    const id = officialIds.get(mapKey(officialOf.get(mapKey(name)) ?? name))
    return id === undefined ? projects.find((entry) => mapKey(entry.name) === mapKey(name)) : projects.find((entry) => entry.id === id)
  }
  // ---- the place of each project in the lists of projects: the order the books list them in ----
  // (a project that has a place keeps it; one the books do not list comes after, as it was made)
  const placed = new Set<bigint>()
  for (const row of data.projects) {
    const project = projectOf(row.project)
    if (!project || placed.has(project.id)) continue
    const where = { organization_id_project_id: { organization_id: org, project_id: project.id } }
    const current = await tx.books_project_settings.findUnique({ where, select: { position: true } })
    if (current?.position === null || current === null) await tx.books_project_settings.upsert({ where, create: { organization_id: org, project_id: project.id, position: placed.size }, update: { position: placed.size } })
    placed.add(project.id)
  }
  for (const row of data.projectTypes) {
    const project = projectOf(row.project)
    if (!project) continue
    const type = PROJECT_TYPES[key(row.type)]
    if (row.type !== '' && !type) {
      problems.push(`the project "${row.project}" has a type the import does not know: "${row.type}"`)
      continue
    }
    if (row.feePercent !== null && (row.feePercent < 0 || row.feePercent > 100)) problems.push(`the fee rate of "${row.project}" is not between 0 and 100`)
    else if (row.feePercent !== null) await tx.projects.updateMany({ where: { organization_id: org, id: project.id }, data: { nextudio_share_percent: row.feePercent } })
    if (!type) continue
    await tx.books_project_settings.upsert({
      where: { organization_id_project_id: { organization_id: org, project_id: project.id } },
      create: { organization_id: org, project_id: project.id, project_type: type, fees_count_as: type === 'design' ? 'design' : 'contracting' },
      update: { project_type: type },
    })
  }
  // ---- the type of every other project: from the "Projects overview" sheet of the admin's workbook, and only a
  // type that is exactly one of the four. A project that already has a type keeps it; anything else stays empty
  // and is listed. ----
  if (options.workbook) {
    const overview = parseProjectOverview(options.workbook)
    problems.push(...overview.problems)
    const other: string[] = []
    const notProjects: string[] = []
    let typed = 0
    let kept = 0
    for (const row of overview.rows) {
      const project = projectOf(row.project)
      const type = WORKBOOK_TYPES[mapKey(row.type)]
      if (!project) {
        if (row.type !== '') notProjects.push(`"${row.project}" (${row.type})`)
        continue
      }
      if (!type) {
        other.push(`"${row.project}": ${row.type === '' ? 'no type' : `"${row.type}"`}`)
        continue
      }
      const where = { organization_id_project_id: { organization_id: org, project_id: project.id } }
      const current = await tx.books_project_settings.findUnique({ where, select: { project_type: true } })
      if (current?.project_type) {
        kept++
        continue
      }
      await tx.books_project_settings.upsert({ where, create: { organization_id: org, project_id: project.id, project_type: type, fees_count_as: type === 'design' ? 'design' : 'contracting' }, update: { project_type: type } })
      typed++
    }
    result.counts.project_types = typed
    const withType = new Set((await tx.books_project_settings.findMany({ where: { organization_id: org, project_type: { not: null } }, select: { project_id: true } })).map((row) => row.project_id.toString()))
    const without = data.projects.filter((row) => {
      const project = projectOf(row.project)
      return project !== undefined && !withType.has(project.id.toString())
    })
    result.notes.push(`project types from the workbook's "Projects overview": ${typed} set${kept > 0 ? `, ${kept} project(s) already had a type and kept it` : ''}`)
    if (other.length > 0) result.notes.push(`left without a type, because the workbook's type is not exactly Design, Contracting, Design & build or Project management: ${other.join(', ')}`)
    if (notProjects.length > 0) result.notes.push(`rows of "Projects overview" that are not projects: ${notProjects.join(', ')}`)
    if (without.length > 0) result.notes.push(`${without.length} project(s) still have no type: ${without.map((row) => `"${row.project}"`).join(', ')}`)
  }

  // ---- company details, kept as they are when already typed in settings ----
  const company = data.company
  const address = Object.keys(company)
    .filter((field) => field.startsWith('address'))
    .sort()
    .map((field) => company[field])
    .filter((line) => line !== '')
    .join('\n')
  const bank = Object.keys(company).find((field) => field.startsWith('bank details'))
  const details = {
    name: company['name'] || null,
    address: address || null,
    phone: company['phone'] || null,
    mobile: company['mobile'] || null,
    website: company['website'] || null,
    vat_number: company['vat number'] || null,
    footer: company['footer'] || null,
    bank_details: (bank ? company[bank] : '') || null,
  }
  if (!(await tx.books_company_details.findUnique({ where: { organization_id: org } })) && Object.values(details).some((value) => value !== null)) {
    await tx.books_company_details.create({ data: { organization_id: org, ...details, original: details } })
  }
  if (problems.length > 0) stop()

  const batch = await tx.books_import_batches.create({ data: { organization_id: org, label: options.label, checked_totals: [] }, select: { id: true, applied_at: true } })

  // ---- the postings ----
  // a fee charged on a site cost points to that site cost (so the money-out list shows the fee next to its payment)
  const siteCostOfLine = new Map<string, string>()
  for (const entry of plan.entries) {
    const who = entry.who ? key(entry.who) : null
    // a salary line is the employee's, also when a supplier has the same name
    const salaryOf = entry.staff && who ? (employeeIds.get(who) ?? null) : null
    const supplierId = who && salaryOf === null ? (supplierIds.get(who)?.toString() ?? null) : null
    const employeeId = entry.employee ? (employeeIds.get(key(entry.employee)) ?? null) : who && supplierId === null ? (employeeIds.get(who) ?? null) : null
    const posted = await postEntry(
      tx,
      organizationId,
      {
        entry_date: entry.date,
        kind: entry.kind,
        parent_entry_id: entry.feeOf ? (siteCostOfLine.get(entry.feeOf) ?? null) : null,
        amount: entry.cents / 100,
        description: entry.description,
        category_id: entry.category ? (categoryIds.get(`${entry.category.direction}|${key(entry.category.name)}`)?.toString() ?? null) : null,
        project_id: entry.project ? (projectIds.get(entry.project) ?? null) : null,
        supplier_id: supplierId,
        employee_id: employeeId,
        counterparty_name: supplierId === null && employeeId === null ? entry.who : null,
        partner_id: entry.partner ? (partnerIds.get(key(entry.partner)) ?? null) : null,
        for_partners: entry.forPartners,
        is_mirror: entry.mirror,
        fee_amount: entry.feeCents === null ? null : entry.feeCents / 100,
        import_batch_id: batch.id.toString(),
        import_source: entry.source,
        source_label: entry.sourceLabel,
        source_counted: entry.sourceCounted,
        source_part: entry.sourcePart,
        source_line: entry.lineId ? entry.lineId.slice(0, 200) : null,
        division: entry.division !== null && (entry.division === '' ? entry.sourcePart === 'history' : isDivision(entry.division)) && divisionCodes.has(entry.lines[1].code) ? entry.division : null,
        created_by: null,
      },
      entry.lines.map((line) => ({ account_id: accountIds.get(line.code)!, debit: line.debit / 100, credit: line.credit / 100, project_id: line.project ? (projectIds.get(line.project) ?? null) : null })),
      // the lock is passed only for the history: a later line must fall in an open month like any other
      { loadingLockedHistory: entry.date <= options.lockedThrough }
    )
    if (entry.lineId && entry.kind === 'money_out') siteCostOfLine.set(entry.lineId, posted)
  }

  // ---- what the source's monthly figures hold on top of its lines ----
  for (const row of data.monthCorrections) {
    if (row.in === 0 && row.out === 0) continue
    await tx.books_month_corrections.create({ data: { organization_id: org, month: new Date(`${row.month}-01T00:00:00Z`), money_in: row.in / 100, money_out: row.out / 100, import_batch_id: batch.id } })
    result.notes.push(`${row.month}: the imported books state ${(row.in / 100).toFixed(2)} more money in and ${(row.out / 100).toFixed(2)} more money out than their lines add up to. Kept as that month's "small book corrections", as they show it`)
  }

  // ---- the invoices: into the app's own invoices, nothing posted ----
  const invoices = await loadInvoices(tx, organizationId, data, { lockedThrough: options.lockedThrough, createMissing: options.createMissingProjects === true, allowPending: options.allowPending === true, decisions: options.invoiceNumbers, clientIdOf, strictClients, cancelledBy: options.cancelledBy }, projectIds, problems, result.notes)
  result.counts.invoices = invoices.loaded
  result.invoicesMerged = invoices.merged
  result.paymentsCancelled = invoices.cancelled

  // ---- what the demo holds besides its books: its saved receipts and where its numbering stands ----
  if (options.extras?.receipts) {
    result.receipts = await loadDemoReceipts(tx, organizationId, options.extras.receipts, { savedSignature: options.extras.savedSignature, createdBy: options.extras.createdBy })
    for (const receipt of result.receipts.skipped) result.notes.push(`receipt ${receipt.number} was not made: ${receipt.reason}`)
  }
  if (options.extras?.nextNumbers) {
    const patterns = await saveNextNumbers(tx, organizationId, options.extras.nextNumbers)
    for (const document of ['invoice', 'estimate'] as const) if (patterns[document]) result.notes.push(`new ${document} numbers go on as ${patterns[document]!.pattern} from ${patterns[document]!.next_number}`)
  }

  // ---- the books must now say what the export says, or nothing is kept ----
  result.checks = [...(await computeChecks(tx, organizationId, plan, data, batch.id, options.names?.employees, options.names?.suppliers)), ...(await invoiceChecks(tx, organizationId, data, batch.applied_at)), ...(await customerChecks(tx, organizationId, data, await loadedInvoiceNumbers(tx, organizationId, data), batch.applied_at))]
  for (const check of result.checks) {
    if (check.ok) continue
    const lines = [`${check.check}: the export says ${check.workbook}, the books say ${check.books}`, ...(check.differences ?? []).slice(0, 15).map((difference) => `    ${difference}`)]
    if (check.required) problems.push(`check failed: ${lines.join('\n')}`)
    else result.notes.push(`to look at (not required): ${lines.join('\n')}`)
  }
  if (problems.length > 0) stop()
  if (!options.apply) throw new RolledBack({ ...result, ok: true })

  await tx.books_import_batches.update({ where: { id: batch.id }, data: { checked_totals: result.checks, checked_at: new Date() } })
  const current = await tx.organizations.findUniqueOrThrow({ where: { id: org }, select: { books_locked_through: true, site_accounts_archived_at: true } })
  const lockedThrough = current.books_locked_through && dateOnly(current.books_locked_through) > options.lockedThrough ? current.books_locked_through : dateInput(options.lockedThrough)
  await tx.organizations.update({ where: { id: org }, data: { books_locked_through: lockedThrough, site_accounts_archived_at: current.site_accounts_archived_at ?? new Date() } })
}

// Reads only: are the books still what the export says? Run any time after the import.
export async function runCheck(exportBook: Sheets, options: Pick<ImportOptions, 'organizationId' | 'lockedThrough' | 'label' | 'names' | 'ledgerDecisions'>): Promise<ImportResult> {
  const { plan, data, problems } = prepare(exportBook, options)
  const result: ImportResult = { applied: false, ok: false, problems, notes: [...plan.notes], checks: [], counts: emptyCounts(plan) }
  if (problems.length > 0) return result
  const org = BigInt(options.organizationId)
  const batch = await prisma.books_import_batches.findFirst({ where: { organization_id: org, label: options.label }, select: { id: true, applied_at: true } })
  if (!batch) return { ...result, problems: [`no import named "${options.label}" has been loaded for this company`] }
  const reversed = await prisma.books_entries.count({ where: { organization_id: org, import_batch_id: batch.id, reversed_at: { not: null } } })
  const checks: CheckRow[] = [{ check: 'imported entries reversed since', workbook: '0', books: String(reversed), ok: reversed === 0, required: true }, ...(await computeChecks(prisma, options.organizationId, plan, data, batch.id, options.names?.employees, options.names?.suppliers)), ...(await invoiceChecks(prisma, options.organizationId, data, batch.applied_at)), ...(await customerChecks(prisma, options.organizationId, data, await loadedInvoiceNumbers(prisma, options.organizationId, data), batch.applied_at))]
  return { ...result, checks, ok: checks.every((check) => check.ok || !check.required) }
}
