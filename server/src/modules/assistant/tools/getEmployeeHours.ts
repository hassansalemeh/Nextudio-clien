import { z } from 'zod'
import { ToolName } from './toolNames'
import { idString, isoDate } from '../../../shared'
import { recordedHoursByProjectEmployeeInRange } from '../../project-financials/project-financials.service'
import { listEmployees } from '../../employees/employees.service'
import { listProjects } from '../../projects/projects.service'

export const getEmployeeHoursTool = {
  name: ToolName.GetEmployeeHours,
  description:
    'Hours worked by employees in a date range, broken down by project. Hours only - never rates or cost. ' +
    'Use the project_id from a source given by list_projects.',

  input: z.object({ from: isoDate('from'), to: isoDate('to'), project_id: idString('project_id').optional() }),

  async run(organizationId: string, args: { from: string; to: string; project_id?: string }) {
    const [rows, employees, projects] = await Promise.all([
      recordedHoursByProjectEmployeeInRange(organizationId, args.from, args.to, args.project_id),
      listEmployees(organizationId),
      listProjects(organizationId),
    ])
    const employeeNames = new Map(employees.map((employee) => [String(employee.id), employee.full_name]))
    const projectNames = new Map(projects.map((project) => [String(project.id), project.name]))

    const mapped = rows.map((row) => ({
      employee_name: employeeNames.get(row.employee_id) ?? 'Unknown employee',
      project_name: projectNames.get(row.project_id) ?? 'Unknown project',
      hours: Number(row.hours).toFixed(2),
      source: { type: 'project', id: row.project_id, label: projectNames.get(row.project_id) ?? 'Project', path: `/projects/${row.project_id}` },
    }))
    return { truncated: mapped.length > 50, rows: mapped.slice(0, 50) }
  },
}
