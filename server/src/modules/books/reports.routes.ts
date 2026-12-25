import type { Express } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { Role } from '../../shared'
import { sendBooksError } from './books.errors'
import { booksEnabled } from './books.gate'
import { accountStatementQuery, employeesQuery, idParams, openItemBody, paySalaryBody, rangeQuery, reverseBody, supplierBody, suppliersQuery, trialBalanceQuery } from './books.schemas'
import {
  accountStatement,
  cancelOpenItem,
  createOpenItem,
  createSupplier,
  listEmployees,
  listSuppliers,
  moneyAccounts,
  overview,
  paySalary,
  profitAndLoss,
  projectsReport,
  toCollect,
  trialBalance,
} from './reports.service'

type Range = { from: string | null; to: string | null }

export function registerBooksReportRoutes(app: Express) {
  app.get('/api/books/overview', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await overview(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the overview')
    }
  })

  app.get('/api/books/reports/account-statement', allow(Role.Admin), booksEnabled, validate({ query: accountStatementQuery }), async (req, res) => {
    try {
      const { account_id, from, to } = req.query as unknown as Range & { account_id: string }
      res.json(await accountStatement(organizationIdOf(req), account_id, { from, to }))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the account statement')
    }
  })

  app.get('/api/books/reports/money-accounts', allow(Role.Admin), booksEnabled, validate({ query: rangeQuery }), async (req, res) => {
    try {
      res.json(await moneyAccounts(organizationIdOf(req), req.query as unknown as Range))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the accounts')
    }
  })

  app.get('/api/books/reports/profit-and-loss', allow(Role.Admin), booksEnabled, validate({ query: rangeQuery }), async (req, res) => {
    try {
      const { from, to } = req.query as unknown as Range
      res.json(await profitAndLoss(organizationIdOf(req), { from, to }))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the profit and loss')
    }
  })

  app.get('/api/books/reports/trial-balance', allow(Role.Admin), booksEnabled, validate({ query: trialBalanceQuery }), async (req, res) => {
    try {
      res.json(await trialBalance(organizationIdOf(req), (req.query as unknown as { as_of: string | null }).as_of))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the trial balance')
    }
  })

  app.get('/api/books/reports/projects', allow(Role.Admin), booksEnabled, validate({ query: rangeQuery }), async (req, res) => {
    try {
      const { from, to } = req.query as unknown as Range
      res.json(await projectsReport(organizationIdOf(req), { from, to }))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the projects report')
    }
  })

  // ---- invoices to collect: the app's own invoices and the open invoices carried in from before Books ----

  app.get('/api/books/to-collect', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await toCollect(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load what is still to collect')
    }
  })

  app.post('/api/books/open-items', allow(Role.Admin), booksEnabled, validate({ body: openItemBody }), async (req, res) => {
    try {
      res.status(201).json(await createOpenItem(organizationIdOf(req), req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to add the open invoice', 'An open invoice with that number already exists')
    }
  })

  app.post('/api/books/open-items/:id/cancel', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: reverseBody }), async (req, res) => {
    try {
      res.json(await cancelOpenItem(organizationIdOf(req), req.params.id, req.user!.id, req.body.reason))
    } catch (err) {
      sendBooksError(res, err, 'Failed to cancel the open invoice')
    }
  })

  // ---- suppliers (the same suppliers as Site Accounts) and employees ----

  app.get('/api/books/suppliers', allow(Role.Admin), booksEnabled, validate({ query: suppliersQuery }), async (req, res) => {
    try {
      const { from, to, project_id } = req.query as unknown as Range & { project_id: string | null }
      res.json(await listSuppliers(organizationIdOf(req), { from, to }, project_id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the suppliers')
    }
  })

  app.post('/api/books/suppliers', allow(Role.Admin), booksEnabled, validate({ body: supplierBody }), async (req, res) => {
    try {
      res.status(201).json(await createSupplier(organizationIdOf(req), req.body))
    } catch (err) {
      sendBooksError(res, err, 'Failed to add the supplier', 'A supplier with that name already exists')
    }
  })

  app.get('/api/books/employees', allow(Role.Admin), booksEnabled, validate({ query: employeesQuery }), async (req, res) => {
    try {
      res.json(await listEmployees(organizationIdOf(req), (req.query as unknown as { month: string }).month))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the employees')
    }
  })

  app.post('/api/books/pay-salary', allow(Role.Admin), booksEnabled, validate({ body: paySalaryBody }), async (req, res) => {
    try {
      res.status(201).json(await paySalary(organizationIdOf(req), req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to pay the salary')
    }
  })
}
