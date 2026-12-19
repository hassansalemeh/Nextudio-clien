import * as capture from './capture.repository'
import { selectSites, selectSupplierOptions } from './site-accounts.repository'

// "Add": the user says who and how much; this works out what it is and where it belongs from the
// company's own history, and says why. The rule it follows everywhere:
//
//   when the history gives one answer, fill it in; when it gives several, offer them and ask;
//   when it gives none, ask. Never guess.
//
// Nothing is saved here. The answer is a proposal the user confirms or corrects.

export type CaptureKind = 'site_cost' | 'client_in' | 'company_out' | 'company_in'
type Option = { id: string; name: string; times: number }

// Names are compared without case, accents, punctuation or doubled letters, so "Hammoud  Khweiss"
// and "hamoud khweiss" look alike. Used to FIND look-alikes to offer, never to decide silently.
const squash = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, '')
    .replace(/(.)\1+/g, '$1')

const sameWords = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ')

// How alike two names are, 0 to 1 (shared letter pairs)
function likeness(a: string, b: string) {
  const x = squash(a)
  const y = squash(b)
  if (x === y) return 1
  if (x.length < 2 || y.length < 2) return 0
  // the same letters in a slightly different order (Hussien / Hussein) is the classic way one name gets two spellings
  if (x.length === y.length && [...x].sort().join('') === [...y].sort().join('')) return 0.9
  const pairs = (text: string) => {
    const found = new Map<string, number>()
    for (let i = 0; i < text.length - 1; i += 1) found.set(text.slice(i, i + 2), (found.get(text.slice(i, i + 2)) ?? 0) + 1)
    return found
  }
  const px = pairs(x)
  const py = pairs(y)
  let shared = 0
  for (const [pair, count] of px) shared += Math.min(count, py.get(pair) ?? 0)
  return (2 * shared) / (x.length - 1 + (y.length - 1))
}

const byTimes = (a: Option, b: Option) => b.times - a.times || a.name.localeCompare(b.name)

function tally(rows: { id: string; name: string; times: number }[]) {
  const totals = new Map<string, Option>()
  for (const row of rows) {
    const current = totals.get(row.id)
    if (current) current.times += row.times
    else totals.set(row.id, { id: row.id, name: row.name, times: row.times })
  }
  return [...totals.values()].sort(byTimes)
}

export async function suggestCapture(organizationId: string, who: string) {
  const name = who.trim()
  const [suppliers, sites] = await Promise.all([selectSupplierOptions(organizationId), selectSites(organizationId)])

  const empty = {
    who: name,
    kind: null as CaptureKind | null,
    reason: '',
    supplier: null as { id: string; name: string } | null,
    // suppliers whose name looks like this one: "is it the same person?"
    similar_suppliers: [] as { id: string; name: string }[],
    site: null as { id: string; name: string } | null,
    site_options: [] as Option[],
    division: null as { id: string; name: string } | null,
    division_options: [] as Option[],
    place: null as { id: string; name: string } | null,
    // for a supplier: every site + division pair of their earlier receipts, so that once the site is
    // chosen the divisions offered are the ones this supplier did on THAT site
    history: [] as { site_id: string; division_id: string; division_name: string; times: number }[],
  }

  // 1. A supplier the company already has, written the same way
  const supplier = suppliers.find((item) => sameWords(item.name, name))
  if (supplier) {
    const history = await capture.selectSupplierHistory(organizationId, supplier.id)
    const siteOptions = tally(history.map((row) => ({ id: row.site_id, name: row.site_name, times: row.times })))
    const site = siteOptions.length === 1 ? siteOptions[0] : null
    // divisions: of the one site when it is known, otherwise of everything this supplier did
    const divisionOptions = tally(history.filter((row) => !site || row.site_id === site.id).map((row) => ({ id: row.division_id, name: row.division_name, times: row.times })))
    const division = divisionOptions.length === 1 ? divisionOptions[0] : null
    const count = history.reduce((sum, row) => sum + row.times, 0)
    let reason = `${supplier.name} is a supplier with no receipts yet, so the site and division are yours to choose.`
    if (count > 0 && site && division) reason = count === 1 ? `The one earlier receipt from ${supplier.name} was ${site.name}, ${division.name}.` : `All ${count} earlier receipts from ${supplier.name} were ${site.name}, ${division.name}.`
    else if (count > 0 && site) reason = `Every earlier receipt from ${supplier.name} was for ${site.name}, under more than one division.`
    else if (count > 0) reason = `${supplier.name} has worked on ${siteOptions.length} sites, so the site is yours to choose.`
    return {
      ...empty,
      kind: 'site_cost' as CaptureKind,
      reason,
      supplier: { id: supplier.id, name: supplier.name },
      site: site && { id: site.id, name: site.name },
      site_options: siteOptions,
      division: division && { id: division.id, name: division.name },
      division_options: divisionOptions,
      history: history.map((row) => ({ site_id: row.site_id, division_id: row.division_id, division_name: row.division_name, times: row.times })),
    }
  }

  // 2. The client of a site: money coming in for that site
  const clientSites = sites.filter((site) => sameWords(site.client_name, name) || squash(site.client_name) === squash(name))
  if (clientSites.length > 0) {
    const one = clientSites.length === 1 ? clientSites[0] : null
    return {
      ...empty,
      kind: 'client_in' as CaptureKind,
      reason: one ? `${one.client_name} is the client of ${one.name}.` : `${clientSites[0].client_name} is the client of ${clientSites.length} sites, so the site is yours to choose.`,
      site: one && { id: one.id, name: one.name },
      site_options: clientSites.map((site) => ({ id: site.id, name: site.name, times: 0 })),
    }
  }

  // Suppliers whose name looks like this one (same person, written differently?)
  const lookAlikes = suppliers
    .map((item) => ({ id: item.id, name: item.name, score: likeness(item.name, name) }))
    .filter((item) => item.score >= 0.6)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
  const similar = lookAlikes.map((item) => ({ id: item.id, name: item.name }))

  // 3. Someone the company's own money already mentions (a salary, a rent, a client with no site)
  if (name.length >= 3) {
    const history = await capture.selectCompanyHistory(organizationId, name)
    const out = history.filter((row) => row.direction === 'out').reduce((sum, row) => sum + row.times, 0)
    const into = history.filter((row) => row.direction === 'in').reduce((sum, row) => sum + row.times, 0)
    if (out + into > 0) {
      const direction = out >= into ? 'out' : 'in'
      const places = tally(history.filter((row) => row.direction === direction).map((row) => ({ id: row.place_id, name: row.place_name, times: row.times })))
      const times = direction === 'out' ? out : into
      const place = { id: places[0].id, name: places[0].name }
      // The name ALSO looks very much like a supplier's: two possible answers, so it is asked, not guessed.
      // The place is kept ready in case the user says it is the company's own money.
      if (lookAlikes.length > 0 && lookAlikes[0].score >= 0.75) {
        return {
          ...empty,
          reason: `"${name}" looks like the supplier ${lookAlikes[0].name}, and it also appears in ${out + into} earlier ${out + into === 1 ? 'entry' : 'entries'} of the company's own money. Which is it this time?`,
          similar_suppliers: similar,
          place,
        }
      }
      return {
        ...empty,
        kind: (direction === 'out' ? 'company_out' : 'company_in') as CaptureKind,
        reason:
          direction === 'out'
            ? `"${name}" appears in ${times} earlier ${times === 1 ? 'payment' : 'payments'} from the company's own money, mostly from ${place.name}.`
            : `"${name}" appears in ${times} earlier ${times === 1 ? 'amount' : 'amounts'} received into the company's own money, mostly into ${place.name}.`,
        place,
      }
    }
  }

  // 4. Nobody the system knows. Offer look-alikes; decide nothing.
  return {
    ...empty,
    reason: similar.length > 0 ? `"${name}" is not a name the system knows, but it looks like one it does.` : `"${name}" is not a name the system knows yet.`,
    similar_suppliers: similar,
  }
}

// ---- the safety net ----

type CheckInput = {
  kind: CaptureKind
  amount: number
  date: string
  who: string
  supplier_id: string | null
  reference: string | null
  site_id: string | null
  place_id: string | null
}

// Before something is saved: does it look like something already in? Returns what it found, for the
// user to say "same one" or "different one". Finds, never decides.
export async function checkCapture(organizationId: string, input: CheckInput) {
  const amount = Math.round(input.amount * 100) / 100
  if (input.kind === 'site_cost') {
    return { matches: await capture.selectReceiptMatches(organizationId, { supplier_id: input.supplier_id, amount, date: input.date, reference: input.reference }) }
  }
  if (input.kind === 'client_in') {
    return { matches: input.site_id === null ? [] : await capture.selectClientInMatches(organizationId, { site_id: input.site_id, amount, date: input.date }) }
  }
  if (input.place_id === null || input.who.trim().length < 2) return { matches: [] }
  return {
    matches: await capture.selectCompanyMatches(organizationId, { place_id: input.place_id, direction: input.kind === 'company_out' ? 'out' : 'in', amount, date: input.date, who: input.who.trim() }),
  }
}

export async function listMissingReceipts(organizationId: string) {
  return { receipts: await capture.selectMissingReceipts(organizationId) }
}
