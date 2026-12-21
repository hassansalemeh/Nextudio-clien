import { z } from 'zod'
import { ToolName } from './toolNames'
import { idString } from '../../../shared'
import { projectFinancials } from '../../project-financials/project-financials.service'

// A tool = a function the AI may ASK us to run. The AI never touches the database.
export const getProjectFinancialsTool = {
  name: ToolName.GetProjectFinancials,
  description:
    "Get a project's financial position: confirmed revenue, labor cost, and what remains. With no project_id, " +
    'returns every project. Use the project_id from a source given by list_projects.',

  input: z.object({ project_id: idString('project_id').optional() }),

  async run(organizationId: string, args: { project_id?: string }) {
    const rows = await projectFinancials(organizationId)
    const filtered = args.project_id ? rows.filter((row) => String(row.project_id) === String(args.project_id)) : rows

    return filtered.slice(0, 50).map((row) => ({
      name: row.name,
      status: row.status,
      fee_status: row.fee_status,
      confirmed_revenue: row.amount,
      labor_cost: row.deducted,
      remaining: row.remaining,
      currency: 'USD',
      source: { type: 'project', id: row.project_id, label: row.name, path: `/projects/${row.project_id}` },
    }))
  },
}
