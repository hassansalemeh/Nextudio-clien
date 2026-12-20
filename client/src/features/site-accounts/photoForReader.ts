// Before a photo goes to the receipt reader, it is redrawn here as a JPEG.
//
// Why: the reader only opens JPEG, PNG, GIF and WebP. iPhones often save photos as HEIC, which it
// refuses. The phone itself can open its own photos, so we let the browser draw the photo and hand
// the reader the drawing. It also makes a big camera photo much smaller to send on a slow connection.
//
// Only the copy sent to the reader is changed. The receipt that gets stored is the original file.

// The longest side sent to the reader, in pixels: plenty to read a receipt, well under its limits
const MAX_SIDE = 2000

export async function photoForReader(file: File): Promise<Blob> {
  // a PDF is not a picture: it goes as it is
  if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) return file
  try {
    // 'from-image' keeps a photo taken sideways the right way up
    const picture = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const scale = Math.min(1, MAX_SIDE / Math.max(picture.width, picture.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(picture.width * scale))
    canvas.height = Math.max(1, Math.round(picture.height * scale))
    const context = canvas.getContext('2d')
    if (!context) return file
    // white behind it, so a see-through PNG does not turn black as a JPEG
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(picture, 0, 0, canvas.width, canvas.height)
    picture.close()
    const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9))
    return jpeg ?? file
  } catch {
    // this browser cannot open the photo (for example a HEIC file on a computer): send it as it is,
    // and the server says plainly that it cannot be read
    return file
  }
}
