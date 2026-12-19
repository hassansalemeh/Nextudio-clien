import { useEffect, useState } from 'react'
import { addSite, fetchOverview, removeSite } from '../api'
import type { DivisionTotal, Overview, Site } from '../types'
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
type ViewProps = { onOpenSite: (siteId: string) => void; onOpenDivision: (siteId: string, divisionId: string) => void; onOpenMissing: () => void }

function SitesView({ onOpenSite, onOpenDivision, onOpenMissing }: ViewProps) {
  const [overview, setOverview] = useState<Overview | null>(null)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [addingSite, setAddingSite] = useState(false)
  const [projectToAdd, setProjectToAdd] = useState('')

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

  const sites = overview?.sites ?? []
  const available = overview?.available_projects ?? []

  return (
    <>
        <div className={styles.intro}>
          <div>
            <h1 className={styles.title}>Site Accounts</h1>
            <p className={styles.lead}>Every construction site: what the client paid in, what it cost by division, and what is left. Press a division to see its receipts. To record anything, use Add at the top.</p>
          </div>
        </div>

        {loadError && <p className={styles.formError} role="alert">{loadError}</p>}
        {!overview && !loadError && <p className={styles.empty} role="status">Loading the sites...</p>}

        {actionError && <p className={styles.formError} role="alert">{actionError}</p>}
        {overview && overview.missing_receipts > 0 && (
          <button type="button" className={styles.missingLink} onClick={onOpenMissing}>
            {overview.missing_receipts} {overview.missing_receipts === 1 ? 'entry has' : 'entries have'} no receipt yet · see them
          </button>
        )}

        {overview && (
          <nav className={styles.jump} aria-label="Sites">
            {sites.map((site) => (
              <button key={site.id} type="button" onClick={() => jumpTo(site.id)}>{site.name}</button>
            ))}
            {!addingSite && <button type="button" className={styles.jumpAdd} onClick={() => { setActionError(''); setAddingSite(true) }}>Show another project as a site</button>}
          </nav>
        )}

        {addingSite && (
          <div className={styles.addSite}>
            {available.length === 0 ? (
              <p className={styles.empty}>Every project in Control is already a site here. A new site starts as a project in Control.</p>
            ) : (
              <label className={styles.field}>
                <span className={styles.panelTitle}>Show another project as a site</span>
                <span className={styles.empty}>Choose a project from Control. It will appear here even before it has a receipt. (Add at the top does this by itself when you file something under a new project.)</span>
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
                  Show it as a site
                </button>
              )}
              <button type="button" className={styles.back} onClick={() => { setAddingSite(false); setProjectToAdd('') }}>Cancel</button>
            </div>
          </div>
        )}

        {overview && sites.length === 0 && !addingSite && (
          <p className={styles.placeholder}>No sites yet. Use "Show another project as a site" to choose which projects from Control are construction sites, or just use Add at the top: a project becomes a site the first time something is filed under it.</p>
        )}

        {sites.map((site) => (
          <SiteSection
            key={site.id}
            site={site}
            companyName={overview?.company_name ?? 'the company'}
            onOpenSite={onOpenSite}
            onOpenDivision={onOpenDivision}
            busy={busy}
            addedDivisionId={null}
            onRemove={(target) => changeSites(() => removeSite(target.id), 'Could not remove the site.')}
          />
        ))}

    </>
  )
}

export default SitesView
