import type { z } from 'zod'
import { HttpError } from '../../shared'
import { clientBody } from '../clients/clients.schemas'
import { createClient } from '../clients/clients.service'
import { createProject } from '../projects/projects.service'
import * as accountsRepository from './accounts.repository'
import { createAccount } from './accounts.service'
import type { linkedProjectBody } from './books.schemas'
import { saveProjectFeeSettings } from './fees.service'

// One form for a new project: its client (an existing one, or a new one), the project itself, its fee rate and,
// when the client's site money is kept apart, the project's own account. Every step is the same code the
// Clients, Projects and Books pages already use, so the project shows up everywhere at once: estimates, invoices,
// payments, time tracking and every Books list.
export async function createLinkedProject(organizationId: string, input: z.infer<typeof linkedProjectBody>) {
  if ((input.client_id === null) === (input.new_client === null)) throw new HttpError(400, 'Choose a client, or type the name of a new one')
  // everything that can be refused is checked before anything is created
  if (input.site_account && (await accountsRepository.selectCodeTaken(organizationId, input.site_account.code))) {
    throw new HttpError(400, 'Another account already has this code')
  }

  const clientId = input.new_client
    ? String((await createClient(organizationId, clientBody.parse({ name: input.new_client.name, contact_name: null, email: input.new_client.email, phone: input.new_client.phone, address: null }))).id)
    : (input.client_id as string)
  const project = await createProject(organizationId, { client_id: clientId, name: input.name, description: null, start_date: input.start_date, status: 'in_progress', fee_status: 'pending', total_fee: input.total_fee })
  const projectId = String(project.id)
  await saveProjectFeeSettings(organizationId, projectId, { fee_percent: input.fee_percent, fees_count_as: input.fees_count_as, project_type: input.project_type })
  const account = input.site_account
    ? await createAccount(organizationId, { code: input.site_account.code, name: input.site_account.name, kind: 'money', money_type: input.site_account.money_type, report_group: null, project_id: projectId, external_number: null, is_active: true })
    : null
  return { project: { id: projectId, name: input.name, client_id: clientId, client_name: project.client_name }, account }
}
