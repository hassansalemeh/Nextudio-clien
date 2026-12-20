// Every tool name, written ONCE (same idea as the Role enum).
// Everywhere else uses ToolName.X, so a typo is caught by TypeScript.
export enum ToolName {
  ListProjects = 'list_projects',
  GetProjectFinancials = 'get_project_financials',
  ListUnpaidInvoices = 'list_unpaid_invoices',
  ListPayments = 'list_payments',
  GetEmployeeHours = 'get_employee_hours',
  ListSiteVisits = 'list_site_visits',
  GetClientBalance = 'get_client_balance',
  GetMonthEnd = 'get_month_end',
  GetSiteSpending = 'get_site_spending',
  ListSupplierBalances = 'list_supplier_balances',
  ListMissingReceipts = 'list_missing_receipts',
  ShowChart = 'show_chart',
  FindSimilarProjects = 'find_similar_projects',
  SearchText = 'search_text',
  UpdateProjectStatus = 'update_project_status',
  CreateSiteVisit = 'create_site_visit',
}
