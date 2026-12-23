// Richer "Demo Studio" seed data, shared by run-assistant-demo.cjs, run-assistant-live-check.cjs and
// run-assistant-eval.cjs, so all three show (and test) the same company.
//
// The original 5-entity seed (Harborview LLC, Kesrouan Family, Harborview Tower, Harborview Interior
// Fitout, Kesrouan Villa, Dana, Rania, SteelWorks) is kept with EXACTLY the same figures and relative
// dates server/tools/eval/benchmark.json checks against (amounts, hours, days-overdue) - only the
// employee the benchmark used to call "Omar" is renamed (see below). Everything else here is added
// around that unchanged core: more clients, more projects of different types, more invoices (paid,
// partly paid, overdue), more employees with hours, more site visits, and two more Site Accounts sites
// with their own suppliers and expenses - all neutral, invented, fictional names and all in USD.
//
// `admin` is an already-authenticated API client (see makeClient() in the harness scripts: .post(path,
// body) against the real running server). `db` is the raw PGlite handle, used only for the two lookups
// the HTTP API doesn't expose: the admin's own organization_members id, and the organization's
// (trigger-seeded) site_divisions ids. Every date is relative to "now" (daysAgo/today), so the seed -
// and the benchmark's day-count checks - stay correct however long after the branch was written this runs.
//
// Demo invoices are numbered DEM-CF-00xx (not the real app's NEX-CF- auto-numbering) by passing an
// explicit invoice_number - a neutral prefix so a demo document is never mistaken for a real one,
// without touching how the real app numbers its own invoices.

function daysAgo(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
}
const today = new Date().toISOString().slice(0, 10)

async function seedDemoData(admin, db, { orgId, adminMemberId }) {
  const divisionRows = await db.query('select id, name from site_divisions where organization_id = $1 order by id', [orgId])
  const divisionId = new Map(divisionRows.rows.map((row) => [row.name, String(row.id)]))

  // ---------------------------------------------------------------
  // Clients (8)
  // ---------------------------------------------------------------
  const harborview = await admin.post('/api/clients', { name: 'Harborview LLC', contact_name: 'Rana Harborview', email: 'rana@harborview.test', phone: '+961-1-444555', address: 'Beirut' })
  const harborviewId = harborview.json.id
  const kesrouan = await admin.post('/api/clients', { name: 'Kesrouan Family', contact_name: 'Jad Kesrouan', email: 'jad@kesrouan.test', phone: '+961-9-555666', address: 'Kesrouan' })
  const kesrouanId = kesrouan.json.id
  const zahle = await admin.post('/api/clients', { name: 'Zahle Holdings', contact_name: 'Maya Zahle', email: 'maya@zahleholdings.test', phone: '+961-8-666777', address: 'Zahle' })
  const zahleId = zahle.json.id
  const byblos = await admin.post('/api/clients', { name: 'Byblos Residences', contact_name: 'Tony Byblos', email: 'tony@byblosres.test', phone: '+961-9-777888', address: 'Byblos' })
  const byblosId = byblos.json.id
  const achrafieh = await admin.post('/api/clients', { name: 'Achrafieh Partners', contact_name: 'Lea Achkar', email: 'lea@achcpartners.test', phone: '+961-1-888999', address: 'Achrafieh, Beirut' })
  const achrafiehId = achrafieh.json.id
  const baabda = await admin.post('/api/clients', { name: 'Baabda Investors', contact_name: 'Sami Baabda', email: 'sami@baabdainvest.test', phone: '+961-5-999000', address: 'Baabda' })
  const baabdaId = baabda.json.id
  const aley = await admin.post('/api/clients', { name: 'Aley Heights Group', contact_name: 'Nour Aley', email: 'nour@aleyheights.test', phone: '+961-4-000111', address: 'Aley' })
  const aleyId = aley.json.id
  const broumana = await admin.post('/api/clients', { name: 'Broumana Family Trust', contact_name: 'Carla Broumana', email: 'carla@broumanatrust.test', phone: '+961-4-111222', address: 'Broumana' })
  const broumanaId = broumana.json.id

  // ---------------------------------------------------------------
  // Projects (12): commercial, interior fit-out, apartments, villas/residences
  // ---------------------------------------------------------------
  const tower = await admin.post('/api/projects', { client_id: harborviewId, name: 'Harborview Tower', status: 'in_progress', fee_status: 'confirmed', total_fee: 120000 })
  const towerId = tower.json.id
  const fitout = await admin.post('/api/projects', { client_id: harborviewId, name: 'Harborview Interior Fitout', status: 'planning', fee_status: 'pending' })
  const fitoutId = fitout.json.id
  const villa = await admin.post('/api/projects', { client_id: kesrouanId, name: 'Kesrouan Villa', status: 'completed', fee_status: 'confirmed', total_fee: 45000 })
  const villaId = villa.json.id
  const kesrouanAnnex = await admin.post('/api/projects', { client_id: kesrouanId, name: 'Kesrouan Office Annex', status: 'planning', fee_status: 'pending' })
  const kesrouanAnnexId = kesrouanAnnex.json.id

  const zahleResidences = await admin.post('/api/projects', { client_id: zahleId, name: 'Zahle Residences', status: 'in_progress', fee_status: 'confirmed', total_fee: 60000 })
  const zahleResidencesId = zahleResidences.json.id
  const zahleOffices = await admin.post('/api/projects', { client_id: zahleId, name: 'Zahle Boutique Offices', status: 'on_hold', fee_status: 'pending' })
  const zahleOfficesId = zahleOffices.json.id

  const byblosHome = await admin.post('/api/projects', { client_id: byblosId, name: 'Byblos Family Home', status: 'completed', fee_status: 'confirmed', total_fee: 38000 })
  const byblosHomeId = byblosHome.json.id

  const achOfficeFitout = await admin.post('/api/projects', { client_id: achrafiehId, name: 'Achrafieh Office Fitout', status: 'in_progress', fee_status: 'confirmed', total_fee: 52000 })
  const achOfficeFitoutId = achOfficeFitout.json.id
  const achResidential = await admin.post('/api/projects', { client_id: achrafiehId, name: 'Achrafieh Residential Tower', status: 'planning', fee_status: 'pending' })
  const achResidentialId = achResidential.json.id

  const baabdaPlaza = await admin.post('/api/projects', { client_id: baabdaId, name: 'Baabda Commercial Plaza', status: 'planning', fee_status: 'pending' })
  const baabdaPlazaId = baabdaPlaza.json.id

  const aleyResidence = await admin.post('/api/projects', { client_id: aleyId, name: 'Aley Hillside Residence', status: 'completed', fee_status: 'confirmed', total_fee: 41000 })
  const aleyResidenceId = aleyResidence.json.id

  // in_progress but past its own end date, and not completed/cancelled - the project_past_end_date
  // alert's one real, non-test example.
  const broumanaRetreat = await admin.post('/api/projects', {
    client_id: broumanaId, name: 'Broumana Retreat House', status: 'in_progress', fee_status: 'confirmed', total_fee: 33000,
    start_date: daysAgo(60), end_date: daysAgo(5),
  })
  const broumanaRetreatId = broumanaRetreat.json.id

  // ---------------------------------------------------------------
  // Invoices (client funds): one overdue, one paid, one partly paid, one more overdue, one pending
  // ---------------------------------------------------------------
  const towerInvoice = await admin.post('/api/invoices', {
    invoice_type: 'client_funds', client_id: harborviewId, project_id: towerId, currency: 'USD',
    invoice_number: 'DEM-CF-0001', invoice_date: daysAgo(45), due_date: daysAgo(15),
    items: [{ name: 'Structural materials', quantity: 1, unit: 'ls', unit_price: 15000 }],
  })
  await admin.post('/api/payments', { project_id: towerId, payment_date: daysAgo(3), amount: 5000, reason: 'Second installment' })

  const villaInvoice = await admin.post('/api/invoices', {
    invoice_type: 'client_funds', client_id: kesrouanId, project_id: villaId, currency: 'USD',
    invoice_number: 'DEM-CF-0002', invoice_date: daysAgo(60), due_date: daysAgo(30),
    items: [{ name: 'Finishing works', quantity: 1, unit: 'ls', unit_price: 10000 }],
  })
  await admin.post('/api/payments', { project_id: villaId, invoice_id: villaInvoice.json.id, payment_date: daysAgo(28), amount: 10000, reason: 'Final payment' })

  // Partly paid: 20000 invoiced, 8000 paid so far
  const zahleInvoice = await admin.post('/api/invoices', {
    invoice_type: 'client_funds', client_id: zahleId, project_id: zahleResidencesId, currency: 'USD',
    invoice_number: 'DEM-CF-0003', invoice_date: daysAgo(40), due_date: daysAgo(10),
    items: [{ name: 'Site materials', quantity: 1, unit: 'ls', unit_price: 20000 }],
  })
  await admin.post('/api/payments', { project_id: zahleResidencesId, invoice_id: zahleInvoice.json.id, payment_date: daysAgo(20), amount: 8000, reason: 'First installment' })

  // Paid in full
  const achInvoice = await admin.post('/api/invoices', {
    invoice_type: 'client_funds', client_id: achrafiehId, project_id: achOfficeFitoutId, currency: 'USD',
    invoice_number: 'DEM-CF-0004', invoice_date: daysAgo(30), due_date: daysAgo(5),
    items: [{ name: 'Fit-out materials', quantity: 1, unit: 'ls', unit_price: 12000 }],
  })
  await admin.post('/api/payments', { project_id: achOfficeFitoutId, invoice_id: achInvoice.json.id, payment_date: daysAgo(6), amount: 12000, reason: 'Paid in full' })

  // A second, smaller overdue invoice (unpaid)
  await admin.post('/api/invoices', {
    invoice_type: 'client_funds', client_id: baabdaId, project_id: baabdaPlazaId, currency: 'USD',
    invoice_number: 'DEM-CF-0005', invoice_date: daysAgo(20), due_date: daysAgo(5),
    items: [{ name: 'Advance materials', quantity: 1, unit: 'ls', unit_price: 9000 }],
  })

  // A generic (not invoice-linked) payment, for richness
  await admin.post('/api/payments', { project_id: aleyResidenceId, payment_date: daysAgo(14), amount: 15000, reason: 'Deposit' })

  // ---------------------------------------------------------------
  // Employees (4) with hours - Dana and Rania on the Tower keep the exact same hours as before so the
  // Tower's financial position (and the two "how many hours" benchmark checks) stay unchanged.
  // ---------------------------------------------------------------
  const dana = await admin.post('/api/employees', { full_name: 'Dana Draftsperson', position: 'Architect', monthly_salary: 2800, contact_email: 'dana@demo.test' })
  const danaId = dana.json.id
  const rania = await admin.post('/api/employees', { full_name: 'Rania Sarkis', position: 'Structural Engineer', monthly_salary: 3200, contact_email: 'rania@demo.test' })
  const raniaId = rania.json.id
  const karim = await admin.post('/api/employees', { full_name: 'Karim Nassar', position: 'Site Supervisor', monthly_salary: 2600, contact_email: 'karim@demo.test' })
  const karimId = karim.json.id
  const lina = await admin.post('/api/employees', { full_name: 'Lina Fakhoury', position: 'Interior Designer', monthly_salary: 2400, contact_email: 'lina@demo.test' })
  const linaId = lina.json.id

  await admin.post(`/api/projects/${towerId}/assignments`, { employee_id: danaId })
  await admin.post(`/api/projects/${towerId}/assignments`, { employee_id: raniaId })
  await admin.post('/api/work-assignments', { project_id: towerId, employee_id: danaId, start_date: daysAgo(14), end_date: today, description: 'Tower drawings' })
  await admin.post('/api/work-assignments', { project_id: towerId, employee_id: raniaId, start_date: daysAgo(14), end_date: today, description: 'Tower structural review' })
  for (const d of [10, 7, 3]) {
    const date = daysAgo(d)
    await admin.post('/api/time/manual', { employee_id: danaId, project_id: towerId, date, start: `${date}T09:00:00.000Z`, end: `${date}T13:00:00.000Z`, day_start: `${date}T00:00:00.000Z`, day_end: `${date}T23:59:59.999Z`, description: 'Drawings' })
  }
  for (const d of [9, 2]) {
    const date = daysAgo(d)
    await admin.post('/api/time/manual', { employee_id: raniaId, project_id: towerId, date, start: `${date}T10:00:00.000Z`, end: `${date}T15:00:00.000Z`, day_start: `${date}T00:00:00.000Z`, day_end: `${date}T23:59:59.999Z`, description: 'Structural review' })
  }

  // Karim and Lina work on the newer projects, well away from the Tower's own figures
  await admin.post(`/api/projects/${zahleResidencesId}/assignments`, { employee_id: karimId })
  await admin.post('/api/work-assignments', { project_id: zahleResidencesId, employee_id: karimId, start_date: daysAgo(14), end_date: today, description: 'Site supervision' })
  for (const d of [8, 5, 1]) {
    const date = daysAgo(d)
    await admin.post('/api/time/manual', { employee_id: karimId, project_id: zahleResidencesId, date, start: `${date}T08:00:00.000Z`, end: `${date}T16:00:00.000Z`, day_start: `${date}T00:00:00.000Z`, day_end: `${date}T23:59:59.999Z`, description: 'Site supervision' })
  }

  await admin.post(`/api/projects/${achOfficeFitoutId}/assignments`, { employee_id: linaId })
  await admin.post('/api/work-assignments', { project_id: achOfficeFitoutId, employee_id: linaId, start_date: daysAgo(14), end_date: today, description: 'Interior design' })
  for (const d of [11, 4]) {
    const date = daysAgo(d)
    await admin.post('/api/time/manual', { employee_id: linaId, project_id: achOfficeFitoutId, date, start: `${date}T09:00:00.000Z`, end: `${date}T14:00:00.000Z`, day_start: `${date}T00:00:00.000Z`, day_end: `${date}T23:59:59.999Z`, description: 'Interior design' })
  }

  // ---------------------------------------------------------------
  // Site visits - Tower keeps its exact two notes (search_text benchmark checks their wording);
  // two more projects get a visit each, for richness.
  // ---------------------------------------------------------------
  await admin.post('/api/site-visits', { member_id: adminMemberId, project_id: towerId, visit_date: daysAgo(6), start_time: '09:00', end_time: '10:30', note: 'Checked the structural frame' })
  await admin.post('/api/site-visits', { member_id: adminMemberId, project_id: towerId, visit_date: daysAgo(1), start_time: '14:00', end_time: '15:00', note: 'Checked progress on the facade' })
  await admin.post('/api/site-visits', { member_id: adminMemberId, project_id: zahleResidencesId, visit_date: daysAgo(3), start_time: '10:00', end_time: '11:00', note: 'Reviewed apartment layouts with the client' })
  await admin.post('/api/site-visits', { member_id: adminMemberId, project_id: broumanaRetreatId, visit_date: daysAgo(2), start_time: '13:00', end_time: '14:00', note: 'Walked the retreat house with the contractor' })

  // ---------------------------------------------------------------
  // Site Accounts: 3 sites, several suppliers and expenses. The Tower keeps its exact SteelWorks expense
  // (list_missing_receipts / list_supplier_balances / get_month_end benchmark checks use it); the two new
  // sites' expenses are all paid at the time ("paid", not "later") so they add nothing to supplier
  // balances owed and the figures those checks expect stay unchanged.
  // ---------------------------------------------------------------
  await admin.post('/api/site-accounts/sites', { project_id: towerId })
  const steelworks = await admin.post('/api/site-accounts/suppliers', { name: 'SteelWorks', trade: 'Steel', phone: '70-111222' })
  await admin.post('/api/site-accounts/expenses', {
    project_id: towerId, division_id: divisionId.get('Excavation'), supplier_id: steelworks.json.id,
    payment: 'later', amount: 3200, expense_date: daysAgo(4), reference: 'INV-884', note: 'Steel beams',
  })

  await admin.post('/api/site-accounts/sites', { project_id: zahleResidencesId })
  const tileMasters = await admin.post('/api/site-accounts/suppliers', { name: 'Tile Masters', trade: 'Tiling', phone: '70-222333' })
  const concretePlus = await admin.post('/api/site-accounts/suppliers', { name: 'Concrete Plus', trade: 'Concrete', phone: '70-333444' })
  await admin.post('/api/site-accounts/expenses', {
    project_id: zahleResidencesId, division_id: divisionId.get('Tiling Works'), supplier_id: tileMasters.json.id,
    payment: 'paid', amount: 2400, expense_date: daysAgo(7), reference: 'INV-120', note: 'Bathroom tiling',
  })
  await admin.post('/api/site-accounts/expenses', {
    project_id: zahleResidencesId, division_id: divisionId.get('Concrete Works'), supplier_id: concretePlus.json.id,
    payment: 'paid', amount: 5600, expense_date: daysAgo(9), reference: 'INV-121', note: 'Foundation pour',
  })

  await admin.post('/api/site-accounts/sites', { project_id: broumanaRetreatId })
  const brightElectric = await admin.post('/api/site-accounts/suppliers', { name: 'Bright Electric', trade: 'Electrical', phone: '70-444555' })
  const aquaPlumb = await admin.post('/api/site-accounts/suppliers', { name: 'AquaPlumb', trade: 'Plumbing', phone: '70-555666' })
  await admin.post('/api/site-accounts/expenses', {
    project_id: broumanaRetreatId, division_id: divisionId.get('Electrical Works'), supplier_id: brightElectric.json.id,
    payment: 'paid', amount: 1800, expense_date: daysAgo(10), reference: 'INV-310', note: 'Wiring',
  })
  await admin.post('/api/site-accounts/expenses', {
    project_id: broumanaRetreatId, division_id: divisionId.get('Plumbing Works'), supplier_id: aquaPlumb.json.id,
    payment: 'paid', amount: 1400, expense_date: daysAgo(11), reference: 'INV-311', note: 'Bathroom plumbing',
  })

  return {
    clients: { harborviewId, kesrouanId, zahleId, byblosId, achrafiehId, baabdaId, aleyId, broumanaId },
    projects: {
      towerId, fitoutId, villaId, kesrouanAnnexId, zahleResidencesId, zahleOfficesId, byblosHomeId,
      achOfficeFitoutId, achResidentialId, baabdaPlazaId, aleyResidenceId, broumanaRetreatId,
    },
    employees: { danaId, raniaId, karimId, linaId },
    summary:
      '8 clients, 12 projects (commercial, interior fit-out, apartments, villas/residences), ' +
      '5 invoices (1 overdue+unpaid, 1 overdue+partly-paid, 1 paid, 1 paid-in-full, 1 pending), ' +
      '4 employees with hours, 4 site visits, 3 Site Accounts sites with 5 suppliers and 5 expenses',
  }
}

module.exports = { seedDemoData, daysAgo, today }
