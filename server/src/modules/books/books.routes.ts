import type { Express } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { Role } from '../../shared'
import { createAccount, createCategory, listAccounts, listCategories, updateAccount, updateCategory } from './accounts.service'
import { sendBooksError } from './books.errors'
import { booksEnabled } from './books.gate'
import type { EntryFilters } from './entries.repository'
import {
  accountBody,
  categoryBody,
  entriesPageQuery,
  entriesQuery,
  feeFromSiteBody,
  idParams,
  lockedThroughBody,
  lockMonthBody,
  reopenMonthBody,
  feeMoveBody,
  moneyInBody,
  moneyOutBody,
  monthParams,
  postPaymentBody,
  reverseBody,
  transferBody,
} from './books.schemas'
import {
  createFeeFromSite,
  createFeeMove,
  createMoneyIn,
  createMoneyOut,
  createTransfer,
  listEntries,
  listEntriesPage,
  listPaymentsToPost,
  loadEntry,
  postPayment,
  reverse,
} from './entries.service'
import { registerBooksDivisionRoutes } from './divisions.routes'
import { registerBooksFeeRoutes } from './fees.routes'
import { registerBooksPaperRoutes } from './papers.routes'
import { registerBooksPartyRoutes } from './party.routes'
import { registerBooksStatementPaperRoutes } from './statementPapers.routes'
import { registerBooksPeopleRoutes } from './people.routes'
import { calendar, loadLocks, lockMonth, moveLockedThrough, openMonths, reopenMonth } from './locks.service'
import { dashboard } from './people.service'
import { registerBooksReportRoutes } from './reports.routes'
import { registerBooksStatementRoutes } from './statements.routes'
import { registerBooksVoucherRoutes } from './vouchers.routes'

// Books: admin only, and only for a company that has it switched on (organizations.books_enabled).
export function registerBooksRoutes(app: Express) {
  registerBooksFeeRoutes(app)
  registerBooksDivisionRoutes(app)
  registerBooksPaperRoutes(app)
  registerBooksPeopleRoutes(app)
  registerBooksPartyRoutes(app)
  registerBooksStatementPaperRoutes(app)
  registerBooksVoucherRoutes(app)
  registerBooksStatementRoutes(app)
  registerBooksReportRoutes(app)

  // ---- the chart of accounts and the categories: the company's own editable data ----

  app.get('/api/books/accounts', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await listAccounts(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the accounts')
    }
  })

  app.post('/api/books/accounts', allow(Role.Admin), booksEnabled, validate({ body: accountBody }), async (req, res) => {
    try {
      res.status(201).json(await createAccount(organizationIdOf(req), req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to add the account', 'That code is already used, or this project already has its account')
    }
  })

  app.put('/api/books/accounts/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: accountBody }), async (req, res) => {
    try {
      res.json(await updateAccount(organizationIdOf(req), req.params.id, req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the account', 'That code is already used, or this project already has its account')
    }
  })

  app.get('/api/books/categories', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await listCategories(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the categories')
    }
  })

  app.post('/api/books/categories', allow(Role.Admin), booksEnabled, validate({ body: categoryBody }), async (req, res) => {
    try {
      const organizationId = organizationIdOf(req)
      await createCategory(organizationId, req.body)
      res.status(201).json(await listCategories(organizationId))
    } catch (err) {
      sendBooksError(res, err, 'Failed to add the category', 'There is already a category with that name')
    }
  })

  app.put('/api/books/categories/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: categoryBody }), async (req, res) => {
    try {
      const organizationId = organizationIdOf(req)
      await updateCategory(organizationId, req.params.id, req.body)
      res.json(await listCategories(organizationId))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the category', 'There is already a category with that name')
    }
  })

  // ---- entries: every one comes back with the double-entry lines it posted ----

  app.get('/api/books/entries', allow(Role.Admin), booksEnabled, validate({ query: entriesQuery }), async (req, res) => {
    try {
      res.json(await listEntries(organizationIdOf(req), req.query as unknown as EntryFilters))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the entries')
    }
  })

  // one page of a list, with the totals of every line the filters keep (mirror lines left out)
  app.get('/api/books/entries/page', allow(Role.Admin), booksEnabled, validate({ query: entriesPageQuery }), async (req, res) => {
    try {
      res.json(await listEntriesPage(organizationIdOf(req), req.query as unknown as Parameters<typeof listEntriesPage>[1]))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the entries')
    }
  })

  app.get('/api/books/entries/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await loadEntry(organizationIdOf(req), req.params.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the entry')
    }
  })

  app.post('/api/books/money-in', allow(Role.Admin), booksEnabled, validate({ body: moneyInBody }), async (req, res) => {
    try {
      res.status(201).json(await createMoneyIn(organizationIdOf(req), req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the money in')
    }
  })

  app.post('/api/books/money-out', allow(Role.Admin), booksEnabled, validate({ body: moneyOutBody }), async (req, res) => {
    try {
      res.status(201).json(await createMoneyOut(organizationIdOf(req), req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the money out')
    }
  })

  app.post('/api/books/transfers', allow(Role.Admin), booksEnabled, validate({ body: transferBody }), async (req, res) => {
    try {
      res.status(201).json(await createTransfer(organizationIdOf(req), req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the transfer')
    }
  })

  app.post('/api/books/fee-moves', allow(Role.Admin), booksEnabled, validate({ body: feeMoveBody }), async (req, res) => {
    try {
      res.status(201).json(await createFeeMove(organizationIdOf(req), req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to move the fees')
    }
  })

  app.post('/api/books/fees-from-site', allow(Role.Admin), booksEnabled, validate({ body: feeFromSiteBody }), async (req, res) => {
    try {
      res.status(201).json(await createFeeFromSite(organizationIdOf(req), req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the fee')
    }
  })

  // A mistake is corrected by a reversing entry; the original stays, marked as reversed
  app.post('/api/books/entries/:id/reverse', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: reverseBody }), async (req, res) => {
    try {
      res.json(await reverse(organizationIdOf(req), req.params.id, req.user!.id, req.body.reason, { cancelPayment: req.body.cancel_payment === true }))
    } catch (err) {
      sendBooksError(res, err, 'Failed to reverse the entry')
    }
  })

  // ---- payments saved on the Payments or Receipts page that are not in the books yet ----

  app.get('/api/books/payments-to-post', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await listPaymentsToPost(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the payments')
    }
  })

  app.post('/api/books/payments-to-post/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: postPaymentBody }), async (req, res) => {
    try {
      res.status(201).json(await postPayment(organizationIdOf(req), req.params.id, req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to put the payment in the books', 'This payment is already in the books')
    }
  })

  // ---- month close ----

  app.get('/api/books/calendar', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await calendar(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the calendar of the books')
    }
  })

  app.get('/api/books/locks', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      const organizationId = organizationIdOf(req)
      const open_months = await openMonths(organizationId, async (year) => (await dashboard(organizationId, { year, scope: 'company', project_id: null, month: null })).months)
      res.json({ ...(await loadLocks(organizationId)), open_months })
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the locks')
    }
  })

  app.post('/api/books/locks/:month', allow(Role.Admin), booksEnabled, validate({ params: monthParams, body: lockMonthBody }), async (req, res) => {
    try {
      res.status(201).json(await lockMonth(organizationIdOf(req), req.params.month, req.user!.id, req.body.confirm_unmatched))
    } catch (err) {
      sendBooksError(res, err, 'Failed to lock the month', 'That month is already locked')
    }
  })

  // Only an admin reopens a month, and never without a written reason. It is kept in the lock log.
  app.post('/api/books/locks/:month/reopen', allow(Role.Admin), booksEnabled, validate({ params: monthParams, body: reopenMonthBody }), async (req, res) => {
    try {
      res.json(await reopenMonth(organizationIdOf(req), req.params.month, req.user!.id, req.body.reason))
    } catch (err) {
      sendBooksError(res, err, 'Failed to reopen the month')
    }
  })

  app.put('/api/books/locked-through', allow(Role.Admin), booksEnabled, validate({ body: lockedThroughBody }), async (req, res) => {
    try {
      // locked_before is the start date of the open books: everything up to the day before it is locked
      const { locked_before, locked_through } = req.body as { locked_before?: string | null; locked_through?: string | null }
      const through = locked_before ? new Date(Date.parse(`${locked_before}T00:00:00Z`) - 86400000).toISOString().slice(0, 10) : locked_before === null ? null : (locked_through ?? null)
      res.json(await moveLockedThrough(organizationIdOf(req), through, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to move the lock date')
    }
  })
}
