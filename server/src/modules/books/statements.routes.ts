import type { Express } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { Role } from '../../shared'
import { sendBooksError } from './books.errors'
import { booksEnabled } from './books.gate'
import { idParams, statementAddBody, statementFileBody, statementLineParams, statementMatchBody, statementsQuery, statementUploadBody } from './books.schemas'
import { addLine, deleteStatement, listStatements, loadStatement, matchLine, previewStatement, rematchStatement, setLineStatus, uploadStatement } from './statements.service'

export function registerBooksStatementRoutes(app: Express) {
  app.get('/api/books/statements', allow(Role.Admin), booksEnabled, validate({ query: statementsQuery }), async (req, res) => {
    try {
      res.json(await listStatements(organizationIdOf(req), (req.query as unknown as { account_id: string | null }).account_id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the statements')
    }
  })

  // Shows the top of the file and a suggested column mapping; saves nothing
  app.post('/api/books/statements/preview', allow(Role.Admin), booksEnabled, validate({ body: statementFileBody }), async (req, res) => {
    try {
      res.json(await previewStatement(organizationIdOf(req), req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to read the file')
    }
  })

  app.post('/api/books/statements', allow(Role.Admin), booksEnabled, validate({ body: statementUploadBody }), async (req, res) => {
    try {
      res.status(201).json(await uploadStatement(organizationIdOf(req), req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the statement')
    }
  })

  app.get('/api/books/statements/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await loadStatement(organizationIdOf(req), req.params.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the statement')
    }
  })

  app.delete('/api/books/statements/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      await deleteStatement(organizationIdOf(req), req.params.id)
      res.json({ ok: true })
    } catch (err) {
      sendBooksError(res, err, 'Failed to delete the statement')
    }
  })

  // Runs the matching again (after entries were added or corrected by hand)
  app.post('/api/books/statements/:id/match', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await rematchStatement(organizationIdOf(req), req.params.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to match the statement')
    }
  })

  app.post('/api/books/statements/:id/lines/:lineId/match', allow(Role.Admin), booksEnabled, validate({ params: statementLineParams, body: statementMatchBody }), async (req, res) => {
    try {
      res.json(await matchLine(organizationIdOf(req), req.params.id, req.params.lineId, req.body.entry_line_id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to match the line', 'That line is already matched to a statement line')
    }
  })

  // One click: puts a statement line in the books with its own date and amount
  app.post('/api/books/statements/:id/lines/:lineId/add', allow(Role.Admin), booksEnabled, validate({ params: statementLineParams, body: statementAddBody }), async (req, res) => {
    try {
      res.status(201).json(await addLine(organizationIdOf(req), req.params.id, req.params.lineId, req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to add the line to the books')
    }
  })

  for (const action of ['unmatch', 'ignore', 'unignore'] as const) {
    app.post(`/api/books/statements/:id/lines/:lineId/${action}`, allow(Role.Admin), booksEnabled, validate({ params: statementLineParams }), async (req, res) => {
      try {
        res.json(await setLineStatus(organizationIdOf(req), req.params.id, req.params.lineId, action))
      } catch (err) {
        sendBooksError(res, err, 'Failed to change the line')
      }
    })
  }
}
