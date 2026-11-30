import type { Prisma } from '../../generated/prisma/client'
import { prisma } from '../../db'

// time_entries has no organization_id of its own, so every query here reaches it through employees, which does.

// Postgres represents a plain `date` column as midnight UTC of that day - this turns a 'YYYY-MM-DD' string
// into the Date Prisma expects for one.
function dateOnly(dateString: string): Date {
  return new Date(`${dateString}T00:00:00Z`)
}

export async function selectPendingWorkEntries(organizationId: string) {
  const rows = await prisma.time_entries.findMany({
    where: { status: { in: ['pending', 'rejected'] }, employees: { organization_id: BigInt(organizationId) } },
    select: {
      id: true,
      employee_id: true,
      project_id: true,
      started_at: true,
      ended_at: true,
      description: true,
      status: true,
      employees: { select: { full_name: true } },
      projects: { select: { name: true } },
    },
    orderBy: { started_at: 'desc' },
  })
  // ORDER BY (status = 'pending') DESC, started_at DESC - pending entries first, each group newest-first.
  // Array.prototype.sort is stable, so re-partitioning this started_at-desc list by status preserves the
  // per-group order exactly, without relying on 'pending' happening to sort before 'rejected' alphabetically.
  const sorted = [...rows].sort((a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1))
  return sorted.map((row) => ({
    id: row.id.toString(),
    employee_id: row.employee_id.toString(),
    employee_name: row.employees.full_name,
    project_id: row.project_id.toString(),
    project_name: row.projects.name,
    started_at: row.started_at,
    ended_at: row.ended_at,
    description: row.description,
    status: row.status,
  }))
}

// kept in history as 'rejected', never deleted; only a still-pending request can be rejected
export async function rejectPendingWorkEntry(organizationId: string, id: string) {
  const result = await prisma.time_entries.updateMany({
    where: { id: BigInt(id), status: 'pending', employees: { organization_id: BigInt(organizationId) } },
    data: { status: 'rejected' },
  })
  return result.count
}

// A quick, non-locking existence + status check, for callers that need to answer 404/400 before they've
// even looked at anything else (e.g. a request body) - selectWorkEntryForApproval's FOR UPDATE lock is for
// the real approval transaction only.
export async function selectWorkEntryStatus(organizationId: string, id: string) {
  const row = await prisma.time_entries.findFirst({
    where: { id: BigInt(id), employees: { organization_id: BigInt(organizationId) } },
    select: { status: true },
  })
  return row ?? null
}

// Needs FOR UPDATE OF time_entries (the real approval lock) and to_char(started_at, 'YYYY-MM-DD') on a
// timestamptz column (a plain .toISOString().slice(0,10) would assume the DB session's timezone matches
// UTC) - both kept raw, riding along in the same locking query.
export async function selectWorkEntryForApproval(tx: Prisma.TransactionClient, organizationId: string, id: string) {
  const rows = await tx.$queryRaw<{ id: bigint; employee_id: bigint; project_id: bigint; started_at: Date; entry_date: string; status: string }[]>`
    SELECT time_entries.id, time_entries.employee_id, time_entries.project_id, time_entries.started_at,
           to_char(time_entries.started_at, 'YYYY-MM-DD') AS entry_date, time_entries.status
    FROM time_entries
    JOIN employees ON employees.id = time_entries.employee_id AND employees.organization_id = ${BigInt(organizationId)}
    WHERE time_entries.id = ${BigInt(id)} FOR UPDATE OF time_entries`
  const row = rows[0]
  return row
    ? {
        id: row.id.toString(),
        employee_id: row.employee_id.toString(),
        project_id: row.project_id.toString(),
        started_at: row.started_at,
        entry_date: row.entry_date,
        status: row.status,
      }
    : null
}

export async function selectAssignmentCoversDate(tx: Prisma.TransactionClient, employeeId: unknown, projectId: unknown, date: string) {
  const count = await tx.work_assignments.count({
    where: {
      employee_id: BigInt(employeeId as string),
      project_id: BigInt(projectId as string),
      start_date: { lte: dateOnly(date) },
      end_date: { gte: dateOnly(date) },
    },
  })
  return count > 0
}

export async function insertWorkAssignmentForApproval(
  tx: Prisma.TransactionClient,
  projectId: unknown,
  employeeId: unknown,
  startDate: string,
  endDate: string,
  description: string
) {
  await tx.work_assignments.create({
    data: {
      project_id: BigInt(projectId as string),
      employee_id: BigInt(employeeId as string),
      start_date: dateOnly(startDate),
      end_date: dateOnly(endDate),
      description,
    },
  })
}

export async function markTimeEntryApproved(tx: Prisma.TransactionClient, id: string) {
  await tx.time_entries.update({ where: { id: BigInt(id) }, data: { status: 'approved' } })
}
