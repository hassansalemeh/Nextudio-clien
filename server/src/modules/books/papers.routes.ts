import type { Express } from 'express'
import { z } from 'zod'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { Role } from '../../shared'
import { sendBooksError } from './books.errors'
import { booksEnabled } from './books.gate'
import { idParams } from './books.schemas'
import { estimateStatusBody, feeOfficialBody, paperBody, quickCustomerBody } from './papers.schemas'
import * as papers from './papers.service'

const kindQuery = z.object({ kind: z.enum(['invoice', 'estimate']) })
const todayBody = z.object({ today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date is expected').optional() })
const today = () => new Date().toISOString().slice(0, 10)

// Invoices and estimates written inside Books: the lists, the paper of each, the editor's saves, the estimate's
// status, and the company's e-signature. Admin only, like the rest of Books.
export function registerBooksPaperRoutes(app: Express) {
  app.get('/api/books/papers/defaults', allow(Role.Admin), booksEnabled, validate({ query: kindQuery }), async (req, res) => {
    try {
      res.json(await papers.paperDefaults(organizationIdOf(req), (req.query as z.infer<typeof kindQuery>).kind))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the new document')
    }
  })

  app.get('/api/books/papers/signature', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json({ image: await papers.loadSignature(organizationIdOf(req)) })
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the e-signature')
    }
  })

  app.get('/api/books/papers/invoices', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await papers.listInvoices(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the invoices')
    }
  })

  app.get('/api/books/papers/invoices/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await papers.loadInvoicePaper(organizationIdOf(req), req.params.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the invoice')
    }
  })

  app.post('/api/books/papers/invoices', allow(Role.Admin), booksEnabled, validate({ body: paperBody }), async (req, res) => {
    try {
      res.status(201).json(await papers.createInvoice(organizationIdOf(req), req.body, today()))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the invoice')
    }
  })

  app.put('/api/books/papers/invoices/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: paperBody }), async (req, res) => {
    try {
      res.json(await papers.updateInvoice(organizationIdOf(req), req.params.id, req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the invoice')
    }
  })

  app.delete('/api/books/papers/invoices/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      await papers.deleteInvoice(organizationIdOf(req), req.params.id, req.user!.id)
      res.json({ ok: true })
    } catch (err) {
      sendBooksError(res, err, 'Failed to delete the invoice')
    }
  })

  app.get('/api/books/papers/estimates', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await papers.listEstimates(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the estimates')
    }
  })

  app.get('/api/books/papers/estimates/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await papers.loadEstimatePaper(organizationIdOf(req), req.params.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the estimate')
    }
  })

  app.post('/api/books/papers/estimates', allow(Role.Admin), booksEnabled, validate({ body: paperBody }), async (req, res) => {
    try {
      res.status(201).json(await papers.createEstimate(organizationIdOf(req), req.body, today()))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the estimate')
    }
  })

  app.put('/api/books/papers/estimates/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: paperBody }), async (req, res) => {
    try {
      res.json(await papers.updateEstimate(organizationIdOf(req), req.params.id, req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the estimate')
    }
  })

  app.put('/api/books/papers/estimates/:id/status', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: estimateStatusBody }), async (req, res) => {
    try {
      await papers.setEstimateStatus(organizationIdOf(req), req.params.id, req.body.status)
      res.json({ ok: true })
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the status')
    }
  })

  app.post('/api/books/papers/estimates/:id/to-invoice', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: todayBody }), async (req, res) => {
    try {
      res.status(201).json(await papers.estimateToInvoice(organizationIdOf(req), req.params.id, req.body.today ?? today()))
    } catch (err) {
      sendBooksError(res, err, 'Failed to turn the estimate into an invoice')
    }
  })

  app.delete('/api/books/papers/estimates/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      await papers.deleteEstimate(organizationIdOf(req), req.params.id)
      res.json({ ok: true })
    } catch (err) {
      sendBooksError(res, err, 'Failed to delete the estimate')
    }
  })

  app.post('/api/books/papers/customers', allow(Role.Admin), booksEnabled, validate({ body: quickCustomerBody }), async (req, res) => {
    try {
      res.status(201).json(await papers.quickCustomer(organizationIdOf(req), req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the customer')
    }
  })

  // The fee invoice card of the Invoices screen: what it adds up for a project, and "Make it official"
  app.get('/api/books/papers/fee-card/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await papers.feeCard(organizationIdOf(req), req.params.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the fees')
    }
  })

  app.post('/api/books/papers/fee-card/:id/official', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: feeOfficialBody }), async (req, res) => {
    try {
      res.status(201).json(await papers.makeFeeInvoiceOfficial(organizationIdOf(req), req.params.id, req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to make the fee invoice official')
    }
  })
}
