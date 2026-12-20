import { z } from 'zod'
import { listProjectsTool } from './listProjects'
import { getProjectFinancialsTool } from './getProjectFinancials'
import { listUnpaidInvoicesTool } from './listUnpaidInvoices'
import { listPaymentsTool } from './listPayments'
import { getEmployeeHoursTool } from './getEmployeeHours'
import { listSiteVisitsTool } from './listSiteVisits'
import { getClientBalanceTool } from './getClientBalance'
import { getMonthEndTool } from './getMonthEnd'
import { getSiteSpendingTool } from './getSiteSpending'
import { listSupplierBalancesTool } from './listSupplierBalances'
import { listMissingReceiptsTool } from './listMissingReceipts'
import { showChartTool } from './showChart'
import { findSimilarProjectsTool } from './findSimilarProjects'
import { searchTextTool } from './searchText'
import { updateProjectStatusTool } from './updateProjectStatus'
import { createSiteVisitTool } from './createSiteVisit'
import type { AssistantTool } from './types'

// The ONLY tools the AI can use. Adding a tool = import it + add it here.
export const tools: AssistantTool[] = [
  listProjectsTool,
  getProjectFinancialsTool,
  listUnpaidInvoicesTool,
  listPaymentsTool,
  getEmployeeHoursTool,
  listSiteVisitsTool,
  getClientBalanceTool,
  getMonthEndTool,
  getSiteSpendingTool,
  listSupplierBalancesTool,
  listMissingReceiptsTool,
  showChartTool,
  findSimilarProjectsTool,
  searchTextTool,
  updateProjectStatusTool,
  createSiteVisitTool,
]

// The AI sends us a tool name as text. We look it up in OUR list.
// If it's not in the list, we return null and nothing runs.
export function findTool(name: string) {
  return tools.find((tool) => tool.name === name) ?? null
}

// What we send to the AI so it knows which tools exist:
// name + description + the input as JSON schema. Never our code, never data.
export function toolDefinitionsForModel() {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: z.toJSONSchema(tool.input),
  }))
}