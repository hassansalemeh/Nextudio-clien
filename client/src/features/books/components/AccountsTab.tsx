import { useState } from 'react'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, query } from '../api'
import styles from '../Books.module.css'
import { dayName, dayShort, isNegative, minus, money, monthName } from '../format'
import { dayAfter, yearStart } from '../listTools'
import type { Locks } from '../types'
import DocumentView, { PdfButton } from './DocumentView'

type MoneyAccount = { account_id: string; code: string; name: string; note: string | null; project_id: string | null; clients_money_kept: string | null; fees_inside: string | null; fee_percent: string | null; opening: string; in: string; out: string; closing: string }
type MoneyAccounts = { accounts: MoneyAccount[] }
type StatementLine = { line_id: string; entry_date: string; description: string; type: string | null; source_label: string | null; project_name: string | null; party: string | null; fee_charged: string; money_in: string; money_out: string; balance: string; reversed: boolean }
type Statement = { opening_balance: string; total_in: string; total_out: string; closing_balance: string; lines: StatementLine[] }

const negative = (value: string | number) => (isNegative(value) ? ' negative' : '')
const sumOf = (values: string[]) => values.reduce((sum, value) => sum + Math.round(Number(value) * 100), 0) / 100
// who the line is with, then what it says (once, when both say the same)
// who, then what was written; a description that only repeats the kind of line is left out
const described = (line: StatementLine) => [line.party, line.description !== line.party && line.description !== line.type && line.description !== line.source_label ? line.description : ''].filter(Boolean).join(' · ')

// The whole year of one account, as the locked books have it: loaded when the box is opened
function YearStatement({ account, year, to }: { account: MoneyAccount; year: string; to: string }) {
  const path = `/reports/account-statement${query({ account_id: account.account_id, from: `${year}-01-01`, to })}`
  const statement = useLoadData(() => booksGet<Statement>(path, 'Could not load the statement.'), [path], 'Could not load the statement.')
  if (statement.loading && !statement.data) return <p className="stat-note">Loading…</p>
  if (!statement.data) return <p className="error-message">{statement.error}</p>
  const s = statement.data
  return (
    <>
      <h3>{account.name}: statement of account {year}</h3>
      <div className={styles.scroll}>
        <table className="data-table">
          <thead><tr><th>Date</th><th>Description</th><th>Who</th><th>Project</th><th>Category</th><th className="num">In</th><th className="num">Out</th><th className="num">Balance</th></tr></thead>
          <tbody>
            <tr><td></td><td>Opening balance</td><td></td><td></td><td></td><td></td><td></td><td className={'num' + negative(s.opening_balance)}>{money(s.opening_balance)}</td></tr>
            {s.lines.map((line) => (
              <tr key={line.line_id}>
                <td>{line.entry_date}</td>
                <td className={styles.wrap}>{line.description}</td>
                <td>{line.party ?? ''}</td>
                <td>{line.project_name ?? ''}</td>
                <td>{line.source_label ?? line.type ?? ''}</td>
                <td className="num">{Number(line.money_in) !== 0 ? money(line.money_in) : ''}</td>
                <td className="num">{Number(line.money_out) !== 0 ? money(line.money_out) : ''}</td>
                <td className={'num' + negative(line.balance)}>{money(line.balance)}</td>
              </tr>
            ))}
            <tr className={styles.totalRow}><td></td><td>Totals</td><td></td><td></td><td></td><td className="num">{money(s.total_in)}</td><td className="num">{money(s.total_out)}</td><td className={'num' + negative(s.closing_balance)}>{money(s.closing_balance)}</td></tr>
          </tbody>
        </table>
      </div>
    </>
  )
}

// Every money account over the dates picked, and the statement of one of them
function AccountsTab() {
  const today = localDateString()
  const year = today.slice(0, 4)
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
  const statementPath = account ? `/reports/account-statement${query({ account_id: account.account_id, from, to: until })}` : ''
  const statement = useLoadData(() => (statementPath ? booksGet<Statement>(statementPath, 'Could not load the statement.') : Promise.resolve(null)), [statementPath], 'Could not load the statement.')
  const keeping = own.filter((row) => row.clients_money_kept !== null && Number(row.clients_money_kept) !== 0)
  const kept = sumOf(keeping.map((row) => row.clients_money_kept ?? '0'))
  const ownClosing = sumOf(own.map((row) => row.closing))
  const showing = `${dayShort(from)} → ${to ? dayShort(to) : 'today'}`
  const pick = (id: string) => { setChosen(id); setPreview(false); setYearOpen(false) }
  const row = (item: MoneyAccount) => (
    <tr key={item.account_id}>
      <td><button type="button" className={styles.link} onClick={() => pick(item.account_id)}>{item.name}</button>{Number(item.clients_money_kept ?? 0) !== 0 && <div className="stat-note">Bank total, incl. {money(item.clients_money_kept ?? 0)} client money kept apart</div>}</td>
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
            <button type="button" className="btn-sm btn-ghost" onClick={() => { setFrom(yearStart(today)); setTo('') }}>All {year}</button>
          </div>
        </form>
        <p className="stat-note">Showing {showing}.{through && ` Lines up to ${dayName(through)} come from the locked ${through.slice(0, 4)} books.`}</p>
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
                {kept !== 0 && <tr><td>Less client money kept in {keeping.map((item) => item.name).join(' and ')}</td><td colSpan={3}></td><td className="num">{minus(kept)}</td></tr>}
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

      {account && (
        <div className="card">
          <h2>{account.name} · {account.code}</h2>
          <div className={styles.actions}>
            <button type="button" className="btn-primary btn-ghost" onClick={() => setPreview(!preview)}>{preview ? 'Hide preview' : 'Preview statement'}</button>
            <button type="button" className="btn-primary btn-ghost" onClick={() => { setFrom(yearStart(today)); setTo(''); setPreview(true) }}>Full {year} statement</button>
            <PdfButton name="account-statement" params={{ account_id: account.account_id, from, to: until }} label="Save statement as PDF" primary />
            <span className="stat-note">For the dates picked above ({showing}).</span>
          </div>
          {preview && <DocumentView key={account.account_id} name="account-statement" params={{ account_id: account.account_id, from, to: until }} showTitle />}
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
                      <td className={styles.wrap}>{described(line)}{line.reversed && ' (reversed)'}</td>
                      <td>{line.source_label ?? line.type ?? ''}</td>
                      <td>{line.project_name ?? ''}</td>
                      <td className="num">{Number(line.money_in) !== 0 ? money(line.money_in) : ''}</td>
                      <td className="num">{Number(line.money_out) !== 0 ? money(line.money_out) : ''}</td>
                      <td className={'num' + negative(line.balance)}>{money(line.balance)}</td>
                    </tr>,
                    Number(line.fee_charged) !== 0 && !line.reversed && (
                      <tr key={line.line_id + '-fee'}>
                        <td>{line.entry_date}</td>
                        <td className={styles.wrap}>Nextudio fee charged: {line.description}</td>
                        <td>{line.source_label ?? line.type ?? ''}</td>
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

      {account && through && (
        <details className="card" open={yearOpen} onToggle={(e) => setYearOpen((e.target as HTMLDetailsElement).open)}>
          <summary><b>Full {through.slice(0, 4)} statement (locked)</b></summary>
          {yearOpen && <YearStatement key={account.account_id} account={account} year={through.slice(0, 4)} to={through} />}
        </details>
      )}
    </>
  )
}

export default AccountsTab
