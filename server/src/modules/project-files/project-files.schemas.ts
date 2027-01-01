import { z } from 'zod'
import { idString, text } from '../../shared'

// The address holds the project: /api/projects/12/files
export const projectFilesParams = z.object({ projectId: idString('Project') })

// The file travels inside the JSON body as base64 text, like the other uploads of the app.
// 4,200,000 base64 characters is a file of about 3 MB.
export const uploadFileBody = z.object({
  file_name: text('File name', { max: 255 }),
  file_base64: z.string({ error: 'Choose a file' }).min(1, 'Choose a file').max(4_200_000, 'The largest a document can be is 3 MB'),
})