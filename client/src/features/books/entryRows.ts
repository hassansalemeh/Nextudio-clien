import { KIND_LABELS } from './format'
import type { Account, Entry } from './types'

// The three money lists: money in, money out, and money moved between accounts
export type ListKind = 'in' | 'out' | 'tr'

export const ENTRY_KINDS: Record<ListKind, Entry['kind'][]> = { in: ['money_in'], out: ['money_out'], tr: ['transfer', 'fee_from_site', 'fee_move'] }

// The four kinds of transfer, as the form names them
export const TRANSFER_KINDS = ['Move earned fees to Nextudio', 'Nextudio fee taken from site money', 'Move between Nextudio accounts', 'Move between any accounts'] as const
export type TransferKind = (typeof TRANSFER_KINDS)[number]

// One row of a money list. A transfer the imported books hold as one line is one row here, also when Books keeps
// it as two entries (out of one account, into the other).
export type ListRow = {
  key: string
  date: string
  account: string
  accountIds: string[]
  type: string
  projectId: string | null
  project: string
  who: string
  text: string
  amount: number
  // the Nextudio fee charged on a site cost
  fee: number
  closed: boolean
  entries: Entry[]
}

const moneyLines = (entries: Entry[]) => entries.flatMap((entry) => entry.lines.filter((line) => line.account_kind === 'money'))

function transferType(entries: Entry[], ownAccounts: Set<string>) {
  if (entries.some((entry) => entry.kind === 'fee_from_site')) return TRANSFER_KINDS[1]
  const first = entries[0]
  if (first.source_label) return first.source_label
  if (first.kind === 'fee_move') return TRANSFER_KINDS[0]
  return moneyLines(entries).every((line) => ownAccounts.has(line.account_id)) ? TRANSFER_KINDS[2] : TRANSFER_KINDS[3]
}

export function toRows(kind: ListKind, entries: Entry[], accounts: Account[]): ListRow[] {
  const ownAccounts = new Set(accounts.filter((a) => a.kind === 'money' && a.project_id === null).map((a) => a.id))
  const groups = new Map<string, Entry[]>()
  for (const entry of entries) {
    const key = kind === 'tr' && entry.source_line ? `line:${entry.source_line}` : entry.id
    groups.set(key, [...(groups.get(key) ?? []), entry])
  }
  return [...groups.entries()]
    .map(([key, group]) => {
      const lines = moneyLines(group)
      const from = lines.find((line) => Number(line.credit) > 0)
      const to = lines.find((line) => Number(line.debit) > 0)
      const first = group.find((entry) => entry.who) ?? group[0]
      // a money line reads as the imported books typed it; a line made here by its category
      const type = kind === 'tr' ? transferType(group, ownAccounts) : (first.source_type ?? first.source_label ?? first.category_name ?? KIND_LABELS[first.kind])
      const account = kind !== 'tr' ? (lines[0]?.account_name ?? '') : from && to ? `${from.account_name} → ${to.account_name}` : from ? `Out of ${from.account_name}` : to ? `Into ${to.account_name}` : ''
      return {
        key,
        date: first.entry_date,
        account,
        accountIds: lines.map((line) => line.account_id),
        type,
        projectId: first.project_id,
        project: first.project_name ?? '',
        who: first.who ?? '',
        // an imported line without a description of its own repeats its type: said once
        text: kind !== 'tr' && [type, first.source_label, first.category_name].includes(first.description) ? '' : first.description,
        // a transfer of the imported year's closed books only shows
        closed: kind === 'tr' && group.some((entry) => entry.source_part === 'history'),
        amount: Number(first.amount),
        fee: kind === 'out' ? group.reduce((sum, entry) => sum + Number(entry.fee_charged ?? 0), 0) : 0,
        entries: group,
      }
    })
    .sort((a, b) => a.date.localeCompare(b.date))
}

// who it was, then what for (once, when both say the same)
export const whoAndText = (row: { who: string; text: string }) => `${row.who}${row.text && row.text !== row.who ? `${row.who ? ' · ' : ''}${row.text}` : ''}`
