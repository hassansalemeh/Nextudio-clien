import type { Express } from 'express'
import { z } from 'zod'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { idString, isoDate, optionalIsoDate, Role } from '../../shared'
import { sendBooksError } from './books.errors'
import { booksEnabled } from './books.gate'
import { accountPaper, partnerPaper, paperPdf } from './statementPapers.service'

// The statement of account of one money account (over the dates) or of one partner (the whole account).
// today: the day on the reader's clock.
const statementPaperQuery = z.object({
  kind: z.enum(['account', 'partner'], { error: 'Choose an account or a partner' }),
  id: idString('id'),
  from: optionalIsoDate('From'),
  to: optionalIsoDate('To'),
  today: isoDate('Today').optional(),
  format: z.enum(['json', 'pdf']).optional().default('json'),
})

// Admin only, like the rest of Books.
export function registerBooksStatementPaperRoutes(app: Express) {
  app.get('/api/books/statement-paper', allow(Role.Admin), booksEnabled, validate({ query: statementPaperQuery }), async (req, res) => {
    try {
      const query = req.query as unknown as z.infer<typeof statementPaperQuery>
      const paper = query.kind === 'account' ? await accountPaper(organizationIdOf(req), query) : await partnerPaper(organizationIdOf(req), query)
      if (query.format !== 'pdf') {
        res.json(paper)
        return
      }
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `inline; filename="${paper.file_name}"`)
      res.send(await paperPdf(paper))
    } catch (err) {
      sendBooksError(res, err, 'Failed to make the statement')
    }
  })
}
