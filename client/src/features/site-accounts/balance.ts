const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

// What a supplier's balance means in words: owed, settled, or paid ahead of any bill
export function owedLabel(owed: string) {
  const value = Number(owed)
  if (value > 0) return { text: usd.format(value), note: 'owed', tone: 'owed' as const }
  if (value < 0) return { text: usd.format(-value), note: 'paid in advance', tone: 'advance' as const }
  return { text: usd.format(0), note: 'settled', tone: 'settled' as const }
}
