import { HttpError } from '../../shared'
import { chunkText } from './chunk'
import { EMBEDDING_DIMENSIONS, getEmbedder } from './embedder'
import { extractText, fileTypeOf } from './extract'
import * as projectFilesRepository from './project-files.repository'

// A document longer than this is refused: every chunk now costs the model some time.
// 400 chunks is about 160,000 characters, roughly 60 to 80 pages.
const MAX_CHUNKS = 400

// THE INGESTION PIPELINE: upload -> extract the text -> cut into chunks -> a vector per chunk -> save.
export async function uploadFile(organizationId: string, userId: string, projectId: string, fileName: string, fileBase64: string) {
  // 1. Only the kinds of file we can read
  const type = fileTypeOf(fileName)
  if (!type) throw new HttpError(400, 'Only PDF, Word (.docx) and Excel (.xlsx) files can be uploaded')

  // 2. The project must belong to the admin's own company
  if (!(await projectFilesRepository.projectExists(organizationId, projectId))) throw new HttpError(404, 'Project not found')

  // 3. base64 text -> the file itself (a browser may put "data:...;base64," in front: drop it)
  const file = Buffer.from(fileBase64.replace(/^data:[^,]*,/, ''), 'base64')
  if (file.length === 0) throw new HttpError(400, 'The file is empty')

  // 4. Stage 1: the file's text. Stage 2: the text in chunks.
  const text = await extractText(type, file)
  const chunks = await chunkText(type, text)
  if (chunks.length > MAX_CHUNKS) throw new HttpError(400, 'This document is too long. Upload it in smaller parts.')

  // 5. Stage 3: every chunk gets its vector
  const vectors = await embedChunks(chunks)

  // 6. Save the record, the chunks and their vectors together
  return projectFilesRepository.insertFileWithChunks({ organizationId, projectId, userId, name: fileName, type, sizeBytes: file.length, chunks, vectors })
}

// Turns the chunks into vectors with the embedding model, and checks what comes back before anything is saved
async function embedChunks(chunks: string[]): Promise<number[][]> {
  let vectors: number[][]
  try {
    vectors = await getEmbedder().embed(chunks)
  } catch (err) {
    // the model could not be loaded or run: the admin gets a clear message, the real error stays in our log
    console.error('[project-files] embedding failed:', err)
    throw new HttpError(503, 'The document could not be prepared for search right now. Please try again in a moment.')
  }
  const complete = vectors.length === chunks.length && vectors.every((vector) => vector.length === EMBEDDING_DIMENSIONS && vector.every(Number.isFinite))
  if (!complete) {
    console.error(`[project-files] embedding returned ${vectors.length} vectors for ${chunks.length} chunks, or a wrong size`)
    throw new HttpError(503, 'The document could not be prepared for search right now. Please try again in a moment.')
  }
  return vectors
}

// The documents already uploaded for a project
export async function listFiles(organizationId: string, projectId: string) {
  if (!(await projectFilesRepository.projectExists(organizationId, projectId))) throw new HttpError(404, 'Project not found')
  return projectFilesRepository.selectProjectFiles(organizationId, projectId)
}