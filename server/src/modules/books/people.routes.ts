import type { Express } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { Role } from '../../shared'
import { sendBooksError } from './books.errors'
import { booksEnabled } from './books.gate'
import { customerDetailsBody, dashboardQuery, documentParams, documentQuery, idParams, partnerBody, payProviderBody, supplierDetailsBody, suppliersQuery } from './books.schemas'
import { createPartner, listPartners, updatePartner } from './partners.service'
import { selectProjectsWithPeople } from './reports.repository'
import { customers, dashboard, type DashboardQuery, payProvider, saveCustomerDetails, saveSupplierDetails } from './people.service'
import { type DocumentName, type DocumentQuery, reportDocument, reportPdf } from './reportdocs.service'

// Printable report documents (as rows, or as a PDF of the same rows), partners, supplier details, monthly
// service providers and the dashboard. Admin only, like the rest of Books.
export function registerBooksPeopleRoutes(app: Express) {
  app.get('/api/books/documents/:name', allow(Role.Admin), booksEnabled, validate({ params: documentParams, query: documentQuery }), async (req, res) => {
    try {
      const { format, ...query } = req.query as unknown as DocumentQuery & { format: 'json' | 'pdf' }
      const name = req.params.name as DocumentName
      if (format !== 'pdf') {
        res.json(await reportDocument(organizationIdOf(req), name, query))
        return
      }
      const { pdf, fileName } = await reportPdf(organizationIdOf(req), name, query)
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `inline; filename="${fileName}"`)
      res.send(pdf)
    } catch (err) {
      sendBooksError(res, err, 'Failed to make the report')
    }
  })

  // The projects that have a line with someone on it: what the "Project" pickers of the people screens list
  app.get('/api/books/projects-with-people', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await selectProjectsWithPeople(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the projects')
    }
  })

  app.get('/api/books/partners', allow(Role.Admin), booksEnabled, validate({ query: suppliersQuery }), async (req, res) => {
    try {
      res.json(await listPartners(organizationIdOf(req), req.query as unknown as { from: string | null; to: string | null; project_id: string | null }))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the partners')
    }
  })

  app.post('/api/books/partners', allow(Role.Admin), booksEnabled, validate({ body: partnerBody }), async (req, res) => {
    try {
      res.status(201).json(await createPartner(organizationIdOf(req), req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to add the partner', 'A partner with that name already exists')
    }
  })

  app.put('/api/books/partners/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: partnerBody }), async (req, res) => {
    try {
      res.json(await updatePartner(organizationIdOf(req), req.params.id, req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the partner', 'A partner with that name already exists')
    }
  })

  app.put('/api/books/suppliers/:id/details', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: supplierDetailsBody }), async (req, res) => {
    try {
      res.json(await saveSupplierDetails(organizationIdOf(req), req.params.id, req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the supplier')
    }
  })

  app.get('/api/books/customers', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await customers(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the customers')
    }
  })

  app.put('/api/books/customers/:id/details', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: customerDetailsBody }), async (req, res) => {
    try {
      res.json(await saveCustomerDetails(organizationIdOf(req), req.params.id, req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the customer')
    }
  })

  app.post('/api/books/pay-provider', allow(Role.Admin), booksEnabled, validate({ body: payProviderBody }), async (req, res) => {
    try {
      res.status(201).json(await payProvider(organizationIdOf(req), req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to record the payment')
    }
  })

  app.get('/api/books/dashboard', allow(Role.Admin), booksEnabled, validate({ query: dashboardQuery }), async (req, res) => {
    try {
      res.json(await dashboard(organizationIdOf(req), req.query as unknown as DashboardQuery))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the dashboard')
    }
  })
}
