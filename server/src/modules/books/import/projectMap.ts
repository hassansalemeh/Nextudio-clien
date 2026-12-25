// The project map: a CSV file kept with the admin's files, OUTSIDE the repository, that says which official
// project every project name of the export means, and what happens to the projects the app already has.
//
// Columns: name_in_files, official_name, live_app_project, action, confidence, note
// - official_name is one of the names of the export's "Projects and clients" sheet, spelled the same.
// - live_app_project is the name the project has in the app today, when it is already there.
// - action: map (another spelling of an official project), rename_live (the app's project gets the official
//   name, only when the import is asked to rename), create (the official project is not in the app) or by_line
//   (a name that is no single project: the export puts each of its lines on a project, and never uses the name).
// A row that still waits for the admin (its note says ASK or PENDING), or that has no official name, stops the
// import. Only the demo on a throw-away database may run with such rows.

export type ProjectMapRow = { line: number; name: string; official: string; live: string; action: string; note: string }
export type ProjectMap = { rows: ProjectMapRow[]; problems: string[] }

const COLUMNS = ['name_in_files', 'official_name', 'live_app_project', 'action', 'confidence', 'note']
const ACTIONS = ['map', 'rename_live', 'create', 'by_line']

export const mapKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()
const waitsFor = (row: ProjectMapRow) => /\b(ASK|PENDING)\b/.exec(row.note)?.[1]

// a small CSV reader: commas, quotes ("" inside quotes), line breaks inside quotes
export function csvRecords(text: string): string[][] {
  const records: string[][] = []
  let record: string[] = []
  let field = ''
  let quoted = false
  const source = text.replace(/^\ufeff/, '')
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"'
        index++
      } else if (char === '"') quoted = false
      else field += char
    } else if (char === '"') quoted = true
    else if (char === ',') {
      record.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index++
      record.push(field)
      field = ''
      records.push(record)
      record = []
    } else field += char
  }
  if (field !== '' || record.length > 0) records.push([...record, field])
  return records.filter((cells) => cells.some((cell) => cell.trim() !== ''))
}

// Reads the file's text. `problems` lists everything that must be answered or fixed before an import.
export function parseProjectMap(text: string): ProjectMap {
  const records = csvRecords(text)
  const head = (records[0] ?? []).map((cell) => cell.trim().toLowerCase())
  const missing = COLUMNS.filter((column) => !head.includes(column))
  if (missing.length > 0) return { rows: [], problems: [`the project map needs the columns ${COLUMNS.join(', ')} (missing: ${missing.join(', ')})`] }
  const cell = (cells: string[], column: string) => (cells[head.indexOf(column)] ?? '').trim()
  const rows = records.slice(1).map((cells, index) => ({
    line: index + 2,
    name: cell(cells, 'name_in_files'),
    official: cell(cells, 'official_name'),
    live: cell(cells, 'live_app_project'),
    action: cell(cells, 'action').toLowerCase(),
    note: cell(cells, 'note'),
  }))
  const problems: string[] = []
  const label = (row: ProjectMapRow) => `project map line ${row.line} ("${row.name || row.live}")`
  for (const row of rows) {
    const waiting = waitsFor(row)
    if (waiting) problems.push(`${label(row)} still says ${waiting}: it waits for the admin's answer (then clear the note)`)
    else if (row.action === 'by_line' && row.official === '') continue
    else if (row.official === '') problems.push(`${label(row)} has no official name`)
    else if (!ACTIONS.includes(row.action)) problems.push(`${label(row)}: the action must be one of ${ACTIONS.join(', ')}`)
    else if (row.action === 'rename_live' && row.live === '') problems.push(`${label(row)}: rename_live needs the name the project has in the app`)
  }
  // one name of the files means one project, and one official project is one project of the app
  const officialOf = new Map<string, string>()
  const liveOf = new Map<string, string>()
  const officialOfLive = new Map<string, string>()
  for (const row of rows) {
    if (row.official === '') continue
    if (row.name !== '') {
      const known = officialOf.get(mapKey(row.name))
      if (known !== undefined && known !== row.official) problems.push(`${label(row)}: this name is on two lines with two official names`)
      officialOf.set(mapKey(row.name), row.official)
    }
    if (row.live === '') continue
    const live = liveOf.get(row.official)
    if (live !== undefined && mapKey(live) !== mapKey(row.live)) problems.push(`${label(row)}: "${row.official}" is given two different projects of the app, which would make a duplicate`)
    liveOf.set(row.official, row.live)
    const other = officialOfLive.get(mapKey(row.live))
    if (other !== undefined && other !== row.official) problems.push(`${label(row)}: the app's project "${row.live}" is given two official names`)
    officialOfLive.set(mapKey(row.live), row.official)
  }
  const spellings = new Map<string, string>()
  for (const row of rows) {
    if (row.official === '') continue
    const known = spellings.get(mapKey(row.official))
    if (known !== undefined && known !== row.official) problems.push(`${label(row)}: "${row.official}" and "${known}" are the same official name spelled two ways`)
    spellings.set(mapKey(row.official), row.official)
  }
  return { rows, problems: [...new Set(problems)] }
}

// For the demo on a throw-away database only: every name the map has not settled yet goes to one stand-in project
export function settledNames(map: ProjectMap): Map<string, string> {
  const names = new Map<string, string>()
  for (const row of map.rows) if (row.name !== '' && row.official !== '') names.set(mapKey(row.name), row.official)
  return names
}
