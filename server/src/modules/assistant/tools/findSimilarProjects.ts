import { z } from 'zod'
import { ToolName } from './toolNames'
import { listProjects } from '../../projects/projects.service'

function wordsOf(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 2),
  )
}

function scoreOf(needleWords: Set<string>, needleLocation: string | undefined, project: { name: string; description: string | null; location: string | null }): number {
  const haystack = `${project.name} ${project.description ?? ''}`.toLowerCase()
  let score = 0
  for (const word of needleWords) if (haystack.includes(word)) score += 1
  if (needleLocation && project.location && project.location.toLowerCase().includes(needleLocation.toLowerCase())) score += 3
  return score
}

export const findSimilarProjectsTool = {
  name: ToolName.FindSimilarProjects,
  description:
    'Find past projects similar to a new project being priced, by matching the words of its description, service ' +
    'types and location against each past project\'s own name, description and location. Returns each match\'s fee, ' +
    'status and how similar it looks, so you can suggest a price RANGE for the new project. Always name the past ' +
    'projects you used and say clearly that it is only an estimate. Floor area is not recorded for past projects, so ' +
    'never calculate or state a fee-per-square-metre figure.',

  input: z.object({
    description: z.string().trim().min(1, 'description is required').max(2000, 'description must be 2000 characters or fewer'),
    area_sqm: z.number().finite().positive().optional(),
    service_types: z.array(z.string().trim().max(100)).max(10).optional(),
    location: z.string().trim().max(200).optional(),
  }),

  async run(organizationId: string, args: { description: string; area_sqm?: number; service_types?: string[]; location?: string }) {
    const projects = await listProjects(organizationId)
    const priced = projects.filter((project) => project.fee_status === 'confirmed' && project.total_fee !== null)

    const needleWords = wordsOf([args.description, args.location ?? '', ...(args.service_types ?? [])].join(' '))

    const ranked = priced
      .map((project) => ({ project, score: scoreOf(needleWords, args.location, project) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map(({ project, score }) => ({
        name: project.name,
        location: project.location,
        status: project.status,
        fee: project.total_fee,
        currency: 'USD',
        area_sqm: null as number | null,
        start_date: project.start_date,
        relevance: score,
        source: { type: 'project', id: project.id, label: project.name, path: `/projects/${project.id}` },
      }))

    return {
      note: 'Floor area is not recorded for past projects (area_sqm is always null here) - never compute a fee-per-square-metre figure from these rows.',
      requested_area_sqm: args.area_sqm ?? null,
      rows: ranked,
    }
  },
}
