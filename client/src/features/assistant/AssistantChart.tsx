import { useId } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, Tooltip, XAxis, YAxis } from 'recharts'

export type ChartSpec = {
  type: 'pie' | 'bar' | 'line'
  title: string
  labels: string[]
  values: number[]
  unit?: string
}

type Props = { chart: ChartSpec }

const SLICE_COLORS = ['var(--color-accent)', 'var(--color-chart-secondary)']

function formatValue(value: number, unit: string | undefined) {
  const text = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)
  return unit ? `${text} ${unit}` : text
}

// Renders what the AI's show_chart tool asked for. One series only (the tool only ever receives a
// single labels/values pair), so every chart type uses the app's existing two accent colors.
function AssistantChart({ chart }: Props) {
  const titleId = useId()
  const data = chart.labels.map((label, index) => ({ name: label, value: chart.values[index] ?? 0 }))
  const tooltipFormatter = (value: unknown) => formatValue(Number(value), chart.unit)

  return (
    <figure className="card chart-panel assistant-chart" aria-labelledby={titleId}>
      <figcaption>
        <h3 id={titleId}>{chart.title}</h3>
      </figcaption>
      {chart.type === 'pie' && (
        <PieChart responsive style={{ width: '100%', height: 200 }} accessibilityLayer>
          <Pie data={data} dataKey="value" nameKey="name" innerRadius={48} outerRadius={78} stroke="var(--color-surface)" strokeWidth={3} isAnimationActive={false}>
            {data.map((entry, index) => <Cell key={entry.name} fill={SLICE_COLORS[index % SLICE_COLORS.length]} />)}
          </Pie>
          <Tooltip formatter={tooltipFormatter} contentStyle={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontSize: 13 }} />
        </PieChart>
      )}
      {chart.type === 'bar' && (
        <BarChart responsive style={{ width: '100%', height: Math.max(180, data.length * 36 + 40) }} data={data} layout="vertical" margin={{ top: 6, right: 12, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid horizontal={false} stroke="var(--color-border)" strokeDasharray="3 4" />
          <XAxis type="number" tickLine={false} axisLine={false} tick={{ fill: 'var(--color-text-muted)', fontSize: 11 }} />
          <YAxis
            type="category"
            dataKey="name"
            width={110}
            interval={0}
            tickLine={false}
            axisLine={false}
            tick={({ x, y, payload }) => (
              <text x={x} y={y} dy={4} textAnchor="end" fill="var(--color-text-muted)" fontSize={11}>
                <title>{payload.value}</title>
                {payload.value.length > 18 ? `${payload.value.slice(0, 17)}…` : payload.value}
              </text>
            )}
          />
          <Tooltip cursor={{ fill: 'var(--color-surface-subtle)' }} formatter={tooltipFormatter} contentStyle={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontSize: 13 }} />
          <Bar dataKey="value" fill="var(--color-accent)" radius={[0, 3, 3, 0]} maxBarSize={16} isAnimationActive={false} />
        </BarChart>
      )}
      {chart.type === 'line' && (
        <LineChart responsive style={{ width: '100%', height: 200 }} data={data} margin={{ top: 6, right: 12, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="var(--color-border)" strokeDasharray="3 4" />
          <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fill: 'var(--color-text-muted)', fontSize: 11 }} />
          <YAxis tickLine={false} axisLine={false} tick={{ fill: 'var(--color-text-muted)', fontSize: 11 }} width={48} />
          <Tooltip formatter={tooltipFormatter} contentStyle={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontSize: 13 }} />
          <Line type="monotone" dataKey="value" stroke="var(--color-accent)" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
        </LineChart>
      )}
      <details className="chart-values">
        <summary>View chart values</summary>
        <ul>
          {data.map((entry) => (
            <li key={entry.name}><strong>{entry.name}</strong><span>{formatValue(entry.value, chart.unit)}</span></li>
          ))}
        </ul>
      </details>
    </figure>
  )
}

export default AssistantChart
