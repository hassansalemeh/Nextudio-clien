import { useEffect, useRef, useState } from 'react'
import { addBookEntry, addSite, addSiteMoney, checkCapture, createDivision, createReceipt, createSupplier, fetchCaptureSuggestion, fetchOverview, uploadReceiptFile, readReceiptFile } from '../api'
import type { CaptureKind, CaptureMatch, CaptureSuggestion, Overview, SavedReceipt } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const MAX_FILE_BYTES = 10 * 1024 * 1024

const today = () => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}
const formatSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)
const isPdfFile = (file: File) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
// iPhone photos picked from the library can arrive with no type at all, only their extension
const isPhotoFile = (file: File) => file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)

// Who the money went to, for a cost on a site: someone already in the list, a new supplier to add
// under the typed name, or nobody named (a small cash purchase). null = not decided yet.
type Person = { type: 'existing'; id: string; name: string } | { type: 'new' } | { type: 'none' } | null

type Props = { onClose: () => void; onSaved: (message: string) => void }

// Add: the one place where anything is recorded. The user gives who and how much (with the receipt's
// photo or PDF if there is one); the system proposes what it is and where it belongs from the
// company's own history, and shows it as one card to confirm. It only asks about what it could not
// work out. Reading the details from the photo itself is not connected yet.
function AddAnything({ onClose, onSaved }: Props) {
  const [overview, setOverview] = useState<Overview | null>(null)
  const [stage, setStage] = useState<'what' | 'card'>('what')
  const [file, setFile] = useState<File | null>(null)
  const [who, setWho] = useState('')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')
  const [similar, setSimilar] = useState<{ id: string; name: string }[]>([])
  const [siteOptions, setSiteOptions] = useState<{ id: string; name: string }[]>([])
  const [divisionOptions, setDivisionOptions] = useState<{ id: string; name: string }[]>([])
  const [history, setHistory] = useState<CaptureSuggestion['history']>([])
  // the card: everything below can come from the proposal or from the user
  const [kind, setKind] = useState<CaptureKind | null>(null)
  const [person, setPerson] = useState<Person>(null)
  const [siteId, setSiteId] = useState('')
  const [divisionId, setDivisionId] = useState('')
  const [placeId, setPlaceId] = useState('')
  const [paidNow, setPaidNow] = useState(true)
  const [date, setDate] = useState(today())
  const [reference, setReference] = useState('')
  const [changing, setChanging] = useState(false)
  const [newDivision, setNewDivision] = useState('')
  // things already in that look like this one; shown once, for the user to say same or different
  const [matches, setMatches] = useState<CaptureMatch[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

    // the reader: while it is looking at the photo, and what it said afterwards
  const [reading, setReading] = useState(false)
  const [readNote, setReadNote] = useState('')
  // set once a receipt is saved but its file failed to upload: only the upload is retried
  const [savedWithoutFile, setSavedWithoutFile] = useState<{ receipt: SavedReceipt; message: string } | null>(null)
  // whatever is changed on the card, an earlier look-alike warning no longer applies to it
  useEffect(() => {
    setMatches(null)
  }, [kind, person, siteId, divisionId, placeId, paidNow, date, reference, amount, who, file])

  const cameraInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    fetchOverview()
      .then(setOverview)
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load Site Accounts.'))
  }, [])

  // Escape closes the screen (not while something is being saved)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Closing after the receipt was saved must still tell the page, or its totals would be stale
  function close() {
    if (savedWithoutFile) onSaved(`${savedWithoutFile.message} Its file was not uploaded.`)
    else onClose()
  }

  function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0]
    event.target.value = ''
    if (!chosen) return
    if (!isPdfFile(chosen) && !isPhotoFile(chosen)) return setError('Choose a photo or a PDF of the receipt.')
    if (chosen.size > MAX_FILE_BYTES) return setError(`That file is ${formatSize(chosen.size)}. The largest a receipt can be is 10 MB.`)
        setError('')
    setFile(chosen)
    readFrom(chosen)
  }

  // What the reader last put in each box. A box is the reader's to change as long as it still holds
  // exactly that (or is empty); once someone types in it, it is theirs and the reader leaves it alone.
  const readerFilled = useRef({ who: '', amount: '', reference: '', note: '', date: '' })
  // Counts the photos chosen: an answer that arrives for an older photo is dropped
  const readCount = useRef(0)

  // Puts a new reading in the boxes, replacing the reading of the photo before it. A value of '' clears
  // what the last photo filled; anything typed by hand stays.
  function fillFromReader(next: { who: string; amount: string; reference: string; note: string; date: string }) {
    const last = readerFilled.current
    const replace = (lastValue: string, nextValue: string) => (typed: string) => (typed === '' || typed === lastValue ? nextValue : typed)
    setWho(replace(last.who, next.who))
    setAmount(replace(last.amount, next.amount))
    setReference(replace(last.reference, next.reference))
    setNote(replace(last.note, next.note))
    // the date box is never empty: it goes back to today when the reader has no date for this photo
    setDate((current) => (current === today() || current === last.date ? next.date || today() : current))
    readerFilled.current = next
  }

  // Asks the reader what the receipt says and fills the boxes. Choosing another photo replaces what the
  // first one filled. It never replaces something typed by hand, and if it cannot read the receipt the
  // boxes are left without the old photo's values.
  async function readFrom(chosen: File) {
    const mine = (readCount.current += 1)
    setReading(true)
    setReadNote('')
    try {
      const form = await readReceiptFile(chosen)
      if (mine !== readCount.current) return
      fillFromReader({
        who: form.who ?? '',
        amount: form.amount === null ? '' : String(form.amount),
        reference: form.reference ?? '',
        note: form.note ?? '',
        date: form.date && form.date <= today() ? form.date : '',
      })
      setReadNote(form.unsure.length > 0 ? `Filled from the photo. Please check: ${form.unsure.join(', ')}.` : 'Filled from the photo. Check it before you continue.')
    } catch (err) {
      if (mine !== readCount.current) return
      // what the photo before it filled does not belong to this one
      fillFromReader({ who: '', amount: '', reference: '', note: '', date: '' })
      // the server's own words when it has some (for example: the reader is switched off, or the
      // photo is in a format it cannot open)
      setReadNote(err instanceof Error && err.message ? err.message : 'Could not read the receipt. Type the details.')
    } finally {
      if (mine === readCount.current) setReading(false)
    }
  }

  // Taking the photo away takes away what was read from it
  function removeFile() {
    readCount.current += 1
    setFile(null)
    setReading(false)
    setReadNote('')
    fillFromReader({ who: '', amount: '', reference: '', note: '', date: '' })
  }

  // Put a proposal on the card. Only what the history answered with one voice is filled in.
  function applySuggestion(suggestion: CaptureSuggestion, keepKind: boolean) {
    setReason(suggestion.reason)
    setSimilar(suggestion.similar_suppliers)
    setSiteOptions(suggestion.site_options)
    setDivisionOptions(suggestion.division_options)
    setHistory(suggestion.history)
    if (!keepKind) setKind(suggestion.kind)
    if (suggestion.supplier) setPerson({ type: 'existing', ...suggestion.supplier })
    setSiteId(suggestion.site?.id ?? '')
    setDivisionId(suggestion.division?.id ?? '')
    if (suggestion.place) setPlaceId(suggestion.place.id)
  }

  async function handleNext(event: React.FormEvent) {
    event.preventDefault()
    const value = Number(amount)
    if (!who.trim()) return setError('Say who was paid, or who paid.')
    if (amount === '' || Number.isNaN(value) || value <= 0) return setError('Enter the amount.')
    setError('')
    setBusy(true)
    try {
      setPerson(null)
      setChanging(false)
      applySuggestion(await fetchCaptureSuggestion(who.trim()), false)
      setStage('card')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not work out where this belongs.')
    } finally {
      setBusy(false)
    }
  }

  // The divisions this supplier's earlier receipts used on one site, most used first
  const divisionsOn = (forSite: string) =>
    history.filter((row) => row.site_id === forSite).sort((a, b) => b.times - a.times).map((row) => ({ id: row.division_id, name: row.division_name }))

  // Choosing the site: if this supplier only ever did one division there, that is filled in too
  function chooseSite(id: string) {
    setSiteId(id)
    const known = divisionsOn(id)
    if (known.length === 1 && kind === 'site_cost') setDivisionId(known[0].id)
  }

  // A division that does not exist yet: it is created and chosen in the same step
  async function addDivision() {
    const divisionName = newDivision.trim()
    if (!divisionName) return setError('Type the name of the new division.')
    setError('')
    setBusy(true)
    try {
      const created = await createDivision(divisionName)
      setOverview((current) => (current ? { ...current, divisions: [...current.divisions, created].sort((a, b) => a.name.localeCompare(b.name)) } : current))
      setDivisionId(created.id)
      setNewDivision('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the division.')
    } finally {
      setBusy(false)
    }
  }

  // "Same person as X" (or picking someone from the list): the card takes that supplier's history
  async function chooseExisting(supplier: { id: string; name: string }) {
    setError('')
    setBusy(true)
    try {
      applySuggestion(await fetchCaptureSuggestion(supplier.name), true)
      setPerson({ type: 'existing', ...supplier })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load that supplier.')
    } finally {
      setBusy(false)
    }
  }

  if (!overview) {
    return (
      <div className={styles.sheet} role="dialog" aria-modal="true" aria-label="Add">
        <header className={styles.sheetBar}>
          <span className={styles.brandName}>Add</span>
          <button type="button" className={styles.back} onClick={onClose}>Close</button>
        </header>
        <div className={styles.sheetBody}>
          {error ? <p className={styles.formError} role="alert">{error}</p> : <p className={styles.empty} role="status">Loading...</p>}
        </div>
      </div>
    )
  }

  const company = overview.company_name
  const name = who.trim()
  const value = Number(amount)
  const isSiteKind = kind === 'site_cost' || kind === 'client_in'
  const isCompanyKind = kind === 'company_out' || kind === 'company_in'
  const site = overview.sites.find((item) => item.id === siteId)
  // a project of Control that is not a site yet: choosing it makes it one, in the same step
  const newSite = overview.available_projects.find((item) => item.id === siteId)
  const siteName = site?.name ?? newSite?.name ?? ''
  const division = overview.divisions.find((item) => item.id === divisionId)
  const place = overview.places.find((item) => item.id === placeId)
  const personName = person?.type === 'existing' ? person.name : person?.type === 'new' ? name : ''

  // what is still unanswered, in the order it is asked
  const needsKind = kind === null
  const needsPerson = kind === 'site_cost' && person === null
  const needsSite = isSiteKind && !siteName && !needsPerson
  const needsDivision = kind === 'site_cost' && !division && !needsPerson && !needsSite
  const needsPlace = isCompanyKind && !place
  const laterWithoutSupplier = kind === 'site_cost' && !paidNow && (person === null || person.type === 'none')
  const ready = !needsKind && !needsPerson && !needsSite && !needsDivision && !needsPlace && !laterWithoutSupplier && value > 0 && !!date

  const siteChoices = (siteOptions.length > 0 ? siteOptions : overview.sites).slice(0, 6)
  const onThisSite = divisionsOn(siteId)
  const divisionChoices = (onThisSite.length > 0 ? onThisSite : divisionOptions).slice(0, 6)

  function headline() {
    const money = usd.format(value)
    if (kind === 'site_cost') return person?.type === 'none' ? `${money} spent, no supplier named` : `${money} to ${personName || name}`
    if (kind === 'client_in') return `${money} from ${name}`
    if (kind === 'company_out') return `${money} out of ${company}'s ${place?.name ?? 'money'}`
    if (kind === 'company_in') return `${money} into ${company}'s ${place?.name ?? 'money'}`
    return `${money} · ${name}`
  }

  function whereLine() {
    if (kind === 'site_cost') return [siteName || 'Site not chosen yet', division?.name ?? 'Division not chosen yet'].join(' · ')
    if (kind === 'client_in') return siteName ? `Paid in by the client for ${siteName}` : 'Site not chosen yet'
    if (isCompanyKind) return [name, note.trim()].filter(Boolean).join(' · ')
    return ''
  }

  // Confirm: first look for the same thing already in. If something turns up, stop and ask; the
  // user's "it is a different one" then saves without looking again.
  async function handleConfirm(skipCheck = false) {
    if (!ready || !kind) return
    setError('')
    setBusy(true)
    try {
      if (!skipCheck) {
        const found = await checkCapture({
          kind,
          amount: value,
          date,
          who: name,
          supplier_id: person?.type === 'existing' ? person.id : null,
          reference,
          site_id: isSiteKind && site ? site.id : null,
          place_id: isCompanyKind ? placeId : null,
        })
        if (found.matches.length > 0) return setMatches(found.matches)
      }
      setMatches(null)
      // a project that is not a site yet becomes one first
      if (isSiteKind && newSite) await addSite(newSite.id)

      if (kind === 'site_cost') {
        let supplierId: string | null = person?.type === 'existing' ? person.id : null
        if (person?.type === 'new') supplierId = (await createSupplier({ name, trade: '', phone: '' })).id
        const receipt = await createReceipt({
          project_id: siteId,
          division_id: divisionId,
          supplier_id: supplierId,
          payment: paidNow ? 'paid' : 'later',
          amount: value,
          expense_date: date,
          reference,
          note,
        })
        const message = `Saved: ${headline()}, ${siteName} · ${division?.name}.`
        if (file) {
          try {
            await uploadReceiptFile(receipt.id, file)
          } catch (err) {
            // the receipt is in; only its file is not. Say exactly that, and let them retry just the upload.
            setSavedWithoutFile({ receipt, message })
            setError(`It is saved, but its file could not be uploaded: ${err instanceof Error ? err.message : 'unknown problem'}`)
            return
          }
        }
        return onSaved(message)
      }

      if (kind === 'client_in') {
        await addSiteMoney(siteId, { kind: 'client_in', amount: value, entry_date: date, note, place_id: null })
        return onSaved(`Saved: ${headline()}, paid in for ${siteName}.`)
      }

      await addBookEntry(placeId, { direction: kind === 'company_out' ? 'out' : 'in', amount: value, entry_date: date, description: note.trim() || name, category: name })
      onSaved(`Saved: ${headline()}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save it.')
    } finally {
      setBusy(false)
    }
  }

  // A late receipt for something already entered: the file goes onto that entry, nothing new is added
  async function attachTo(match: CaptureMatch) {
    if (!file) return
    setError('')
    setBusy(true)
    try {
      await uploadReceiptFile(match.id, file)
      onSaved(`Receipt attached to the ${usd.format(Number(match.amount))} entered on ${match.date} (${match.where}). Nothing new was added.`)
    } catch (err) {
      setError(`Could not attach the file: ${err instanceof Error ? err.message : 'unknown problem'}`)
    } finally {
      setBusy(false)
    }
  }

  async function retryUpload() {
    if (!savedWithoutFile || !file) return
    setError('')
    setBusy(true)
    try {
      await uploadReceiptFile(savedWithoutFile.receipt.id, file)
      onSaved(savedWithoutFile.message)
    } catch (err) {
      setError(`Still could not upload the file: ${err instanceof Error ? err.message : 'unknown problem'}`)
    } finally {
      setBusy(false)
    }
  }

  const newDivisionRow = (
    <div className={styles.field}>
      A new division
      <div className={styles.inline}>
        <input
          aria-label="Name of the new division"
          placeholder="e.g. Landscaping"
          value={newDivision}
          maxLength={100}
          onChange={(e) => setNewDivision(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addDivision() } }}
        />
        <button type="button" className={styles.back} onClick={addDivision} disabled={busy || !newDivision.trim()}>Add it</button>
      </div>
    </div>
  )

  // (the warning about a look-alike belongs to exactly what was on the card when Confirm was pressed)
  const fileLine = file ? `${isPdfFile(file) ? 'PDF' : 'Photo'} attached: ${file.name} (${formatSize(file.size)})` : 'No receipt yet'

  return (
    <div className={styles.sheet} role="dialog" aria-modal="true" aria-label="Add">
      <header className={styles.sheetBar}>
        <span className={styles.brandName}>Add</span>
        <button type="button" className={styles.back} onClick={close} disabled={busy}>Close</button>
      </header>

      <div className={styles.sheetBody}>
        {savedWithoutFile ? (
          <div className={styles.capture}>
            <h2 className={styles.sheetTitle}>Saved, but the file was not uploaded</h2>
            {error && <p className={styles.formError} role="alert">{error}</p>}
            <div className={styles.formActions}>
              <button type="button" className={styles.scan} onClick={retryUpload} disabled={busy}>{busy ? 'Uploading...' : 'Try the upload again'}</button>
              <button type="button" className={styles.back} onClick={close} disabled={busy}>Continue without the file</button>
            </div>
          </div>
        ) : stage === 'what' ? (
          <form className={styles.capture} onSubmit={handleNext} noValidate>
            <h2 className={styles.sheetTitle}>What happened?</h2>
            <p className={styles.lead}>A receipt from a supplier, a salary, money from a client: put it here and it goes where it belongs.</p>

            <div className={styles.field}>
              The receipt, if there is one
              <div className={styles.pickActions}>
                <button type="button" className={styles.back} onClick={() => cameraInput.current?.click()}>Take a photo</button>
                <button type="button" className={styles.back} onClick={() => fileInput.current?.click()}>Upload a photo or PDF</button>
                {file && <button type="button" className={styles.textButton} onClick={removeFile}>Remove it</button>}
              </div>
              <span className={styles.divisionNote}>{fileLine}</span>
                            {reading && (
                <div className={styles.extracting} role="status">
                  <span className={styles.extractingSpinner} aria-hidden="true" />
                  Extracting the details from the receipt...
                </div>
              )}
              {!reading && readNote && <span className={styles.divisionNote} role="status">{readNote}</span>}
              {/* capture="environment" opens the back camera on a phone; a computer shows its file picker */}
              <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={handleFile} />
              <input ref={fileInput} type="file" accept="image/*,application/pdf" hidden onChange={handleFile} />
            </div>

            <label className={styles.field}>
              Who was paid, or who paid?
              <input value={who} onChange={(e) => setWho(e.target.value)} maxLength={150} list="capture-names" autoFocus placeholder="A supplier, a client, an employee..." />
              <datalist id="capture-names">
                {overview.suppliers.map((item) => <option key={`s${item.id}`} value={item.name} />)}
                {[...new Set(overview.sites.map((item) => item.client_name))].map((client) => <option key={`c${client}`} value={client} />)}
              </datalist>
            </label>
            <div className={styles.fieldRow}>
              <label className={styles.field}>
                Amount (USD)
                <input type="number" min="0" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <label className={styles.field}>
                What for? (optional)
                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. cables, December salary" />
              </label>
            </div>
            <p className={styles.sample}>Reading these from the photo by itself is not connected yet, so type who and how much.</p>
            {error && <p className={styles.formError} role="alert">{error}</p>}
            <div className={styles.formActions}>
              <button type="submit" className={styles.scan} disabled={busy || reading}>{busy ? 'Working it out...' : 'Next'}</button>
            </div>
          </form>
        ) : (
          <div className={styles.capture}>
            <section className={styles.captureCard} aria-label="What will be saved">
              <h2 className={styles.captureHeadline}>{headline()}</h2>
              {whereLine() && <p className={styles.captureWhere}>{whereLine()}</p>}
              {kind === 'site_cost' && <p className={styles.divisionNote}>{paidNow ? "Paid from the site's money" : 'Not paid yet: added to what this supplier is owed'}</p>}
              <p className={styles.divisionNote}>{date} · {kind === 'site_cost' ? fileLine : file ? 'The photo is kept only with site receipts for now' : 'No receipt'}</p>
              {reason && <p className={styles.captureReason}>{reason}</p>}
            </section>

            {needsKind && (
              <div className={styles.question}>
                <h3 className={styles.panelTitle}>What is this?</h3>
                <div className={styles.chips}>
                  <button type="button" className={styles.chip} onClick={() => setKind('site_cost')}>A cost on a site</button>
                  <button type="button" className={styles.chip} onClick={() => setKind('client_in')}>A client paid for their site</button>
                  <button type="button" className={styles.chip} onClick={() => setKind('company_out')}>{company} paid something</button>
                  <button type="button" className={styles.chip} onClick={() => setKind('company_in')}>{company} received money</button>
                </div>
              </div>
            )}

            {needsPerson && (
              <div className={styles.question}>
                <h3 className={styles.panelTitle}>Who is "{name}"?</h3>
                <div className={styles.chips}>
                  {similar.map((item) => (
                    <button key={item.id} type="button" className={styles.chip} disabled={busy} onClick={() => chooseExisting(item)}>Same person as {item.name}</button>
                  ))}
                  <button type="button" className={styles.chip} onClick={() => setPerson({ type: 'new' })}>A new supplier: add "{name}"</button>
                  <button type="button" className={styles.chip} onClick={() => setPerson({ type: 'none' })}>No supplier, a small cash purchase</button>
                </div>
                <label className={styles.field}>
                  Or someone already in the list
                  <select value="" disabled={busy} onChange={(e) => { const found = overview.suppliers.find((item) => item.id === e.target.value); if (found) chooseExisting(found) }}>
                    <option value="">Choose a supplier</option>
                    {overview.suppliers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
              </div>
            )}

            {needsSite && (
              <div className={styles.question}>
                <h3 className={styles.panelTitle}>Which site is this for?</h3>
                <div className={styles.chips}>
                  {siteChoices.map((item) => <button key={item.id} type="button" className={styles.chip} onClick={() => chooseSite(item.id)}>{item.name}</button>)}
                </div>
                {overview.available_projects.length > 0 && (
                  <label className={styles.field}>
                    Another project (it becomes a site)
                    <select value="" onChange={(e) => chooseSite(e.target.value)}>
                      <option value="">Choose a project from Control</option>
                      {overview.available_projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                  </label>
                )}
                {overview.available_projects.length === 0 && overview.sites.length === 0 && <p className={styles.empty}>There is no project in Control yet. Create it there first, then add this.</p>}
              </div>
            )}

            {needsDivision && (
              <div className={styles.question}>
                <h3 className={styles.panelTitle}>Which division?</h3>
                {divisionChoices.length > 0 && (
                  <div className={styles.chips}>
                    {divisionChoices.map((item) => <button key={item.id} type="button" className={styles.chip} onClick={() => setDivisionId(item.id)}>{item.name}</button>)}
                  </div>
                )}
                <label className={styles.field}>
                  {divisionChoices.length > 0 ? 'Or another division' : 'Division'}
                  <select value="" onChange={(e) => setDivisionId(e.target.value)}>
                    <option value="">Choose a division</option>
                    {overview.divisions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
                {newDivisionRow}
              </div>
            )}

            {needsPlace && (
              <div className={styles.question}>
                <h3 className={styles.panelTitle}>{kind === 'company_out' ? 'Where was it taken from?' : 'Where was it put?'}</h3>
                {overview.places.length === 0 ? (
                  <p className={styles.empty}>{company} has no place to keep money yet. Add one on the {company} tab first.</p>
                ) : (
                  <div className={styles.chips}>
                    {overview.places.map((item) => <button key={item.id} type="button" className={styles.chip} onClick={() => setPlaceId(item.id)}>{item.name}</button>)}
                  </div>
                )}
              </div>
            )}

            {changing && (
              <div className={styles.question}>
                <h3 className={styles.panelTitle}>Change something</h3>
                <label className={styles.field}>
                  What it is
                  <select value={kind ?? ''} onChange={(e) => setKind((e.target.value || null) as CaptureKind | null)}>
                    <option value="">Not chosen</option>
                    <option value="site_cost">A cost on a site</option>
                    <option value="client_in">A client paid for their site</option>
                    <option value="company_out">{company} paid something</option>
                    <option value="company_in">{company} received money</option>
                  </select>
                </label>
                {kind === 'site_cost' && (
                  <label className={styles.field}>
                    Supplier
                    <select
                      value={person?.type === 'existing' ? person.id : person?.type ?? ''}
                      disabled={busy}
                      onChange={(e) => {
                        const picked = e.target.value
                        if (picked === 'new' || picked === 'none') return setPerson({ type: picked })
                        const found = overview.suppliers.find((item) => item.id === picked)
                        if (found) chooseExisting(found)
                        else setPerson(null)
                      }}
                    >
                      <option value="">Not chosen</option>
                      <option value="new">A new supplier: "{name}"</option>
                      <option value="none">No supplier named</option>
                      {overview.suppliers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                  </label>
                )}
                {isSiteKind && (
                  <label className={styles.field}>
                    Site
                    <select value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                      <option value="">Not chosen</option>
                      {overview.sites.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                      {overview.available_projects.map((item) => <option key={item.id} value={item.id}>{item.name} (becomes a site)</option>)}
                    </select>
                  </label>
                )}
                {kind === 'site_cost' && (
                  <>
                    <label className={styles.field}>
                      Division
                      <select value={divisionId} onChange={(e) => setDivisionId(e.target.value)}>
                        <option value="">Not chosen</option>
                        {overview.divisions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                      </select>
                    </label>
                    {newDivisionRow}
                    <label className={styles.field}>
                      Paid?
                      <select value={paidNow ? 'paid' : 'later'} onChange={(e) => setPaidNow(e.target.value === 'paid')}>
                        <option value="paid">Paid now, from the site's money</option>
                        <option value="later">Not paid yet, to pay later</option>
                      </select>
                    </label>
                    <label className={styles.field}>
                      Receipt no. (optional)
                      <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} />
                    </label>
                  </>
                )}
                {isCompanyKind && (
                  <label className={styles.field}>
                    Place
                    <select value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
                      <option value="">Not chosen</option>
                      {overview.places.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                  </label>
                )}
                <div className={styles.fieldRow}>
                  <label className={styles.field}>
                    Amount (USD)
                    <input type="number" min="0" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                  </label>
                  <label className={styles.field}>
                    Date
                    <input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
                  </label>
                </div>
                <label className={styles.field}>
                  What for? (optional)
                  <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
                </label>
              </div>
            )}

            {laterWithoutSupplier && <p className={styles.formError} role="alert">Something to pay later is owed to someone: choose the supplier.</p>}

            {matches && (
              <div className={`${styles.question} ${styles.warning}`} role="alert">
                {kind === 'site_cost' && file && matches.some((match) => !match.has_file) ? (
                  <>
                    <h3 className={styles.panelTitle}>Is this the receipt for something already entered?</h3>
                    {matches.filter((match) => !match.has_file).map((match) => (
                      <div key={match.id} className={styles.matchRow}>
                        <span>{usd.format(Number(match.amount))}{match.who ? ` to ${match.who}` : ''}, entered for {match.date} · {match.where} · no receipt yet</span>
                        <button type="button" className={styles.chip} disabled={busy} onClick={() => attachTo(match)}>Yes, attach it to that one</button>
                      </div>
                    ))}
                  </>
                ) : (
                  <>
                    <h3 className={styles.panelTitle}>This looks like one already in</h3>
                    {matches.map((match) => (
                      <p key={match.id} className={styles.matchRow}>
                        {usd.format(Number(match.amount))}{match.who ? ` · ${match.who}` : ''} · {match.date} · {match.where}
                        {match.reference ? ` · no. ${match.reference}` : ''}{match.same_number ? ' (the same receipt number)' : ''}
                      </p>
                    ))}
                  </>
                )}
                <div className={styles.chips}>
                  <button type="button" className={styles.chip} disabled={busy} onClick={close}>It is the same one: do not add it</button>
                  <button type="button" className={styles.chip} disabled={busy} onClick={() => handleConfirm(true)}>It is a different one: save it</button>
                </div>
              </div>
            )}

            {error && <p className={styles.formError} role="alert">{error}</p>}
            <div className={styles.formActions}>
              {!matches && <button type="button" className={styles.scan} onClick={() => handleConfirm()} disabled={busy || !ready}>{busy ? 'Checking...' : 'Confirm'}</button>}
              {!changing && <button type="button" className={styles.back} onClick={() => setChanging(true)} disabled={busy}>Change something</button>}
              <button type="button" className={styles.textButton} onClick={() => { setError(''); setStage('what') }} disabled={busy}>Back</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default AddAnything
