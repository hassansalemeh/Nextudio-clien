import { z } from 'zod'
import { idString, isoDate } from '../../../shared'
import { listProjects } from '../../projects/projects.service'
import { ToolName } from './toolNames'

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const timeOfDay = (label: string) => z.string({ error: `${label} is required` }).regex(TIME_RE, `${label} must be a valid time (HH:MM)`)

// Same as updateProjectStatus: this NEVER writes anything. It only checks the project exists and prepares
// a proposal; the actual visit is only ever created by POST /api/assistant/actions/confirm, through the
// same site-visits service the Site Visits page itself uses, logged in under the confirming admin.
//
// The input shape is kept to plain zod (no shared optionalText/optionalIsoDate helpers): those use
// .transform(), which z.toJSONSchema (toolDefinitionsForModel, sent to the model) cannot represent.
export const createSiteVisitTool = {
  name: ToolName.CreateSiteVisit,
  description:
    'PROPOSE logging a site visit for a project. This never creates anything by itself - it only prepares a ' +
    'proposal for the admin to review and confirm in the chat page. Tell the user you have prepared it, not that it is logged.',

  input: z
    .object({
      project_id: idString('project_id'),
      visit_date: isoDate('visit_date'),
      start_time: timeOfDay('start_time'),
      end_time: timeOfDay('end_time').optional(),
      note: z.string().trim().max(500).optional(),
    })
    .refine((data) => !data.end_time || data.end_time > data.start_time, { message: 'end_time must be after start_time', path: ['end_time'] }),

  async run(
    organizationId: string,
    args: { project_id: string; visit_date: string; start_time: string; end_time?: string; note?: string }
  ) {
    const projects = await listProjects(organizationId)
    const project = projects.find((p) => p.id === args.project_id)
    if (!project) return { found: false, message: 'No project with that id exists for this company.' }

    return {
      found: true,
      proposal: {
        action: ToolName.CreateSiteVisit,
        label: `Log a site visit to "${project.name}" on ${args.visit_date}`,
        args: {
          project_id: project.id,
          visit_date: args.visit_date,
          start_time: args.start_time,
          end_time: args.end_time ?? null,
          note: args.note ?? null,
        },
      },
      source: { type: 'project', id: project.id, label: project.name, path: `/projects/${project.id}` },
    }
  },
}
