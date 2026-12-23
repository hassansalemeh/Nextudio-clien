// Books (FEAT-08), the existing estimates and invoices modules extended in place: zero production connection
// (see books-harness.cjs).
//
// Checks, with invented data only:
// - VAT is ticked per line and worked out after the discount, rounded to cents half away from zero; a document
//   with no ticked line totals exactly as before; lump-sum and free lines never carry VAT;
// - an estimate can be "accepted" before it is turned into its invoice, which keeps the VAT;
// - invoice kinds (normal, retention, site works), paid before the app and written off: open = total - paid -
//   written off; Books counts site-works contracts apart from what is still to collect;
// - the company's VAT number is printed only on a document with VAT;
// - number patterns per company for new invoices and estimates: existing numbers are never changed, used numbers
//   are skipped, the next number is editable, and removing the pattern goes back to the app's own numbering;
// - one form makes a project with its client, fee rate and own account, visible in the whole app;
// - company isolation and roles.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-invoices-test.cjs

const path = require('path')
const { startBooksHarness } = require('./books-harness.cjs')

async function main() {
  const h = await startBooksHarness('books-invoices')
  const { db, record, today } = h

  const A = await h.seedCompany('Example Studio A')
  const B = await h.seedCompany('Example Studio B')
  const a = A.admin
  const b = B.admin
  const p1 = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
  const pb = await h.seedProject(B.orgId, 'Example Client Four', 'Example Clinic', 10)
  const yy = String(new Date().getFullYear() % 100).padStart(2, '0')

  const estimateBody = (items, extra = {}) => ({ estimate_number: null, title: 'Design Services', client_id: p1.clientId, estimate_date: today, items, ...extra })
  const createEstimate = async (items, extra) => {
    const res = await a.post('/api/estimates', estimateBody(items, extra))
    if (res.status !== 201) throw new Error(`estimate failed: ${res.status} ${JSON.stringify(res.json)}`)
    return (await a.get(`/api/estimates/${res.json.id}`)).json
  }

  // ================= VAT on estimates =================
  const plain = await createEstimate([{ name: 'Concept design', quantity: 2, unit: 'ls', unit_price: 500 }])
  record('an estimate with no VAT line totals exactly as before', plain.subtotal === '1000.00' && plain.vat === '0.00' && plain.total === '1000.00', `${plain.subtotal}/${plain.vat}/${plain.total}`)
  record('its lines say they carry no VAT', plain.items[0].vat === false)

  // two lines, one with VAT, 10% discount: VAT = 1000 x (1 - 150/1500) x 11% = 99.00
  const withVat = await createEstimate(
    [
      { name: 'Concept design', quantity: 1, unit: 'ls', unit_price: 1000, vat: true },
      { name: 'Site survey', quantity: 1, unit: 'ls', unit_price: 500 },
    ],
    { discount_type: 'percent', discount_value: 10 }
  )
  record('VAT is worked out on the ticked lines only, after the discount', withVat.subtotal === '1500.00' && withVat.discount === '150.00' && withVat.vat === '99.00' && withVat.total === '1449.00', `${withVat.subtotal}/${withVat.discount}/${withVat.vat}/${withVat.total}`)
  record('each line keeps its own VAT tick', withVat.items[0].vat === true && withVat.items[1].vat === false)

  // 50.50 x 11% = 5.555 -> 5.56 (half away from zero)
  const half = await createEstimate([{ name: 'Printing', quantity: 1, unit: 'ls', unit_price: 50.5, vat: true }])
  record('VAT is rounded to cents, half away from zero', half.vat === '5.56' && half.total === '56.06', `${half.vat}/${half.total}`)

  // a fixed discount spreads over every line in proportion: 200 x (1 - 30/300) x 11% = 19.80
  const fixed = await createEstimate(
    [
      { name: 'Drawings', quantity: 2, unit: 'ls', unit_price: 100, vat: true },
      { name: 'Model', quantity: 1, unit: 'ls', unit_price: 100 },
    ],
    { discount_type: 'fixed', discount_value: 30 }
  )
  record('a fixed discount lowers the VAT in proportion', fixed.vat === '19.80' && fixed.total === '289.80', `${fixed.vat}/${fixed.total}`)

  const free = await createEstimate([
    { name: 'Concept design', quantity: 1, unit: 'ls', unit_price: 100 },
    { name: 'Site visit', quantity: 1, unit: 'ls', unit_price: 0, is_free: true, vat: true },
  ])
  record('a free line never carries VAT', free.vat === '0.00' && free.items[1].vat === false && free.total === '100.00', `${free.vat}/${free.total}`)

  const lump = await createEstimate([{ name: 'Concept design', quantity: 1, unit: 'ls', unit_price: 0, vat: true }], { pricing_method: 'lump_sum', lump_sum_fee: 2000 })
  record('a lump-sum estimate carries no VAT', lump.vat === '0.00' && lump.total === '2000.00', `${lump.vat}/${lump.total}`)

  // ================= statuses: Draft, Sent, Accepted, Declined, Invoiced =================
  const items = withVat.items.map((item) => ({ name: item.name, quantity: Number(item.quantity), unit: item.unit, unit_price: Number(item.unit_price), vat: item.vat }))
  const header = { estimate_number: withVat.estimate_number, title: withVat.title, client_id: p1.clientId, estimate_date: today, discount_type: 'percent', discount_value: 10, items }
  const accepted = await a.put(`/api/estimates/${withVat.id}`, { ...header, status: 'accepted' })
  const acceptedGet = (await a.get(`/api/estimates/${withVat.id}`)).json
  record('an estimate can be marked accepted', accepted.status === 200 && acceptedGet.status === 'accepted', `status=${accepted.status} ${JSON.stringify(accepted.json).slice(0, 120)}`)
  record('saving it again keeps the VAT', acceptedGet.vat === '99.00' && acceptedGet.total === '1449.00')
  const unknown = await a.put(`/api/estimates/${withVat.id}`, { ...header, status: 'won' })
  record('an unknown status is refused', unknown.status === 400, `status=${unknown.status}`)
  const viaStatus = await a.put(`/api/estimates/${withVat.id}`, { ...header, status: 'approved' })
  record('"invoiced" is only reached by turning the estimate into its invoice', viaStatus.status === 400, `status=${viaStatus.status}`)

  const approve = await a.post(`/api/estimates/${withVat.id}/approve`)
  record('an accepted estimate is turned into its invoice', approve.status === 201 && approve.json.status === 'approved', `status=${approve.status}`)
  const invoiceId = String(approve.json.invoice_id)
  const invoice = (await a.get(`/api/invoices/${invoiceId}`)).json
  record('the invoice keeps the VAT of the estimate', invoice.vat === '99.00' && invoice.total === '1449.00' && invoice.items[0].vat === true && invoice.items[1].vat === false, `${invoice.vat}/${invoice.total}`)
  record('an invoice made from an estimate is a normal invoice', invoice.kind === 'normal' && invoice.amount_due === 1449, `${invoice.kind} due=${invoice.amount_due}`)
  const firstNumber = invoice.invoice_number

  // ================= the printed document =================
  const { invoiceDocument, quotationDocument } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'documents', 'documents.service.js'))
  const { bodyHtml } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'documents', 'documents.layout.js'))
  const company = await a.put('/api/books/company', { name: 'Example Studio A', address: '', phone: '', mobile: '', website: '', vat_number: 'EX-000111', footer: '', bank_details: '' })
  record('the company VAT number is saved in the company details', company.status === 200 && company.json.vat_number === 'EX-000111', `status=${company.status}`)
  const htmlVat = bodyHtml(await invoiceDocument(A.orgId, invoiceId))
  record('an invoice with VAT prints the VAT line and the company VAT number', htmlVat.includes('VAT 11%') && htmlVat.includes('EX-000111') && htmlVat.includes('99.00'))
  const htmlPlain = bodyHtml(await quotationDocument(A.orgId, plain.id))
  record('a document without VAT prints neither', !htmlPlain.includes('VAT') && !htmlPlain.includes('EX-000111'))
  const { headerHtml } = require(path.join(h.SERVER_DIR, 'dist', 'modules', 'documents', 'documents.layout.js'))
  const docBefore = await invoiceDocument(B.orgId, await h.seedInvoice(B.orgId, pb.clientId, pb.projectId, 'EX-B-001', 100))
  record('a company that saved no details prints the document as before', docBefore.company === undefined && !headerHtml(docBefore).includes('Example Studio'))
  await a.put('/api/books/company', { name: 'Example Studio A', address: '1 Example Street\nExample City', phone: '+000 0 000 000', mobile: '', website: 'www.example.test', vat_number: 'EX-000111', footer: 'Registered in Example City', bank_details: 'Example Bank, account 000' })
  const docAfter = await invoiceDocument(A.orgId, invoiceId)
  const top = headerHtml(docAfter)
  const page = bodyHtml(docAfter)
  record('a company that saved its details gets them on the document: name, address, phone, website', top.includes('Example Studio A') && top.includes('1 Example Street') && top.includes('Example City') && top.includes('+000 0 000 000') && top.includes('www.example.test'))
  record('an invoice prints the bank details and the footer; an estimate prints the footer only', page.includes('Example Bank, account 000') && page.includes('Registered in Example City') && !bodyHtml(await quotationDocument(A.orgId, plain.id)).includes('Example Bank') && bodyHtml(await quotationDocument(A.orgId, plain.id)).includes('Registered in Example City'))

  // ================= kinds, paid before, written off =================
  const pay = await a.post('/api/payments', { project_id: String(invoice.project_id), invoice_id: invoiceId, payment_date: today, amount: 449, reason: 'First payment', method: 'bank_transfer', reference: null })
  record('a payment is recorded on the invoice', pay.status === 201, `status=${pay.status} ${JSON.stringify(pay.json).slice(0, 120)}`)
  const afterPay = (await a.get(`/api/invoices/${invoiceId}`)).json
  record('open = total - paid', afterPay.paid === 449 && afterPay.amount_due === 1000 && afterPay.status === 'partially_paid', `paid=${afterPay.paid} due=${afterPay.amount_due}`)

  const tooMuch = await a.put(`/api/invoices/${invoiceId}/collection`, { is_retention: false, written_off: 1000.01 })
  record('more than what is open cannot be written off', tooMuch.status === 400, `status=${tooMuch.status}`)
  const retention = await a.put(`/api/invoices/${invoiceId}/collection`, { is_retention: true, written_off: 100 })
  record('an invoice can be marked a retention, with an amount written off', retention.status === 200 && retention.json.kind === 'retention' && retention.json.written_off === '100.00', `status=${retention.status}`)
  record('open = total - paid - written off', retention.json.amount_due === 900 && retention.json.total === '1449.00', `due=${retention.json.amount_due}`)
  await db.query('update invoices set paid_before = 200 where id = $1', [invoiceId])
  const before = (await a.get(`/api/invoices/${invoiceId}`)).json
  record('what was paid before the app counts as paid', before.paid === 649 && before.amount_due === 700, `paid=${before.paid} due=${before.amount_due}`)
  await db.query('update invoices set paid_before = 0 where id = $1', [invoiceId])

  const funds = await a.post('/api/invoices', { invoice_type: 'client_funds', invoice_number: null, client_id: p1.clientId, project_id: p1.projectId, invoice_date: today, items: [{ name: 'Materials', quantity: 1, unit: 'ls', unit_price: 300, vat: true }] })
  const fundsGet = (await a.get(`/api/invoices/${funds.json?.id}`)).json
  record('a site-works invoice can carry VAT too', funds.status === 201 && fundsGet.vat === '33.00' && fundsGet.total === '333.00' && fundsGet.kind === 'site_works', `status=${funds.status} ${fundsGet?.vat}/${fundsGet?.total}/${fundsGet?.kind}`)
  const fundsRetention = await a.put(`/api/invoices/${funds.json.id}/collection`, { is_retention: true, written_off: 0 })
  record('a site-works invoice cannot be a retention', fundsRetention.status === 400, `status=${fundsRetention.status}`)

  const collect = (await a.get('/api/books/to-collect')).json
  const row = collect.invoices.find((i) => i.id === invoiceId)
  record('Books shows the invoice with its kind and what is open', row && row.kind === 'retention' && row.to_collect === '900.00' && row.written_off === '100.00', JSON.stringify(row))
  record('site-works contracts are counted apart from what is still to collect', collect.total_to_collect === '900.00' && collect.retention_to_collect === '900.00' && collect.site_works_to_collect === '333.00', `${collect.total_to_collect}/${collect.retention_to_collect}/${collect.site_works_to_collect}`)

  const otherCompany = await b.put(`/api/invoices/${invoiceId}/collection`, { is_retention: false, written_off: 0 })
  record('another company cannot change the invoice', otherCompany.status === 404, `status=${otherCompany.status}`)

  // ================= number patterns =================
  const noPattern = (await a.get('/api/books/numbering')).json
  record('a company starts without a number pattern', noPattern.invoice === null && noPattern.estimate === null)
  for (const [label, body] of [
    ['a pattern without a counter', { invoice: { pattern: 'TST_{YY}', next_number: 1 }, estimate: null }],
    ['a pattern with an unknown token', { invoice: { pattern: 'TST_{MM}_{NNN}', next_number: 1 }, estimate: null }],
    ['a next number below 1', { invoice: { pattern: 'TST_{YY}_{NNN}', next_number: 0 }, estimate: null }],
  ]) {
    const res = await a.put('/api/books/numbering', body)
    record(`${label} is refused`, res.status === 400, `status=${res.status}`)
  }
  const saved = await a.put('/api/books/numbering', { invoice: { pattern: 'TST_{YY}_{NNN}', next_number: 7 }, estimate: { pattern: 'EST-{YYYY}-{NN}', next_number: 3 } })
  record('the patterns are saved', saved.status === 200 && saved.json.invoice.next_number === 7 && saved.json.estimate.pattern === 'EST-{YYYY}-{NN}', `status=${saved.status}`)

  const suggestion = (await a.get('/api/estimates/next-number')).json
  record('the suggested estimate number follows the pattern', suggestion.estimate_number === `EST-${new Date().getFullYear()}-03`, suggestion.estimate_number)
  const again = (await a.get('/api/estimates/next-number')).json
  record('a suggestion does not use the number up', again.estimate_number === suggestion.estimate_number)
  const e1 = await createEstimate([{ name: 'Concept design', quantity: 1, unit: 'ls', unit_price: 100 }])
  const e2 = await createEstimate([{ name: 'Concept design', quantity: 1, unit: 'ls', unit_price: 100 }])
  record('new estimates take the next numbers of the pattern', e1.estimate_number === `EST-${new Date().getFullYear()}-03` && e2.estimate_number === `EST-${new Date().getFullYear()}-04`, `${e1.estimate_number} ${e2.estimate_number}`)

  const f1 = await a.post('/api/invoices', { invoice_type: 'client_funds', invoice_number: null, client_id: p1.clientId, project_id: p1.projectId, invoice_date: today, items: [{ name: 'Materials', quantity: 1, unit: 'ls', unit_price: 50 }] })
  const f1Get = (await a.get(`/api/invoices/${f1.json?.id}`)).json
  record('a new invoice takes the next number of the pattern', f1Get.invoice_number === `TST_${yy}_007`, f1Get.invoice_number)
  await h.seedInvoice(A.orgId, p1.clientId, p1.projectId, `TST_${yy}_008`, 10)
  const approved2 = await a.post(`/api/estimates/${e1.id}/approve`)
  const second = (await a.get(`/api/invoices/${approved2.json?.invoice_id}`)).json
  record('a number that is already used is skipped; every kind of invoice shares the series', second.invoice_number === `TST_${yy}_009`, second.invoice_number)
  const counter = (await a.get('/api/books/numbering')).json
  record('the next number moves on by itself', counter.invoice.next_number === 10 && counter.estimate.next_number === 5, `${counter.invoice.next_number}/${counter.estimate.next_number}`)

  const stillThere = (await a.get(`/api/invoices/${invoiceId}`)).json
  const oldEstimate = (await a.get(`/api/estimates/${plain.id}`)).json
  record('documents that already had a number keep it', stillThere.invoice_number === firstNumber && oldEstimate.estimate_number === plain.estimate_number, `${stillThere.invoice_number} ${oldEstimate.estimate_number}`)

  const racers = await Promise.all([1, 2, 3].map(() => a.post('/api/invoices', { invoice_type: 'client_funds', invoice_number: null, client_id: p1.clientId, project_id: p1.projectId, invoice_date: today, items: [{ name: 'Materials', quantity: 1, unit: 'ls', unit_price: 50 }] })))
  const raceNumbers = (await db.query('select invoice_number from invoices where id = any($1::bigint[]) order by invoice_number', [racers.map((r) => r.json?.id)])).rows.map((r) => r.invoice_number)
  record('invoices made at the same moment never share a number', racers.every((r) => r.status === 201) && new Set(raceNumbers).size === 3 && raceNumbers.join() === [10, 11, 12].map((n) => `TST_${yy}_0${n}`).join(), raceNumbers.join(' '))

  const bNumbering = (await b.get('/api/books/numbering')).json
  const bEstimate = await b.post('/api/estimates', { estimate_number: null, title: 'Design Services', client_id: pb.clientId, estimate_date: today, items: [{ name: 'Concept design', quantity: 1, unit: 'ls', unit_price: 100 }] })
  const bEstimateGet = (await b.get(`/api/estimates/${bEstimate.json?.id}`)).json
  record('another company has its own numbering', bNumbering.invoice === null && bNumbering.estimate === null && !String(bEstimateGet.estimate_number).startsWith('EST-'), bEstimateGet.estimate_number)

  const removed = await a.put('/api/books/numbering', { invoice: null, estimate: null })
  const afterRemoval = (await a.get('/api/estimates/next-number')).json
  record('removing the pattern goes back to the app\'s own numbering', removed.status === 200 && removed.json.estimate === null && !afterRemoval.estimate_number.startsWith('EST-'), afterRemoval.estimate_number)

  const employee = await h.seedEmployeeLogin(A.orgId)
  const forbiddenGet = await employee.client.get('/api/books/numbering')
  const forbiddenPut = await employee.client.put(`/api/invoices/${invoiceId}/collection`, { is_retention: false, written_off: 0 })
  record('an employee can neither see the numbering nor change an invoice', forbiddenGet.status === 403 && forbiddenPut.status === 403, `${forbiddenGet.status}/${forbiddenPut.status}`)

  // ================= a new project with its client, in one form =================
  const countOf = async (table) => (await db.query(`select count(*)::int as n from ${table} where organization_id = $1`, [A.orgId])).rows[0].n
  const made = await a.post('/api/books/projects', { client_id: null, new_client: { name: 'Example Client Five', email: 'five@example.test', phone: null }, name: 'Example Warehouse', fee_percent: 12.5, fees_count_as: 'design', site_account: { code: '1150', name: 'Example Warehouse site money' } })
  record('a project is made with a new client, its fee rate and its own account', made.status === 201 && made.json.project.client_name === 'Example Client Five' && made.json.account.code === '1150', `status=${made.status} ${JSON.stringify(made.json).slice(0, 160)}`)
  const newProjectId = made.json.project.id
  const inProjects = (await a.get('/api/projects')).json.find((row) => String(row.id) === newProjectId)
  const inClients = (await a.get('/api/clients')).json.find((row) => row.name === 'Example Client Five')
  const inBooks = (await a.get('/api/books/projects')).json?.find?.((row) => row.id === newProjectId)
  const madeFees = (await a.get(`/api/books/projects/${newProjectId}/fees`)).json
  const madeAccount = (await a.get('/api/books/accounts')).json.find((row) => row.code === '1150')
  record('it shows in Projects and Clients, with its fee rate and account in Books', !!inProjects && inProjects.name === 'Example Warehouse' && !!inClients && inClients.email === 'five@example.test' && Number(madeFees.fee_percent) === 12.5 && madeFees.fees_count_as === 'design' && madeAccount.kind === 'money' && String(madeAccount.project_id) === newProjectId, `${JSON.stringify(madeFees).slice(0, 120)} books=${inBooks === undefined ? 'n/a' : 'listed'}`)
  const estimateOnIt = await a.post('/api/estimates', { estimate_number: null, title: 'Design Services', client_id: String(inClients.id), project_id: newProjectId, estimate_date: today, items: [{ name: 'Concept design', quantity: 1, unit: 'ls', unit_price: 100 }] })
  record('an estimate can be written for the new project at once', estimateOnIt.status === 201, `status=${estimateOnIt.status}`)
  const annex = await a.post('/api/books/projects', { client_id: String(inClients.id), name: 'Example Warehouse Annex' })
  record('a project is made for an existing client, with no rate and no account', annex.status === 201 && annex.json.account === null && annex.json.project.client_name === 'Example Client Five', `status=${annex.status}`)
  const countsBefore = [await countOf('projects'), await countOf('clients'), await countOf('books_accounts')].join()
  const both = await a.post('/api/books/projects', { client_id: String(inClients.id), new_client: { name: 'Example Client Six' }, name: 'Example Barn' })
  const neither = await a.post('/api/books/projects', { client_id: null, name: 'Example Barn' })
  const codeTaken = await a.post('/api/books/projects', { client_id: null, new_client: { name: 'Example Client Six' }, name: 'Example Barn', site_account: { code: '1150', name: 'Example Barn site money' } })
  const foreign = await a.post('/api/books/projects', { client_id: pb.clientId, name: 'Example Barn' })
  const badRate = await a.post('/api/books/projects', { client_id: String(inClients.id), name: 'Example Barn', fee_percent: 101 })
  record('a client and a new client together, neither, a used account code, another company\'s client and a rate above 100 are refused', [both, neither, codeTaken, foreign, badRate].every((res) => res.status === 400), [both, neither, codeTaken, foreign, badRate].map((res) => res.status).join('/'))
  record('a refused form leaves nothing behind', [await countOf('projects'), await countOf('clients'), await countOf('books_accounts')].join() === countsBefore)
  const forbiddenProject = await employee.client.post('/api/books/projects', { client_id: String(inClients.id), name: 'Example Barn' })
  record('an employee cannot add a project from Books', forbiddenProject.status === 403, `status=${forbiddenProject.status}`)

  await h.finish('VAT per line after the discount, the accepted status, invoice kinds with paid-before and written-off, the VAT number printed only with VAT, per-company number patterns that never renumber an existing document, and one form that links a new project and its client across the app.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
