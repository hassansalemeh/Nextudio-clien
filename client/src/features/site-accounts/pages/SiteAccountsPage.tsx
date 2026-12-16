import { useLocation, useNavigate } from 'react-router-dom'
import { circleNavigate } from '../circleTransition'
import SitesView from '../components/SitesView'
import SupplierStatementView from '../components/SupplierStatementView'
import SuppliersView from '../components/SuppliersView'
import styles from '../SiteAccounts.module.css'

const SITES_PATH = '/site-accounts'
const SUPPLIERS_PATH = '/site-accounts/suppliers'

// The Site Accounts space: a separate, full-screen place (no sidebar, its own look) reached from the
// management app through the circle transition. It has its own two pages - Sites (each construction
// site with its divisions) and Suppliers (what each one is owed) - chosen from the address, so the
// browser's Back button and a refresh both land where they should.
function SiteAccountsPage() {
  const navigate = useNavigate()
  const { pathname } = useLocation()

  const supplierMatch = pathname.match(/^\/site-accounts\/suppliers\/(\d+)\/?$/)
  const onSuppliers = pathname.startsWith(SUPPLIERS_PATH)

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
          <button type="button" aria-current={!onSuppliers ? 'page' : undefined} onClick={() => navigate(SITES_PATH)}>Sites</button>
          <button type="button" aria-current={onSuppliers ? 'page' : undefined} onClick={() => navigate(SUPPLIERS_PATH)}>Suppliers</button>
        </nav>
        <button type="button" className={styles.back} onClick={goBack}>
          <span aria-hidden="true">←</span> Back to Control
        </button>
      </header>

      <main className={styles.body}>
        {supplierMatch ? (
          // keyed by supplier so opening another one starts from a clean state
          <SupplierStatementView key={supplierMatch[1]} supplierId={supplierMatch[1]} onBack={() => navigate(SUPPLIERS_PATH)} />
        ) : onSuppliers ? (
          <SuppliersView onOpen={(supplierId) => navigate(`${SUPPLIERS_PATH}/${supplierId}`)} />
        ) : (
          <SitesView />
        )}
      </main>
    </div>
  )
}

export default SiteAccountsPage
