import { z } from 'zod'
import { ToolName } from './toolNames'

const CHART_TYPES = ['pie', 'bar', 'line'] as const

// Not a data lookup: the model calls this to DISPLAY numbers it already has from an earlier tool result
// in this same conversation (enforced in the system prompt, not here - this tool has no view of the
// conversation). The orchestrator pulls every show_chart call's own arguments out as a chart spec for the
// chat page to render with recharts; run() below only validates the shape and echoes it back.
export const showChartTool = {
  name: ToolName.ShowChart,
  description:
    'Show a chart of numbers you already have from an earlier tool result in this conversation. Never invent ' +
    'numbers for a chart - only chart figures a tool already gave you. labels and values must be the same length.',

  input: z
    .object({
      type: z.enum(CHART_TYPES, { error: `type must be one of: ${CHART_TYPES.join(', ')}` }),
      title: z.string().trim().min(1, 'title is required').max(150, 'title must be 150 characters or fewer'),
      labels: z.array(z.string().trim().min(1).max(100)).min(1, 'at least one label is required').max(20, 'at most 20 slices/bars/points'),
      values: z.array(z.number().finite('values must be numbers')).min(1),
      unit: z.string().trim().max(20).optional(),
    })
    .refine((data) => data.labels.length === data.values.length, { message: 'labels and values must be the same length', path: ['values'] }),

  async run(_organizationId: string, args: { type: (typeof CHART_TYPES)[number]; title: string; labels: string[]; values: number[]; unit?: string }) {
    return { chart: args }
  },
}
