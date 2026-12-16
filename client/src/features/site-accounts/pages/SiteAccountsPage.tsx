import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { circleNavigate } from '../circleTransition'
import ScanReceipt from '../components/ScanReceipt'
import type { ReceiptEntry } from '../components/ScanReceipt'
import { SAMPLE_SITES } from '../sampleData'
import type { Division, Site } from '../sampleData'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const sum = (divisions: Division[]) => divisions.reduce((total, division) => total + division.spent, 0)
const receiptCount = (divisions: Division[]) => divisions.reduce((total, division) => total + division.receipts, 0)

// One division of a site: what it is, what was spent on it, and how big it is next to the site's
// biggest division (the bar), so the heavy ones stand out at a glance.
function DivisionTile({ division, largest, justAdded }: { division: Division; largest: number; justAdded: boolean }) {
  const share = largest > 0 ? Math.max((division.spent / largest) * 100, 3) : 0
  return (
    <button type="button" className={styles.division + (justAdded ? ` ${styles.divisionNew}` : '')}>
      <span className={styles.divisionName}>{division.name}</span>
      <span className={styles.divisionAmount}>{usd.format(division.spent)}</span>
      <span className={styles.bar} aria-hidden="true"><span style={{ width: `${share}%` }} /></span>
      <span className={styles.divisionNote}>{division.receipts} {division.receipts === 1 ? 'receipt' : 'receipts'}</span>
    </button>
  )
}

type SectionProps = { id: string; name: string; divisions: Division[]; facts: { label: string; value: string }[]; emptyText: string; addedDivision: string | null }

function Section({ id, name, divisions, facts, emptyText, addedDivision }: SectionProps) {
  const sorted = [...divisions].sort((a, b) => b.spent - a.spent)
  const largest = sorted[0]?.spent ?? 0
  return (
    <section id={id} className={styles.site} aria-labelledby={`${id}-title`}>
      <div className={styles.siteHead}>
        <h2 id={`${id}-title`} className={styles.siteName}>{name}</h2>
        <dl className={styles.facts}>
          {facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {sorted.length === 0 ? (
        <p className={styles.empty}>{emptyText}</p>
      ) : (
        <div className={styles.divisions}>
          {sorted.map((division) => (
            <DivisionTile key={division.name} division={division} largest={largest} justAdded={division.name === addedDivision} />
          ))}
        </div>
      )}
    </section>
  )
}

// The Site Accounts space: a separate, full-screen place (no sidebar, its own look) reached from the
// management app through the circle transition. One section per construction site, each showing its
// divisions. Runs on sample data for now (see sampleData.ts).
function SiteAccountsPage() {
  const navigate = useNavigate()
  const [sites, setSites] = useState<Site[]>(SAMPLE_SITES)
  const [scanning, setScanning] = useState(false)
  // the receipt that was just saved: its division tile is highlighted and a confirmation is shown
  const [saved, setSaved] = useState<ReceiptEntry | null>(null)

  // every division name in use, for the receipt form's picker
  const divisionNames = [...new Set(sites.flatMap((site) => site.divisions.map((division) => division.name)))].sort((a, b) => a.localeCompare(b))

  // SAMPLE: the receipt is only added to what is on screen, so it is gone after a refresh
  function saveReceipt(entry: ReceiptEntry) {
    setSites((current) => current.map((site) => {
      if (site.id !== entry.siteId) return site
      const exists = site.divisions.some((division) => division.name === entry.division)
      const divisions = exists
        ? site.divisions.map((division) => (division.name === entry.division ? { ...division, spent: division.spent + entry.amount, receipts: division.receipts + 1 } : division))
        : [...site.divisions, { name: entry.division, spent: entry.amount, receipts: 1 }]
      return { ...site, divisions }
    }))
    setScanning(false)
    setSaved(entry)
    window.setTimeout(() => document.getElementById(entry.siteId)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }

  function goBack(event: React.MouseEvent<HTMLButtonElement>) {
    // opened with the keyboard there is no click position: use the middle of the button
    const box = event.currentTarget.getBoundingClientRect()
    const origin = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    circleNavigate(navigate, '/dashboard', origin, 'close')
  }

  const jumpTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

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
          <button type="button" className={styles.scan} onClick={() => { setSaved(null); setScanning(true) }}>
            <span className={styles.scanIcon} aria-hidden="true" />
            Scan a receipt
          </button>
        </div>

        <p className={styles.sample}>Sample data. The amounts on this screen are made up, to show the layout only.</p>

        {saved && (
          <p className={styles.savedNote} role="status">
            Saved: {usd.format(saved.amount)} under {saved.division}, {sites.find((site) => site.id === saved.siteId)?.name}.
          </p>
        )}

        <nav className={styles.jump} aria-label="Jump to a site">
          {sites.map((site) => (
            <button key={site.id} type="button" onClick={() => jumpTo(site.id)}>{site.name}</button>
          ))}
        </nav>

        {sites.map((site) => (
          <Section
            key={site.id}
            id={site.id}
            name={site.name}
            divisions={site.divisions}
            emptyText="Nothing spent on this site yet."
            addedDivision={saved?.siteId === site.id ? saved.division : null}
            facts={[
              { label: 'Spent', value: usd.format(sum(site.divisions)) },
              { label: 'Receipts', value: String(receiptCount(site.divisions)) },
            ]}
          />
        ))}
      </main>

      {scanning && <ScanReceipt sites={sites} divisionNames={divisionNames} onClose={() => setScanning(false)} onSave={saveReceipt} />}
    </div>
  )
}

export default SiteAccountsPage
