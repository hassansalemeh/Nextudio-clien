import { HttpError } from '../../shared'
import { chunkText } from './chunk'
import { extractText, fileTypeOf } from './extract'
import * as projectFilesRepository from './project-files.repository'

// A document longer than this is refused (2,000 chunks is about 800,000 characters, several hundred pages)
const MAX_CHUNKS = 2000

// THE INGESTION PIPELINE, part 1: upload -> extract the text -> cut into chunks -> save.
// (Part 2 turns each chunk into a vector.)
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

  // 5. Save the record and the chunks together
  return projectFilesRepository.insertFileWithChunks({ organizationId, projectId, userId, name: fileName, type, sizeBytes: file.length, chunks })
}

// The documents already uploaded for a project
export async function listFiles(organizationId: string, projectId: string) {
  if (!(await projectFilesRepository.projectExists(organizationId, projectId))) throw new HttpError(404, 'Project not found')
  return projectFilesRepository.selectProjectFiles(organizationId, projectId)
}