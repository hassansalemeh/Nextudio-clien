// Finding a line in a list by typing: every word typed must be somewhere in the line's text
// ("ali cement" finds a line with both). A number also finds that exact amount, however it is
// written: "1,200", "$1200" and "1200.00" are the same.
export function lineMatches(typed: string, fields: (string | null | undefined)[], amount?: string): boolean {
  const words = typed.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const text = fields.filter(Boolean).join(' ').toLowerCase()
  return words.every((word) => {
    if (text.includes(word)) return true
    if (amount === undefined) return false
    const number = word.replace(/[$,]/g, '')
    return /^\d+(\.\d{1,2})?$/.test(number) && Number(number) === Number(amount)
  })
}
