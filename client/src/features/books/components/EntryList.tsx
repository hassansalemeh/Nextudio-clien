import { useState } from 'react'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, query } from '../api'
import styles from '../Books.module.css'
import { ENTRY_KINDS, feeRows, toRows, whoAndText } from '../entryRows'
import type { ListKind, ListRow } from '../entryRows'
import { money, monthStart } from '../format'
import { dayAfter } from '../listTools'
import { siteCost } from '../moneyAccounts'
import type { BooksData, EntriesPage, Entry, FeeSummary, Locks } from '../types'
import EntriesTable from './EntriesTable'
import EntryFilters from './EntryFilters'
import type { Range } from './EntryFilters'

type Props = {
  kind: ListKind
  title: string
  data: BooksData
  // changes when something was saved elsewhere on the page, so that the list loads again
  version: number
  onChanged: () => void
  // Edit on a line: the form on top of the page opens with the line in it
  onEdit: (row: ListRow) => void
}

// as many lines as the server gives at a time
const STEP = 500

// every live line of one kind in the dates, oldest first
async function loadLines(kind: string, from: string, to: string) {
  const entries: Entry[] = []
  let fees: FeeSummary | null = null
  for (;;) {
    const page = await booksGet<EntriesPage>(`/entries/page${query({ kind, from, to })}&order=asc&live_only=1&limit=${STEP}&offset=${entries.length}`, 'Could not load the lines.')
    entries.push(...page.entries)
    fees = fees ?? page.fee_summary
    if (page.entries.length < STEP || entries.length >= page.count) return { entries, fees }
  }
}

const cents = (value: number | string) => Math.round(Number(value) * 100)

// One money list: the card that chooses the dates and what to show, then the lines with their total. Every line
// of the dates is loaded, so the total is always of all of them.
function EntryList({ kind, title, data, version, onChanged, onEdit }: Props) {
  const locks = useLoadData(() => booksGet<Locks>('/locks'), [version], 'Could not load the locks.')
  const lockedThrough = locks.data?.locked_through ?? null
  // until the dates are chosen: from the first open day (this month when nothing is locked) to today
  const [chosen, setChosen] = useState<Range | null>(null)
  const range: Range = chosen ?? { from: lockedThrough ? dayAfter(lockedThrough) : monthStart(localDateString()), to: '', account: '', project: '', type: '', q: '' }
  const ready = locks.data !== null && locks.data !== undefined
  const list = useLoadData(
    // with the money out: the fees charged on site costs that are entries of their own
    async () => (ready ? { lines: await Promise.all(ENTRY_KINDS[kind].map((entryKind) => loadLines(entryKind, range.from, range.to))), fees: kind === 'out' ? (await loadLines('fee_adjust', range.from, range.to)).entries : [] } : null),
    [kind, range.from, range.to, version, ready],
    'Could not load the lines.'
  )
  const isLocked = (date: string) => (lockedThrough !== null && date <= lockedThrough) || (locks.data?.months ?? []).some((m) => m.month === date.slice(0, 7))

  // a site cost entered in Books reads by the name the older lines give it
  const { site, twin } = siteCost(data.categories)
  const lines = toRows(kind, (list.data?.lines ?? []).flatMap((part) => part.entries), data.accounts, new Map(site && twin ? [[site.id, twin.name]] : []))
  // each fee charged on a site cost is a line too; it shows on its own only when its site cost is not listed
  const feeLines = kind === 'out' ? feeRows(lines, list.data?.fees ?? [], 'Nextudio') : []
  const all = [...lines, ...feeLines]
  const projects = [...new Map(all.filter((row) => row.projectId && row.project).map((row) => [row.projectId as string, row.project])).entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  const types = [...new Set(all.map((row) => row.type).filter(Boolean))].sort()
  const own = new Set(data.accounts.filter((a) => a.kind === 'money' && a.project_id === null).map((a) => a.id))
  const words = range.q.trim().toLowerCase()
  const passes = (row: ListRow) =>
    (!range.account || row.accountIds.some((id) => (range.account === 'company' ? own.has(id) : id === range.account))) &&
    (!range.project || row.projectId === range.project) &&
    (!range.type || row.type === range.type) &&
    (!words || whoAndText(row).toLowerCase().includes(words))
  const listed = lines.filter(passes)
  const listedKeys = new Set(listed.map((row) => row.key))
  const rows = [...listed, ...feeLines.filter((row) => passes(row) && !listedKeys.has(row.feeOf as string))].sort((a, b) => a.date.localeCompare(b.date))

  // the fees on the payments listed: charged on these lines; collected as the books say for these dates
  const summary = kind === 'out' ? (list.data?.lines[0]?.fees ?? null) : null
  const payments = rows.reduce((sum, row) => sum + cents(row.amount), 0)
  const charged = rows.reduce((sum, row) => sum + cents(row.fee), 0)
  const taken = summary ? cents(summary.taken_from_site) : 0
  const moved = summary ? Math.min(charged, cents(summary.collected) - taken) : 0

  return (
    <>
      <EntryFilters data={data} range={range} onChange={setChosen} projects={projects} types={types} lockedThrough={lockedThrough} />
      <div className="card">
        <h2>{title}</h2>
        {list.error || locks.error ? <p className="error-message">{list.error || locks.error}</p> : !list.data ? <PageLoader label="Loading the lines..." /> : rows.length === 0 ? <p className="stat-note">Nothing in these dates.</p> : (
          <>
            <EntriesTable kind={kind} rows={rows} isLocked={isLocked} openFrom={lockedThrough ? dayAfter(lockedThrough) : ''} onChanged={onChanged} onEdit={onEdit} />
            {kind === 'out' && charged !== 0 && (
              <div className={`card ${styles.feeBox}`} data-fee-summary>
                <table className="data-table">
                  <tbody>
                    <tr><td>Money out (payments)</td><td className="num">{money(payments / 100)}</td></tr>
                    <tr><td>Nextudio contracting fees on these payments</td><td className="num">{money(charged / 100)}</td></tr>
                    <tr><td>Payments + fees</td><td className="num">{money((payments + charged) / 100)}</td></tr>
                    {taken !== 0 && <tr><td>Fees taken directly from site money</td><td className="num">{money(taken / 100)}</td></tr>}
                    {taken !== 0 && <tr><td>Total fees charged</td><td className="num">{money((charged + taken) / 100)}</td></tr>}
                    <tr><td>Collected (moved or taken to Nextudio)</td><td className="num">{money((moved + taken) / 100)}</td></tr>
                    <tr className={styles.totalRow}><td>Charged, not collected yet</td><td className="num">{money((charged - moved) / 100)}</td></tr>
                  </tbody>
                </table>
                <p className="stat-note">Each site cost paid from a project account is charged its fee right away. The fee is not collected until you move it to Nextudio with the fee invoice (Invoices page).</p>
              </div>
            )}
          </>
        )}
      </div>
    </>
  )
}

export default EntryList
