// STAGE 3 of the ingestion pipeline: a chunk's text goes in, its vector comes out.
// A vector is a list of numbers that captures the MEANING of a text: two texts that say the same thing
// with different words (or in two languages) get vectors that are close to each other.

// The embedding model: open source, runs inside our own server, so a document's text never leaves it.
export const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL ?? 'Xenova/bge-m3'
// How many numbers one vector has. It must match the vector(1024) column of file_chunks.
export const EMBEDDING_DIMENSIONS = 1024
// How many chunks are given to the model at once
const BATCH_SIZE = 8

// Anything that can turn texts into vectors: the real model below, or the stand-in used by the tests
export interface Embedder {
  embed(texts: string[]): Promise<number[][]>
}

type Extractor = (texts: string[], options: { pooling: 'cls'; normalize: boolean }) => Promise<{ tolist(): number[][] }>

// The model is big (about 570 MB), so it is loaded ONCE, the first time a document is uploaded,
// and then kept in memory. Nothing is loaded when the server starts.
let model: Promise<Extractor> | null = null

function loadModel(): Promise<Extractor> {
  model ??= (async () => {
    // the library itself is only loaded here, on first use
    const { pipeline, env } = await import('@huggingface/transformers')
    // where the model's files are kept on this machine (downloaded once, then reused)
    if (process.env.MODELS_DIR) env.cacheDir = process.env.MODELS_DIR
    const extractor = await pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8' })
    return extractor as unknown as Extractor
  })()
  // if loading failed (no network the first time, for example), try again on the next upload
  model.catch(() => {
    model = null
  })
  return model
}

// The real embedder: bge-m3, running on this server
export const localEmbedder: Embedder = {
  async embed(texts) {
    const extractor = await loadModel()
    const vectors: number[][] = []
    for (let start = 0; start < texts.length; start += BATCH_SIZE) {
      const batch = texts.slice(start, start + BATCH_SIZE)
      // "cls" + normalize is how bge-m3 is meant to be used; normalized vectors can be compared directly
      const output = await extractor(batch, { pooling: 'cls', normalize: true })
      vectors.push(...output.tolist())
    }
    return vectors
  },
}

// A stand-in embedder for the automated tests: no model, no download, instant.
// It is NOT intelligent: each word simply switches on one of the 1024 numbers, so two texts that share
// words get close vectors. That is enough to test that vectors are computed, saved and searched.
export const fakeEmbedder: Embedder = {
  async embed(texts) {
    return texts.map((text) => {
      const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0)
      for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
        let hash = 0
        for (const letter of word) hash = (hash * 31 + letter.codePointAt(0)!) % EMBEDDING_DIMENSIONS
        vector[hash] += 1
      }
      const length = Math.hypot(...vector) || 1
      return vector.map((value) => value / length)
    })
  },
}

// Which embedder the server uses: the real model, unless a test asks for the stand-in.
// The stand-in is refused in production: its vectors mean nothing.
export function getEmbedder(): Embedder {
  if (process.env.EMBEDDING_PROVIDER === 'fake') {
    if (process.env.NODE_ENV === 'production') throw new Error('EMBEDDING_PROVIDER=fake is for tests only')
    return fakeEmbedder
  }
  return localEmbedder
}