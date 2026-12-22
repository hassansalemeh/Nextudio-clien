import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import * as accountsRepository from './accounts.repository'
import type { AccountInput, CategoryInput } from './accounts.repository'

// The chart of accounts is the company's own data: codes and names are typed in by the admin (or come from the
// import's mapping file), never fixed in the program.

const INCOME_GROUPS = ['fees', 'paid_back', 'other_income']
const EXPENSE_GROUPS = ['staff', 'office', 'sub_consultants', 'client_costs', 'bank', 'other_costs', 'partners']

// Which accounts a money-in or money-out category may post its other side to
export const CATEGORY_ACCOUNT_KINDS: Record<string, string[]> = {
  in: ['income', 'partners', 'pass_through'],
  out: ['expense', 'partners', 'pass_through'],
}

function checkAccountShape(input: AccountInput) {
  if ((input.kind === 'money') !== (input.money_type !== null)) {
    throw new HttpError(400, input.kind === 'money' ? 'Choose what kind of place this is (cash, wallet, bank or card)' : 'Only a money account has a place type')
  }
  if (input.kind === 'income' && !INCOME_GROUPS.includes(input.report_group ?? '')) throw new HttpError(400, 'Choose the profit-and-loss heading for this income account')
  if (input.kind === 'expense' && !EXPENSE_GROUPS.includes(input.report_group ?? '')) throw new HttpError(400, 'Choose the profit-and-loss heading for this expense account')
  if (input.kind !== 'income' && input.kind !== 'expense' && input.report_group !== null) throw new HttpError(400, 'Only income and expense accounts have a profit-and-loss heading')
  if (input.kind === 'project' && input.project_id === null) throw new HttpError(400, 'A project account belongs to one project: choose it')
  if (input.project_id !== null && input.kind !== 'project' && input.kind !== 'money') throw new HttpError(400, 'Only a project account or a site cash box belongs to a project')
}

export async function listAccounts(organizationId: string) {
  return accountsRepository.selectAccounts(organizationId)
}

export async function createAccount(organizationId: string, input: AccountInput) {
  checkAccountShape(input)
  if (input.project_id !== null && !(await accountsRepository.selectProject(organizationId, input.project_id))) {
    throw new HttpError(400, 'Project does not exist')
  }
  const id = await accountsRepository.insertAccount(organizationId, input)
  return accountsRepository.selectAccount(organizationId, id)
}

// Code, name, statement number, heading and on/off can always change. What the account IS (its kind, place type and
// project) can only change while nothing has been posted to it, since every line already posted depends on it.
export async function updateAccount(organizationId: string, id: string, input: AccountInput) {
  checkAccountShape(input)
  await prisma.$transaction(async (tx) => {
    const current = await accountsRepository.selectAccountRow(organizationId, id, tx)
    if (!current) throw new HttpError(404, 'Account not found')
    const changesWhatItIs =
      current.kind !== input.kind || current.money_type !== input.money_type || String(current.project_id ?? '') !== String(input.project_id ?? '')
    if (changesWhatItIs && (await accountsRepository.countLinesForAccount(organizationId, id, tx)) > 0) {
      throw new HttpError(400, 'Entries are already posted to this account, so its kind and project can no longer change')
    }
    if (input.project_id !== null && !(await accountsRepository.selectProject(organizationId, input.project_id, tx))) {
      throw new HttpError(400, 'Project does not exist')
    }
    await accountsRepository.updateAccount(organizationId, id, input, tx)
  })
  return accountsRepository.selectAccount(organizationId, id)
}

// The project's client-money account, created the first time it is needed. Its code is only a placeholder the
// admin can change on the accounts page; the real chart codes are the admin's to give.
export async function ensureProjectAccount(tx: Prisma.TransactionClient, organizationId: string, projectId: string) {
  const existing = await accountsRepository.selectProjectAccount(organizationId, projectId, tx)
  if (existing) {
    if (!existing.is_active) throw new HttpError(400, `The project account ${existing.code} is switched off`)
    return existing.id.toString()
  }
  const project = await accountsRepository.selectProject(organizationId, projectId, tx)
  if (!project) throw new HttpError(400, 'Project does not exist')
  let code = `PRJ-${projectId}`
  for (let n = 2; await accountsRepository.selectCodeTaken(organizationId, code, tx); n++) code = `PRJ-${projectId}-${n}`
  return accountsRepository.insertAccount(
    organizationId,
    { code, name: `Client money: ${project.name}`.slice(0, 200), kind: 'project', money_type: null, report_group: null, project_id: projectId, external_number: null, is_active: true },
    tx
  )
}

// ---- categories ----

async function checkCategory(organizationId: string, input: CategoryInput, db: Prisma.TransactionClient | typeof prisma = prisma) {
  if (input.to_project_account) {
    if (input.account_id !== null) throw new HttpError(400, "A category that goes to the project's own account has no other account")
    if (!input.needs_project) throw new HttpError(400, "A category that goes to the project's own account needs a project")
    if (input.records_payment) throw new HttpError(400, 'Client site money is not a fee, so it is never saved as a payment')
    return
  }
  if (input.account_id === null) throw new HttpError(400, 'Choose the account this category posts to')
  const account = await accountsRepository.selectAccountRow(organizationId, input.account_id, db)
  if (!account) throw new HttpError(400, 'Account does not exist')
  if (!CATEGORY_ACCOUNT_KINDS[input.direction].includes(account.kind)) {
    throw new HttpError(400, `Money ${input.direction === 'in' ? 'in' : 'out'} cannot post to a ${account.kind.replace('_', ' ')} account`)
  }
  if (input.records_payment && (input.direction !== 'in' || !input.needs_project || account.kind !== 'income')) {
    throw new HttpError(400, 'Only a money-in fee with a project, posting to an income account, is saved as a payment')
  }
}

export async function listCategories(organizationId: string) {
  return accountsRepository.selectCategories(organizationId)
}

export async function createCategory(organizationId: string, input: CategoryInput) {
  await checkCategory(organizationId, input)
  return accountsRepository.insertCategory(organizationId, input)
}

// A category that has been used keeps its direction and target, so old entries keep meaning what they meant.
export async function updateCategory(organizationId: string, id: string, input: CategoryInput) {
  await prisma.$transaction(async (tx) => {
    const current = await accountsRepository.selectCategoryRow(organizationId, id, tx)
    if (!current) throw new HttpError(404, 'Category not found')
    await checkCategory(organizationId, input, tx)
    const changesTarget =
      current.direction !== input.direction ||
      String(current.account_id ?? '') !== String(input.account_id ?? '') ||
      current.to_project_account !== input.to_project_account ||
      current.records_payment !== input.records_payment
    if (changesTarget && (await accountsRepository.countEntriesForCategory(organizationId, id, tx)) > 0) {
      throw new HttpError(400, 'This category is already used, so where it posts can no longer change. Add a new category instead')
    }
    await accountsRepository.updateCategory(organizationId, id, input, tx)
  })
}
