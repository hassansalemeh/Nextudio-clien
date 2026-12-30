import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import PageLoader from '../../../shared/components/PageLoader'
import { apiGet } from '../../../shared/api/client'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { circleNavigate } from '../../site-accounts/circleTransition'
import { booksGet } from '../api'
import { booksYear } from '../format'
// the two typefaces of the Books space, served by the app itself (no request to a font service)
import '@fontsource/inter/400.css'
import '@fontsource/inter/600.css'
import '@fontsource/space-grotesk/500.css'
import '@fontsource/space-grotesk/700.css'
import styles from '../Books.module.css'
import type { Account, BooksData, Category, Project } from '../types'
import AccountsTab from '../components/AccountsTab'
import DashboardTab from '../components/DashboardTab'
import EstimatesTab from '../components/EstimatesTab'
import FeesTab from '../components/FeesTab'
import MoneyTab from '../components/MoneyTab'
import MonthCloseTab from '../components/MonthCloseTab'
import PartnersTab from '../components/PartnersTab'
import CustomersTab from '../components/CustomersTab'
import { EmployeesTab, SuppliersTab } from '../components/PeopleTabs'
import ReportsTab from '../components/ReportsTab'
import SettingsTab from '../components/SettingsTab'
import StatementsTab from '../components/StatementsTab'
import ToCollectTab from '../components/ToCollectTab'
import TransfersTab from '../components/TransfersTab'
import VouchersTab from '../components/VouchersTab'

// The sections of the sidebar, in the order of the admin's demo. Each keeps its own address, /books/<key>, and
// writes its own title.
const SECTIONS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'money-in', label: 'Money in' },
  { key: 'money-out', label: 'Money out' },
  { key: 'transfers', label: 'Transfers' },
  { key: 'vouchers', label: 'Receipts' },
  { key: 'statements', label: 'Statements' },
  { key: 'fees', label: 'Projects' },
  { key: 'customers', label: 'Customers' },
  { key: 'estimates', label: 'Estimates' },
  { key: 'to-collect', label: 'Invoices' },
  { key: 'suppliers', label: 'Suppliers' },
  { key: 'employees', label: 'Employees' },
  { key: 'partners', label: 'Partners' },
  { key: 'accounts', label: 'Accounts' },
  { key: 'reports', label: 'Reports' },
  { key: 'month-close', label: 'Month close' },
  { key: 'settings', label: 'Settings' },
]

// Books: the company's accounting. A full-screen space of its own (drawn without the app's sidebar, like Site
// Accounts), with its own sidebar: one section per job. Each section keeps its own address, /books/<tab>, so Back
// and refresh work.
function BooksPage() {
  const navigate = useNavigate()
  // an address that is no section (an old bookmark) opens the Dashboard
  const asked = useLocation().pathname.split('/')[2]
  const tab = SECTIONS.some((item) => item.key === asked) ? asked : 'dashboard'
  const spaceRef = useRef<HTMLDivElement>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [year, setYear] = useState(() => localDateString().slice(0, 4))
  const [historyEnd, setHistoryEnd] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const reload = useCallback(async () => {
    try {
      // the projects are read again too, so that a project made in Books shows in every project list at once
      const today = localDateString()
      const [accountRows, categoryRows, projectsResponse, calendar, settings] = await Promise.all([
        booksGet<Account[]>('/accounts'),
        booksGet<Category[]>('/categories'),
        apiGet('/api/projects'),
        booksGet<{ locked_through: string | null; months: string[]; history_end: string | null }>('/calendar'),
        booksGet<{ project_id: string; position: number | null }[]>('/project-settings'),
      ])
      if (!projectsResponse.ok) throw new Error('Could not load projects.')
      const projectRows: Project[] = await projectsResponse.json()
      setAccounts(accountRows)
      setYear(booksYear(calendar.locked_through, calendar.months, today))
      setHistoryEnd(calendar.history_end)
      setCategories(categoryRows)
      // in the order of the books: the projects that have a place there first, then the others as they were made
      const place = new Map(settings.filter((row) => row.position !== null).map((row) => [String(row.project_id), row.position as number]))
      const placeOf = (project: Project) => place.get(String(project.id)) ?? Number.MAX_SAFE_INTEGER
      setProjects([...projectRows].sort((a, b) => placeOf(a) - placeOf(b) || Number(a.id) - Number(b.id)))
      setError('')
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load the books.'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    reload()
  }, [reload])

  // a new section starts at its top
  useEffect(() => {
    spaceRef.current?.scrollTo({ top: 0 })
  }, [tab])

  function goBack(event: React.MouseEvent<HTMLButtonElement>) {
    // opened with the keyboard there is no click position: use the middle of the button
    const box = event.currentTarget.getBoundingClientRect()
    const origin = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    circleNavigate(navigate, '/dashboard', origin, 'close')
  }

  const data: BooksData = { accounts, categories, projects, year, historyEnd, reload }
  const needsSetup = !loading && accounts.filter((account) => account.kind === 'money').length === 0
  const section = tab

  return (
    <div className={styles.space} ref={spaceRef}>
      <aside className={styles.sidebar}>
        <img className={styles.logo} src="/nextudio-logo.webp" alt="Nextudio" />
        <small className={styles.logoNote}>Accounting system</small>
        <nav className={styles.nav} aria-label="Books sections">
          {SECTIONS.map((item) => (
            <Link key={item.key} to={`/books/${item.key}`} aria-current={section === item.key ? 'page' : undefined} className={styles.navItem + (section === item.key ? ' ' + styles.navItemActive : '')}>{item.label}</Link>
          ))}
        </nav>
        <button type="button" className={styles.back} onClick={goBack}>
          <span aria-hidden="true">←</span> Back to Control
        </button>
      </aside>
      <main className={styles.body}>
      {error && <p className="error-message">{error}</p>}
      {needsSetup && tab !== 'settings' && (
        <p className={styles.notice}>Start in <NavLink to="/books/settings">Settings</NavLink>: add the money accounts (safe, Whish, banks, card) with their codes, the income and cost accounts, and the categories.</p>
      )}
      {loading ? <PageLoader label="Loading the books..." /> : (
        <>
          {tab === 'dashboard' && <DashboardTab data={data} />}
          {tab === 'accounts' && <AccountsTab data={data} />}
          {tab === 'partners' && <PartnersTab data={data} />}
          {tab === 'money-in' && <MoneyTab key="in" direction="in" data={data} />}
          {tab === 'money-out' && <MoneyTab key="out" direction="out" data={data} />}
          {tab === 'transfers' && <TransfersTab data={data} />}
          {tab === 'fees' && <FeesTab data={data} />}
          {tab === 'vouchers' && <VouchersTab data={data} />}
          {tab === 'statements' && <StatementsTab data={data} />}
          {tab === 'estimates' && <EstimatesTab data={data} />}
          {tab === 'to-collect' && <ToCollectTab data={data} />}
          {tab === 'customers' && <CustomersTab />}
          {tab === 'suppliers' && <SuppliersTab data={data} />}
          {tab === 'employees' && <EmployeesTab data={data} />}
          {tab === 'reports' && <ReportsTab data={data} />}
          {tab === 'settings' && <SettingsTab data={data} />}
          {tab === 'month-close' && <MonthCloseTab data={data} />}
        </>
      )}
      </main>
    </div>
  )
}

export default BooksPage
