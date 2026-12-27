// Construction divisions (MasterFormat numbering) for the site costs paid from a project's own account.
//
// A payment has the division somebody chose for it (books_entries.division). While nobody did, its division is
// worked out every time the line is shown and never stored: the service of the supplier it was paid to first, then
// the words of the line, then "01" (general requirements). This file is that rule and nothing else: it reads no
// database. Which accounts sort their site costs by division, and who is left "Not assigned", is the company's own
// data (books_accounts.by_division, books_settings.division_unassigned).

export const DIVISIONS: readonly (readonly [code: string, name: string])[] = [
  ['01', 'General requirements'],
  ['02', 'Demolition and site preparation'],
  ['03', 'Concrete'],
  ['04', 'Masonry'],
  ['05', 'Metals'],
  ['06', 'Wood and carpentry'],
  ['07', 'Waterproofing and insulation'],
  ['08', 'Doors and windows'],
  ['09', 'Finishes'],
  ['10', 'Specialties'],
  ['12', 'Furnishings'],
  ['13', 'Special construction'],
  ['14', 'Elevators'],
  ['21', 'Fire fighting'],
  ['22', 'Plumbing'],
  ['23', 'HVAC and heating'],
  ['26', 'Electrical'],
  ['28', 'Low current and security'],
  ['31', 'Earthworks'],
  ['32', 'Landscaping and outdoor'],
  ['33', 'External utilities'],
]

const NAMES = new Map(DIVISIONS)
export const isDivision = (code: string) => NAMES.has(code)
export const divisionLabel = (code: string) => (code ? `Div ${code} ${NAMES.get(code) ?? ''}`.trim() : 'Not assigned')
export const DEFAULT_DIVISION = '01'

// The service written on a supplier's card, as the suppliers' cards spell it (the misspellings are theirs)
const SERVICE_DIVISION: Record<string, string> = {
  'masonary works': '04',
  'masonry works': '04',
  'cladding works': '04',
  'concrete works': '03',
  'readymix works': '03',
  'steel supply': '03',
  'metal works': '05',
  'metal supplier': '05',
  'waterproof matreials': '07',
  'waterproofing workmanship': '07',
  'waterproofing and labour': '07',
  insulation: '07',
  'tilling works': '09',
  'tiling works': '09',
  'plaster works': '09',
  'painting works': '09',
  'gypsum works': '09',
  'aluminium works': '08',
  'demolition works': '02',
  'electrical works': '26',
  'mechanical works': '22',
  'swimming pool': '13',
  excavation: '31',
}

// Words of the line (its description, its type, who was paid, the supplier's service), in this order: the first
// that is found decides
const KEYWORDS: readonly (readonly [RegExp, string])[] = [
  [/\bdiv\.?\s*0?0\b|\bGR\b|general req/i, '01'],
  [/demoli/i, '02'],
  [/concrete|rebar|ready ?mix|beton|formwork|coffrage/i, '03'],
  [/masonr|masonary|block|stone|cladding|brick/i, '04'],
  [/metal|railing|steel str|blacksmith/i, '05'],
  [/wood|carpent|joiner/i, '06'],
  [/waterproof|\bwp\b|insulat|membrane|bitum/i, '07'],
  [/alumin|window|glaz|glass/i, '08'],
  [/plaster|tiling|tilling|tiles?\b|paint|gypsum|ceiling|parquet|marble|ceramic/i, '09'],
  [/kitchen|furnit|curtain/i, '12'],
  [/pool/i, '13'],
  [/elevator|\blift\b/i, '14'],
  [/sprinkler|fire hose/i, '21'],
  [/plumb|sanitar|pipe|mechanic|water heater|drain/i, '22'],
  [/\bac\b|hvac|chauffage|heating|split unit/i, '23'],
  [/electric|cable|lighting/i, '26'],
  [/cctv|intercom|alarm/i, '28'],
  [/excavat|backfill/i, '31'],
  [/landscap|garden|paving|fence/i, '32'],
]

// The types of a line that are a site cost: only these are given a division by the rule
const GUESSED_TYPES = /^Site cost|Tiling supplies|Additional items|Wood works|Insulation consultant|Paid to supplier/i
// The types a payment without a division is still listed under, as "Not assigned"
const LISTED_TYPES = /^Site cost|Paid to supplier|Tiling|Additional|Wood|Insulation/i

// What the rule reads of one payment
export type DivisionFacts = {
  // the type of the line: the one the imported books gave it, else the name of its category
  type: string
  // a site cost by its category (a line made in Books), whatever the category is called
  siteCost: boolean
  who: string
  description: string
  // the service on the card of the supplier it was paid to ('' when it was not paid to a supplier)
  service: string
}

// "One name, Another name" -> the names in small letters
export const unassignedNames = (setting: string | null | undefined) =>
  String(setting ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== '')

const names = (text: string, unassigned: string[]) => unassigned.some((name) => text.toLowerCase().includes(name))
// a service as it is compared: small letters, one space between words
export const plainService = (service: string) => service.toLowerCase().replace(/\s+/g, ' ').trim()

// The division of a payment out of an account that sorts its site costs by division, when none was chosen.
// '' : none (not a site cost, or paid to somebody whose work spans the divisions).
export function guessDivision(facts: DivisionFacts, unassigned: string[] = []): string {
  if (!facts.siteCost && !GUESSED_TYPES.test(facts.type)) return ''
  const service = plainService(facts.service)
  if (service && SERVICE_DIVISION[service]) return SERVICE_DIVISION[service]
  const words = `${facts.description} ${facts.type} ${facts.who} ${service}`
  for (const [pattern, code] of KEYWORDS) if (pattern.test(words)) return code
  return names(facts.who, unassigned) ? '' : DEFAULT_DIVISION
}

// One payment as the table of the divisions reads it
export type DivisionLine = DivisionFacts & {
  // what is stored on the line: null (never chosen), '' (set to none) or the two digits
  stored: string | null
  // a line of the imported closed books (the others were typed after them, or made in Books)
  history: boolean
  moneyOut: boolean
}

// The division a line is shown with: the one chosen, else the one the rule gives
export function divisionOf(line: DivisionLine, unassigned: string[] = []): string {
  // a line typed after the closed books: a division chosen for it counts, and only money out is ever guessed
  if (!line.history) return line.stored || (line.moneyOut ? guessDivision(line, unassigned) : '')
  // a line of the closed books: what was chosen stands, also when it is "none"
  return line.stored !== null ? line.stored : guessDivision(line, unassigned)
}

// Whether the table lists the line under that division. A line without a division is listed as "Not assigned"
// only when it is a site cost by its type, or typed under a name that is left unassigned.
export function isListed(line: DivisionLine, division: string, unassigned: string[] = []): boolean {
  if (division) return true
  if (!line.history && !line.moneyOut) return false
  return line.siteCost || LISTED_TYPES.test(line.type) || names(line.type, unassigned)
}
