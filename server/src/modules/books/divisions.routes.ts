import type { Express } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { Role } from '../../shared'
import { sendBooksError } from './books.errors'
import { booksEnabled } from './books.gate'
import { divisionGuessQuery, divisionReportQuery } from './books.schemas'
import { divisionReport, guessFor, listDivisions } from './divisions.service'

// Site costs by construction division. All three only read: a division is kept on a line by Money out itself, when
// the line is saved or edited.
export function registerBooksDivisionRoutes(app: Express) {
  app.get('/api/books/divisions', allow(Role.Admin), booksEnabled, (_req, res) => {
    res.json(listDivisions())
  })

  // the division the Money out form shows before one is chosen
  app.get('/api/books/divisions/guess', allow(Role.Admin), booksEnabled, validate({ query: divisionGuessQuery }), async (req, res) => {
    try {
      res.json(await guessFor(organizationIdOf(req), req.query as unknown as Parameters<typeof guessFor>[1]))
    } catch (err) {
      sendBooksError(res, err, 'Failed to work out the division')
    }
  })

  // every site cost of the accounts that sort them by division (one account, or all of them), by division
  app.get('/api/books/reports/divisions', allow(Role.Admin), booksEnabled, validate({ query: divisionReportQuery }), async (req, res) => {
    try {
      res.json(await divisionReport(organizationIdOf(req), (req.query as { account_id?: string | null }).account_id ?? null))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the site costs by division')
    }
  })
}
