import { HttpError } from '../../shared'

// The text the assistant is allowed to read from one attached PDF. Far more than a single question
// needs, but still small enough to keep the prompt (and the AI bill) sane for a long report.
const MAX_EXTRACTED_CHARS = 20000

// unpdf ships ESM-only; this project builds to CommonJS, so it must be loaded with a dynamic import
// rather than a static one (a static import would compile to a `require()` that fails at runtime).
async function unpdf() {
  return import('unpdf')
}

// Reads the text out of an uploaded PDF so it can be added to the assistant's question. The PDF
// itself is never written to disk or a database - only this extracted text, already capped, leaves
// this function.
export async function extractPdfText(bytes: Buffer): Promise<{ text: string; truncated: boolean }> {
  const { getDocumentProxy, extractText } = await unpdf()
  let document
  try {
    document = await getDocumentProxy(new Uint8Array(bytes))
  } catch {
    throw new HttpError(400, 'Could not read that PDF. It may be corrupted or password-protected.')
  }
  const { text } = await extractText(document, { mergePages: true })
  const trimmed = text.trim()
  return { text: trimmed.slice(0, MAX_EXTRACTED_CHARS), truncated: trimmed.length > MAX_EXTRACTED_CHARS }
}
