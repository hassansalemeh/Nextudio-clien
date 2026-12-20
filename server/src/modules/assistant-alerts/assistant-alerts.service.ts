import { pool } from '../../db'
import { HttpError, todayInCompanyTimezone } from '../../shared'
import { listInvoices } from '../invoices/invoices.service'
import { listProjects } from '../projects/projects.service'
import { recordedHoursByProjectEmployeeInRange } from '../project-financials/project-financials.service'
import { listMissingReceipts } from '../site-accounts/capture.service'
import * as alertsRepository from './assistant-alerts.repository'
import type { AlertPriority } from './assistant-alerts.repository'

const INVOICE_OVERDUE_THRESHOLD_DAYS = 7 // an invoice a day or two late isn't worth paging an admin for
const NO_HOURS_THRESHOLD_DAYS = 30
const MIN_PROJECT_AGE_FOR_NO_HOURS_DAYS = 30 // a project started last week naturally has no hours yet

function daysBetween(fromIso: string, toIso: string): number {
  const [y1, m1, d1] = fromIso.split('-').map(Number)
  const [y2, m2, d2] = toIso.split('-').map(Number)
  const from = Date.UTC(y1, m1 - 1, d1)
  const to = Date.UTC(y2, m2 - 1, d2)
  return Math.round((to - from) / 86400000)
}

async function isSiteAccountsEnabled(organizationId: string): Promise<boolean> {
  const result = await pool.query('SELECT site_accounts_enabled FROM organizations WHERE id = $1', [organizationId])
  return result.rows[0]?.site_accounts_enabled === true
}

async function detectInvoiceOverdueAlerts(organizationId: string, today: string): Promise<number> {
  const invoices = await listInvoices(organizationId)
  let created = 0
  for (const invoice of invoices) {
    if (invoice.status === 'paid' || !invoice.due_date) continue
    const overdueDays = daysBetween(invoice.due_date, today)
    if (overdueDays < INVOICE_OVERDUE_THRESHOLD_DAYS) continue
    const priority: AlertPriority = overdueDays >= 30 ? 'high' : 'medium'
    const didCreate = await alertsRepository.insertAlertIfNew({
      organizationId,
      kind: 'invoice_overdue',
      priority,
      title: `Invoice ${invoice.invoice_number} (${invoice.client_name ?? 'unknown client'}) is ${overdueDays} days overdue`,
      recordType: 'invoice',
      recordId: String(invoice.id),
      recordPath: `/invoices/${invoice.id}`,
    })
    if (didCreate) created++
  }
  return created
}

async function detectProjectPastEndDateAlerts(organizationId: string, today: string): Promise<number> {
  const projects = await alertsRepository.selectProjectsPastEndDate(organizationId, today)
  let created = 0
  for (const project of projects) {
    const overdueDays = daysBetween(project.end_date, today)
    const priority: AlertPriority = overdueDays >= 14 ? 'high' : 'medium'
    const didCreate = await alertsRepository.insertAlertIfNew({
      organizationId,
      kind: 'project_past_end_date',
      priority,
      title: `${project.name} is ${overdueDays} days past its end date`,
      recordType: 'project',
      recordId: project.id,
      recordPath: `/projects/${project.id}`,
    })
    if (didCreate) created++
  }
  return created
}

async function detectNoRecentHoursAlerts(organizationId: string, today: string): Promise<number> {
  const thirtyDaysAgo = new Date(Date.parse(`${today}T00:00:00Z`) - NO_HOURS_THRESHOLD_DAYS * 86400000).toISOString().slice(0, 10)
  const [projects, recentHours] = await Promise.all([
    listProjects(organizationId),
    recordedHoursByProjectEmployeeInRange(organizationId, thirtyDaysAgo, today),
  ])
  const projectIdsWithRecentHours = new Set(recentHours.map((row) => String(row.project_id)))

  let created = 0
  for (const project of projects) {
    if (project.status !== 'in_progress') continue
    if (!project.start_date || daysBetween(project.start_date, today) < MIN_PROJECT_AGE_FOR_NO_HOURS_DAYS) continue
    if (projectIdsWithRecentHours.has(String(project.id))) continue
    const didCreate = await alertsRepository.insertAlertIfNew({
      organizationId,
      kind: 'project_no_recent_hours',
      priority: 'medium',
      title: `No hours logged on ${project.name} in the last ${NO_HOURS_THRESHOLD_DAYS} days`,
      recordType: 'project',
      recordId: String(project.id),
      recordPath: `/projects/${project.id}`,
    })
    if (didCreate) created++
  }
  return created
}

async function detectMissingReceiptAlerts(organizationId: string): Promise<number> {
  if (!(await isSiteAccountsEnabled(organizationId))) return 0
  const { receipts } = await listMissingReceipts(organizationId)
  let created = 0
  for (const receipt of receipts) {
    const priority: AlertPriority = receipt.days >= 14 ? 'medium' : 'low'
    const didCreate = await alertsRepository.insertAlertIfNew({
      organizationId,
      kind: 'site_expense_missing_receipt',
      priority,
      title: `Receipt missing for a ${receipt.amount} expense (${receipt.where}), ${receipt.days} days old`,
      recordType: 'site-accounts',
      recordId: receipt.id,
      recordPath: '/site-accounts',
    })
    if (didCreate) created++
  }
  return created
}

// Runs every detection rule for one company. Safe to call as often as you like - insertAlertIfNew
// never creates a second OPEN alert for the same finding (see the migration's partial unique index).
export async function detectAlertsForOrganization(organizationId: string): Promise<number> {
  const today = todayInCompanyTimezone()
  const counts = await Promise.all([
    detectInvoiceOverdueAlerts(organizationId, today),
    detectProjectPastEndDateAlerts(organizationId, today),
    detectNoRecentHoursAlerts(organizationId, today),
    detectMissingReceiptAlerts(organizationId),
  ])
  return counts.reduce((sum, n) => sum + n, 0)
}

export async function runScheduledAlertDetection(): Promise<void> {
  const organizations = await alertsRepository.selectOrganizationIds()
  for (const organization of organizations) {
    try {
      const created = await detectAlertsForOrganization(organization.id)
      if (created > 0) console.log(`[assistant-alerts] ${organization.name}: created ${created} new alert(s)`)
    } catch (err) {
      console.error(`[assistant-alerts] ${organization.name}: detection failed:`, err)
    }
  }
}

export async function listOpenAlerts(organizationId: string) {
  return alertsRepository.selectOpenAlerts(organizationId)
}

export async function dismissAlert(organizationId: string, alertId: string): Promise<void> {
  const dismissed = await alertsRepository.dismissAlert(organizationId, alertId)
  if (!dismissed) throw new HttpError(404, 'Alert not found or already dismissed')
}
