import { z } from 'zod'
import { ToolName } from './toolNames'
import { idString, isoDate } from '../../../shared'
import { listVisits } from '../../site-visits/site-visits.service'
import { monthsBetween } from './dateHelpers'

export const listSiteVisitsTool = {
  name: ToolName.ListSiteVisits,
  description:
    'List site visits in a date range: who visited, which project, and when. ' +
    'Use the project_id from a source given by list_projects.',

  input: z.object({ from: isoDate('from'), to: isoDate('to'), project_id: idString('project_id').optional() }),

  async run(organizationId: string, args: { from: string; to: string; project_id?: string }) {
    const months = monthsBetween(args.from, args.to)
    const all = (
      await Promise.all(months.map((month) => listVisits(organizationId, month, null, args.project_id ?? null)))
    ).flat()
    const inRange = all.filter((visit) => visit.visit_date >= args.from && visit.visit_date <= args.to)

    const rows = inRange.slice(0, 50).map((visit) => ({
      visit_date: visit.visit_date,
      start_time: visit.start_time,
      end_time: visit.end_time,
      visitor: visit.visitor_name,
      project_name: visit.project_name,
      source: { type: 'project', id: visit.project_id, label: visit.project_name, path: `/projects/${visit.project_id}` },
    }))
    return { truncated: inRange.length > 50, rows }
  },
}
