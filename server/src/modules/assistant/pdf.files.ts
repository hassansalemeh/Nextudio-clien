// What a chat attachment may be, decided from its first bytes rather than from what the browser
// claims it is: a renamed or mislabelled file is refused, never passed on to the model.

export const MAX_PDF_FILE_BYTES = 10 * 1024 * 1024

// The content types the upload route accepts as a raw body (anything else never reaches the handler)
export const PDF_UPLOAD_TYPES = ['application/pdf', 'application/octet-stream']

export function isPdf(bytes: Buffer): boolean {
  // "%PDF-"
  return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d
}
