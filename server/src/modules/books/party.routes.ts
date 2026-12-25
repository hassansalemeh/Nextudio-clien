import type { Express } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { Role } from '../../shared'
import { sendBooksError } from './books.errors'
import { booksEnabled } from './books.gate'
import { idParams } from './books.schemas'
import { employeeCardBody, partyStatementQuery, supplierCardBody, supplierCardEditBody, yearQuery } from './party.schemas'
import { createSupplierCard, customerFacts, deleteEmployeeCard, deleteSupplierCard, listEmployeeCards, listSupplierCards, partyPdf, partyStatement, saveEmployeeCard, saveSupplierCard } from './party.service'

// The Suppliers, Employees and Customers screens of Books: the cards, and the statement of account of one
// supplier or employee. Admin only, like the rest of Books.
export function registerBooksPartyRoutes(app: Express) {
  app.get('/api/books/people/suppliers', allow(Role.Admin), booksEnabled, validate({ query: yearQuery }), async (req, res) => {
    try {
      res.json(await listSupplierCards(organizationIdOf(req), (req.query as unknown as { year: number }).year))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the suppliers')
    }
  })

  app.post('/api/books/people/suppliers', allow(Role.Admin), booksEnabled, validate({ body: supplierCardBody }), async (req, res) => {
    try {
      res.status(201).json(await createSupplierCard(organizationIdOf(req), req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to add the supplier', 'That supplier is already in the list.')
    }
  })

  app.put('/api/books/people/suppliers/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: supplierCardEditBody }), async (req, res) => {
    try {
      res.json(await saveSupplierCard(organizationIdOf(req), req.params.id, req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the supplier', 'Another supplier already has that name.')
    }
  })

  app.delete('/api/books/people/suppliers/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await deleteSupplierCard(organizationIdOf(req), req.params.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to delete the supplier')
    }
  })

  app.get('/api/books/people/employees', allow(Role.Admin), booksEnabled, validate({ query: yearQuery }), async (req, res) => {
    try {
      res.json(await listEmployeeCards(organizationIdOf(req), (req.query as unknown as { year: number }).year))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the employees')
    }
  })

  app.post('/api/books/people/employees', allow(Role.Admin), booksEnabled, validate({ body: employeeCardBody }), async (req, res) => {
    try {
      res.json(await saveEmployeeCard(organizationIdOf(req), req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the employee')
    }
  })

  app.delete('/api/books/people/employees/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await deleteEmployeeCard(organizationIdOf(req), req.params.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to delete the employee')
    }
  })

  app.get('/api/books/people/customer-facts', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await customerFacts(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the customers')
    }
  })

  app.get('/api/books/people/statement', allow(Role.Admin), booksEnabled, validate({ query: partyStatementQuery }), async (req, res) => {
    try {
      const { format, ...query } = req.query as unknown as { kind: 'supplier' | 'employee'; id: string; as?: 'provider'; today?: string; format: 'json' | 'pdf' }
      if (format !== 'pdf') {
        res.json(await partyStatement(organizationIdOf(req), query))
        return
      }
      const { pdf, fileName } = await partyPdf(organizationIdOf(req), query)
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `inline; filename="${fileName}"`)
      res.send(pdf)
    } catch (err) {
      sendBooksError(res, err, 'Failed to make the statement')
    }
  })
}
