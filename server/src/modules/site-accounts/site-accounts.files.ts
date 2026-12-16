// What a receipt file may be, decided from its first bytes rather than from what the browser claims it
// is: a renamed or mislabelled file is recognised for what it really contains, or refused.

export const MAX_RECEIPT_FILE_BYTES = 10 * 1024 * 1024

// The content types the upload route accepts as a raw body (anything else never reaches the handler)
export const RECEIPT_UPLOAD_TYPES = ['image/*', 'application/pdf', 'application/octet-stream']

const startsWith = (bytes: Buffer, signature: number[], offset = 0) => signature.every((byte, i) => bytes[offset + i] === byte)

export function detectReceiptMimeType(bytes: Buffer): string | null {
  if (bytes.length < 12) return null
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf' // "%PDF-"
  // "RIFF" .... "WEBP"
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp'
  // iPhone photos: an ISO media file whose brand, right after "ftyp", is one of the HEIC/HEIF ones
  if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = bytes.subarray(8, 12).toString('latin1')
    if (['heic', 'heix', 'hevc', 'hevx'].includes(brand)) return 'image/heic'
    if (['mif1', 'msf1', 'heif'].includes(brand)) return 'image/heif'
  }
  return null
}

// Keeps a file name safe to store and to send back in a download header: no folders, no control
// characters, never empty.
export function cleanFileName(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? ''
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 200)
  return cleaned || 'receipt'
}
