import express from 'express'
import type { AddressInfo } from 'net'
import { Role,OrganizationRole } from '../../../shared'
import { registerEstimateRoutes } from '../../estimates/estimates.routes'
import { registerInvoiceRoutes } from '../../invoices/invoices.routes'
import { registerBooksRoutes } from '../books.routes'

// Books' own API for one company, answering on this computer only and for reading only: what the figure check of
// the import asks for Books' figures (import-books --demo-live --check). It is not the website's server:
// - it listens on 127.0.0.1, on a port of its own, and is closed when the check ends;
// - it answers GET requests only, so nothing can be saved, changed or deleted through it;
// - it needs no login and writes no session: every request is read as the company's admin, also while Books is
//   still switched off for the company (the check runs before Books is switched on).
export async function startReadOnlyBooks(organization: { id: string; name: string }) {
  const app = express()
  app.use((req, res, next) => {
    if (req.method !== 'GET') return res.status(405).json({ error: 'This server only reads' })
    req.user = {
      id: '0',
      email: '',
      role: Role.Admin,
      organizationRole: OrganizationRole.Admin,
      organizationId: organization.id,
      organizationName: organization.name,
      siteAccountsEnabled: false,
      booksEnabled: true,
      siteAccountsArchived: true,
      memberId: '0',
      employeeId: null,
      employeeName: null,
    }
    next()
  })
  registerBooksRoutes(app)
  registerInvoiceRoutes(app)
  registerEstimateRoutes(app)
  app.use((_req, res) => res.status(404).json({ error: 'Not found' }))
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    listening.on('error', reject)
  })
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    baseUrl,
    get: async (url: string): Promise<{ status: number; json: unknown }> => {
      const res = await fetch(`${baseUrl}${url}`)
      const text = await res.text()
      let json: unknown = null
      try {
        json = text === '' ? null : JSON.parse(text)
      } catch {
        json = text.slice(0, 300)
      }
      return { status: res.status, json }
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
