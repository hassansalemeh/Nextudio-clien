import type { Express } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { Role } from '../../shared'
import { sendBooksError } from './books.errors'
import { booksEnabled } from './books.gate'
import { selectNumberPatterns, saveNumberPattern } from '../invoices/numberPatterns'
import { booksSettingsBody, companyDetailsBody, linkedProjectBody, numberPatternsBody, correctionBody, correctionEntryBody, correctionsQuery, duplicatesQuery, feeInvoiceBody, feeInvoicePayBody, idParams, projectFeeSettingsBody, reverseBody } from './books.schemas'
import { correctEntry, correctionEntry, listCorrections, undoCorrection } from './corrections.service'
import { possibleDuplicates } from './entries.service'
import { createLinkedProject } from './projects.service'
import { cancelFeeInvoice, loadCompanyDetails, loadSettings, saveCompanyDetails, restoreCompanyDetails, makeFeeInvoice, payFeeInvoice, projectFees, projectSettings, saveProjectFeeSettings, saveSettings } from './fees.service'
import { VAT_RATE_PERCENT } from '../estimates/estimates.service'

// Books settings, the fees charged on site costs with each project's fee invoice, corrections, and the
// "this looks like a duplicate" check. Admin only, like the rest of Books.
export function registerBooksFeeRoutes(app: Express) {
  app.get('/api/books/settings', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await loadSettings(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the settings')
    }
  })

  // The company's details printed on every document
  app.get('/api/books/company', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      // with the VAT rate of invoices and estimates: it is fixed in the code, the screen only shows it
      res.json({ ...(await loadCompanyDetails(organizationIdOf(req))), vat_rate: VAT_RATE_PERCENT })
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the company details')
    }
  })

  app.put('/api/books/company', allow(Role.Admin), booksEnabled, validate({ body: companyDetailsBody }), async (req, res) => {
    try {
      res.json(await saveCompanyDetails(organizationIdOf(req), req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the company details')
    }
  })

  // "Back to the original details": the details as they were first filled in
  app.post('/api/books/company/restore', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await restoreCompanyDetails(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to put the original details back')
    }
  })

  // The number pattern of new invoices and estimates (existing documents keep their numbers)
  app.get('/api/books/numbering', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await selectNumberPatterns(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the numbering')
    }
  })

  app.put('/api/books/numbering', allow(Role.Admin), booksEnabled, validate({ body: numberPatternsBody }), async (req, res) => {
    try {
      const organizationId = organizationIdOf(req)
      await saveNumberPattern(organizationId, 'invoice', req.body.invoice)
      await saveNumberPattern(organizationId, 'estimate', req.body.estimate)
      res.json(await selectNumberPatterns(organizationId))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the numbering')
    }
  })

  app.put('/api/books/settings', allow(Role.Admin), booksEnabled, validate({ body: booksSettingsBody }), async (req, res) => {
    try {
      res.json(await saveSettings(organizationIdOf(req), req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the settings')
    }
  })

  // A new project with its client, fee rate and site-money account, in one form
  app.post('/api/books/projects', allow(Role.Admin), booksEnabled, validate({ body: linkedProjectBody }), async (req, res) => {
    try {
      res.status(201).json(await createLinkedProject(organizationIdOf(req), req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to create the project')
    }
  })

  // the type of each project (design, contracting, design & build, project management)
  app.get('/api/books/project-settings', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await projectSettings(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the projects')
    }
  })

  app.get('/api/books/projects/:id/fees', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await projectFees(organizationIdOf(req), req.params.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the fees')
    }
  })

  app.put('/api/books/projects/:id/fee-settings', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: projectFeeSettingsBody }), async (req, res) => {
    try {
      res.json(await saveProjectFeeSettings(organizationIdOf(req), req.params.id, req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the fee rate')
    }
  })

  // "Make it official"
  app.post('/api/books/projects/:id/fee-invoices', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: feeInvoiceBody }), async (req, res) => {
    try {
      res.status(201).json(await makeFeeInvoice(organizationIdOf(req), req.params.id, req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to make the fee invoice')
    }
  })

  app.post('/api/books/fee-invoices/:id/pay', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: feeInvoicePayBody }), async (req, res) => {
    try {
      res.json(await payFeeInvoice(organizationIdOf(req), req.params.id, req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to pay the fee invoice')
    }
  })

  app.post('/api/books/fee-invoices/:id/cancel', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: reverseBody }), async (req, res) => {
    try {
      res.json(await cancelFeeInvoice(organizationIdOf(req), req.params.id, req.user!.id, req.body.reason))
    } catch (err) {
      sendBooksError(res, err, 'Failed to cancel the fee invoice')
    }
  })

  // Registered before /api/books/entries/:id (see books.routes)
  app.get('/api/books/entries/possible-duplicates', allow(Role.Admin), booksEnabled, validate({ query: duplicatesQuery }), async (req, res) => {
    try {
      res.json(await possibleDuplicates(organizationIdOf(req), req.query as unknown as { account_id: string; entry_date: string; amount: number }))
    } catch (err) {
      sendBooksError(res, err, 'Failed to look for duplicates')
    }
  })

  // The original is never overwritten: it is reversed and the corrected version is posted in its place
  app.post('/api/books/entries/:id/correct', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: correctionBody }), async (req, res) => {
    try {
      res.json(await correctEntry(organizationIdOf(req), req.params.id, req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to correct the line')
    }
  })

  // A mistake in a locked month: the locked line stays as it is, and a correction entry is added in the open month
  app.post('/api/books/entries/:id/correction-entry', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: correctionEntryBody }), async (req, res) => {
    try {
      res.status(201).json(await correctionEntry(organizationIdOf(req), req.params.id, req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to add the correction entry')
    }
  })

  app.get('/api/books/corrections', allow(Role.Admin), booksEnabled, validate({ query: correctionsQuery }), async (req, res) => {
    try {
      res.json(await listCorrections(organizationIdOf(req), req.query as unknown as { from: string | null; to: string | null }))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the corrections')
    }
  })

  app.post('/api/books/corrections/:id/undo', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await undoCorrection(organizationIdOf(req), req.params.id, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to undo the correction')
    }
  })
}
