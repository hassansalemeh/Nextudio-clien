import { z } from 'zod'
import * as projectsService from '../../projects/projects.service'
import { PROJECT_STATUSES } from '../../projects/projects.schemas'
import { ToolName } from './toolNames'
import type { AssistantTool } from './types'

// A tool = a function the AI may ASK us to run. The AI never touches the database.
export const listProjectsTool: AssistantTool = {
  // 1. The name the AI uses
  name: ToolName.ListProjects,

  // 2. Tells the AI WHEN to use this tool
  description:
    'List the company projects with their client, status, start date and total fee. ' +
    'Use it when the user asks which projects exist, or about projects with a given status.',

  // 3. What the AI may send, checked with Zod before running
  input: z.object({
    status: z.enum(PROJECT_STATUSES).optional(),
  }),

  // 4. Runs on OUR server. organizationId comes from the session, never from the AI.
  async run(organizationId, args) {
    const { status } = args as { status?: (typeof PROJECT_STATUSES)[number] }
    const projects = await projectsService.listProjects(organizationId)
    const filtered = status ? projects.filter((p) => p.status === status) : projects

    // Only the fields the AI needs (data minimisation) + a source link to the page
    return filtered.map((p) => ({
      name: p.name,
      client: p.client_name,
      status: p.status,
      start_date: p.start_date,
      total_fee: p.total_fee,
      currency: 'USD',
      source: { type: 'project', id: p.id, label: p.name, path: `/projects/${p.id}` },
    }))
  },
}