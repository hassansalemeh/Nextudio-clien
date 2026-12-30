import { useEffect, useState } from 'react'
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from './auth'
import { Role } from '../shared/lib/role'
import { LogoutIcon, MenuIcon, CloseIcon } from '../shared/components/icons'
import ClientFundsInvoiceEditorPage from '../features/invoices/pages/ClientFundsInvoiceEditorPage'
import ClientsPage from '../features/clients/pages/ClientsPage'
import DashboardPage from '../features/dashboard/pages/DashboardPage'
import DayOffRequestsPage from '../features/day-off-requests/pages/DayOffRequestsPage'
import DocumentPreviewPage from '../features/documents/pages/DocumentPreviewPage'
import EmployeesPage from '../features/employees/pages/EmployeesPage'
import EstimateEditorPage from '../features/estimates/pages/EstimateEditorPage'
import EstimatesPage from '../features/estimates/pages/EstimatesPage'
import InvoiceDetailPage from '../features/invoices/pages/InvoiceDetailPage'
import InvoicesPage from '../features/invoices/pages/InvoicesPage'
import LetterEditorPage from '../features/letters/pages/LetterEditorPage'
import LettersPage from '../features/letters/pages/LettersPage'
import LoginPage from '../features/auth/pages/LoginPage'
import PaymentsPage from '../features/payments/pages/PaymentsPage'
import PendingWorkEntriesPage from '../features/pending-work/pages/PendingWorkEntriesPage'
import MyWorkDashboardPage from '../features/my-work-dashboard/pages/MyWorkDashboardPage'
import MyWorkPage from '../features/time-tracking/pages/MyWorkPage'
import ProjectDetailPage from '../features/projects/pages/ProjectDetailPage'
import ProjectFinancialSummaryPage from '../features/projects/pages/ProjectFinancialSummaryPage'
import ProjectsPage from '../features/projects/pages/ProjectsPage'
import ReceiptEditorPage from '../features/receipts/pages/ReceiptEditorPage'
import ReceiptsPage from '../features/receipts/pages/ReceiptsPage'
import SignaturesAndStampsPage from '../features/signatures-and-stamps/pages/SignaturesAndStampsPage'
import SiteVisitsPage from '../features/site-visits/pages/SiteVisitsPage'
import SiteAccountsPage from '../features/site-accounts/pages/SiteAccountsPage'
import { circleNavigate } from '../features/site-accounts/circleTransition'
import AssistantPage from '../features/assistant/pages/AssistantPage'
import BooksPage from '../features/books/pages/BooksPage'
import AssignWorkPage from '../features/work-assignments/pages/AssignWorkPage'
import TimeTrackingPage from '../features/time-tracking/pages/TimeTrackingPage'

const NAV_SECTIONS = [
  { title: 'Overview', links: [{ to: '/dashboard', label: 'Dashboard' }] },
  { title: 'Clients & Projects', links: [
    { to: '/clients', label: 'Clients' },
    { to: '/projects', label: 'Projects' },
    { to: '/estimates', label: 'Estimates' },
    { to: '/invoices', label: 'Invoices' },
    { to: '/letters', label: 'Letters' },
  ] },
  { title: 'Money', links: [
    { to: '/payments', label: 'Payments' },
    { to: '/receipts', label: 'Receipts' },
    { to: '/financial-summary', label: 'Financial Summary' },
    { to: '/signatures', label: 'Signatures & Stamps' },
  ] },
  { title: 'Team', links: [
    { to: '/employees', label: 'Employees' },
    { to: '/assignments', label: 'Assignments' },
    { to: '/time-tracking', label: 'Time Tracking' },
    { to: '/pending-work', label: 'Approvals' },
    { to: '/day-off-requests', label: 'Day-off requests' },
    { to: '/site-visits', label: 'Site visits' },
  ] },
]

function App() {
  const { user, loading, logout } = useAuth()
  const [menuOpen, setMenuOpen] = useState(false)
  const [collapsedSections, setCollapsedSections] = useState<string[]>([])
  const [pendingCount, setPendingCount] = useState<number | null>(null)
  const [dayOffPendingCount, setDayOffPendingCount] = useState<number | null>(null)
  const location = useLocation()
  const navigate = useNavigate()

  // Close the mobile menu whenever the route changes (a link was followed, or the browser back/forward was used)
  useEffect(() => {
    setMenuOpen(false)
  }, [location.pathname])

  if (loading) {
    return null
  }

  if (!user) {
    return (
      <main>
        <LoginPage />
      </main>
    )
  }

  const isEmployee = user.role === Role.Employee
  const navCounts: Record<string, number | null> = { '/pending-work': pendingCount, '/day-off-requests': dayOffPendingCount }
  const sections = isEmployee
    ? [{ title: 'My work', links: [
        { to: '/', label: 'My Work' },
        { to: '/calendar', label: 'My Calendar' },
        { to: '/site-visits', label: 'Site visits' },
      ] }]
    : NAV_SECTIONS

  // Site Accounts is a separate full-screen space, not a page of this app: it is drawn on its own,
  // without the sidebar, and reached through the circle transition from the button in the sidebar.
  // It is switched on per company: for everyone else neither the button nor the space exists (and the
  // server refuses its API regardless).
  const hasSiteAccounts = !isEmployee && user.siteAccountsEnabled
  // Books (the accounting module) is switched on per company too, and is a full-screen space of its own in the
  // same way. Once its history is imported, Site Accounts is archived: still reachable to read, from a quieter
  // link, and the server refuses every change to it.
  const hasBooks = !isEmployee && user.booksEnabled === true
  const siteAccountsArchived = hasSiteAccounts && user.siteAccountsArchived === true
  if (hasSiteAccounts && location.pathname.startsWith('/site-accounts')) {
    return <SiteAccountsPage />
  }
  if (hasBooks && location.pathname.startsWith('/books')) {
    return <BooksPage />
  }

  // The Assistant is a full-screen space too (like a chat app), for admins only
  if (!isEmployee && location.pathname.startsWith('/assistant')) {
    return <AssistantPage />
  }

  // Opens a full-screen space (Site Accounts, Assistant) with the circle transition
  function openSpace(event: React.MouseEvent<HTMLButtonElement>, to: string) {
    // opened with the keyboard there is no click position: use the middle of the button
    const box = event.currentTarget.getBoundingClientRect()
    const origin = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    circleNavigate(navigate, to, origin, 'open')
  }

  return (
    <div className="app-shell">
      <header className="mobile-toolbar">
        <button
          type="button"
          className="menu-toggle"
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={menuOpen}
          aria-controls="app-sidebar"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? <CloseIcon /> : <MenuIcon />}
        </button>
        <img className="app-logo" src="/nextudio-logo.webp" alt="Nextudio architects" />
      </header>
      {menuOpen && <div className="nav-backdrop" onClick={() => setMenuOpen(false)} />}
      <aside id="app-sidebar" className={'app-sidebar' + (menuOpen ? ' sidebar-open' : '')}>
        <div className="sidebar-brand">
          <img className="app-logo" src="/nextudio-logo.webp" alt="Nextudio architects" />
          <button type="button" className="sidebar-close" aria-label="Close menu" onClick={() => setMenuOpen(false)}>
            <CloseIcon />
          </button>
        </div>
        <nav className="sidebar-nav" aria-label="Main navigation">
          {sections.map((section) => {
            const collapsed = collapsedSections.includes(section.title)
            const activeSection = section.links.some((link) =>
              link.to === '/' ? location.pathname === '/' : location.pathname === link.to || location.pathname.startsWith(link.to + '/')
            )
            return (
              <div className="nav-section" key={section.title}>
                <button
                  type="button"
                  className={'nav-section-toggle' + (activeSection && collapsed ? ' section-active' : '')}
                  aria-expanded={!collapsed}
                  onClick={() => setCollapsedSections((current) =>
                    collapsed ? current.filter((title) => title !== section.title) : [...current, section.title]
                  )}
                >
                  <span>{section.title}</span>
                  <span className={'section-chevron' + (collapsed ? ' collapsed' : '')} aria-hidden="true">⌄</span>
                </button>
                {!collapsed && <div className="nav-section-links">
                  {section.links.map((link) => (
                    <NavLink
                      key={link.to}
                      to={link.to}
                      end={link.to === '/' || link.to === '/dashboard'}
                      className={({ isActive }) => 'nav-link' + (isActive ? ' active' : '')}
                    >
                      <span>{link.label}</span>
                      {!!navCounts[link.to] &&
                        <span className="nav-count" aria-label={`${navCounts[link.to]} pending`}>{navCounts[link.to]}</span>}
                    </NavLink>
                  ))}
                </div>}
              </div>
            )
          })}
        </nav>
        <div className="sidebar-footer">
                    {/* {!isEmployee && <button type="button" className="sidebar-space-link" onClick={(event) => openSpace(event, '/assistant')}>
            <span>Assistant</span>
            <span aria-hidden="true">→</span>
          </button>} */}
          {hasBooks && <button type="button" className="sidebar-space-link" onClick={(event) => openSpace(event, '/books')}>
            <span>Books</span>
            <span aria-hidden="true">→</span>
          </button>}
          {hasSiteAccounts && !siteAccountsArchived && <button type="button" className="sidebar-space-link" onClick={(event) => openSpace(event, '/site-accounts')}>
            <span>{siteAccountsArchived ? 'Site Accounts (archived)' : 'Site Accounts'}</span>
            <span aria-hidden="true">→</span>
          </button>}
          {isEmployee && <span className="employee-name">{user.employeeName}</span>}
          <button type="button" className="sidebar-logout" onClick={logout}><LogoutIcon /> Log out</button>
        </div>
      </aside>

      <main className="app-main">
        {isEmployee ? <Routes>
          <Route path="/" element={<MyWorkPage />} />
          <Route path="/calendar" element={<MyWorkDashboardPage />} />
          <Route path="/site-visits" element={<SiteVisitsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes> : <Routes>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/clients" element={<ClientsPage />} />
          <Route path="/employees" element={<EmployeesPage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:id" element={<ProjectDetailPage />} />
          <Route path="/assignments" element={<AssignWorkPage />} />
          <Route path="/time-tracking" element={<TimeTrackingPage />} />
          <Route path="/pending-work" element={<PendingWorkEntriesPage onPendingCountChange={setPendingCount} />} />
          <Route path="/day-off-requests" element={<DayOffRequestsPage onPendingCountChange={setDayOffPendingCount} />} />
          <Route path="/day-off-requests/:id" element={<DayOffRequestsPage onPendingCountChange={setDayOffPendingCount} />} />
          <Route path="/site-visits" element={<SiteVisitsPage />} />
          <Route path="/estimates" element={<EstimatesPage />} />
          <Route path="/estimates/:id" element={<EstimateEditorPage />} />
          <Route path="/estimates/:id/preview" element={<DocumentPreviewPage kind="estimate" />} />
          <Route path="/invoices" element={<InvoicesPage />} />
          <Route path="/invoices/new" element={<ClientFundsInvoiceEditorPage />} />
          <Route path="/invoices/:id" element={<InvoiceDetailPage />} />
          <Route path="/invoices/:id/edit" element={<ClientFundsInvoiceEditorPage />} />
          <Route path="/invoices/:id/preview" element={<DocumentPreviewPage kind="invoice" />} />
          <Route path="/receipts" element={<ReceiptsPage />} />
          <Route path="/receipts/:id" element={<ReceiptEditorPage />} />
          <Route path="/receipts/:id/preview" element={<DocumentPreviewPage kind="receipt" />} />
          <Route path="/letters" element={<LettersPage />} />
          <Route path="/letters/:id" element={<LetterEditorPage />} />
          <Route path="/letters/:id/preview" element={<DocumentPreviewPage kind="letter" />} />
          <Route path="/payments" element={<PaymentsPage />} />
          <Route path="/financial-summary" element={<ProjectFinancialSummaryPage />} />
          <Route path="/signatures" element={<SignaturesAndStampsPage />} />
        </Routes>}
      </main>
    </div>
  )
}

export default App
