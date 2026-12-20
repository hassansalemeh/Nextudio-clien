import { z } from 'zod'
import { idString, isoDate, optionalText } from '../../shared'
import { PROJECT_STATUSES } from '../projects/projects.schemas'

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const timeOfDay = (label: string) => z.string({ error: `${label} is required` }).regex(TIME_RE, `${label} must be a valid time (HH:MM)`)
const optionalTimeOfDay = (label: string) => z.union([z.null(), timeOfDay(label)]).optional().default(null)

const updateProjectStatusArgs = z.object({
  project_id: idString('project_id'),
  status: z.enum(PROJECT_STATUSES, { error: `status must be one of: ${PROJECT_STATUSES.join(', ')}` }),
})

const createSiteVisitArgs = z
  .object({
    project_id: idString('project_id'),
    visit_date: isoDate('visit_date'),
    start_time: timeOfDay('start_time'),
    end_time: optionalTimeOfDay('end_time'),
    note: optionalText('note', { max: 500 }),
  })
  .superRefine((data, ctx) => {
    if (data.end_time && data.end_time <= data.start_time) {
      ctx.addIssue({ code: 'custom', message: 'end_time must be after start_time', path: ['end_time'] })
    }
  })

// What the chat page sends when the admin clicks Confirm on a proposal the AI prepared (see orchestrator.ts's
// Proposal type) - the same action/args shape the tool put in the proposal, re-validated here independently of
// whatever the model actually sent, since this is the only place either of these two things is ever written.
export const confirmActionBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('update_project_status'), args: updateProjectStatusArgs }),
  z.object({ action: z.literal('create_site_visit'), args: createSiteVisitArgs }),
])
