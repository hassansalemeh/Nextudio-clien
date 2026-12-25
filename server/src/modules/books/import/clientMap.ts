import { csvRecords, mapKey } from './projectMap'

// The client map: a CSV file kept with the admin's files, OUTSIDE the repository, that says which customer card
// every client name of the export means, and which client of the app (if any) that customer already is. Without
// it a client the app has under another spelling would be added a second time.
//
// Columns: name_in_files, official_name, live_app_client, action, confidence, note
// - official_name is the name of a card of the export's "Customers" sheet, spelled the same.
// - live_app_client is the name the client has in the app today, when it is already there. The app's client keeps
//   its name; it only gets the customer's code.
// - action: map (the name means this customer; with live_app_client, that client of the app is this customer),
//   create (the customer is not in the app: it is added with the name of its card) or project_client
//   (name_in_files is a project that two customer cards name; official_name says which customer is its client).
// A row that still waits for the admin (its note says ASK or PENDING), or that has no official name, stops the
// import. Only the demo on a throw-away database may run with such rows: it leaves them out.

export type ClientMapRow = { line: number; name: string; official: string; live: string; action: string; note: string }
export type ClientMap = { rows: ClientMapRow[]; problems: string[] }

const COLUMNS = ['name_in_files', 'official_name', 'live_app_client', 'action', 'confidence', 'note']
const ACTIONS = ['map', 'create', 'project_client']

const waitsFor = (row: ClientMapRow) => /\b(ASK|PENDING)\b/.exec(row.note)?.[1]
const settled = (row: ClientMapRow) => !waitsFor(row) && row.official !== '' && ACTIONS.includes(row.action)

// Reads the file's text. `problems` lists everything that must be answered or fixed before an import.
export function parseClientMap(text: string): ClientMap {
  const records = csvRecords(text)
  const head = (records[0] ?? []).map((cell) => cell.trim().toLowerCase())
  const missing = COLUMNS.filter((column) => !head.includes(column))
  if (missing.length > 0) return { rows: [], problems: [`the client map needs the columns ${COLUMNS.join(', ')} (missing: ${missing.join(', ')})`] }
  const cell = (cells: string[], column: string) => (cells[head.indexOf(column)] ?? '').trim()
  const rows = records.slice(1).map((cells, index) => ({
    line: index + 2,
    name: cell(cells, 'name_in_files'),
    official: cell(cells, 'official_name'),
    live: cell(cells, 'live_app_client'),
    action: cell(cells, 'action').toLowerCase(),
    note: cell(cells, 'note'),
  }))
  const problems: string[] = []
  const label = (row: ClientMapRow) => `client map line ${row.line} ("${row.name || row.live || row.official}")`
  for (const row of rows) {
    const waiting = waitsFor(row)
    if (waiting) problems.push(`${label(row)} still says ${waiting}: it waits for the admin's answer (then clear the note)`)
    else if (row.official === '') problems.push(`${label(row)} has no official name`)
    else if (!ACTIONS.includes(row.action)) problems.push(`${label(row)}: the action must be one of ${ACTIONS.join(', ')}`)
    else if (row.action === 'create' && row.live !== '') problems.push(`${label(row)}: create is for a customer the app does not have; with a client of the app the action is map`)
    else if (row.action === 'project_client' && row.name === '') problems.push(`${label(row)}: project_client needs the project in name_in_files`)
  }
  // one name means one customer, and one customer is one client of the app
  const officialOf = new Map<string, string>()
  const liveOf = new Map<string, string>()
  const officialOfLive = new Map<string, string>()
  const created = new Set(rows.filter((row) => settled(row) && row.action === 'create').map((row) => mapKey(row.official)))
  for (const row of rows) {
    if (!settled(row) || row.action === 'project_client') continue
    if (row.name !== '') {
      const known = officialOf.get(mapKey(row.name))
      if (known !== undefined && mapKey(known) !== mapKey(row.official)) problems.push(`${label(row)}: this name is on two lines with two customers`)
      officialOf.set(mapKey(row.name), row.official)
    }
    if (row.live === '') continue
    if (created.has(mapKey(row.official))) problems.push(`${label(row)}: "${row.official}" is given a client of the app here, and is to be created on another line`)
    const live = liveOf.get(mapKey(row.official))
    if (live !== undefined && mapKey(live) !== mapKey(row.live)) problems.push(`${label(row)}: "${row.official}" is given two different clients of the app`)
    liveOf.set(mapKey(row.official), row.live)
    const other = officialOfLive.get(mapKey(row.live))
    if (other !== undefined && mapKey(other) !== mapKey(row.official)) problems.push(`${label(row)}: the app's client "${row.live}" is given two customers, and a client has one customer code`)
    officialOfLive.set(mapKey(row.live), row.official)
  }
  return { rows, problems: [...new Set(problems)] }
}

// What the map has settled (rows that still wait for the admin are left out):
// the customer each name means, the app's client each customer is, the customers to add, and the client of a
// project that two cards name
export function settledClients(map: ClientMap) {
  const cardOf = new Map<string, string>()
  const liveOf = new Map<string, string>()
  const toCreate = new Set<string>()
  const projectClient = new Map<string, string>()
  for (const row of map.rows) {
    if (!settled(row)) continue
    if (row.action === 'project_client') {
      projectClient.set(mapKey(row.name), row.official)
      continue
    }
    cardOf.set(mapKey(row.official), row.official)
    if (row.name !== '') cardOf.set(mapKey(row.name), row.official)
    if (row.live !== '') liveOf.set(mapKey(row.official), row.live)
    if (row.action === 'create') toCreate.add(mapKey(row.official))
  }
  return { cardOf, liveOf, toCreate, projectClient }
}
