import mammoth from 'mammoth'
import { PDFParse } from 'pdf-parse'
import { HttpError } from '../../shared'

// STAGE 1 of the ingestion pipeline: a file goes in, its plain text comes out.
// Nothing here touches the database.

// The kinds of file we can read
export const FILE_TYPES = ['pdf', 'docx', 'xlsx'] as const
export type FileType = (typeof FILE_TYPES)[number]

// read-excel-file ships its types as an ES module only; its CommonJS build is loaded directly
type Cell = string | number | boolean | Date | null
// eslint-disable-next-line @typescript-eslint/no-require-imports
const readXlsxFile: (file: Buffer) => Promise<{ sheet: string; data: Cell[][] }[]> = require('read-excel-file/node').default

// "Brief.PDF" -> "pdf". A file of another kind gives null.
export function fileTypeOf(fileName: string): FileType | null {
  const ending = fileName.toLowerCase().split('.').pop() ?? ''
  return (FILE_TYPES as readonly string[]).includes(ending) ? (ending as FileType) : null
}

// Reads the text of one file. Each kind of file has its own reader below.
export async function extractText(type: FileType, file: Buffer): Promise<string> {
  let text: string
  try {
    if (type === 'pdf') text = await readPdf(file)
    else if (type === 'docx') text = await readWord(file)
    else text = await readExcel(file)
  } catch {
    // a damaged file, a password, or a file whose name does not match its content
    throw new HttpError(400, 'This file could not be read. Check that it is a real PDF, Word (.docx) or Excel (.xlsx) file and is not protected by a password.')
  }

  // tidy up: one kind of line break, and no "null" characters (the database refuses them in a text)
  text = text.replace(/\r\n/g, '\n').split('\u0000').join('').trim()
  // a scanned document is only pictures of pages: there is no text inside it to search
  if (!text) throw new HttpError(400, 'No text was found in this file. A scanned document (pictures of pages) cannot be searched.')
  return text
}

// PDF: the text of every page, one page after the other
async function readPdf(file: Buffer): Promise<string> {
  const parser = new PDFParse({ data: file })
  try {
    const result = await parser.getText()
    return result.pages.map((page) => page.text.trim()).join('\n\n')
  } finally {
    await parser.destroy()
  }
}

// Word: the text of the document, without its styling
async function readWord(file: Buffer): Promise<string> {
  const result = await mammoth.extractRawText({ buffer: file })
  return result.value
}

// Excel: every row becomes one line that keeps its column titles, so a row still makes sense alone:
//   Rooms | Floor: 10 | Room: Restaurant | Area m2: 400
async function readExcel(file: Buffer): Promise<string> {
  const sheets = await readXlsxFile(file)
  const lines: string[] = []
  for (const { sheet, data } of sheets) {
    const [titles, ...rows] = data
    if (!titles) continue
    for (const row of rows) {
      const cells = row
        .map((cell, i) => (cell === null || cell === '' ? null : `${titles[i] ?? `Column ${i + 1}`}: ${cell instanceof Date ? cell.toISOString().slice(0, 10) : cell}`))
        .filter((cell) => cell !== null)
      if (cells.length) lines.push([sheet, ...cells].join(' | '))
    }
  }
  return lines.join('\n')
}