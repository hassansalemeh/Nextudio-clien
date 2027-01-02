// A check of the REAL embedding model (bge-m3) on this machine: no database, no server, no company data.
//
// It reads the invented Word document in ./fixtures, cuts it into chunks with the project's own code,
// turns every chunk into a vector with the project's own embedder, and prints how long it took.
// Then it asks two questions (one in English, one in Arabic) and shows which chunk is nearest.
//
// Usage (from the repo root), pointing at a folder that already holds the model so nothing is downloaded:
//   $env:MODELS_DIR = "C:\path\to\models"; node server/tools/test-harness/run-embedder-real-check.cjs
// Without MODELS_DIR the model (about 570 MB) is downloaded on the first run.
//
// Requires: `npm run build` in server/ first (it uses server/dist).

const fs = require('fs')
const path = require('path')

const SERVER_DIR = path.resolve(__dirname, '..', '..')
const dist = (file) => path.join(SERVER_DIR, 'dist', 'modules', 'project-files', file)

async function main() {
  const { extractText } = require(dist('extract.js'))
  const { chunkText } = require(dist('chunk.js'))
  const { getEmbedder, EMBEDDING_MODEL, EMBEDDING_DIMENSIONS } = require(dist('embedder.js'))

  console.log(`model: ${EMBEDDING_MODEL}`)
  console.log(`models folder: ${process.env.MODELS_DIR || '(the library default; the model is downloaded if it is not there)'}\n`)

  const text = await extractText('docx', fs.readFileSync(path.join(__dirname, 'fixtures', 'demo-brief.docx')))
  const chunks = await chunkText('docx', text)
  console.log(`document: ${text.length} characters, ${chunks.length} chunks`)

  const embedder = getEmbedder()
  let start = Date.now()
  await embedder.embed(['warm up']) // the first call loads the model: timed apart
  console.log(`model loaded in ${((Date.now() - start) / 1000).toFixed(1)} s`)

  start = Date.now()
  const vectors = await embedder.embed(chunks)
  const ms = Date.now() - start
  const sizesOk = vectors.length === chunks.length && vectors.every((v) => v.length === EMBEDDING_DIMENSIONS)
  console.log(`${chunks.length} chunks turned into vectors in ${ms} ms (${Math.round(ms / chunks.length)} ms per chunk)`)
  console.log(`every vector has ${EMBEDDING_DIMENSIONS} numbers: ${sizesOk ? 'YES' : 'NO'}\n`)

  const questions = [
    { label: 'English question', text: 'How many floors does the tower have?', expect: '10 floors' },
    { label: 'Arabic question', text: 'ما هي شروط الدفع؟', expect: 'Payment terms' },
  ]
  let right = 0
  for (const question of questions) {
    const [q] = await embedder.embed([question.text])
    const scored = vectors.map((v, i) => ({ i, similarity: v.reduce((sum, value, k) => sum + value * q[k], 0) })).sort((a, b) => b.similarity - a.similarity)
    const best = scored[0]
    const ok = chunks[best.i].includes(question.expect)
    if (ok) right++
    console.log(`${question.label}: nearest is chunk ${best.i} (similarity ${best.similarity.toFixed(2)}) -> ${ok ? 'RIGHT' : 'WRONG'} (expected the chunk with "${question.expect}")`)
  }

  console.log(`\nmemory used: ${Math.round(process.memoryUsage().rss / 1024 / 1024)} MB`)
  console.log(sizesOk && right === questions.length ? '\nThe real embedder works.' : '\nSomething is off: see the lines above.')
  if (!(sizesOk && right === questions.length)) process.exitCode = 1
}

main().catch((err) => {
  console.error('\nTHE CHECK STOPPED WITH AN ERROR:')
  console.error(err && err.stack ? err.stack.split('\n').slice(0, 6).join('\n') : err)
  process.exitCode = 1
})
