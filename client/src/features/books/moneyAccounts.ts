import type { Account, Category, Project } from './types'

// The accounts that hold money, in the order every picker lists them: the safe (Nextudio's first cash account), the
// wallets, any other cash box, the banks, the card, then the project accounts (the oldest project first).
export function moneyAccounts(accounts: Account[]): Account[] {
  const places = accounts.filter((a) => a.kind === 'money' && a.is_active)
  const own = places.filter((a) => a.project_id === null)
  const safe = own.find((a) => a.money_type === 'cash') ?? null
  const rank = (a: Account) => (a === safe ? 0 : a.money_type === 'wallet' ? 1 : a.money_type === 'cash' ? 2 : a.money_type === 'bank' ? 3 : a.money_type === 'card' ? 4 : 5)
  return [...[...own].sort((a, b) => rank(a) - rank(b)), ...places.filter((a) => a.project_id !== null).sort((a, b) => Number(a.project_id) - Number(b.project_id))]
}

// The projects as a picker lists them: the project the books call the office (Nextudio itself) first, so that it is
// the one chosen until another is picked
export const pickerProjects = (projects: Project[]) => [...projects.filter((p) => /office/i.test(p.name)), ...projects.filter((p) => !/office/i.test(p.name))]
// Books that keep no office project still offer "No project" first
export const hasOfficeProject = (projects: Project[]) => projects.some((p) => /office/i.test(p.name))

// Books brought in from older books can hold the site cost twice: Books' own category (paid from the project's
// account and charged the fee there and then) and the category the older lines carry, whose name starts the same
// way. A picker offers one of the two, and a line of either reads by the older, fuller name.
export function siteCost(categories: Category[]) {
  const site = categories.find((c) => c.direction === 'out' && c.to_project_account && c.is_active) ?? null
  const twin = site ? (categories.find((c) => c.direction === 'out' && !c.to_project_account && c.id !== site.id && c.name.toLowerCase().startsWith(site.name.toLowerCase())) ?? null) : null
  return { site, twin }
}

// The safe: the first cash account of Nextudio's own
export const safeOf = (accounts: Account[]) => accounts.find((a) => a.kind === 'money' && a.is_active && a.project_id === null && a.money_type === 'cash') ?? null

// How the money moved, in the words a receipt uses: cash from the safe, another cash box by its name, a bank
// transfer, the card, else the account's own name
export function payWay(account: Account | null, accounts: Account[]) {
  if (!account) return 'cash'
  if (account.money_type === 'cash' && account.project_id === null) return account === safeOf(accounts) ? 'cash' : `cash (${account.name.toLowerCase()})`
  if (account.money_type === 'bank' && account.project_id === null) return `bank transfer (${account.name})`
  if (account.money_type === 'card' && account.project_id === null) return 'internet card'
  return account.name
}

// A phone number as WhatsApp wants it: digits only, with the country code (a local number gets Lebanon's)
export function whatsappNumber(phone: string | null | undefined) {
  let digits = String(phone ?? '').replace(/[^\d+]/g, '')
  if (digits.startsWith('+')) digits = digits.slice(1)
  else if (digits.startsWith('00')) digits = digits.slice(2)
  else if (digits.startsWith('0')) digits = `961${digits.slice(1)}`
  else if (digits && digits.length <= 8) digits = `961${digits}`
  return digits.replace(/\D/g, '')
}
