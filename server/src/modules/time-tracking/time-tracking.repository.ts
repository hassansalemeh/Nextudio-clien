import type { Prisma } from '../../generated/prisma/client'
import { pool, prisma } from '../../db'

// Neither attendance nor time_entries carries its own organization_id, so every query here reaches them
// through employees (and, for time entries, projects), which do.

// Postgres represents a plain `date` column as midnight UTC of that day - this turns a 'YYYY-MM-DD' string
// into the Date Prisma expects for one, matching to_char's old round trip the other way (see the
// to_char(...) usages still kept as raw SQL below, for queries where the real DB clock also matters).
function dateOnly(dateString: string): Date {
  return new Date(`${dateString}T00:00:00Z`)
}

// ---- attendance / time status ----

export async function selectOpenAttendanceSession(organizationId: string, employeeId: string) {
  const row = await prisma.attendance.findFirst({
    where: { employee_id: BigInt(employeeId), clock_out: null, employees: { organization_id: BigInt(organizationId) } },
    select: { id: true, clock_in: true },
  })
  return row ? { id: row.id.toString(), clock_in: row.clock_in } : null
}

export async function selectActiveTimeEntry(organizationId: string, employeeId: string) {
  const row = await prisma.time_entries.findFirst({
    where: { employee_id: BigInt(employeeId), ended_at: null, employees: { organization_id: BigInt(organizationId) } },
    select: { id: true, project_id: true, started_at: true, projects: { select: { name: true } } },
  })
  return row ? { id: row.id.toString(), project_id: row.project_id.toString(), project_name: row.projects.name, started_at: row.started_at } : null
}

export async function selectAttendanceSessionsInRange(organizationId: string, employeeId: string, from: string, to: string) {
  const rows = await prisma.attendance.findMany({
    where: { employee_id: BigInt(employeeId), employees: { organization_id: BigInt(organizationId) }, clock_in: { gte: new Date(from), lt: new Date(to) } },
    select: { id: true, clock_in: true, clock_out: true },
    orderBy: { clock_in: 'asc' },
  })
  return rows.map((row) => ({ id: row.id.toString(), clock_in: row.clock_in, clock_out: row.clock_out }))
}

export async function selectTimeEntriesInRange(organizationId: string, employeeId: string, from: string, to: string) {
  const rows = await prisma.time_entries.findMany({
    where: { employee_id: BigInt(employeeId), employees: { organization_id: BigInt(organizationId) }, started_at: { gte: new Date(from), lt: new Date(to) } },
    select: {
      id: true,
      project_id: true,
      started_at: true,
      ended_at: true,
      description: true,
      status: true,
      projects: { select: { name: true } },
    },
    orderBy: { started_at: 'asc' },
  })
  return rows.map((row) => ({
    id: row.id.toString(),
    project_id: row.project_id.toString(),
    project_name: row.projects.name,
    started_at: row.started_at,
    ended_at: row.ended_at,
    description: row.description,
    status: row.status,
  }))
}

// Earliest activity this employee has ever logged, across both tables - used to tell "before they
// started" apart from "missed" on a calendar that can show months before their first entry. Two
// aggregates compared in JS instead of the old single UNION ALL query: Prisma has no cross-model UNION,
// but MIN() across two independent tables is simple enough to combine client-side with no behavioral risk.
export async function selectFirstActivityDate(organizationId: string, employeeId: string) {
  const [attendanceMin, entryMin] = await Promise.all([
    prisma.attendance.aggregate({
      _min: { clock_in: true },
      where: { employee_id: BigInt(employeeId), employees: { organization_id: BigInt(organizationId) } },
    }),
    prisma.time_entries.aggregate({
      _min: { started_at: true },
      where: { employee_id: BigInt(employeeId), employees: { organization_id: BigInt(organizationId) } },
    }),
  ])
  const a = attendanceMin._min.clock_in
  const b = entryMin._min.started_at
  if (!a) return b ?? null
  if (!b) return a
  return a < b ? a : b
}

export async function selectActiveEmployee(organizationId: string, employeeId: string) {
  const row = await prisma.employees.findFirst({
    where: { id: BigInt(employeeId), organization_id: BigInt(organizationId), is_active: true },
    select: { id: true },
  })
  return row ? { id: row.id.toString() } : null
}

// clock_timestamp() is the DATABASE server's clock, not the app server's - kept as raw SQL (still through
// the shared pool via prisma.$executeRaw) so a clock-in timestamp is never computed on the wrong machine's
// clock. Prisma's query builder has no way to ask the DB to evaluate a function for a column's value.
export async function insertAttendanceClockIn(employeeId: string) {
  await prisma.$executeRaw`INSERT INTO attendance (employee_id, clock_in) VALUES (${BigInt(employeeId)}, clock_timestamp())`
}

// ---- transactional flows: every function below runs inside prisma.$transaction(async (tx) => ...) and
// takes that interactive client as `tx` - never mix a raw PoolClient and prisma in the same flow. ----

export async function lockOpenAttendanceSession(tx: Prisma.TransactionClient, organizationId: string, employeeId: unknown) {
  const rows = await tx.$queryRaw<{ id: bigint }[]>`
    SELECT attendance.id FROM attendance
    JOIN employees ON employees.id = attendance.employee_id AND employees.organization_id = ${BigInt(organizationId)}
    WHERE attendance.employee_id = ${BigInt(employeeId as string)} AND attendance.clock_out IS NULL FOR UPDATE OF attendance`
  const row = rows[0]
  return row ? { id: row.id.toString() } : null
}

export async function selectClockTimestamp(tx: Prisma.TransactionClient) {
  const rows = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`
  return rows[0].now
}

export async function selectDateWithinOneDayOfToday(tx: Prisma.TransactionClient, date: string) {
  const rows = await tx.$queryRaw<{ ok: boolean }[]>`SELECT abs(${date}::date - current_date) <= 1 AS ok`
  return rows[0].ok
}

export async function selectWorkAssignmentCoversDate(tx: Prisma.TransactionClient, employeeId: unknown, projectId: unknown, date: string) {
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

// Needs FOR UPDATE (to serialise concurrent start/stop/clock-out calls for the same employee) - kept raw.
export async function selectActiveTimeEntryForUpdate(tx: Prisma.TransactionClient, organizationId: string, employeeId: unknown) {
  const rows = await tx.$queryRaw<{ id: bigint; project_id: bigint }[]>`
    SELECT time_entries.id, time_entries.project_id FROM time_entries
    JOIN employees ON employees.id = time_entries.employee_id AND employees.organization_id = ${BigInt(organizationId)}
    WHERE time_entries.employee_id = ${BigInt(employeeId as string)} AND time_entries.ended_at IS NULL
    FOR UPDATE OF time_entries`
  const row = rows[0]
  return row ? { id: row.id.toString(), project_id: row.project_id.toString() } : null
}

export async function updateTimeEntryEndedAtById(tx: Prisma.TransactionClient, entryId: string, now: Date) {
  await tx.time_entries.update({ where: { id: BigInt(entryId) }, data: { ended_at: now } })
}

export async function selectEmployeeSalary(tx: Prisma.TransactionClient, organizationId: string, employeeId: unknown) {
  const row = await tx.employees.findFirst({
    where: { id: BigInt(employeeId as string), organization_id: BigInt(organizationId) },
    select: { kind: true, monthly_salary: true, hourly_rate: true },
  })
  return row ? { kind: row.kind, monthly_salary: row.monthly_salary.toString(), hourly_rate: row.hourly_rate ? row.hourly_rate.toString() : null } : null
}

export async function insertTimeEntryStart(tx: Prisma.TransactionClient, employeeId: unknown, projectId: unknown, now: Date, rate: number) {
  await tx.time_entries.create({
    data: { employee_id: BigInt(employeeId as string), project_id: BigInt(projectId as string), started_at: now, hourly_rate_snapshot: rate },
  })
}

// Used by /time/stop: throws if nothing was actually running, so the caller must check the returned count
export async function stopActiveTimeEntry(tx: Prisma.TransactionClient, organizationId: string, employeeId: unknown, now: Date) {
  const result = await tx.time_entries.updateMany({
    where: { employee_id: BigInt(employeeId as string), ended_at: null, employees: { organization_id: BigInt(organizationId) } },
    data: { ended_at: now },
  })
  return result.count
}

// Used by /time/clock-out: unconditional - it's fine if no project timer was running
export async function updateActiveTimeEntryEndedAtTx(tx: Prisma.TransactionClient, organizationId: string, employeeId: unknown, now: Date) {
  await tx.time_entries.updateMany({
    where: { employee_id: BigInt(employeeId as string), ended_at: null, employees: { organization_id: BigInt(organizationId) } },
    data: { ended_at: now },
  })
}

export async function updateAttendanceClockOut(tx: Prisma.TransactionClient, sessionId: string, now: Date) {
  await tx.attendance.update({ where: { id: BigInt(sessionId) }, data: { clock_out: now } })
}

export async function selectProjectStatus(tx: Prisma.TransactionClient, organizationId: string, projectId: unknown) {
  const row = await tx.projects.findFirst({ where: { id: BigInt(projectId as string), organization_id: BigInt(organizationId) }, select: { status: true } })
  return row ? { status: row.status } : null
}

// The tstzrange(...) && tstzrange(...) overlap test has no Prisma query-builder equivalent - kept raw.
export async function selectOverlappingTimeEntry(tx: Prisma.TransactionClient, organizationId: string, employeeId: unknown, startAt: Date, endAt: Date) {
  const rows = await tx.$queryRaw<{ ended_at: Date | null }[]>`
    SELECT time_entries.ended_at FROM time_entries
    JOIN employees ON employees.id = time_entries.employee_id AND employees.organization_id = ${BigInt(organizationId)}
    WHERE time_entries.employee_id = ${BigInt(employeeId as string)} AND time_entries.status <> 'rejected'
      AND tstzrange(time_entries.started_at, time_entries.ended_at) && tstzrange(${startAt}, ${endAt})
    LIMIT 1`
  return rows[0] ?? null
}

export async function insertManualTimeEntry(
  tx: Prisma.TransactionClient,
  employeeId: unknown,
  projectId: unknown,
  startAt: Date,
  endAt: Date,
  rate: number,
  description: string,
  status: 'approved' | 'pending'
) {
  await tx.time_entries.create({
    data: {
      employee_id: BigInt(employeeId as string),
      project_id: BigInt(projectId as string),
      started_at: startAt,
      ended_at: endAt,
      hourly_rate_snapshot: rate,
      description,
      source: 'manual',
      status,
    },
  })
}

export async function updateTimeEntryTimes(organizationId: string, id: string, start: Date, end: Date | null) {
  const result = await prisma.time_entries.updateMany({
    where: { id: BigInt(id), employees: { organization_id: BigInt(organizationId) } },
    data: { started_at: start, ended_at: end },
  })
  return result.count
}

// Deletes one FINISHED time entry of this company. A running timer (ended_at null) is never deleted,
// it must be stopped first. Written with Prisma, as Jalal asked for new code.
// time_entries has no organization_id, so the company check goes through the employee.
export async function deleteFinishedTimeEntry(organizationId: string, id: string) {
  const result = await prisma.time_entries.deleteMany({
    where: {
      id: BigInt(id),
      ended_at: { not: null },
      employees: { organization_id: BigInt(organizationId) },
    },
  })
  return result.count
}

export async function updateAttendanceTimes(organizationId: string, id: string, start: Date, end: Date | null) {
  const result = await prisma.attendance.updateMany({
    where: { id: BigInt(id), employees: { organization_id: BigInt(organizationId) } },
    data: { clock_in: start, clock_out: end },
  })
  return result.count
}

// ---- legacy work_entries (v1 time tracking, left in place but unreachable from the UI) ----
// Unreachable from the UI, per TECH-06 step 2 instructions - left as hand-written pool SQL, untouched.

export async function selectWorkEntries(projectId: unknown) {
  const result = await pool.query(
    `SELECT work_entries.id, work_entries.employee_id, employees.full_name AS employee_name,
            to_char(work_entries.work_date, 'YYYY-MM-DD') AS work_date,
            to_char(work_entries.start_time, 'HH24:MI') AS start_time,
            to_char(work_entries.end_time, 'HH24:MI') AS end_time,
            work_entries.hourly_rate_snapshot, work_entries.created_at
     FROM work_entries
     JOIN employees ON employees.id = work_entries.employee_id
     WHERE work_entries.project_id = $1
     ORDER BY work_entries.work_date DESC, work_entries.start_time DESC`,
    [projectId]
  )
  return result.rows
}

export async function selectProjectExistsForWorkEntry(organizationId: string, projectId: unknown) {
  const result = await pool.query('SELECT id FROM projects WHERE id = $1 AND organization_id = $2', [projectId, organizationId])
  return result.rows.length > 0
}

export async function selectEmployeeForWorkEntry(organizationId: string, employeeId: unknown) {
  const result = await pool.query('SELECT id, full_name, kind, monthly_salary, hourly_rate FROM employees WHERE id = $1 AND organization_id = $2', [
    employeeId,
    organizationId,
  ])
  return result.rows[0] ?? null
}

export async function selectActiveAssignmentForWorkEntry(projectId: unknown, employeeId: unknown) {
  const result = await pool.query(
    'SELECT id FROM project_assignments WHERE project_id = $1 AND employee_id = $2 AND is_active = true',
    [projectId, employeeId]
  )
  return result.rows[0] ?? null
}

export async function selectOverlappingWorkEntry(employeeId: unknown, workDate: string, startTime: string, endTime: string) {
  const result = await pool.query(
    `SELECT id FROM work_entries
     WHERE employee_id = $1 AND work_date = $2
       AND start_time < $4 AND end_time > $3
     LIMIT 1`,
    [employeeId, workDate, startTime, endTime]
  )
  return result.rows[0] ?? null
}

export async function insertWorkEntry(
  projectId: unknown,
  employeeId: unknown,
  workDate: string,
  startTime: string,
  endTime: string,
  hourlyRate: number
) {
  const result = await pool.query(
    `INSERT INTO work_entries (project_id, employee_id, work_date, start_time, end_time, hourly_rate_snapshot)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, employee_id, to_char(work_date, 'YYYY-MM-DD') AS work_date,
               to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time,
               hourly_rate_snapshot, created_at`,
    [projectId, employeeId, workDate, startTime, endTime, hourlyRate]
  )
  return result.rows[0]
}
