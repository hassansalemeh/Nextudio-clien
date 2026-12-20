// The receipt reader: sends one receipt (photo or PDF) to Claude and gets back a filled form.
// It only reads. Nothing is saved here; the admin still confirms on the card.

import { HttpError, roundMoney } from '../../shared'
import { familyName, likeness, sameWords } from './names'

type Piece = { type: string; text?: string }

export type ReceiptForm = {
  who: string | null
  amount: number | null
  date: string | null
  reference: string | null
  // what it was for, as written on the receipt
  note: string | null
  unsure: string[]
}

const READER_TIMEOUT_MS = 30_000
const UNSURE_FIELDS = ['who', 'amount', 'date', 'reference'] as const

// Trims and caps a free-text field; anything that isn't text, or is empty after trimming, is null.
function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().slice(0, max).trim()
  return trimmed === '' ? null : trimmed
}

// Words of respect written before or after a name (Mr, Mrs, السيد, المحترم...) are not part of the name
// (the end of each word is checked by hand: the usual word-boundary test does not know Arabic letters)
const TITLES_BEFORE = /^(?:(?:mr|mrs|ms|miss|madam|madame|mme|sir|السيدة|السيد|الاستاذ|الأستاذ)(?:\.|\s|$)\s*)+/iu
const TITLES_AFTER = /\s*(?:المحترم|المحترمة)\s*$/u
export function cleanName(value: unknown): string | null {
  const text = cleanText(value, 150)
  if (text === null) return null
  const name = text.replace(TITLES_BEFORE, '').replace(TITLES_AFTER, '').replace(/\s+/g, ' ').trim()
  return name === '' ? null : name
}

function cleanAmount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value <= 0 || value > 99999999.99) return null
  return roundMoney(value)
}

// A real calendar date (rejects e.g. "2026-02-30"), not later than tomorrow UTC.
function cleanDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return null

  const tomorrow = new Date()
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
  if (value > tomorrow.toISOString().slice(0, 10)) return null

  return value
}

function cleanUnsure(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const kept = new Set<string>()
  for (const item of value) {
    if (typeof item === 'string' && (UNSURE_FIELDS as readonly string[]).includes(item)) kept.add(item)
  }
  return [...kept]
}

// Whose name goes in the box. The reader gives two things: the name as it is WRITTEN on the receipt, and
// (only if it believes it is the same person) one of the names the company already KNOWS.
//
// A known name is used only when its family name (its last word) is close to the family name written on
// the receipt. A shared first name is not enough: there are many Mohammads. Without that it is a guess
// from the list, and the written name is kept instead. Either way the admin sees the name before anything
// is saved.
export function chooseWho(written: string | null, known: string | null, knownNames: string[]): { who: string | null; checkIt: boolean } {
  // the exact spelling from the company's own list, never the reader's version of it
  const listed = known === null ? undefined : knownNames.find((name) => sameWords(name, known))
  if (!listed) return { who: written, checkIt: false }
  // nothing readable on the receipt: a name from the list alone is not evidence
  if (written === null) return { who: null, checkIt: true }
  if (likeness(familyName(written), familyName(listed)) < 0.7) return { who: written, checkIt: true }
  // used, but worth a look unless the whole name is nearly the same
  return { who: listed, checkIt: likeness(written, listed) < 0.8 }
}

// The API answers in plain text; never trust it without checking each field first.
function parseReceiptForm(text: string, knownNames: string[]): ReceiptForm {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new HttpError(502, 'The reader could not read this receipt. Type the details.')
  }
  if (typeof raw !== 'object' || raw === null) throw new HttpError(502, 'The reader could not read this receipt. Type the details.')
  const r = raw as Record<string, unknown>
  const { who, checkIt } = chooseWho(cleanName(r.who_written), cleanName(r.who_known), knownNames)
  const unsure = new Set(cleanUnsure(r.unsure))
  if (checkIt) unsure.add('who')
  return {
    who,
    amount: cleanAmount(r.amount),
    date: cleanDate(r.date),
    reference: cleanText(r.reference, 100),
    note: cleanText(r.what_for, 300),
    unsure: [...unsure],
  }
}

export async function readReceipt(file: Buffer, mediaType: string, knownNames: string[]): Promise<ReceiptForm> {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) throw new HttpError(503, 'The receipt reader is not set up')

  const data = file.toString('base64')
  // a PDF travels as a "document", a photo as an "image"
  const receipt =
    mediaType === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: mediaType, data } }
      : { type: 'image', source: { type: 'base64', media_type: mediaType, data } }

  let response: Response
  try {
    response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
      signal: AbortSignal.timeout(READER_TIMEOUT_MS),
      body: JSON.stringify({
        model: 'claude-haiku-5-5',
        max_tokens: 2000,
        output_config: {
          effort: 'low',
          format: {
            type: 'json_schema',
            schema: {
              type: 'object',
              properties: {
                who_written: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                who_known: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                amount: { anyOf: [{ type: 'number' }, { type: 'null' }] },
                date: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                reference: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                what_for: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                unsure: { type: 'array', items: { type: 'string' } },
              },
              required: ['who_written', 'who_known', 'amount', 'date', 'reference', 'what_for', 'unsure'],
              additionalProperties: false,
            },
          },
        },
        messages: [
          {
            role: 'user',
            content: [
              receipt,
              {
                type: 'text',
                text: `Read this receipt and fill the form.

date must be YYYY-MM-DD. Dates on these receipts are written day/month/year.

reference is the receipt number (after "No" or "№").

what_for is what the money was for, as written on the "for" line. Null if nothing is written there.

who_written is the person or company who GOT the money. Find it like this:
1. Many of these receipts have a hand-drawn box near the top with a name in it, often with a project or site name under it. When that box is there, the name in the box is who got the money: use it. The name on the "Received from" line is then only the person who handed the money over, so do not use that one.
2. When there is no such box, use the name on the "Received from" line.
Write the name exactly as it is written, in English letters. If it is written in Arabic, spell out its sounds in English letters (for example "يامن المصري" is "Yamen Al Masri"). Do not translate it and do not replace it with any other name. Leave out words of respect such as Mr, Mrs, السيد or المحترم: they are not part of the name. Never put a project or site name in who_written.

who_known: this company already knows the names listed below. Most receipts are from people who are NOT in this list. Fill who_known only when who_written is clearly the same name as one in the list: the same first name and the same family name, allowing for Arabic or English spelling. Then copy that name from the list exactly. In every other case who_known must be null: when only one part of the name matches, when you are guessing, or when no name in the list is the one written. Never pick a name from the list because it is the closest one.

Known names: ${knownNames.join(', ')}.

If you cannot read something clearly, leave it null. List in "unsure" every field you are not confident about, using "who" for the name.`,
              },
            ],
          },
        ],
      }),
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') throw new HttpError(504, 'The reader took too long. Type the details.')
    throw new HttpError(502, 'The reader could not be reached. Type the details.')
  }

  if (!response.ok) throw new HttpError(502, 'The reader could not read this receipt. Type the details.')
  const answer = (await response.json()) as { content: Piece[] }
  const block = answer.content.find((piece) => piece.type === 'text')
  if (!block || !block.text) throw new HttpError(502, 'The reader could not read this receipt. Type the details.')
  return parseReceiptForm(block.text, knownNames)
}