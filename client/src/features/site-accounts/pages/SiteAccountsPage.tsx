import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { addSite, fetchOverview, removeSite } from '../api'
import { circleNavigate } from '../circleTransition'
import ScanReceipt from '../components/ScanReceipt'
import type { DivisionTotal, Overview, SavedReceipt, Site } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

// One division of a site: what it is, what was spent on it, and how big it is next to the site's
// biggest division (the bar), so the heavy ones stand out at a glance.
function DivisionTile({ division, largest, justAdded }: { division: DivisionTotal; largest: number; justAdded: boolean }) {
  const spent = Number(division.spent)
  const share = largest > 0 ? Math.max((spent / largest) * 100, 3) : 0
  return (
    <div className={styles.division + (justAdded ? ` ${styles.divisionNew}` : '')}>
      <span className={styles.divisionName}>{division.name}</span>
      <span className={styles.divisionAmount}>{usd.format(spent)}</span>
      <span className={styles.bar} aria-hidden="true"><span style={{ width: `${share}%` }} /></span>
      <span className={styles.divisionNote}>{division.receipts} {division.receipts === 1 ? 'receipt' : 'receipts'}</span>
    </div>
  )
}

type SectionProps = { site: Site; addedDivisionId: string | null; busy: boolean; onRemove: (site: Site) => void }

function SiteSection({ site, addedDivisionId, busy, onRemove }: SectionProps) {
  const largest = Number(site.divisions[0]?.spent ?? 0) // the server sends them biggest first
  const sectionId = `site-${site.id}`
  return (
    <section id={sectionId} className={styles.site} aria-labelledby={`${sectionId}-title`}>
      <div className={styles.siteHead}>
        <div>
          <h2 id={`${sectionId}-title`} className={styles.siteName}>{site.name}</h2>
          <span className={styles.divisionNote}>{site.client_name}</span>
        </div>
        <dl className={styles.facts}>
          <div>
            <dt>Spent</dt>
            <dd>{usd.format(Number(site.spent))}</dd>
          </div>
          <div>
            <dt>Receipts</dt>
            <dd>{site.receipts}</dd>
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
            <DivisionTile key={division.id} division={division} largest={largest} justAdded={division.id === addedDivisionId} />
          ))}
        </div>
      )}
    </section>
  )
}

// The Site Accounts space: a separate, full-screen place (no sidebar, its own look) reached from the
// management app through the circle transition. One section per construction site (a project marked as
// one), each showing its divisions and what was spent on them.
function SiteAccountsPage() {
  const navigate = useNavigate()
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

  function goBack(event: React.MouseEvent<HTMLButtonElement>) {
    // opened with the keyboard there is no click position: use the middle of the button
    const box = event.currentTarget.getBoundingClientRect()
    const origin = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    circleNavigate(navigate, '/dashboard', origin, 'close')
  }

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
    <div className={styles.space}>
      <header className={styles.topbar}>
        <div className={styles.brand}>
          <span className={styles.brandName}>Site Accounts</span>
          <span className={styles.brandNote}>Construction sites and their expenses</span>
        </div>
        <button type="button" className={styles.back} onClick={goBack}>
          <span aria-hidden="true">←</span> Back to Control
        </button>
      </header>

      <main className={styles.body}>
        <div className={styles.intro}>
          <div>
            <h1 className={styles.title}>Site Accounts</h1>
            <p className={styles.lead}>Every construction site, with its divisions and what was spent on each.</p>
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
            {!addingSite && <button type="button" className={styles.jumpAdd} onClick={() => { setActionError(''); setAddingSite(true) }}>+ Add a site</button>}
          </nav>
        )}

        {addingSite && (
          <div className={styles.addSite}>
            {available.length === 0 ? (
              <p className={styles.empty}>Every project is already a site. A new site starts as a project in Control.</p>
            ) : (
              <label className={styles.field}>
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
                  Add site
                </button>
              )}
              <button type="button" className={styles.back} onClick={() => { setAddingSite(false); setProjectToAdd('') }}>Cancel</button>
            </div>
          </div>
        )}

        {overview && sites.length === 0 && !addingSite && (
          <p className={styles.placeholder}>No sites yet. Use "Add a site" to choose which projects are construction sites.</p>
        )}

        {sites.map((site) => (
          <SiteSection
            key={site.id}
            site={site}
            busy={busy}
            addedDivisionId={saved?.receipt.project_id === site.id ? saved.receipt.division_id : null}
            onRemove={(target) => changeSites(() => removeSite(target.id), 'Could not remove the site.')}
          />
        ))}
      </main>

      {scanning && overview && (
        <ScanReceipt
          sites={sites}
          divisions={overview.divisions}
          onClose={() => setScanning(false)}
          onDivisionCreated={(division) => setOverview((current) => (current
            ? { ...current, divisions: [...current.divisions, division].sort((a, b) => a.name.localeCompare(b.name)) }
            : current))}
          onSaved={handleSaved}
        />
      )}
    </div>
  )
}

export default SiteAccountsPage
