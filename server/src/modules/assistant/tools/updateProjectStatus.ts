import { z } from 'zod'
import { idString } from '../../../shared'
import { listProjects } from '../../projects/projects.service'
import { PROJECT_STATUSES } from '../../projects/projects.schemas'
import { ToolName } from './toolNames'

// This tool NEVER writes anything. It only checks the project exists and prepares a proposal that the
// orchestrator pulls out of the result (see collectProposal in orchestrator.ts) and sends back to the
// chat page. Nothing changes in the CRM until the admin clicks Confirm there, which calls
// POST /api/assistant/actions/confirm - the exact same project-update code path the Projects page itself
// uses, with the admin's own session and permissions, not this tool's.
export const updateProjectStatusTool = {
  name: ToolName.UpdateProjectStatus,
  description:
    'PROPOSE changing a project\'s status. This never changes anything by itself - it only prepares a proposal ' +
    'for the admin to review and confirm in the chat page. Tell the user you have prepared the change, not that it is done.',

  input: z.object({
    project_id: idString('project_id'),
    status: z.enum(PROJECT_STATUSES, { error: `status must be one of: ${PROJECT_STATUSES.join(', ')}` }),
  }),

  async run(organizationId: string, args: { project_id: string; status: (typeof PROJECT_STATUSES)[number] }) {
    const projects = await listProjects(organizationId)
    const project = projects.find((p) => p.id === args.project_id)
    if (!project) return { found: false, message: 'No project with that id exists for this company.' }
    if (project.status === args.status) return { found: true, already: true, message: `${project.name} is already ${args.status}.` }

    return {
      found: true,
      proposal: {
        action: ToolName.UpdateProjectStatus,
        label: `Change "${project.name}" from ${project.status} to ${args.status}`,
        args: { project_id: project.id, status: args.status },
      },
      source: { type: 'project', id: project.id, label: project.name, path: `/projects/${project.id}` },
    }
  },
}
