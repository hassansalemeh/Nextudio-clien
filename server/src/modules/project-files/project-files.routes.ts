import type { Express, Response } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { HttpError, Role } from '../../shared'
import { projectFilesParams, uploadFileBody } from './project-files.schemas'
import * as projectFilesService from './project-files.service'

// Our own HttpError keeps its status and message (400, 404...). Anything else is a generic 500:
// the admin never sees a raw error, it can hold internal details.
function fail(res: Response, err: unknown, fallback: string) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message })
  console.error(`[project-files] ${fallback}:`, err)
  return res.status(500).json({ error: fallback })
}

export function registerProjectFileRoutes(app: Express) {
  // Upload a document for a project. Checks in order:
  // admin (allow) -> valid address and body (validate) -> file kind, own project, readable file (service)
  app.post('/api/projects/:projectId/files', allow(Role.Admin), validate({ params: projectFilesParams, body: uploadFileBody }), async (req, res) => {
    try {
      const saved = await projectFilesService.uploadFile(organizationIdOf(req), req.user!.id, req.params.projectId, req.body.file_name, req.body.file_base64)
      res.status(201).json(saved)
    } catch (err) {
      fail(res, err, 'Failed to upload the document')
    }
  })

  // The documents of a project
  app.get('/api/projects/:projectId/files', allow(Role.Admin), validate({ params: projectFilesParams }), async (req, res) => {
    try {
      res.json(await projectFilesService.listFiles(organizationIdOf(req), req.params.projectId))
    } catch (err) {
      fail(res, err, 'Failed to load the documents')
    }
  })
}