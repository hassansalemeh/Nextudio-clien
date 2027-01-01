import { CharacterTextSplitter, RecursiveCharacterTextSplitter } from '@langchain/textsplitters'
import type { FileType } from './extract'

// STAGE 2 of the ingestion pipeline: the text is cut into small pieces ("chunks").
// A whole document is too big to search precisely or to give to the AI; a small piece can be matched exactly.

export const CHUNK_SIZE = 500 // characters in one chunk, at most
export const CHUNK_OVERLAP = 100 // characters a chunk shares with the one before it

// PDF and Word: fixed-size chunks with overlap.
// The cut is made at a space, so a word is never split in two. The overlap means a sentence that sits right
// at a cut is still complete in one of the two chunks.
const textSplitter = new CharacterTextSplitter({ separator: ' ', chunkSize: CHUNK_SIZE, chunkOverlap: CHUNK_OVERLAP })

// Excel: the text is one line per row, and a row must stay whole. Lines are packed together up to the chunk
// size, with no overlap (a row is already complete by itself).
const rowSplitter = new RecursiveCharacterTextSplitter({ separators: ['\n'], chunkSize: CHUNK_SIZE, chunkOverlap: 0 })

export async function chunkText(type: FileType, text: string): Promise<string[]> {
  const chunks = await (type === 'xlsx' ? rowSplitter : textSplitter).splitText(text)
  return chunks.map((chunk) => chunk.trim()).filter((chunk) => chunk.length > 0)
}