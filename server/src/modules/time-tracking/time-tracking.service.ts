import type express from 'express'
import type { Prisma } from '../../generated/prisma/client'
import { hourlyRateOf } from '../../config'
import { prisma } from '../../db'
import { HttpError } from '../../shared'
import * as timeTrackingRepository from './time-tracking.repository'

export function timeToMinutes(time: string): number {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

export function computeHours(startTime: string, endTime: string): number {
  return (timeToMinutes(endTime) - timeToMinutes(startTime)) / 60
}

// Prisma re-wraps a raw pg error behind its own P-code, moving the real Postgres code to
// err.meta.driverAdapterError.cause.originalCode (empirically confirmed against @prisma/adapter-pg
// 7.10.1 - Prisma's own code varies: P2010 for a $queryRaw/$executeRaw failure, P2002 for a unique
// violation it recognises from a model call, P2039 for one it doesn't, like the GIST exclusion
// constraint below). A plain pg error (still thrown directly by the hand-written SQL in admin
// corrections and the legacy work_entries functions) has the real code directly on `.code`.
function postgresErrorCode(err: unknown): string | undefined {
  const meta = (err as { meta?: { driverAdapterError?: { cause?: { originalCode?: string } } } } | undefined)?.meta
  return meta?.driverAdapterError?.cause?.originalCode ?? (err as { code?: string } | undefined)?.code
}

// Used across several modules (time-tracking, pending-work, projects) for the two Postgres error codes
// that arise from time_entries' overlap-exclusion constraint and attendance's one-open-per-employee index.
export function sendTimeError(res: express.Response, err: unknown, fallback: string) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message })
  }
  const code = postgresErrorCode(err)
  if (code === '23P01') {
    return res.status(400).json({ error: 'This overlaps another time entry for this employee' })
  }
  if (code === '23505') {
    return res.status(400).json({ error: 'This employee already has an active timer or is already clocked in' })
  }
  res.status(500).json({ error: fallback })
}

// Locks the employee's open clock-in row (serialises double clicks) and returns it plus one consistent "now"
async function lockOpenSession(tx: Prisma.TransactionClient, organizationId: string, employeeId: string) {
  const session = await timeTrackingRepository.lockOpenAttendanceSession(tx, organizationId, employeeId)
  if (!session) {
    throw new HttpError(400, 'Clock in first')
  }
  const now = await timeTrackingRepository.selectClockTimestamp(tx)
  return { sessionId: session.id as string, now }
}

export async function getTimeStatus(organizationId: string, employeeId: string) {
  const session = await timeTrackingRepository.selectOpenAttendanceSession(organizationId, employeeId)
  const active = await timeTrackingRepository.selectActiveTimeEntry(organizationId, employeeId)
  return { session: session ?? null, active_entry: active ?? null }
}

export async function getTimeDay(organizationId: string, employeeId: string, from: string, to: string) {
  const sessions = await timeTrackingRepository.selectAttendanceSessionsInRange(organizationId, employeeId, from, to)
  const entries = await timeTrackingRepository.selectTimeEntriesInRange(organizationId, employeeId, from, to)
  return { sessions, entries }
}

export async function getFirstActivityDate(organizationId: string, employeeId: string) {
  const date = await timeTrackingRepository.selectFirstActivityDate(organizationId, employeeId)
  return { date }
}

export async function clockIn(organizationId: string, employeeId: string | null) {
  if (!employeeId) throw new HttpError(400, 'employee_id is required')
  const employee = await timeTrackingRepository.selectActiveEmployee(organizationId, employeeId)
  if (!employee) throw new HttpError(400, 'Employee does not exist or is inactive')
  await timeTrackingRepository.insertAttendanceClockIn(employeeId)
}

export async function startWork(organizationId: string, employeeId: string | null, projectId: string, date: string) {
  if (!employeeId) throw new HttpError(400, 'employee_id is required')
  await prisma.$transaction(async (tx) => {
    const { now } = await lockOpenSession(tx, organizationId, employeeId)

    // The client sends its local date; it may only differ from the server date by timezone (at most a day)
    const dateOk = await timeTrackingRepository.selectDateWithinOneDayOfToday(tx, date)
    if (!dateOk) {
      throw new HttpError(400, 'Invalid date')
    }

    const assigned = await timeTrackingRepository.selectWorkAssignmentCoversDate(tx, employeeId, projectId, date)
    if (!assigned) {
      throw new HttpError(400, 'This project is not assigned to you today')
    }

    const active = await timeTrackingRepository.selectActiveTimeEntryForUpdate(tx, organizationId, employeeId)
    if (active) {
      if (String(active.project_id) === String(projectId)) {
        throw new HttpError(400, 'You are already working on this project')
      }
      // Switching projects: stop the current one at exactly the moment the next one starts
      await timeTrackingRepository.updateTimeEntryEndedAtById(tx, active.id, now)
    }

    // Freeze the hourly labor rate on the entry so later salary edits don't change past costs
    const salary = await timeTrackingRepository.selectEmployeeSalary(tx, organizationId, employeeId)
    if (!salary) throw new HttpError(400, 'Employee does not exist')
    const rate = hourlyRateOf(salary)

    await timeTrackingRepository.insertTimeEntryStart(tx, employeeId, projectId, now, rate)
  })
}

// Manual entry: the employee forgot to start or stop the timer, or worked on a project before the admin
// assigned it. An entry on an already-assigned project is saved exactly like a finished timer entry (same
// table, same frozen hourly rate), so hours, project totals and labor cost all pick it up automatically.
// An entry on a project the employee isn't assigned to is saved as 'pending' instead: it is held for admin
// review and excluded from every hours/cost total until approved (see recordedTimeByProjectEmployee).
export async function addManualWork(
  organizationId: string,
  employeeId: string | null,
  projectId: string,
  date: string,
  start: string,
  end: string,
  dayStart: string,
  dayEnd: string,
  description: string
) {
  if (!employeeId) throw new HttpError(400, 'employee_id is required')
  const startAt = new Date(start)
  const endAt = new Date(end)
  const dayStartAt = new Date(dayStart)
  const dayEndAt = new Date(dayEnd)
  if (endAt <= startAt) throw new HttpError(400, 'End time must be after start time')

  // The chosen day is a 23-25 hour window (daylight saving) and the whole entry must sit inside it
  const dayHours = (dayEndAt.getTime() - dayStartAt.getTime()) / 3600000
  if (dayHours < 23 || dayHours > 25) throw new HttpError(400, 'Invalid date')
  if (startAt < dayStartAt || endAt > dayEndAt) throw new HttpError(400, 'The start and end times must be on the selected date')

  return prisma.$transaction(async (tx) => {
    const now = await timeTrackingRepository.selectClockTimestamp(tx)
    if (endAt > now) throw new HttpError(400, 'Work cannot be added in the future')

    // Projects assigned to this employee on the selected date save normally. A project they are not
    // assigned to is still allowed, as long as it exists and is open for work, but is held as 'pending'
    // until an admin approves it (see the pending-work module) - it bypasses only this check.
    const assigned = await timeTrackingRepository.selectWorkAssignmentCoversDate(tx, employeeId, projectId, date)
    let status: 'approved' | 'pending' = 'approved'
    if (!assigned) {
      const project = await timeTrackingRepository.selectProjectStatus(tx, organizationId, projectId)
      if (!project) throw new HttpError(400, 'Project does not exist')
      if (!['planning', 'in_progress'].includes(project.status)) {
        throw new HttpError(400, 'Choose an active project')
      }
      status = 'pending'
    }

    // never overlap another entry, including a project timer that is running right now
    // (a rejected entry never really happened, so it doesn't block a new submission)
    const overlap = await timeTrackingRepository.selectOverlappingTimeEntry(tx, organizationId, employeeId, startAt, endAt)
    if (overlap) {
      throw new HttpError(
        400,
        overlap.ended_at === null
          ? 'This overlaps the project timer that is running right now'
          : 'This overlaps another work entry of yours'
      )
    }

    // Attendance (Clock In/Out) and project work tracking are separate on purpose: real attendance is
    // verified externally (Hikvision/Hik-Connect), so a manual work entry is never required to fall
    // inside - or even have - a Clock In/Out session in this app.

    // same frozen hourly rate as a timer entry
    const salary = await timeTrackingRepository.selectEmployeeSalary(tx, organizationId, employeeId)
    if (!salary) throw new HttpError(400, 'Employee does not exist')
    const rate = hourlyRateOf(salary)

    await timeTrackingRepository.insertManualTimeEntry(tx, employeeId, projectId, startAt, endAt, rate, description, status)
    return status
  })
}

export async function stopWork(organizationId: string, employeeId: string | null) {
  if (!employeeId) throw new HttpError(400, 'employee_id is required')
  await prisma.$transaction(async (tx) => {
    const { now } = await lockOpenSession(tx, organizationId, employeeId)
    const stoppedCount = await timeTrackingRepository.stopActiveTimeEntry(tx, organizationId, employeeId, now)
    if (stoppedCount === 0) {
      throw new HttpError(400, 'No project is running')
    }
  })
}

export async function clockOut(organizationId: string, employeeId: string | null) {
  if (!employeeId) throw new HttpError(400, 'employee_id is required')
  await prisma.$transaction(async (tx) => {
    const { sessionId, now } = await lockOpenSession(tx, organizationId, employeeId)
    await timeTrackingRepository.updateActiveTimeEntryEndedAtTx(tx, organizationId, employeeId, now)
    await timeTrackingRepository.updateAttendanceClockOut(tx, sessionId, now)
  })
}

// Admin corrections. Times are ISO timestamps; end may be null to leave the item running/clocked in.
// Format is already guaranteed valid by timeCorrectionBody - only the cross-field "after start" rule is checked here.
function checkCorrection(start: string, end: string | null) {
  const startAt = new Date(start)
  const endAt = end ? new Date(end) : null
  if (endAt && endAt <= startAt) {
    throw new HttpError(400, 'End time must be after start time')
  }
  return { start: startAt, end: endAt }
}

export async function correctTimeEntry(organizationId: string, id: string, body: { start: string; end: string | null }) {
  const { start, end } = checkCorrection(body.start, body.end)
  const rowCount = await timeTrackingRepository.updateTimeEntryTimes(organizationId, id, start, end)
  if (rowCount === 0) {
    throw new HttpError(404, 'Time entry not found')
  }
}
export async function deleteTimeEntry(organizationId: string, id: string) {
  const deletedCount = await timeTrackingRepository.deleteFinishedTimeEntry(organizationId, id)
  if (deletedCount === 0) {
    throw new HttpError(404, 'Time entry not found, or it is still running (stop it first)')
  }
}
export async function correctAttendanceSession(organizationId: string, id: string, body: { start: string; end: string | null }) {
  const { start, end } = checkCorrection(body.start, body.end)
  const rowCount = await timeTrackingRepository.updateAttendanceTimes(organizationId, id, start, end)
  if (rowCount === 0) {
    throw new HttpError(404, 'Clock-in record not found')
  }
}

// ---- legacy work_entries (v1 time tracking, left in place but unreachable from the UI) ----

export async function listWorkEntries(organizationId: string, projectId: string) {
  const projectExists = await timeTrackingRepository.selectProjectExistsForWorkEntry(organizationId, projectId)
  if (!projectExists) throw new HttpError(400, 'Project does not exist')
  const rows = await timeTrackingRepository.selectWorkEntries(projectId)
  return rows.map((row) => {
    const hours = computeHours(row.start_time, row.end_time)
    const hourlyRate = Number(row.hourly_rate_snapshot)
    return {
      ...row,
      hours_worked: hours,
      labor_cost: Math.round(hours * hourlyRate * 100) / 100,
    }
  })
}

export async function createWorkEntry(
  organizationId: string,
  projectId: string,
  employeeId: string,
  workDate: string,
  startTime: string,
  endTime: string
) {
  const projectExists = await timeTrackingRepository.selectProjectExistsForWorkEntry(organizationId, projectId)
  if (!projectExists) throw new HttpError(400, 'Project does not exist')

  const employee = await timeTrackingRepository.selectEmployeeForWorkEntry(organizationId, employeeId)
  if (!employee) throw new HttpError(400, 'Employee does not exist')

  const assignment = await timeTrackingRepository.selectActiveAssignmentForWorkEntry(projectId, employeeId)
  if (!assignment) throw new HttpError(400, 'Employee is not actively assigned to this project')

  const overlap = await timeTrackingRepository.selectOverlappingWorkEntry(employeeId, workDate, startTime, endTime)
  if (overlap) throw new HttpError(400, 'This employee already has an overlapping work entry on this date')

  const hourlyRate = hourlyRateOf(employee)

  const entry = await timeTrackingRepository.insertWorkEntry(projectId, employeeId, workDate, startTime, endTime, hourlyRate)
  const hours = computeHours(entry.start_time, entry.end_time)

  return {
    ...entry,
    employee_name: employee.full_name,
    hours_worked: hours,
    labor_cost: Math.round(hours * hourlyRate * 100) / 100,
  }
}
