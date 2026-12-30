import { booksGet } from './api'
import { money } from './format'
import type { Entry } from './types'

type Confirm = (options: { title: string; message: string; confirmLabel?: string; tone?: 'danger' | 'primary' }) => Promise<boolean>

// Before saving: is there already a line on this account with the same amount within 3 days? If so the admin is
// shown it and decides. A failed check never blocks saving.
export async function confirmNotDuplicate(confirm: Confirm, accountId: string, amount: number, date: string): Promise<boolean> {
  let found: Entry[] = []
  try {
    found = await booksGet<Entry[]>(`/entries/possible-duplicates?account_id=${accountId}&amount=${amount}&entry_date=${date}`)
  } catch {
    return true
  }
  if (found.length === 0) return true
  const list = found.slice(0, 3).map((entry) => `${entry.entry_date}: ${entry.description} (${money(entry.amount)})`).join('; ')
  return confirm({
    title: 'This looks like a line already in the books',
    message: `Same account, same amount, within 3 days: ${list}${found.length > 3 ? `, and ${found.length - 3} more` : ''}. Save it anyway?`,
    confirmLabel: 'Save anyway',
  })
}
