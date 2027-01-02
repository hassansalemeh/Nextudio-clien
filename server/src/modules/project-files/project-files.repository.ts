import { prisma } from '../../db'

// Does this project belong to THIS company? (another company's project counts as "not found")
export async function projectExists(organizationId: string, projectId: string): Promise<boolean> {
  const row = await prisma.projects.findFirst({
    where: { id: BigInt(projectId), organization_id: BigInt(organizationId) },
    select: { id: true },
  })
  return row !== null
}

// How many chunks are written to the database in one statement
const INSERT_BATCH = 200

export type SavedFile = { id: string; name: string; type: string; size_bytes: number; uploaded_at: Date; chunks: number }

// Saves the document's record AND all its chunks together (all or nothing):
// a document is never left half saved.
export async function insertFileWithChunks(entry: {
  organizationId: string
  projectId: string
  userId: string
  name: string
  type: string
  sizeBytes: number
  chunks: string[]
  vectors: number[][] // one vector per chunk, in the same order
}): Promise<SavedFile> {
  const organization_id = BigInt(entry.organizationId)
  return prisma.$transaction(async (tx) => {
    // 1. the catalogue row: which document, for which project, uploaded by whom
    const file = await tx.project_files.create({
      data: {
        organization_id,
        project_id: BigInt(entry.projectId),
        name: entry.name,
        type: entry.type,
        size_bytes: BigInt(entry.sizeBytes),
        uploaded_by_user_id: BigInt(entry.userId),
      },
      select: { id: true, uploaded_at: true },
    })
    // 2. one row per chunk, numbered from 0 in reading order, with its text AND its vector.
    // Raw SQL, because Prisma cannot write a pgvector column. The values are still passed as parameters
    // (never glued into the SQL text), a few hundred rows at a time.
    for (let start = 0; start < entry.chunks.length; start += INSERT_BATCH) {
      const contents = entry.chunks.slice(start, start + INSERT_BATCH)
      const numbers = contents.map((_, i) => start + i)
      // pgvector reads a vector written as text: [0.12,-0.03,...]
      const vectors = entry.vectors.slice(start, start + INSERT_BATCH).map((vector) => `[${vector.join(',')}]`)
      await tx.$executeRaw`
        INSERT INTO file_chunks (organization_id, file_id, chunk_number, content, embedding)
        SELECT ${organization_id}, ${file.id}, t.chunk_number, t.content, t.embedding::vector
        FROM unnest(${numbers}::int[], ${contents}::text[], ${vectors}::text[]) AS t(chunk_number, content, embedding)`
    }
    return { id: file.id.toString(), name: entry.name, type: entry.type, size_bytes: entry.sizeBytes, uploaded_at: file.uploaded_at, chunks: entry.chunks.length }
  })
}

// The documents of one project of THIS company, newest first, each with its number of chunks
export async function selectProjectFiles(organizationId: string, projectId: string): Promise<SavedFile[]> {
  const organization_id = BigInt(organizationId)
  const files = await prisma.project_files.findMany({
    where: { organization_id, project_id: BigInt(projectId) },
    orderBy: { id: 'desc' },
    select: { id: true, name: true, type: true, size_bytes: true, uploaded_at: true },
  })
  const counts = await prisma.file_chunks.groupBy({
    by: ['file_id'],
    where: { organization_id, file_id: { in: files.map((file) => file.id) } },
    _count: { _all: true },
  })
  const chunksOf = new Map(counts.map((row) => [row.file_id, row._count._all]))
  return files.map((file) => ({
    id: file.id.toString(),
    name: file.name,
    type: file.type,
    size_bytes: Number(file.size_bytes),
    uploaded_at: file.uploaded_at,
    chunks: chunksOf.get(file.id) ?? 0,
  }))
}