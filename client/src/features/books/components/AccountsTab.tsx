import { useState } from 'react'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, query } from '../api'
import styles from '../Books.module.css'
import { dayName, dayShort, isNegative, listOf, minus, money, monthName } from '../format'
import { dayAfter } from '../listTools'
import type { BooksData, Locks } from '../types'
import DivisionTable from './DivisionTable'
import StatementSheet, { StatementSheetPdfButton } from './StatementSheet'

type MoneyAccount = { account_id: string; code: string; name: string; note: string | null; project_id: string | null; clients_money_kept: string | null; has_sheet?: boolean; fees_inside: string | null; fee_percent: string | null; opening: string; in: string; out: string; closing: string }
type MoneyAccounts = { accounts: MoneyAccount[]; kept_parts?: { label: string; amount: string; account_name: string }[] }
type StatementLine = { line_id: string; entry_date: string; description: string; type: string | null; source_label: string | null; source_type?: string | null; project_name: string | null; party: string | null; fee_charged: string; money_in: string; money_out: string; balance: string; reversed: boolean }
type Statement = { opening_balance: string; total_in: string; total_out: string; closing_balance: string; lines: StatementLine[] }

const negative = (value: string | number) => (isNegative(value) ? ' negative' : '')
const sumOf = (values: string[]) => values.reduce((sum, value) => sum + Math.round(Number(value) * 100), 0) / 100
// who the line is with, then what it says (once, when both say the same)
// who, then what was written; a description that only repeats the kind of line is left out
const described = (line: StatementLine) => [line.party, line.description !== line.party && line.description !== line.type && line.description !== line.source_label ? line.description : ''].filter(Boolean).join(' · ')

// The statement sheet of one account as the imported books had it, shown as it was: a row of one text is a title
// (a long one, a sentence), an empty row ends a table, the first row of a table that is all text is its heading,
// and a row that starts with "Total" is a total. Loaded when the box is opened.
type SheetCell = string | number | null
const sheetNumber = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 })

function SheetStatement({ accountId }: { accountId: string }) {
  const path = `/reports/account-sheet${query({ account_id: accountId })}`
  const sheet = useLoadData(() => booksGet<{ rows: SheetCell[][] }>(path, 'Could not load the statement.'), [path], 'Could not load the statement.')
  if (sheet.loading && !sheet.data) return <p className="stat-note">Loading…</p>
  if (!sheet.data) return <p className="error-message">{sheet.error}</p>
  type Line = { cells: SheetCell[]; head: boolean; total: boolean }
  const blocks: ({ title: string; long: boolean } | { lines: Line[] })[] = []
  let open: Line[] | null = null
  sheet.data.rows.forEach((row, index) => {
    if (!row || row.length === 0) {
      open = null
      return
    }
    const only = row[0]
    if (row.length === 1 && typeof only === 'string') {
      open = null
      blocks.push({ title: only, long: index !== 0 && only.length >= 70 })
      return
    }
    const filled = row.filter((cell) => cell !== null && cell !== '')
    const first = open === null
    if (open === null) {
      open = []
      blocks.push({ lines: open })
    }
    open.push({ cells: row, head: first && filled.length > 1 && filled.every((cell) => typeof cell === 'string'), total: /^(TOTAL|Total)/.test(String(row[0] ?? '')) || /^Totals?$/.test(String(row[1] ?? '')) })
  })
  return (
    <>
      {blocks.map((block, index) =>
        'title' in block ? (
          block.long ? <p key={index}>{block.title}</p> : <h3 key={index}>{block.title}</h3>
        ) : (
          <div key={index} className={styles.scroll}>
            <table className="data-table">
              <tbody>
                {block.lines.map((line, at) => (
                  <tr key={at} className={line.total ? styles.totalRow : undefined}>
                    {line.cells.map((cell, column) =>
                      line.head ? <th key={column}>{cell}</th> : typeof cell === 'number' ? <td key={column} className={'num' + negative(cell)}>{sheetNumber(cell)}</td> : <td key={column} className={typeof cell === 'string' && cell.length > 45 ? styles.wrap : undefined}>{cell}</td>,
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ),
      )}
    </>
  )
}

// Every money account over the dates picked, and the statement of one of them
function AccountsTab({ data }: { data: BooksData }) {
  const today = localDateString()
  // the year the screens show, and the last day of the imported, closed books
  const year = data.year
  const yearTo = year === today.slice(0, 4) ? '' : `${year}-12-31`
  const historyEnd = data.historyEnd
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`)
  // empty: up to today
  const [to, setTo] = useState('')
  const [chosen, setChosen] = useState('')
  const [preview, setPreview] = useState(false)
  const [yearOpen, setYearOpen] = useState(false)
  const until = to || today
  const locks = useLoadData(() => booksGet<Locks>('/locks'), [], 'Could not load the locks.')
  const through = locks.data?.locked_through ?? null
  const openFrom = through ? dayAfter(through) : null
  const openMonth = openFrom ? monthName(openFrom).split(' ')[0] : null
  const listPath = `/reports/money-accounts${query({ from, to: until })}`
  const list = useLoadData(() => booksGet<MoneyAccounts>(listPath, 'Could not load the accounts.'), [listPath], 'Could not load the accounts.')
  const accounts = list.data?.accounts ?? []
  const own = accounts.filter((account) => account.project_id === null)
  const held = accounts.filter((account) => account.project_id !== null)
  const account = accounts.find((row) => row.account_id === chosen) ?? accounts[0] ?? null
  const statementPath = account ? `/reports/account-statement${query({ account_id: account.account_id, from, to: until, live_only: '1' })}` : ''
  const statement = useLoadData(() => (statementPath ? booksGet<Statement>(statementPath, 'Could not load the statement.') : Promise.resolve(null)), [statementPath], 'Could not load the statement.')
  const keeping = own.filter((row) => row.clients_money_kept !== null && Number(row.clients_money_kept) !== 0)
  const kept = sumOf(keeping.map((row) => row.clients_money_kept ?? '0'))
  const ownClosing = sumOf(own.map((row) => row.closing))
  // whose client money that is, when the projects' accounts say: "Short name $1,000 and Other $5"
  const parts = list.data?.kept_parts ?? []
  const whose = parts.length > 0 && Math.round(sumOf(parts.map((part) => part.amount)) * 100) === Math.round(kept * 100) ? listOf(parts.map((part) => `${part.label} ${money(part.amount)}`)) : ''
  const showing = `${dayShort(from)} → ${to ? dayShort(to) : 'today'}`
  const pick = (id: string) => { setChosen(id); setPreview(false); setYearOpen(false) }
  const row = (item: MoneyAccount) => (
    <tr key={item.account_id}>
      <td><button type="button" className={styles.link} onClick={() => pick(item.account_id)}>{item.name}</button>{Number(item.clients_money_kept ?? 0) !== 0 && <div className="stat-note">Bank total, incl. {whose && keeping.length === 1 ? whose : `${money(item.clients_money_kept ?? 0)} client money`} kept apart</div>}</td>
      <td className={'num' + negative(item.opening)}>{money(item.opening)}</td>
      <td className="num">{money(item.in)}</td>
      <td className="num">{money(item.out)}</td>
      <td className={'num' + negative(item.closing)}>{money(item.closing)}</td>
    </tr>
  )
  const s = statement.data

  return (
    <>
      <h1>Accounts</h1>
      <p className={styles.sub}>Every account for the dates you pick.{through && ` Lines up to ${dayName(through)} are locked.`}{openMonth && ` ${openMonth} lines can be edited until you lock ${openMonth}.`}</p>

      <div className="card">
        <form className={styles.form} onSubmit={(e) => e.preventDefault()}>
          <label>From<input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
          <label>To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <div className={styles.inlineActions}>
            <button type="button" className="btn-sm btn-ghost" onClick={() => { setFrom(`${today.slice(0, 7)}-01`); setTo('') }}>This month</button>
            {openFrom && openFrom <= today && <button type="button" className="btn-sm btn-ghost" onClick={() => { setFrom(openFrom); setTo('') }}>{dayName(openFrom).split(',')[0]} → today</button>}
            {historyEnd && dayAfter(historyEnd) <= today && <button type="button" className="btn-sm btn-ghost" onClick={() => { setFrom(dayAfter(historyEnd)); setTo('') }}>Since {dayName(dayAfter(historyEnd)).split(',')[0]}</button>}
            <button type="button" className="btn-sm btn-ghost" onClick={() => { setFrom(`${year}-01-01`); setTo(yearTo) }}>All {year}</button>
          </div>
        </form>
        <p className="stat-note">Showing {showing}.{(historyEnd ?? through) && ` Lines up to ${dayName((historyEnd ?? through)!)} come from the locked ${(historyEnd ?? through)!.slice(0, 4)} books.`}</p>
      </div>

      <div className="card">
        <h2>All accounts</h2>
        {list.loading && !list.data ? <p className="stat-note">Loading…</p> : !list.data ? <p className="error-message">{list.error}</p> : (
          <div className={styles.scroll}>
            <table className={'data-table ' + styles.roomy}>
              <thead><tr><th>Account</th><th className="num">Opening {dayShort(from)}</th><th className="num">In</th><th className="num">Out</th><th className="num">Closing</th></tr></thead>
              <tbody>
                <tr><th colSpan={5}>Nextudio accounts</th></tr>
                {own.map(row)}
                <tr className={styles.totalRow}><td>Nextudio total{kept !== 0 && ' (bank in full)'}</td><td className="num">{money(sumOf(own.map((item) => item.opening)))}</td><td className="num">{money(sumOf(own.map((item) => item.in)))}</td><td className="num">{money(sumOf(own.map((item) => item.out)))}</td><td className="num">{money(ownClosing)}</td></tr>
                {kept !== 0 && <tr><td>{whose ? `Less ${whose} kept in the bank` : `Less client money kept in ${keeping.map((item) => item.name).join(' and ')}`}</td><td colSpan={3}></td><td className="num">{minus(kept)}</td></tr>}
                {kept !== 0 && <tr className={styles.totalRow}><td>Nextudio's money</td><td colSpan={3}></td><td className="num">{money(ownClosing - kept)}</td></tr>}
                <tr><th colSpan={5}>Project accounts (client money)</th></tr>
                {held.map(row)}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className={styles.tabs}>
        {accounts.map((item) => <button key={item.account_id} type="button" aria-pressed={item === account} className={styles.tab + (item === account ? ' ' + styles.tabActive : '')} onClick={() => pick(item.account_id)}>{item.name}</button>)}
      </div>

      {account && data.accounts.some((item) => item.id === account.account_id && item.by_division) && <DivisionTable key={account.account_id} title={`Cost by division · ${account.name}`} accountId={account.account_id} />}

      {account && (
        <div className="card">
          <h2>{account.name} · {account.code}</h2>
          <div className={styles.actions}>
            <button type="button" className="btn-primary btn-ghost" onClick={() => setPreview(!preview)}>{preview ? 'Hide preview' : 'Preview statement'}</button>
            <button type="button" className="btn-primary btn-ghost" onClick={() => { setFrom(`${year}-01-01`); setTo(yearTo); setPreview(true) }}>Full {year} statement</button>
            <StatementSheetPdfButton of={{ kind: 'account', id: account.account_id, from, to: until }} />
            <span className="stat-note">For the dates picked above ({showing}).</span>
          </div>
          {preview && <StatementSheet key={account.account_id} of={{ kind: 'account', id: account.account_id, from, to: until }} />}
          {account.note && <p className="stat-note">{account.note}</p>}
          {statement.loading && !s ? <p className="stat-note">Loading…</p> : !s ? <p className="error-message">{statement.error}</p> : (
            <div className={styles.scroll}>
              <table className="data-table" data-statement>
                <thead><tr><th>Date</th><th>Description</th><th>Type</th><th>Project</th><th className="num">In</th><th className="num">Out</th><th className="num">Balance</th></tr></thead>
                <tbody>
                  <tr className={styles.totalRow}><td>{from}</td><td>Opening balance</td><td></td><td></td><td></td><td></td><td className={'num' + negative(s.opening_balance)}>{money(s.opening_balance)}</td></tr>
                  {s.lines.map((line) => [
                    <tr key={line.line_id} className={through && line.entry_date <= through ? styles.lockedRow : undefined}>
                      <td>{line.entry_date}</td>
                      <td className={styles.wrap}>{described(line)}</td>
                      <td>{line.source_type ?? line.source_label ?? line.type ?? ''}</td>
                      <td>{line.project_name ?? ''}</td>
                      <td className="num">{Number(line.money_in) !== 0 ? money(line.money_in) : ''}</td>
                      <td className="num">{Number(line.money_out) !== 0 ? money(line.money_out) : ''}</td>
                      <td className={'num' + negative(line.balance)}>{money(line.balance)}</td>
                    </tr>,
                    Number(line.fee_charged) !== 0 && !line.reversed && (
                      <tr key={line.line_id + '-fee'}>
                        <td>{line.entry_date}</td>
                        <td className={styles.wrap}>Nextudio fee charged: {line.description}</td>
                        <td>{line.source_type ?? line.source_label ?? line.type ?? ''}</td>
                        <td>{line.project_name ?? ''}</td>
                        <td className="num" colSpan={2}>{money(line.fee_charged)} (stays here)</td>
                        <td className={'num' + negative(line.balance)}>{money(line.balance)}</td>
                      </tr>
                    ),
                  ])}
                  <tr className={styles.totalRow}><td>{until}</td><td>Closing balance</td><td></td><td></td><td className="num">{money(s.total_in)}</td><td className="num">{money(s.total_out)}</td><td className={'num' + negative(s.closing_balance)}>{money(s.closing_balance)}</td></tr>
                  {account.clients_money_kept !== null && Number(account.clients_money_kept) !== 0 && (
                    <>
                      <tr><td></td><td>Of which client money kept apart</td><td colSpan={4}></td><td className="num">{money(account.clients_money_kept)}</td></tr>
                      <tr><td></td><td>Nextudio's part</td><td colSpan={4}></td><td className="num">{money(Number(s.closing_balance) - Number(account.clients_money_kept))}</td></tr>
                    </>
                  )}
                  {account.project_id !== null && <tr><td></td><td>Of which Nextudio fees not yet moved</td><td colSpan={4}></td><td className="num">{money(account.fees_inside ?? 0)}</td></tr>}
                </tbody>
              </table>
            </div>
          )}
          {account.project_id !== null && <p className="stat-note">Fee rate on site costs: {Number(account.fee_percent) > 0 ? `${Number(account.fee_percent)}%` : 'not set (set it on Projects)'}.</p>}
        </div>
      )}

      {account && account.has_sheet && (
        <details className="card" open={yearOpen} onToggle={(e) => setYearOpen((e.target as HTMLDetailsElement).open)}>
          <summary><b>Full {(historyEnd ?? through ?? `${year}`).slice(0, 4)} statement (locked)</b></summary>
          {yearOpen && <SheetStatement key={account.account_id} accountId={account.account_id} />}
        </details>
      )}
    </>
  )
}

export default AccountsTab
