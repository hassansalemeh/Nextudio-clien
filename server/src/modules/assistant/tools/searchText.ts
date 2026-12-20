import { z } from 'zod'
import { ToolName } from './toolNames'
import { text } from '../../../shared'
import { pool } from '../../../db'
import { isSiteAccountsEnabled } from './siteAccountsGate'

const SNIPPET_MAX = 300

type Row = { source_type: string; id: string; label: string; snippet: string | null }

// site_visit's id is the project's own id (see the SQL below), consistent with list_site_visits'
// sources; site_expense has no per-record page, so it points at the Site Accounts page like
// list_missing_receipts does.
function sourceOf(row: Row): { type: string; id: string; label: string; path: string } {
  if (row.source_type === 'estimate') return { type: 'estimate', id: row.id, label: row.label, path: `/estimates/${row.id}` }
  if (row.source_type === 'site_expense') return { type: 'site-accounts', id: row.id, label: row.label, path: '/site-accounts' }
  return { type: 'project', id: row.id, label: row.label, path: `/projects/${row.id}` }
}

function snippetOf(value: string | null): string {
  const trimmed = (value ?? '').trim()
  return trimmed.length > SNIPPET_MAX ? `${trimmed.slice(0, SNIPPET_MAX)}...` : trimmed
}

// Full-text search over the free-text project descriptions, estimate texts, site visit notes and (for
// companies with Site Accounts) receipt notes already in the CRM - this is how the assistant answers a
// question that a structured tool's fixed fields cannot, such as "which project mentioned a basement
// extension?". There is no embeddings-based semantic search yet (see docs/assistant.md); this is exact
// keyword matching only, via PostgreSQL's own full-text search.
export const searchTextTool = {
  name: ToolName.SearchText,
  description:
    'Search the free-text content already in the CRM - project descriptions, estimate texts, site visit notes ' +
    'and (if Site Accounts is enabled) site expense notes - for a word or phrase. Use this when a question is ' +
    "about what something SAYS rather than a number, date or status another tool already covers.",

  input: z.object({ query: text('query', { max: 200 }) }),

  async run(organizationId: string, args: { query: string }) {
    const siteAccountsOn = await isSiteAccountsEnabled(organizationId)

    const parts = [
      `SELECT 'project' AS source_type, id::text AS id, name AS label, description AS snippet,
         ts_rank(to_tsvector('english', coalesce(name,'') || ' ' || coalesce(description,'')), plainto_tsquery('english', $2)) AS rank
       FROM projects
       WHERE organization_id = $1
         AND to_tsvector('english', coalesce(name,'') || ' ' || coalesce(description,'')) @@ plainto_tsquery('english', $2)`,
      `SELECT 'estimate', id::text, estimate_number || ' - ' || title, coalesce(summary,'') || ' ' || coalesce(notes,''),
         ts_rank(to_tsvector('english', coalesce(title,'') || ' ' || coalesce(summary,'') || ' ' || coalesce(notes,'')), plainto_tsquery('english', $2))
       FROM estimates
       WHERE organization_id = $1
         AND to_tsvector('english', coalesce(title,'') || ' ' || coalesce(summary,'') || ' ' || coalesce(notes,'')) @@ plainto_tsquery('english', $2)`,
      // The visit's own id has no page of its own - like list_site_visits, this points at its project.
      `SELECT 'site_visit', p.id::text, p.name, sv.note,
         ts_rank(to_tsvector('english', coalesce(sv.note,'')), plainto_tsquery('english', $2))
       FROM site_visits sv JOIN projects p ON p.id = sv.project_id
       WHERE sv.organization_id = $1
         AND to_tsvector('english', coalesce(sv.note,'')) @@ plainto_tsquery('english', $2)`,
    ]
    if (siteAccountsOn) {
      // Same reasoning as list_missing_receipts: no per-expense page, so this points at Site Accounts.
      parts.push(`SELECT 'site_expense', p.id::text, p.name, se.note,
         ts_rank(to_tsvector('english', coalesce(se.note,'')), plainto_tsquery('english', $2))
       FROM site_expenses se JOIN projects p ON p.id = se.project_id
       WHERE se.organization_id = $1
         AND to_tsvector('english', coalesce(se.note,'')) @@ plainto_tsquery('english', $2)`)
    }

    const sql = `${parts.join(' UNION ALL ')} ORDER BY rank DESC LIMIT 21`
    const result = await pool.query(sql, [organizationId, args.query])
    const rows: Row[] = result.rows

    const mapped = rows.slice(0, 20).map((row) => ({
      source_type: row.source_type,
      label: row.label,
      snippet: snippetOf(row.snippet),
      source: sourceOf(row),
    }))
    return { truncated: rows.length > 20, rows: mapped }
  },
}
