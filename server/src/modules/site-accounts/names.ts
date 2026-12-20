// Comparing names. Shared by "Add" (finding look-alikes to offer) and by the receipt reader (checking
// that a known name it proposes really resembles what is written on the receipt).

// Names are compared without case, accents, punctuation or doubled letters, so "Hammoud  Khweiss"
// and "hamoud khweiss" look alike. Used to FIND look-alikes to offer, never to decide silently.
export const squash = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, '')
    .replace(/(.)\1+/g, '$1')

export const sameWords = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ')

// How alike two names are, 0 to 1 (shared letter pairs)
export function likeness(a: string, b: string) {
  const x = squash(a)
  const y = squash(b)
  if (x === y) return 1
  if (x.length < 2 || y.length < 2) return 0
  // the same letters in a slightly different order (Hussien / Hussein) is the classic way one name gets two spellings
  if (x.length === y.length && [...x].sort().join('') === [...y].sort().join('')) return 0.9
  const pairs = (text: string) => {
    const found = new Map<string, number>()
    for (let i = 0; i < text.length - 1; i += 1) found.set(text.slice(i, i + 2), (found.get(text.slice(i, i + 2)) ?? 0) + 1)
    return found
  }
  const px = pairs(x)
  const py = pairs(y)
  let shared = 0
  for (const [pair, count] of px) shared += Math.min(count, py.get(pair) ?? 0)
  return (2 * shared) / (x.length - 1 + (y.length - 1))
}

// The last real word of a name: for a person, the family name ("Kassem Zeaiter" -> "Zeaiter").
// Words of one or two letters (el, al, bo, co) are skipped.
export function familyName(name: string) {
  const words = name.trim().split(/\s+/).filter((word) => squash(word).length >= 3)
  return words.length > 0 ? words[words.length - 1] : name
}
