import { pool } from '../../../db'

// Site Accounts tools must never run for a company that hasn't switched that space on - mirrors the
// siteAccountsEnabled route guard in site-accounts.routes.ts, but checked fresh from the database (a
// tool only ever receives organizationId, not the requester's session).
export async function isSiteAccountsEnabled(organizationId: string): Promise<boolean> {
  const result = await pool.query('SELECT site_accounts_enabled FROM organizations WHERE id = $1', [organizationId])
  return result.rows[0]?.site_accounts_enabled === true
}

export const SITE_ACCOUNTS_NOT_ENABLED = { enabled: false, message: 'Site Accounts is not enabled for this company.' }
