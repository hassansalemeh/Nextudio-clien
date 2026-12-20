// The receipt reader: sends one receipt (photo or PDF) to Claude and gets back a filled form.
// It only reads. Nothing is saved here; the admin still confirms on the card.

type Piece = { type: string; text?: string }

export type ReceiptForm = {
  who: string | null
  amount: number | null
  date: string | null
  reference: string | null
  unsure: string[]
}

export async function readReceipt(file: Buffer, mediaType: string, knownNames: string[]): Promise<ReceiptForm> {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) throw new Error('The receipt reader is not set up: ANTHROPIC_API_KEY is missing')

  const data = file.toString('base64')
  // a PDF travels as a "document", a photo as an "image"
  const receipt =
    mediaType === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: mediaType, data } }
      : { type: 'image', source: { type: 'base64', media_type: mediaType, data } }

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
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

  if (!response.ok) throw new Error(`The reader answered ${response.status}`)
  const answer = (await response.json()) as { content: Piece[] }
  const block = answer.content.find((piece) => piece.type === 'text')
  if (!block || !block.text) throw new Error('The reader sent no answer')
  return JSON.parse(block.text) as ReceiptForm
}