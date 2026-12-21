//**
// What a tool is: 4 parts

// name: what the AI calls it
// description: tells the AI when to use it
// input: the parameters it accepts, checked with Zod
// run: gets the data, always with the company's id
// 
import { z } from 'zod'
import * as projectsService from '../../projects/projects.service'
import { ToolName } from './toolNames'
import { PROJECT_STATUSES } from '../../projects/projects.schemas'

// A tool = a function the AI may ASK us to run. The AI never touches the database.
export const listProjectsTool = {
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
  async run(organizationId: string, args: { status?: (typeof PROJECT_STATUSES)[number] }) {
    const projects = await projectsService.listProjects(organizationId)
    const filtered = args.status ? projects.filter((p) => p.status === args.status) : projects

    // Only the fields the AI needs (data minimisation) + a source link for the page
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