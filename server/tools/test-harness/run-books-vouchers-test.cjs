// Books (FEAT-08), vouchers: zero production connection (see books-harness.cjs).
//
// Checks that saving a payment or receipt voucher also records its money in one step (and saves nothing when any
// part is wrong), that both parties must sign, that vouchers are numbered per company and per type, that a
// cancelled voucher reverses its entry, that the PDF, the WhatsApp message, the signatures and the photo come back
// only to the company that owns them, and that a voucher in a locked period cannot be made or cancelled.
//
// Usage (from the repo root):
//   node server/tools/test-harness/run-books-vouchers-test.cjs

const { startBooksHarness } = require('./books-harness.cjs')

// a 1x1 PNG: what a signature pad sends, at its smallest
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PNG = `data:image/png;base64,${PNG_BASE64}`

async function main() {
  const h = await startBooksHarness('books-vouchers')
  const { db, record, today, pastMonth } = h

  const A = await h.seedCompany('Example Studio A')
  const B = await h.seedCompany('Example Studio B')
  const a = A.admin
  const { acc, cat } = await h.seedChart(a)
  const chartB = await h.seedChart(B.admin)
  const p1 = await h.seedProject(A.orgId, 'Example Client One', 'Example Villa', 10)
  const supplier = String((await db.query('insert into suppliers (name, organization_id) values ($1, $2) returning id', ['Example Supplier', A.orgId])).rows[0].id)
  const signer = String(
    (await db.query('insert into document_signers (organization_id, display_name, mime_type, image) values ($1, $2, $3, $4) returning id', [A.orgId, 'Example Partner', 'image/png', Buffer.from(PNG_BASE64, 'base64')])).rows[0].id
  )
  const emptySigner = String((await db.query('insert into document_signers (organization_id, display_name) values ($1, $2) returning id', [A.orgId, 'Example Unsigned'])).rows[0].id)
  const signerB = String(
    (await db.query('insert into document_signers (organization_id, display_name, mime_type, image) values ($1, $2, $3, $4) returning id', [B.orgId, 'Other Partner', 'image/png', Buffer.from(PNG_BASE64, 'base64')])).rows[0].id
  )

  const payment = (extra = {}) => ({
    voucher_type: 'payment',
    entry_date: today,
    money_account_id: acc.safe,
    category_id: cat.rent,
    party_name: 'Example Landlord',
    party_phone: '+961 70 000 000',
    service: 'Office rent',
    items: [
      { description: 'Rent', amount: 400.1 },
      { description: 'Parking', amount: 50.2 },
    ],
    other_party_signature: PNG,
    company_signer_id: signer,
    ...extra,
  })
  const count = async (table) => Number((await db.query(`select count(*)::int as n from ${table} where organization_id = $1`, [A.orgId])).rows[0].n)
  const balanceOf = async (id) => (await a.get('/api/books/accounts')).json.find((x) => x.id === id).balance

  // ---- a payment voucher ----
  const v1 = await a.post('/api/books/vouchers', payment())
  record('a payment voucher is saved', v1.status === 201, `status=${v1.status} ${JSON.stringify(v1.json?.error ?? '')}`)
  record('it gets the first number of its series', v1.json.voucher_number === 'PV-0001', v1.json.voucher_number)
  record('its amount is the sum of its items, to the cent', v1.json.amount === '450.30', v1.json.amount)
  record('both parties are on it', v1.json.other_party_signed_by === 'Example Landlord' && v1.json.company_signed_by === 'Example Partner')
  const e1 = (await a.get(`/api/books/entries/${v1.json.entry_id}`)).json
  record(
    'saving the voucher recorded the money: one balanced money-out entry',
    e1.kind === 'money_out' && e1.amount === '450.30' && e1.lines.length === 2 && e1.lines.some((l) => l.account_id === acc.rent && l.debit === '450.30') && e1.lines.some((l) => l.account_id === acc.safe && l.credit === '450.30'),
    JSON.stringify(e1.lines.map((l) => [l.account_code, l.debit, l.credit]))
  )
  record('the entry points back to its voucher', e1.voucher && e1.voucher.voucher_number === 'PV-0001' && e1.external_ref === 'PV-0001')
  record('the safe went down by the voucher', (await balanceOf(acc.safe)) === '-450.30', await balanceOf(acc.safe))

  // ---- a receipt voucher that pays a fee ----
  const v2 = await a.post('/api/books/vouchers', {
    voucher_type: 'receipt',
    entry_date: today,
    money_account_id: acc.bank,
    category_id: cat.designFee,
    project_id: p1.projectId,
    client_id: p1.clientId,
    party_name: 'Example Client One',
    items: [{ description: 'Design fee, first part', amount: 1000 }],
    other_party_signature: PNG,
    company_signature: PNG,
    company_signer_name: 'Example Admin',
  })
  record('a receipt voucher is saved with its own series', v2.status === 201 && v2.json.voucher_number === 'RV-0001', `status=${v2.status} ${v2.json?.voucher_number} ${JSON.stringify(v2.json?.error ?? '')}`)
  const e2 = (await a.get(`/api/books/entries/${v2.json.entry_id}`)).json
  record('it is a money-in entry that also saved the payment once', e2.kind === 'money_in' && e2.payment_id !== null && (await count('payments')) === 1)
  record('the company can sign on the pad instead of a stored signature', v2.json.company_signed_by === 'Example Admin')
  const v3 = await a.post('/api/books/vouchers', payment({ supplier_id: supplier, party_name: 'Example Supplier', category_id: cat.subConsultants, items: [{ description: 'Survey', amount: 200 }] }))
  record('numbers go up one by one per type', v3.status === 201 && v3.json.voucher_number === 'PV-0002', v3.json?.voucher_number)

  // ---- nothing is saved when any part is wrong ----
  const before = { vouchers: await count('books_vouchers'), entries: await count('books_entries'), payments: await count('payments') }
  const refused = async (name, body, status = 400) => {
    const res = await a.post('/api/books/vouchers', body)
    record(name, res.status === status, `status=${res.status} ${JSON.stringify(res.json?.error ?? '')}`)
  }
  const { other_party_signature: _drop, ...unsigned } = payment()
  await refused('a voucher the other party did not sign is refused', unsigned)
  await refused('a voucher the company did not sign is refused', payment({ company_signer_id: null }))
  await refused('a signature that is not a drawn image is refused', payment({ other_party_signature: 'data:image/png;base64,' + Buffer.from('this is not an image at all').toString('base64') }))
  await refused('a pad signature for the company needs a name', payment({ company_signer_id: null, company_signature: PNG }))
  await refused('a stored signer with no image is refused', payment({ company_signer_id: emptySigner }))
  await refused("another company's stored signer is refused", payment({ company_signer_id: signerB }))
  await refused('a voucher with no items is refused', payment({ items: [] }))
  await refused('an item of zero is refused', payment({ items: [{ description: 'Nothing', amount: 0 }] }))
  await refused('a payment voucher with a money-in category is refused', payment({ category_id: cat.designFee, project_id: p1.projectId }))
  await refused("another company's account is refused", payment({ money_account_id: chartB.acc.safe }))
  await refused('a date in the future is refused', payment({ entry_date: '2999-01-01' }))
  const after = { vouchers: await count('books_vouchers'), entries: await count('books_entries'), payments: await count('payments') }
  record('none of the refused vouchers left a voucher, an entry or a payment behind', JSON.stringify(before) === JSON.stringify(after), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`)

  // ---- reading it back ----
  const list = await a.get('/api/books/vouchers')
  record('the list shows the vouchers, newest first', list.status === 200 && list.json.length === 3 && list.json[0].voucher_number === 'PV-0002')
  const onlyReceipts = await a.get('/api/books/vouchers?voucher_type=receipt')
  record('the list can be narrowed to one type', onlyReceipts.json.length === 1 && onlyReceipts.json[0].voucher_number === 'RV-0001')
  const sig = await a.get(`/api/books/vouchers/${v1.json.id}/signatures/other_party`)
  record('a signature comes back as the image that was drawn', sig.status === 200 && sig.type.includes('image/png') && sig.buffer.equals(Buffer.from(PNG_BASE64, 'base64')))
  await db.query("update document_signers set image = $1 where id = $2", [Buffer.from('changed later'), signer])
  const companySig = await a.get(`/api/books/vouchers/${v1.json.id}/signatures/company`)
  record('the voucher keeps the stored signature as it was when signed', companySig.status === 200 && companySig.buffer.equals(Buffer.from(PNG_BASE64, 'base64')))

  const share = await a.get(`/api/books/vouchers/${v1.json.id}/share`)
  record(
    'the WhatsApp link opens the other party with the voucher typed in',
    share.status === 200 && share.json.url.startsWith('https://wa.me/96170000000?text=') && share.json.message.includes('PV-0001') && share.json.message.includes('450.30'),
    share.json?.url
  )
  const shareNoPhone = await a.get(`/api/books/vouchers/${v2.json.id}/share`)
  record('with no phone number the link lets the admin choose the chat', shareNoPhone.json.url.startsWith('https://wa.me/?text='))

  const pdf = await a.get(`/api/books/vouchers/${v1.json.id}/pdf`)
  if (pdf.status === 500 && /Edge or Google Chrome/.test(pdf.json?.error ?? '')) {
    h.log('SKIP - the PDF check needs Edge or Chrome on this machine')
  } else {
    record('the voucher prints as a PDF', pdf.status === 200 && pdf.type.includes('application/pdf') && pdf.buffer.subarray(0, 4).toString() === '%PDF' && pdf.buffer.length > 1000, `status=${pdf.status} bytes=${pdf.buffer?.length}`)
  }

  // ---- the photo of the paper ----
  const photoBytes = Buffer.concat([Buffer.from(PNG_BASE64, 'base64'), Buffer.alloc(8)])
  const notAPhoto = await a.upload(`/api/books/vouchers/${v1.json.id}/photo`, Buffer.from('just some text, not a photo'), 'image/png')
  record('a file that is not a photo or PDF is refused', notAPhoto.status === 400, `status=${notAPhoto.status}`)
  const photo = await a.upload(`/api/books/vouchers/${v1.json.id}/photo`, photoBytes, 'image/png')
  record('a photo of the paper can be attached', photo.status === 201 && photo.json.has_photo === true, `status=${photo.status}`)
  const photoBack = await a.get(`/api/books/vouchers/${v1.json.id}/photo`)
  record('the photo comes back unchanged', photoBack.status === 200 && photoBack.buffer.equals(photoBytes))
  const photoAgain = await a.upload(`/api/books/vouchers/${v1.json.id}/photo`, photoBytes, 'image/png')
  record('the photo is saved once and never replaced', photoAgain.status === 400, `status=${photoAgain.status}`)
  const reader = await a.upload('/api/books/reader', photoBytes, 'image/png')
  record('the receipt reader stays off until the company switches it on', reader.status === 403, `status=${reader.status}`)
  await db.query('update organizations set site_accounts_reader_enabled = true where id = $1', [A.orgId])
  const readerNoKey = await a.upload('/api/books/reader', photoBytes, 'image/png')
  record('with the switch on, the photo goes to the existing reader (not set up in a test)', readerNoKey.status === 503, `status=${readerNoKey.status}`)

  // ---- the database itself keeps a voucher as it was signed ----
  const tryDb = async (sql, params) => {
    try {
      await db.query(sql, params)
      return 'allowed'
    } catch (err) {
      return String(err.message)
    }
  }
  record('the database refuses to change a saved voucher', (await tryDb("update books_vouchers set party_name = 'Someone else' where id = $1", [v1.json.id])).includes('BOOKS_IMMUTABLE'))
  record('the database refuses to change a voucher item', (await tryDb('update books_voucher_items set amount = 1 where voucher_id = $1', [v1.json.id])).includes('BOOKS_IMMUTABLE'))
  record('the database refuses to replace a signature', (await tryDb('delete from books_voucher_signatures where voucher_id = $1', [v1.json.id])).includes('BOOKS_IMMUTABLE'))
  record('the database refuses to delete a voucher photo', (await tryDb('delete from books_voucher_photos where voucher_id = $1', [v1.json.id])).includes('BOOKS_IMMUTABLE'))

  // ---- cancelling ----
  const noReason = await a.post(`/api/books/vouchers/${v3.json.id}/cancel`, {})
  record('cancelling needs a reason', noReason.status === 400, `status=${noReason.status}`)
  const bankBefore = await balanceOf(acc.safe)
  const cancelled = await a.post(`/api/books/vouchers/${v3.json.id}/cancel`, { reason: 'Written for the wrong supplier' })
  record('a voucher can be cancelled', cancelled.status === 200 && cancelled.json.cancelled === true && cancelled.json.cancel_reason === 'Written for the wrong supplier', `status=${cancelled.status}`)
  const e3 = (await a.get(`/api/books/entries/${v3.json.entry_id}`)).json
  record('cancelling reversed its entry and gave the money back', e3.reversed_at !== null && Math.round(Number(await balanceOf(acc.safe)) * 100) === Math.round(Number(bankBefore) * 100) + 20000, `${bankBefore} -> ${await balanceOf(acc.safe)}`)
  const cancelAgain = await a.post(`/api/books/vouchers/${v3.json.id}/cancel`, { reason: 'Again' })
  record('a cancelled voucher cannot be cancelled again', cancelAgain.status === 400, `status=${cancelAgain.status}`)
  const v4 = await a.post('/api/books/vouchers', payment())
  record('a cancelled number is never used again', v4.json.voucher_number === 'PV-0003', v4.json?.voucher_number)
  const reversedDirectly = await a.post(`/api/books/entries/${v4.json.entry_id}/reverse`, { reason: 'Reversed from the entries list' })
  record('reversing the entry cancels its voucher too', reversedDirectly.status === 200 && (await a.get(`/api/books/vouchers/${v4.json.id}`)).json.cancelled === true)
  const receiptCancel = await a.post(`/api/books/vouchers/${v2.json.id}/cancel`, { reason: 'Client paid by another way' })
  const paymentRow = (await db.query('select cancelled_at from payments where organization_id = $1', [A.orgId])).rows[0]
  record('cancelling a receipt voucher reverses the entry but leaves the payment to the Payments page', receiptCancel.status === 200 && paymentRow.cancelled_at === null)
  record('that payment is back on the "not yet in the books" list', (await a.get('/api/books/payments-to-post')).json.length === 1)

  // ---- locked periods ----
  const lastMonth = pastMonth(1).month
  const old = await a.post('/api/books/vouchers', payment({ entry_date: `${lastMonth}-10` }))
  record('a voucher can be dated last month while it is open', old.status === 201, `status=${old.status}`)
  const lock = await a.post(`/api/books/locks/${lastMonth}`, {})
  record('last month is locked', lock.status === 201, `status=${lock.status} ${JSON.stringify(lock.json?.error ?? '')}`)
  const intoLocked = await a.post('/api/books/vouchers', payment({ entry_date: `${lastMonth}-11` }))
  record('a voucher dated in a locked month is refused', intoLocked.status === 409, `status=${intoLocked.status}`)
  const cancelLocked = await a.post(`/api/books/vouchers/${old.json.id}/cancel`, { reason: 'Too late' })
  record('a voucher in a locked month cannot be cancelled', cancelLocked.status === 409 && (await a.get(`/api/books/vouchers/${old.json.id}`)).json.cancelled === false, `status=${cancelLocked.status}`)

  // ---- one company never sees another's vouchers ----
  const b = B.admin
  const foreign = [
    await b.get(`/api/books/vouchers/${v1.json.id}`),
    await b.get(`/api/books/vouchers/${v1.json.id}/pdf`),
    await b.get(`/api/books/vouchers/${v1.json.id}/share`),
    await b.get(`/api/books/vouchers/${v1.json.id}/signatures/company`),
    await b.get(`/api/books/vouchers/${v1.json.id}/photo`),
    await b.post(`/api/books/vouchers/${v1.json.id}/cancel`, { reason: 'Not mine' }),
    await b.upload(`/api/books/vouchers/${v2.json.id}/photo`, photoBytes, 'image/png'),
  ]
  record("another company gets 404 on every part of a voucher that isn't theirs", foreign.every((r) => r.status === 404), foreign.map((r) => r.status).join(','))
  record("another company's list is empty", (await b.get('/api/books/vouchers')).json.length === 0)
  const firstB = await b.post('/api/books/vouchers', { ...payment({ money_account_id: chartB.acc.safe, category_id: chartB.cat.rent, company_signer_id: signerB }) })
  record('each company has its own numbering', firstB.status === 201 && firstB.json.voucher_number === 'PV-0001', `${firstB.status} ${firstB.json?.voucher_number}`)
  record('the first voucher is untouched by all of the above', (await a.get(`/api/books/vouchers/${v1.json.id}`)).json.cancelled === false)

  await h.checkEveryEntryBalances()
  await h.finish('a voucher and its money are saved together or not at all, both parties sign, a cancelled voucher reverses its entry, and locked periods and other companies are refused.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
