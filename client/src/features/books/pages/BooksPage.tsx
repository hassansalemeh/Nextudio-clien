import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import PageLoader from '../../../shared/components/PageLoader'
import { apiGet } from '../../../shared/api/client'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { circleNavigate } from '../../site-accounts/circleTransition'
import { booksGet } from '../api'
import styles from '../Books.module.css'
import type { Account, BooksData, Category, Project } from '../types'
import AccountsTab from '../components/AccountsTab'
import DashboardTab from '../components/DashboardTab'
import FeesTab from '../components/FeesTab'
import MoneyTab from '../components/MoneyTab'
import MonthCloseTab from '../components/MonthCloseTab'
import OverviewTab from '../components/OverviewTab'
import PartnersTab from '../components/PartnersTab'
import CustomersTab from '../components/CustomersTab'
import { EmployeesTab, SuppliersTab } from '../components/PeopleTabs'
import ReportsTab from '../components/ReportsTab'
import SettingsTab from '../components/SettingsTab'
import StatementsTab from '../components/StatementsTab'
import ToCollectTab from '../components/ToCollectTab'
import TransfersTab from '../components/TransfersTab'
import VouchersTab from '../components/VouchersTab'

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'money-in', label: 'Money in' },
  { key: 'money-out', label: 'Money out' },
  { key: 'transfers', label: 'Transfers' },
  { key: 'accounts', label: 'Accounts' },
  { key: 'fees', label: 'Fees' },
  { key: 'vouchers', label: 'Vouchers' },
  { key: 'statements', label: 'Statements' },
  { key: 'to-collect', label: 'To collect' },
  { key: 'partners', label: 'Partners' },
  { key: 'customers', label: 'Customers' },
  { key: 'suppliers', label: 'Suppliers' },
  { key: 'employees', label: 'Employees' },
  { key: 'reports', label: 'Reports' },
  { key: 'settings', label: 'Accounts & categories' },
  { key: 'month-close', label: 'Month close' },
]

// Books: the company's accounting. A full-screen space of its own (drawn without the app's sidebar, like Site
// Accounts), with one tab per job. Each tab keeps its own address, /books/<tab>, so Back and refresh work.
function BooksPage() {
  const navigate = useNavigate()
  const tab = useLocation().pathname.split('/')[2] || 'overview'
  const spaceRef = useRef<HTMLDivElement>(null)
  const tabsRef = useRef<HTMLElement>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const reload = useCallback(async () => {
    try {
      const [accountRows, categoryRows] = await Promise.all([booksGet<Account[]>('/accounts'), booksGet<Category[]>('/categories')])
      setAccounts(accountRows)
      setCategories(categoryRows)
      setError('')
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load the books.'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    reload()
    apiGet('/api/projects')
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error('Could not load projects.'))))
      .then((rows: Project[]) => setProjects([...rows].sort((a, b) => a.name.localeCompare(b.name))))
      .catch((err) => setError(getErrorMessage(err, 'Could not load projects.')))
  }, [reload])

  // a new tab starts at its top, and on a phone (where the tabs are one row that scrolls sideways) the chosen tab
  // is brought into view
  useEffect(() => {
    spaceRef.current?.scrollTo({ top: 0 })
    tabsRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [tab])

  function goBack(event: React.MouseEvent<HTMLButtonElement>) {
    // opened with the keyboard there is no click position: use the middle of the button
    const box = event.currentTarget.getBoundingClientRect()
    const origin = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    circleNavigate(navigate, '/dashboard', origin, 'close')
  }

  const data: BooksData = { accounts, categories, projects, reload }
  const needsSetup = !loading && accounts.filter((account) => account.kind === 'money').length === 0

  return (
    <div className={styles.space} ref={spaceRef}>
      <header className={styles.topbar}>
        <div className={styles.brand}>
          <span className={styles.brandName}>Books</span>
          <span className={styles.brandNote}>The company&apos;s accounts: money in and out, vouchers, statements, reports and the month close</span>
        </div>
        <button type="button" className={styles.back} onClick={goBack}>
          <span aria-hidden="true">←</span> Back<span className={styles.wideOnly}>&nbsp;to Control</span>
        </button>
      </header>
      <nav className={styles.spaceTabs} aria-label="Books sections" ref={tabsRef}>
        {TABS.map((item) => (
          <Link key={item.key} to={`/books/${item.key}`} aria-current={tab === item.key ? 'page' : undefined} className={styles.spaceTab + (tab === item.key ? ' ' + styles.spaceTabActive : '')}>{item.label}</Link>
        ))}
      </nav>
      <main className={styles.body}>
      {error && <p className="error-message">{error}</p>}
      {needsSetup && tab !== 'settings' && (
        <p className={styles.notice}>Start in <NavLink to="/books/settings">Accounts &amp; categories</NavLink>: add the money accounts (safe, Whish, banks, card) with their codes, the income and cost accounts, and the categories.</p>
      )}
      {loading ? <PageLoader label="Loading the books..." /> : (
        <>
          {tab === 'overview' && <OverviewTab />}
          {tab === 'dashboard' && <DashboardTab data={data} />}
          {tab === 'accounts' && <AccountsTab data={data} />}
          {tab === 'partners' && <PartnersTab />}
          {tab === 'money-in' && <MoneyTab key="in" direction="in" data={data} />}
          {tab === 'money-out' && <MoneyTab key="out" direction="out" data={data} />}
          {tab === 'transfers' && <TransfersTab data={data} />}
          {tab === 'fees' && <FeesTab data={data} />}
          {tab === 'vouchers' && <VouchersTab data={data} />}
          {tab === 'statements' && <StatementsTab data={data} />}
          {tab === 'to-collect' && <ToCollectTab data={data} />}
          {tab === 'customers' && <CustomersTab />}
          {tab === 'suppliers' && <SuppliersTab data={data} />}
          {tab === 'employees' && <EmployeesTab data={data} />}
          {tab === 'reports' && <ReportsTab data={data} />}
          {tab === 'settings' && <SettingsTab data={data} />}
          {tab === 'month-close' && <MonthCloseTab />}
        </>
      )}
      </main>
    </div>
  )
}

export default BooksPage
