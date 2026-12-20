// Small date helpers shared by tools that take a date range (YYYY-MM-DD, UTC-anchored like companyTime.ts).

export function daysBetween(fromDate: string, toDate: string): number {
  const [y1, m1, d1] = fromDate.split('-').map(Number)
  const [y2, m2, d2] = toDate.split('-').map(Number)
  const from = Date.UTC(y1, m1 - 1, d1)
  const to = Date.UTC(y2, m2 - 1, d2)
  return Math.round((to - from) / 86400000)
}

// Every 'YYYY-MM' month that a [from, to] date range (both YYYY-MM-DD) touches, oldest first.
export function monthsBetween(fromDate: string, toDate: string): string[] {
  const [fy, fm] = fromDate.split('-').map(Number)
  const [ty, tm] = toDate.split('-').map(Number)
  const months: string[] = []
  let y = fy
  let m = fm
  while (y < ty || (y === ty && m <= tm)) {
    months.push(`${y}-${String(m).padStart(2, '0')}`)
    m++
    if (m > 12) {
      m = 1
      y++
    }
  }
  return months
}
