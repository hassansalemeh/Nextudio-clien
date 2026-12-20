// The receipt reader: sends one receipt (photo or PDF) to Claude and gets back a filled form.
// It only reads. Nothing is saved here; the admin still confirms on the card.

import { HttpError, roundMoney } from '../../shared'

type Piece = { type: string; text?: string }

export type ReceiptForm = {
  who: string | null
  amount: number | null
  date: string | null
  reference: string | null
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

// The API answers in plain text; never trust it without checking each field first.
function parseReceiptForm(text: string): ReceiptForm {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new HttpError(502, 'The reader could not read this receipt. Type the details.')
  }
  if (typeof raw !== 'object' || raw === null) throw new HttpError(502, 'The reader could not read this receipt. Type the details.')
  const r = raw as Record<string, unknown>
  return {
    who: cleanText(r.who, 150),
    amount: cleanAmount(r.amount),
    date: cleanDate(r.date),
    reference: cleanText(r.reference, 100),
    unsure: cleanUnsure(r.unsure),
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
                who: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                amount: { anyOf: [{ type: 'number' }, { type: 'null' }] },
                date: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                reference: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                unsure: { type: 'array', items: { type: 'string' } },
              },
              required: ['who', 'amount', 'date', 'reference', 'unsure'],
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
date must be YYYY-MM-DD.
who is the person or company named on the receipt. Write it in English letters.
These are names this company already knows: ${knownNames.join(', ')}.
If the name on the receipt is one of them, even written in Arabic or spelled differently, use that exact spelling. If it is none of them, write what you read.
If you cannot read something clearly, leave it null. List in "unsure" every field you are not confident about.`,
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
  return parseReceiptForm(block.text)
}