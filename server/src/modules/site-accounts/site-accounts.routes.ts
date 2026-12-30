import express from 'express'
import type { Express, NextFunction, Request, Response } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { Role, sendError } from '../../shared'
import { MAX_RECEIPT_FILE_BYTES, RECEIPT_UPLOAD_TYPES } from './site-accounts.files'
import { readReceiptFor } from './reader.service'
import {
  addSiteBody,
  bookBody,
  bookEntryBody,
  bookEntryIdParams,
  bookIdParams,
  captureCheckBody,
  captureSuggestBody,
  companyMoneyQuery,
  cancelBody,
  divisionBody,
  expenseBody,
  expenseIdParams,
  fileQuery,
  paymentBody,
  paymentIdParams,
  projectIdParams,
  searchQuery,
  monthEndQuery,
  siteDivisionParams,
  siteMoneyBody,
  siteMoneyEntryIdParams,
  statementQuery,
  supplierBody,
  supplierIdParams,
} from './site-accounts.schemas'
import { checkCapture, listMissingReceipts, suggestCapture } from './capture.service'
import { searchEverything } from './search.service'
import { loadMonthEnd } from './month-end.service'
import { addSiteMoney, cancelSiteMoney, loadDivisionReceipts, loadSiteMoney } from './site-money.service'
import { addBookEntry, cancelBookEntry, createBook, listBooks, loadBookStatement, loadCompanyMoney } from './money-books.service'
import {
  addSite,
  cancelExpense,
  cancelPayment,
  createDivision,
  createExpense,
  createSupplier,
  listSuppliers,
  loadExpenseFile,
  loadOverview,
  loadSupplierStatement,
  recordPayment,
  removeSite,
  saveExpenseFile,
} from './site-accounts.service'

// Site Accounts is switched on per company (organizations.site_accounts_enabled). For a company that
// has it off, every route below answers exactly as if the space did not exist for them.
function siteAccountsEnabled(req: Request, res: Response, next: NextFunction) {
  // Once this company's books were imported into Books and checked, Site Accounts can still be read but not changed
  if (req.user?.siteAccountsArchived && req.method !== 'GET') {
    res.status(403).json({ error: 'Site Accounts is archived: this company now keeps its money in Books' })
    return
  }
  if (req.user?.siteAccountsEnabled) return next()
  res.status(403).json({ error: 'Site Accounts is not switched on for this company' })
}

// The receipt file arrives as the raw request body (a photo or a PDF), not as JSON. A body over the
// size limit is refused here with a plain message instead of the generic "request too large".
const receiptFileBody = express.raw({ type: RECEIPT_UPLOAD_TYPES, limit: MAX_RECEIPT_FILE_BYTES })
function receiptFile(req: Request, res: Response, next: NextFunction) {
  receiptFileBody(req, res, (err?: unknown) => {
    if (err && (err as { type?: string }).type === 'entity.too.large') {
      res.status(400).json({ error: 'The largest a receipt file can be is 10 MB' })
      return
    }
    next(err)
  })
}

export function registerSiteAccountsRoutes(app: Express) {
  // The sites with their divisions and totals, the division list, and the projects that can still be added
  app.get('/api/site-accounts', allow(Role.Admin), siteAccountsEnabled, async (req, res) => {
    try {
      res.json(await loadOverview(organizationIdOf(req)))
    } catch (err) {
      sendError(res, err, 'Failed to load Site Accounts')
    }
  })

  // Marks a project as a construction site, so it appears in Site Accounts
  app.post('/api/site-accounts/sites', allow(Role.Admin), siteAccountsEnabled, validate({ body: addSiteBody }), async (req, res) => {
    try {
      res.status(201).json(await addSite(organizationIdOf(req), req.body.project_id))
    } catch (err) {
      sendError(res, err, 'Failed to add the site')
    }
  })

  // Takes a site out again - only while nothing is filed under it. The project itself is untouched.
  app.delete('/api/site-accounts/sites/:projectId', allow(Role.Admin), siteAccountsEnabled, validate({ params: projectIdParams }), async (req, res) => {
    try {
      res.json(await removeSite(organizationIdOf(req), req.params.projectId))
    } catch (err) {
      sendError(res, err, 'Failed to remove the site')
    }
  })

  app.post('/api/site-accounts/divisions', allow(Role.Admin), siteAccountsEnabled, validate({ body: divisionBody }), async (req, res) => {
    try {
      res.status(201).json(await createDivision(organizationIdOf(req), req.body.name))
    } catch (err) {
      sendError(res, err, 'Failed to add the division', 'A division with this name already exists')
    }
  })

  // Files one receipt under a site and a division
  app.post('/api/site-accounts/expenses', allow(Role.Admin), siteAccountsEnabled, validate({ body: expenseBody }), async (req, res) => {
    try {
      res.status(201).json(await createExpense(organizationIdOf(req), req.body, req.user!.id))
    } catch (err) {
      sendError(res, err, 'Failed to save the receipt')
    }
  })

  // Attaches the photo or PDF to a receipt (sending another one replaces it)
  app.put(
    '/api/site-accounts/expenses/:expenseId/file',
    allow(Role.Admin),
    siteAccountsEnabled,
    receiptFile,
    validate({ params: expenseIdParams, query: fileQuery }),
    async (req, res) => {
      try {
        const { name } = req.query as unknown as { name: string }
        res.json(await saveExpenseFile(organizationIdOf(req), req.params.expenseId, name, req.body))
      } catch (err) {
        sendError(res, err, 'Failed to save the receipt file')
      }
    }
  )

  // The stored photo or PDF, shown in the browser
  app.get('/api/site-accounts/expenses/:expenseId/file', allow(Role.Admin), siteAccountsEnabled, validate({ params: expenseIdParams }), async (req, res) => {
    try {
      const file = await loadExpenseFile(organizationIdOf(req), req.params.expenseId)
      res.setHeader('Content-Type', file.mime_type)
      res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.file_name)}`)
      res.setHeader('Cache-Control', 'private, no-store')
      res.send(file.data)
    } catch (err) {
      sendError(res, err, 'Failed to load the receipt file')
    }
  })

  // ---- suppliers and what they are owed (accounts payable) ----

  // Every supplier with what they billed, what they were paid, and what is still owed
  app.get('/api/site-accounts/suppliers', allow(Role.Admin), siteAccountsEnabled, async (req, res) => {
    try {
      res.json(await listSuppliers(organizationIdOf(req)))
    } catch (err) {
      sendError(res, err, 'Failed to load suppliers')
    }
  })

  app.post('/api/site-accounts/suppliers', allow(Role.Admin), siteAccountsEnabled, validate({ body: supplierBody }), async (req, res) => {
    try {
      res.status(201).json(await createSupplier(organizationIdOf(req), req.body))
    } catch (err) {
      sendError(res, err, 'Failed to add the supplier', 'A supplier with this name already exists')
    }
  })

  // A supplier's statement of account: the whole history, or one month with ?month=YYYY-MM
  app.get('/api/site-accounts/suppliers/:supplierId', allow(Role.Admin), siteAccountsEnabled, validate({ params: supplierIdParams, query: statementQuery }), async (req, res) => {
    try {
      const { month } = req.query as unknown as { month: string | null }
      res.json(await loadSupplierStatement(organizationIdOf(req), req.params.supplierId, month))
    } catch (err) {
      sendError(res, err, 'Failed to load the statement')
    }
  })

  // A payment made to a supplier, of any size: it brings down what they are owed
  app.post('/api/site-accounts/suppliers/:supplierId/payments', allow(Role.Admin), siteAccountsEnabled, validate({ params: supplierIdParams, body: paymentBody }), async (req, res) => {
    try {
      res.status(201).json(await recordPayment(organizationIdOf(req), req.params.supplierId, req.body, req.user!.id))
    } catch (err) {
      sendError(res, err, 'Failed to record the payment')
    }
  })

  // Nothing is deleted: a wrong receipt or payment is cancelled with a reason and stops counting
  app.post('/api/site-accounts/expenses/:expenseId/cancel', allow(Role.Admin), siteAccountsEnabled, validate({ params: expenseIdParams, body: cancelBody }), async (req, res) => {
    try {
      await cancelExpense(organizationIdOf(req), req.params.expenseId, req.body.reason, req.user!.id)
      res.json({ ok: true })
    } catch (err) {
      sendError(res, err, 'Failed to cancel the receipt')
    }
  })

  app.post('/api/site-accounts/payments/:paymentId/cancel', allow(Role.Admin), siteAccountsEnabled, validate({ params: paymentIdParams, body: cancelBody }), async (req, res) => {
    try {
      await cancelPayment(organizationIdOf(req), req.params.paymentId, req.body.reason, req.user!.id)
      res.json({ ok: true })
    } catch (err) {
      sendError(res, err, 'Failed to cancel the payment')
    }
  })

  // ---- the Money page: the company's own money, and money held for clients ----

  // The company's own money as one page: its places, the total, and one list of everything in and out
  app.get('/api/site-accounts/company-money', allow(Role.Admin), siteAccountsEnabled, validate({ query: companyMoneyQuery }), async (req, res) => {
    try {
      const { month, place } = req.query as unknown as { month: string | null; place: string | null }
      res.json(await loadCompanyMoney(organizationIdOf(req), month, place))
    } catch (err) {
      sendError(res, err, 'Failed to load the money')
    }
  })

  // Every account with what went in, what went out and its balance; company and client money apart
  app.get('/api/site-accounts/books', allow(Role.Admin), siteAccountsEnabled, async (req, res) => {
    try {
      res.json(await listBooks(organizationIdOf(req)))
    } catch (err) {
      sendError(res, err, 'Failed to load the accounts')
    }
  })

  app.post('/api/site-accounts/books', allow(Role.Admin), siteAccountsEnabled, validate({ body: bookBody }), async (req, res) => {
    try {
      res.status(201).json(await createBook(organizationIdOf(req), req.body))
    } catch (err) {
      sendError(res, err, 'Failed to add the account', 'An account with this name already exists')
    }
  })

  // An account's statement: the whole history, or one month with ?month=YYYY-MM
  app.get('/api/site-accounts/books/:bookId', allow(Role.Admin), siteAccountsEnabled, validate({ params: bookIdParams, query: statementQuery }), async (req, res) => {
    try {
      const { month } = req.query as unknown as { month: string | null }
      res.json(await loadBookStatement(organizationIdOf(req), req.params.bookId, month))
    } catch (err) {
      sendError(res, err, 'Failed to load the statement')
    }
  })

  // Money that came into an account, or went out of it
  app.post('/api/site-accounts/books/:bookId/entries', allow(Role.Admin), siteAccountsEnabled, validate({ params: bookIdParams, body: bookEntryBody }), async (req, res) => {
    try {
      res.status(201).json(await addBookEntry(organizationIdOf(req), req.params.bookId, req.body, req.user!.id))
    } catch (err) {
      sendError(res, err, 'Failed to save the entry')
    }
  })

  app.post('/api/site-accounts/book-entries/:entryId/cancel', allow(Role.Admin), siteAccountsEnabled, validate({ params: bookEntryIdParams, body: cancelBody }), async (req, res) => {
    try {
      await cancelBookEntry(organizationIdOf(req), req.params.entryId, req.body.reason, req.user!.id)
      res.json({ ok: true })
    } catch (err) {
      sendError(res, err, 'Failed to cancel the entry')
    }
  })

  // ---- the money of a site: client paid in, paid out, the company share, what is left ----

  app.get('/api/site-accounts/sites/:projectId', allow(Role.Admin), siteAccountsEnabled, validate({ params: projectIdParams }), async (req, res) => {
    try {
      res.json(await loadSiteMoney(organizationIdOf(req), req.params.projectId))
    } catch (err) {
      sendError(res, err, 'Failed to load the site')
    }
  })

  // Money the client paid in for the site, or the company's share taken out of it
  app.post('/api/site-accounts/sites/:projectId/money', allow(Role.Admin), siteAccountsEnabled, validate({ params: projectIdParams, body: siteMoneyBody }), async (req, res) => {
    try {
      res.status(201).json(await addSiteMoney(organizationIdOf(req), req.params.projectId, req.body, req.user!.id))
    } catch (err) {
      sendError(res, err, 'Failed to save the entry')
    }
  })

  app.post('/api/site-accounts/site-money/:entryId/cancel', allow(Role.Admin), siteAccountsEnabled, validate({ params: siteMoneyEntryIdParams, body: cancelBody }), async (req, res) => {
    try {
      await cancelSiteMoney(organizationIdOf(req), req.params.entryId, req.body.reason, req.user!.id)
      res.json({ ok: true })
    } catch (err) {
      sendError(res, err, 'Failed to cancel the entry')
    }
  })

  // What opens when a division card is pressed: every receipt under that division of that site
  app.get('/api/site-accounts/sites/:projectId/divisions/:divisionId', allow(Role.Admin), siteAccountsEnabled, validate({ params: siteDivisionParams }), async (req, res) => {
    try {
      res.json(await loadDivisionReceipts(organizationIdOf(req), req.params.projectId, req.params.divisionId))
    } catch (err) {
      sendError(res, err, 'Failed to load the receipts')
    }
  })

  // ---- Add: one place to record anything ----

  // Given who was paid (or who paid), what it most likely is and where it belongs, from the company's
  // own history. Saves nothing: the user confirms or corrects the proposal.
  app.post('/api/site-accounts/capture/suggest', allow(Role.Admin), siteAccountsEnabled, validate({ body: captureSuggestBody }), async (req, res) => {
    try {
      res.json(await suggestCapture(organizationIdOf(req), req.body.who))
    } catch (err) {
      sendError(res, err, 'Failed to work out where this belongs')
    }
  })

  // Before saving: does this look like something already in? Finds; the user decides.
  app.post('/api/site-accounts/capture/check', allow(Role.Admin), siteAccountsEnabled, validate({ body: captureCheckBody }), async (req, res) => {
    try {
      res.json(await checkCapture(organizationIdOf(req), req.body))
    } catch (err) {
      sendError(res, err, 'Failed to check for the same entry')
    }
  })

    // Reads a receipt photo or PDF and proposes who, how much, when and its number. Saves nothing.
  app.post('/api/site-accounts/capture/read', allow(Role.Admin), siteAccountsEnabled, receiptFile, async (req, res) => {
    try {
      res.json(await readReceiptFor(organizationIdOf(req), req.body))
    } catch (err) {
      sendError(res, err, 'Failed to read the receipt')
    }
  })

  // Receipts entered through the app that still have no photo or PDF
  app.get('/api/site-accounts/missing-receipts', allow(Role.Admin), siteAccountsEnabled, async (req, res) => {
    try {
      res.json(await listMissingReceipts(organizationIdOf(req)))
    } catch (err) {
      sendError(res, err, 'Failed to load the missing receipts')
    }
  })

  // One search box for everything: suppliers, sites, receipts, the company's money, client payments
  app.get('/api/site-accounts/search', allow(Role.Admin), siteAccountsEnabled, validate({ query: searchQuery }), async (req, res) => {
    try {
      const { q } = req.query as unknown as { q: string }
      res.json(await searchEverything(organizationIdOf(req), q))
    } catch (err) {
      sendError(res, err, 'Failed to search')
    }
  })

  // The month-end page: what every site, place and supplier started with, what moved, what is left
  app.get('/api/site-accounts/month-end', allow(Role.Admin), siteAccountsEnabled, validate({ query: monthEndQuery }), async (req, res) => {
    try {
      const { month } = req.query as unknown as { month: string | null }
      res.json(await loadMonthEnd(organizationIdOf(req), month))
    } catch (err) {
      sendError(res, err, 'Failed to load the month')
    }
  })
}
