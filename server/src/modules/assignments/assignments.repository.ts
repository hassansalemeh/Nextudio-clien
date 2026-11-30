import { prisma } from '../../db'

// ---- project_assignments: the roster of who is currently on a project ----
// Neither project_assignments nor work_assignments carries its own organization_id, so every query here
// reaches them through projects and/or employees, which do.

// Postgres represents a plain `date` column as midnight UTC of that day - these convert it back to the
// YYYY-MM-DD string the API and the rest of the app expect, and the reverse for writing one through Prisma.
function toDateString(date: Date): string {
  return date.toISOString().slice(0, 10)
}
function dateOnly(dateString: string): Date {
  return new Date(`${dateString}T00:00:00Z`)
}

type WorkAssignmentRow = {
  id: bigint
  project_id: bigint
  employee_id: bigint
  start_date: Date
  end_date: Date
  description: string
  created_at: Date
  projects: { name: string }
  employees: { full_name: string }
}

function shapeWorkAssignment(row: WorkAssignmentRow) {
  return {
    id: row.id.toString(),
    project_id: row.project_id.toString(),
    project_name: row.projects.name,
    employee_id: row.employee_id.toString(),
    employee_name: row.employees.full_name,
    start_date: toDateString(row.start_date),
    end_date: toDateString(row.end_date),
    description: row.description,
    created_at: row.created_at,
  }
}

const WORK_ASSIGNMENT_SELECT = {
  id: true,
  project_id: true,
  employee_id: true,
  start_date: true,
  end_date: true,
  description: true,
  created_at: true,
  projects: { select: { name: true } },
  employees: { select: { full_name: true } },
} as const

export async function selectActiveProjectAssignments(organizationId: string, projectId: string) {
  const rows = await prisma.project_assignments.findMany({
    where: { project_id: BigInt(projectId), is_active: true, projects: { organization_id: BigInt(organizationId) } },
    select: { id: true, employee_id: true, employees: { select: { full_name: true, position: true } } },
    orderBy: { employees: { full_name: 'asc' } },
  })
  return rows.map((row) => ({
    id: row.id.toString(),
    employee_id: row.employee_id.toString(),
    employee_name: row.employees.full_name,
    position: row.employees.position,
  }))
}

export async function selectProjectExists(organizationId: string, projectId: string) {
  const count = await prisma.projects.count({ where: { id: BigInt(projectId), organization_id: BigInt(organizationId) } })
  return count > 0
}

export async function selectEmployeeExists(organizationId: string, employeeId: unknown) {
  const count = await prisma.employees.count({ where: { id: BigInt(employeeId as string), organization_id: BigInt(organizationId) } })
  return count > 0
}

export async function selectProjectAssignment(projectId: string, employeeId: unknown) {
  const row = await prisma.project_assignments.findUnique({
    where: { project_id_employee_id: { project_id: BigInt(projectId), employee_id: BigInt(employeeId as string) } },
    select: { id: true, is_active: true },
  })
  return row ? { id: row.id.toString(), is_active: row.is_active } : null
}

// assigned_at = now() is the DATABASE server's clock - kept raw (still through the shared pool via
// prisma.$queryRaw) since Prisma's query builder can only set a literal value on an update, not ask the
// DB to evaluate a function.
export async function reactivateProjectAssignment(assignmentId: string) {
  const rows = await prisma.$queryRaw<{ id: bigint }[]>`
    UPDATE project_assignments SET is_active = true, assigned_at = now() WHERE id = ${BigInt(assignmentId)} RETURNING id`
  return rows[0].id.toString()
}

export async function insertProjectAssignment(projectId: string, employeeId: unknown) {
  const row = await prisma.project_assignments.create({
    data: { project_id: BigInt(projectId), employee_id: BigInt(employeeId as string) },
    select: { id: true },
  })
  return row.id.toString()
}

export async function selectProjectAssignmentById(assignmentId: string) {
  const row = await prisma.project_assignments.findUnique({
    where: { id: BigInt(assignmentId) },
    select: { id: true, employee_id: true, employees: { select: { full_name: true, position: true } } },
  })
  return row
    ? { id: row.id.toString(), employee_id: row.employee_id.toString(), employee_name: row.employees.full_name, position: row.employees.position }
    : undefined
}

// ---- work_assignments: an admin-created task with a date range ----

export async function selectWorkAssignments(
  organizationId: string,
  filters: { projectId: string | null; employeeId: string | null; date: string | null }
) {
  const rows = await prisma.work_assignments.findMany({
    where: {
      projects: { organization_id: BigInt(organizationId) },
      ...(filters.projectId ? { project_id: BigInt(filters.projectId) } : {}),
      ...(filters.employeeId ? { employee_id: BigInt(filters.employeeId) } : {}),
      ...(filters.date ? { start_date: { lte: dateOnly(filters.date) }, end_date: { gte: dateOnly(filters.date) } } : {}),
    },
    select: WORK_ASSIGNMENT_SELECT,
    orderBy: [{ start_date: 'desc' }, { created_at: 'desc' }],
  })
  return rows.map(shapeWorkAssignment)
}

export async function selectActiveAssignmentWithEmployeeName(organizationId: string, projectId: unknown, employeeId: unknown) {
  const row = await prisma.project_assignments.findFirst({
    where: {
      project_id: BigInt(projectId as string),
      employee_id: BigInt(employeeId as string),
      is_active: true,
      projects: { organization_id: BigInt(organizationId) },
      employees: { organization_id: BigInt(organizationId) },
    },
    select: { employees: { select: { full_name: true } } },
  })
  return row ? { full_name: row.employees.full_name } : null
}

export async function insertWorkAssignment(
  projectId: unknown,
  employeeId: unknown,
  startDate: string,
  endDate: string,
  description: string
) {
  const row = await prisma.work_assignments.create({
    data: {
      project_id: BigInt(projectId as string),
      employee_id: BigInt(employeeId as string),
      start_date: dateOnly(startDate),
      end_date: dateOnly(endDate),
      description,
    },
    select: { id: true, employee_id: true, start_date: true, end_date: true, description: true, created_at: true },
  })
  return {
    id: row.id.toString(),
    employee_id: row.employee_id.toString(),
    start_date: toDateString(row.start_date),
    end_date: toDateString(row.end_date),
    description: row.description,
    created_at: row.created_at,
  }
}

export async function updateWorkAssignment(
  organizationId: string,
  assignmentId: string,
  projectId: unknown,
  employeeId: unknown,
  startDate: string,
  endDate: string,
  description: string
) {
  const result = await prisma.work_assignments.updateMany({
    where: { id: BigInt(assignmentId), projects: { organization_id: BigInt(organizationId) } },
    data: {
      project_id: BigInt(projectId as string),
      employee_id: BigInt(employeeId as string),
      start_date: dateOnly(startDate),
      end_date: dateOnly(endDate),
      description,
    },
  })
  return result.count > 0 ? { id: assignmentId } : null
}

export async function selectWorkAssignmentById(organizationId: string, assignmentId: string) {
  const row = await prisma.work_assignments.findFirst({
    where: { id: BigInt(assignmentId), projects: { organization_id: BigInt(organizationId) } },
    select: WORK_ASSIGNMENT_SELECT,
  })
  return row ? shapeWorkAssignment(row) : undefined
}
