import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../../../app/auth'
import { circleNavigate } from '../circleTransition'
import AddAnything from '../components/AddAnything'
import BookStatementView from '../components/BookStatementView'
import DivisionReceiptsView from '../components/DivisionReceiptsView'
import SearchBox from '../components/SearchBox'
import MonthEndView from '../components/MonthEndView'
import MissingReceiptsView from '../components/MissingReceiptsView'
import CompanyMoneyView from '../components/CompanyMoneyView'
import SiteMoneyView from '../components/SiteMoneyView'
import SitesView from '../components/SitesView'
import SupplierStatementView from '../components/SupplierStatementView'
import SuppliersView from '../components/SuppliersView'
import styles from '../SiteAccounts.module.css'

const SITES_PATH = '/site-accounts'
const SUPPLIERS_PATH = '/site-accounts/suppliers'
const MONEY_PATH = '/site-accounts/money'
const MONTH_PATH = '/site-accounts/month'

// The Site Accounts space: a separate, full-screen place (no sidebar, its own look) reached from the
// management app through the circle transition. It has its own pages - Sites (each construction site
// with its divisions), Suppliers (what each one is owed), the company's own money (the tab with its
// name) and Month end (one month checked in one place) - chosen from the address, so the browser's Back button and a refresh both land
// where they should.
function SiteAccountsPage() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { user } = useAuth()
  // the tab that holds the company's own money carries the company's name
  const companyName = user?.organizationName ?? 'Company'
  // Add: the one place where anything is recorded, reachable from every page
  const [adding, setAdding] = useState(false)
  const [savedMessage, setSavedMessage] = useState('')
  // bumped after something is saved, so the page underneath loads its numbers again
  const [refresh, setRefresh] = useState(0)

  // the "Saved: ..." line belongs to the page it was shown on; moving to another page clears it
  useEffect(() => {
    setSavedMessage('')
  }, [pathname])

  const supplierMatch = pathname.match(/^\/site-accounts\/suppliers\/(\d+)\/?$/)
  const onSuppliers = pathname.startsWith(SUPPLIERS_PATH)
  const bookMatch = pathname.match(/^\/site-accounts\/money\/(\d+)\/?$/)
  const onMoney = pathname.startsWith(MONEY_PATH)
  const onMonth = pathname.replace(/\/$/, '') === MONTH_PATH
  const siteMatch = pathname.match(/^\/site-accounts\/sites\/(\d+)\/?$/)
  const divisionMatch = pathname.match(/^\/site-accounts\/sites\/(\d+)\/divisions\/(\d+)\/?$/)

  function goBack(event: React.MouseEvent<HTMLButtonElement>) {
    // opened with the keyboard there is no click position: use the middle of the button
    const box = event.currentTarget.getBoundingClientRect()
    const origin = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    circleNavigate(navigate, '/dashboard', origin, 'close')
  }

  return (
    <div className={styles.space}>
      <header className={styles.topbar}>
        <div className={styles.brand}>
          <span className={styles.brandName}>Site Accounts</span>
          <span className={styles.brandNote}>Construction sites and their expenses</span>
        </div>
        <nav className={styles.tabs} aria-label="Site Accounts pages">
          <button type="button" aria-current={!onSuppliers && !onMoney && !onMonth ? 'page' : undefined} onClick={() => navigate(SITES_PATH)}>Sites</button>
          <button type="button" aria-current={onSuppliers ? 'page' : undefined} onClick={() => navigate(SUPPLIERS_PATH)}>Suppliers</button>
          <button type="button" aria-current={onMoney ? 'page' : undefined} onClick={() => navigate(MONEY_PATH)}>{companyName}</button>
          <button type="button" aria-current={onMonth ? 'page' : undefined} onClick={() => navigate(MONTH_PATH)}>Month end</button>
        </nav>
        <div className={styles.topbarActions}>
          <SearchBox onOpen={(path) => navigate(path)} />
          <button type="button" className={styles.addButton} onClick={() => { setSavedMessage(''); setAdding(true) }}>+ Add</button>
          <button type="button" className={styles.back} onClick={goBack}>
            <span aria-hidden="true">←</span> Back<span className={styles.wideOnly}>&nbsp;to Control</span>
          </button>
        </div>
      </header>

      <main className={styles.body} key={refresh}>
        {savedMessage && <p className={styles.savedNote} role="status">{savedMessage}</p>}
        {supplierMatch ? (
          // keyed by supplier so opening another one starts from a clean state
          <SupplierStatementView key={supplierMatch[1]} supplierId={supplierMatch[1]} onBack={() => navigate(SUPPLIERS_PATH)} />
        ) : onSuppliers ? (
          <SuppliersView onOpen={(supplierId) => navigate(`${SUPPLIERS_PATH}/${supplierId}`)} />
        ) : bookMatch ? (
          <BookStatementView key={bookMatch[1]} bookId={bookMatch[1]} onBack={() => navigate(MONEY_PATH)} />
        ) : onMonth ? (
          <MonthEndView onOpen={(path) => navigate(path)} />
        ) : onMoney ? (
          <CompanyMoneyView onOpenAccount={(bookId) => navigate(`${MONEY_PATH}/${bookId}`)} onOpenSite={(siteId) => navigate(`${SITES_PATH}/sites/${siteId}`)} />
        ) : pathname.replace(/\/$/, '') === `${SITES_PATH}/missing` ? (
          <MissingReceiptsView onBack={() => navigate(SITES_PATH)} />
        ) : divisionMatch ? (
          <DivisionReceiptsView key={`${divisionMatch[1]}-${divisionMatch[2]}`} projectId={divisionMatch[1]} divisionId={divisionMatch[2]} onBack={() => navigate(SITES_PATH)} onOpenSupplier={(supplierId) => navigate(`${SUPPLIERS_PATH}/${supplierId}`)} />
        ) : siteMatch ? (
          <SiteMoneyView key={siteMatch[1]} projectId={siteMatch[1]} onBack={() => navigate(SITES_PATH)} />
        ) : (
          <SitesView onOpenMissing={() => navigate(`${SITES_PATH}/missing`)} onOpenSite={(siteId) => navigate(`${SITES_PATH}/sites/${siteId}`)} onOpenDivision={(siteId, divisionId) => navigate(`${SITES_PATH}/sites/${siteId}/divisions/${divisionId}`)} />
        )}
      </main>

      {adding && (
        <AddAnything
          onClose={() => setAdding(false)}
          onSaved={(message) => { setAdding(false); setSavedMessage(message); setRefresh((count) => count + 1) }}
        />
      )}
    </div>
  )
}

export default SiteAccountsPage
