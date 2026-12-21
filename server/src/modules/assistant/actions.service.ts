import type { z } from 'zod'
import { HttpError, describeError } from '../../shared'
import * as projectsService from '../projects/projects.service'
import * as siteVisitsService from '../site-visits/site-visits.service'
import * as actionsRepository from './actions.repository'
import type { confirmActionBody } from './actions.schemas'

type ConfirmActionBody = z.infer<typeof confirmActionBody>

// The AI's proposal tools (update_project_status, create_site_visit) never write anything themselves -
// this is the ONLY place either one actually happens, and only once the admin has clicked Confirm. It
// reuses exactly the same project/site-visit service calls their own pages use, under the confirming
// admin's own organization and permissions - never the AI's.
async function applyUpdateProjectStatus(organizationId: string, args: { project_id: string; status: string }) {
  const projects = await projectsService.listProjects(organizationId)
  const project = projects.find((p) => p.id === args.project_id)
  if (!project) throw new HttpError(404, 'Project not found')

  return projectsService.updateProjectById(organizationId, args.project_id, {
    client_id: project.client_id,
    name: project.name,
    description: project.description,
    start_date: project.start_date,
    end_date: project.end_date,
    status: args.status as projectsService.ProjectInput['status'],
    fee_status: project.fee_status as projectsService.ProjectInput['fee_status'],
    total_fee: project.total_fee === null ? null : Number(project.total_fee),
  })
}

async function applyCreateSiteVisit(
  organizationId: string,
  memberId: string,
  userId: string,
  args: { project_id: string; visit_date: string; start_time: string; end_time: string | null; note: string | null }
) {
  return siteVisitsService.createVisit(organizationId, memberId, args.project_id, args.visit_date, args.start_time, args.end_time, args.note, userId)
}

// memberId is the confirming admin's own organization_members id (the same default the Site Visits page's
// own "Add visit" form uses when nobody else is picked as the visitor) - never anything the AI supplied.
export async function confirmProposedAction(organizationId: string, userId: string, memberId: string, body: ConfirmActionBody) {
  let result: unknown
  try {
    result = body.action === 'update_project_status'
      ? await applyUpdateProjectStatus(organizationId, body.args)
      : await applyCreateSiteVisit(organizationId, memberId, userId, body.args)
  } catch (err) {
    await actionsRepository.insertConfirmedAction({ organizationId, userId, action: body.action, args: body.args, result: null, error: describeError(err) })
    throw err
  }
  await actionsRepository.insertConfirmedAction({ organizationId, userId, action: body.action, args: body.args, result, error: null })
  return result
}
