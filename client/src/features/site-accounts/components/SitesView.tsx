import { useEffect, useState } from 'react'
import { addSite, fetchOverview, removeSite } from '../api'
import ScanReceipt from './ScanReceipt'
import type { DivisionTotal, Overview, SavedReceipt, Site } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

// One division of a site: what it is, what was spent on it, and how big it is next to the site's
// biggest division (the bar), so the heavy ones stand out at a glance.
function DivisionTile({ division, largest, justAdded, onOpen }: { division: DivisionTotal; largest: number; justAdded: boolean; onOpen: () => void }) {
  const spent = Number(division.spent)
  const share = largest > 0 ? Math.max((spent / largest) * 100, 3) : 0
  return (
    <button type="button" className={`${styles.division} ${styles.divisionButton}` + (justAdded ? ` ${styles.divisionNew}` : '')} onClick={onOpen} aria-label={`${division.name}: open its receipts`}>
      <span className={styles.divisionName}>{division.name}</span>
      <span className={styles.divisionAmount}>{usd.format(spent)}</span>
      <span className={styles.bar} aria-hidden="true"><span style={{ width: `${share}%` }} /></span>
      <span className={styles.divisionNote}>{division.receipts} {division.receipts === 1 ? 'receipt' : 'receipts'} · open</span>
    </button>
  )
}

type SectionProps = {
  site: Site
  companyName: string
  addedDivisionId: string | null
  busy: boolean
  onRemove: (site: Site) => void
  onOpenSite: (siteId: string) => void
  onOpenDivision: (siteId: string, divisionId: string) => void
}

function SiteSection({ site, companyName, addedDivisionId, busy, onRemove, onOpenSite, onOpenDivision }: SectionProps) {
  const money = site.money
  const largest = Number(site.divisions[0]?.spent ?? 0) // the server sends them biggest first
  const sectionId = `site-${site.id}`
  return (
    <section id={sectionId} className={styles.site} aria-labelledby={`${sectionId}-title`}>
      <div className={styles.siteHead}>
        <div>
          <h2 id={`${sectionId}-title`} className={styles.siteName}>{site.name}</h2>
          <span className={styles.divisionNote}>{site.client_name}</span>
          <button type="button" className={styles.textButton} onClick={() => onOpenSite(site.id)}>Client payments and {companyName}'s share</button>
        </div>
        <dl className={styles.facts}>
          <div>
            <dt>Client paid in</dt>
            <dd>{usd.format(Number(money?.client_paid ?? 0))}</dd>
          </div>
          <div>
            <dt>Costs ({site.receipts} {site.receipts === 1 ? 'receipt' : 'receipts'})</dt>
            <dd>{usd.format(Number(site.spent))}</dd>
          </div>
          <div>
            <dt>For {companyName}</dt>
            <dd>{usd.format(Number(money?.company_share ?? 0))}</dd>
          </div>
          <div className={Number(money?.left ?? 0) < 0 ? styles.owed : styles.settled}>
            <dt>Left for the site</dt>
            <dd>{usd.format(Number(money?.left ?? 0))}</dd>
          </div>
        </dl>
      </div>
      {site.divisions.length === 0 ? (
        <p className={styles.empty}>
          Nothing spent on this site yet.{' '}
          {/* only an empty site can be taken out again: one with receipts would drop them from every total */}
          <button type="button" className={styles.textButton} disabled={busy} onClick={() => onRemove(site)}>Remove this site</button>
        </p>
      ) : (
        <div className={styles.divisions}>
          {site.divisions.map((division) => (
            <DivisionTile key={division.id} division={division} largest={largest} justAdded={division.id === addedDivisionId} onOpen={() => onOpenDivision(site.id, division.id)} />
          ))}
        </div>
      )}
    </section>
  )
}

// The Sites page of the space: one section per construction site (a project marked as one), each
// showing its divisions and what was spent on them.
function SitesView({ onOpenSite, onOpenDivision }: { onOpenSite: (siteId: string) => void; onOpenDivision: (siteId: string, divisionId: string) => void }) {
  const [overview, setOverview] = useState<Overview | null>(null)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [addingSite, setAddingSite] = useState(false)
  const [projectToAdd, setProjectToAdd] = useState('')
  // the receipt that was just saved: its division is highlighted and a confirmation is shown
  const [saved, setSaved] = useState<{ receipt: SavedReceipt; fileMissing: boolean } | null>(null)

  useEffect(() => {
    fetchOverview()
      .then(setOverview)
      .catch((err) => setLoadError(err instanceof Error ? err.message : 'Could not load Site Accounts.'))
  }, [])

  const jumpTo = (siteId: string) => document.getElementById(`site-${siteId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  // Adding and removing a site both answer with the refreshed overview
  async function changeSites(action: () => Promise<Overview>, fallback: string) {
    setActionError('')
    setBusy(true)
    try {
      setOverview(await action())
      setAddingSite(false)
      setProjectToAdd('')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : fallback)
    } finally {
      setBusy(false)
    }
  }

  async function handleSaved(receipt: SavedReceipt, fileMissing: boolean) {
    setScanning(false)
    setSaved({ receipt, fileMissing })
    try {
      setOverview(await fetchOverview())
      window.setTimeout(() => jumpTo(receipt.project_id), 50)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'The receipt was saved, but the totals could not be refreshed. Reload the page.')
    }
  }

  const sites = overview?.sites ?? []
  const available = overview?.available_projects ?? []
  const savedSite = saved ? sites.find((site) => site.id === saved.receipt.project_id) : undefined
  const savedDivision = savedSite?.divisions.find((division) => division.id === saved?.receipt.division_id)

  return (
    <>
        <div className={styles.intro}>
          <div>
            <h1 className={styles.title}>Site Accounts</h1>
            <p className={styles.lead}>Every construction site: what the client paid in, what it cost by division, and what is left. Press a division to see its receipts.</p>
          </div>
          {sites.length > 0 && (
            <button type="button" className={styles.scan} onClick={() => { setSaved(null); setActionError(''); setScanning(true) }}>
              <span className={styles.scanIcon} aria-hidden="true" />
              Scan a receipt
            </button>
          )}
        </div>

        {loadError && <p className={styles.formError} role="alert">{loadError}</p>}
        {!overview && !loadError && <p className={styles.empty} role="status">Loading the sites...</p>}

        {saved && savedSite && (
          <p className={styles.savedNote} role="status">
            Saved: {usd.format(Number(saved.receipt.amount))} under {savedDivision?.name ?? 'its division'}, {savedSite.name}.
            {saved.fileMissing && ' Its file was not uploaded.'}
          </p>
        )}
        {actionError && <p className={styles.formError} role="alert">{actionError}</p>}

        {overview && (
          <nav className={styles.jump} aria-label="Sites">
            {sites.map((site) => (
              <button key={site.id} type="button" onClick={() => jumpTo(site.id)}>{site.name}</button>
            ))}
            {!addingSite && <button type="button" className={styles.jumpAdd} onClick={() => { setActionError(''); setAddingSite(true) }}>+ Add a project as a site</button>}
          </nav>
        )}

        {addingSite && (
          <div className={styles.addSite}>
            {available.length === 0 ? (
              <p className={styles.empty}>Every project in Control is already a site here. A new site starts as a project in Control.</p>
            ) : (
              <label className={styles.field}>
                <span className={styles.panelTitle}>Add a project as a site</span>
                <span className={styles.empty}>Choose a project from Control. It will appear here so its receipts can be filed.</span>
                Which project is a construction site?
                <select value={projectToAdd} onChange={(e) => setProjectToAdd(e.target.value)}>
                  <option value="">Choose a project</option>
                  {available.map((project) => (
                    <option key={project.id} value={project.id}>{project.name} ({project.client_name})</option>
                  ))}
                </select>
              </label>
            )}
            <div className={styles.formActions}>
              {available.length > 0 && (
                <button type="button" className={styles.scan} disabled={busy || !projectToAdd} onClick={() => changeSites(() => addSite(projectToAdd), 'Could not add the site.')}>
                  Add it as a site
                </button>
              )}
              <button type="button" className={styles.back} onClick={() => { setAddingSite(false); setProjectToAdd('') }}>Cancel</button>
            </div>
          </div>
        )}

        {overview && sites.length === 0 && !addingSite && (
          <p className={styles.placeholder}>No sites yet. Use "Add a project as a site" to choose which projects from Control are construction sites.</p>
        )}

        {sites.map((site) => (
          <SiteSection
            key={site.id}
            site={site}
            companyName={overview?.company_name ?? 'the company'}
            onOpenSite={onOpenSite}
            onOpenDivision={onOpenDivision}
            busy={busy}
            addedDivisionId={saved?.receipt.project_id === site.id ? saved.receipt.division_id : null}
            onRemove={(target) => changeSites(() => removeSite(target.id), 'Could not remove the site.')}
          />
        ))}

      {scanning && overview && (
        <ScanReceipt
          sites={sites}
          divisions={overview.divisions}
          suppliers={overview.suppliers}
          onSupplierCreated={(supplier) => setOverview((current) => (current
            ? { ...current, suppliers: [...current.suppliers, supplier].sort((a, b) => a.name.localeCompare(b.name)) }
            : current))}
          onClose={() => setScanning(false)}
          onDivisionCreated={(division) => setOverview((current) => (current
            ? { ...current, divisions: [...current.divisions, division].sort((a, b) => a.name.localeCompare(b.name)) }
            : current))}
          onSaved={handleSaved}
        />
      )}
    </>
  )
}

export default SitesView
