import { pool } from '../../db'

export type AlertKind = 'invoice_overdue' | 'project_past_end_date' | 'project_no_recent_hours' | 'site_expense_missing_receipt'
export type AlertPriority = 'low' | 'medium' | 'high'

export type NewAlert = {
  organizationId: string
  kind: AlertKind
  priority: AlertPriority
  title: string
  recordType: string
  recordId: string
  recordPath: string
}

export type AlertRow = {
  id: string
  kind: AlertKind
  priority: AlertPriority
  title: string
  record_type: string
  record_id: string
  record_path: string
  created_at: string
  dismissed_at: string | null
}

export async function selectOrganizationIds(): Promise<{ id: string; name: string }[]> {
  const result = await pool.query('SELECT id, name FROM organizations ORDER BY id')
  return result.rows
}

// Projects whose target end date has passed and that aren't already completed or cancelled - projects
// has no UI to set end_date yet (see the migration), so this only ever fires once something sets it.
export async function selectProjectsPastEndDate(organizationId: string, today: string): Promise<{ id: string; name: string; end_date: string }[]> {
  const result = await pool.query(
    `SELECT id::text, name, to_char(end_date, 'YYYY-MM-DD') AS end_date
     FROM projects
     WHERE organization_id = $1 AND end_date IS NOT NULL AND end_date < $2::date AND status NOT IN ('completed', 'cancelled')`,
    [organizationId, today]
  )
  return result.rows
}

// Inserts one alert, unless an OPEN one for the same organization+kind+record already exists (the
// partial unique index in the migration is what actually enforces this - ON CONFLICT here just makes
// a duplicate attempt a silent no-op instead of an error). Returns whether a new row was created.
export async function insertAlertIfNew(alert: NewAlert): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO assistant_alerts (organization_id, kind, priority, title, record_type, record_id, record_path)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (organization_id, kind, record_type, record_id) WHERE dismissed_at IS NULL DO NOTHING
     RETURNING id`,
    [alert.organizationId, alert.kind, alert.priority, alert.title, alert.recordType, alert.recordId, alert.recordPath]
  )
  return (result.rowCount ?? 0) > 0
}

const PRIORITY_RANK = `CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END`

export async function selectOpenAlerts(organizationId: string): Promise<AlertRow[]> {
  const result = await pool.query(
    `SELECT id::text, kind, priority, title, record_type, record_id::text, record_path,
            to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at, dismissed_at
     FROM assistant_alerts
     WHERE organization_id = $1 AND dismissed_at IS NULL
     ORDER BY ${PRIORITY_RANK}, created_at ASC`,
    [organizationId]
  )
  return result.rows
}

// Dismissing never deletes the row (kept for the admin's own history) - just stamps dismissed_at, and
// only within this organization, so one company can never dismiss another's alert by guessing an id.
export async function dismissAlert(organizationId: string, alertId: string): Promise<boolean> {
  const result = await pool.query(
    `UPDATE assistant_alerts SET dismissed_at = now() WHERE id = $1 AND organization_id = $2 AND dismissed_at IS NULL`,
    [alertId, organizationId]
  )
  return (result.rowCount ?? 0) > 0
}
