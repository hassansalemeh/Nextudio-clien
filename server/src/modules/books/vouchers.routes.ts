import express from 'express'
import type { Express, NextFunction, Request, Response } from 'express'
import { allow, organizationIdOf } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { Role } from '../../shared'
import { MAX_RECEIPT_FILE_BYTES, RECEIPT_UPLOAD_TYPES } from '../site-accounts/site-accounts.files'
import { sendBooksError } from './books.errors'
import { booksEnabled } from './books.gate'
import { idParams, moveReplaceBody, reverseBody, savedSignatureBody, voucherBody, voucherForEntriesBody, voucherPartyParams, vouchersQuery } from './books.schemas'
import { attachPhoto, cancelVoucher, createVoucher, createVoucherForEntries, listVouchers, loadPhoto, loadSignature, loadVoucher, readPaper, receiptForm, replaceMove, saveSavedSignature, voucherJpeg, voucherPdf, voucherShare } from './vouchers.service'

// A photo or PDF arrives as the raw request body, not as JSON (the same way Site Accounts takes a receipt file)
const paperFileBody = express.raw({ type: RECEIPT_UPLOAD_TYPES, limit: MAX_RECEIPT_FILE_BYTES })
function paperFile(req: Request, res: Response, next: NextFunction) {
  paperFileBody(req, res, (err?: unknown) => {
    if (err && (err as { type?: string }).type === 'entity.too.large') {
      res.status(400).json({ error: 'The largest a photo or PDF can be is 10 MB' })
      return
    }
    next(err)
  })
}

function fileOf(req: Request, res: Response): Buffer | null {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    res.status(400).json({ error: 'Send the photo or PDF as the body of the request' })
    return null
  }
  return req.body
}

export function registerBooksVoucherRoutes(app: Express) {
  app.get('/api/books/vouchers', allow(Role.Admin), booksEnabled, validate({ query: vouchersQuery }), async (req, res) => {
    try {
      res.json(await listVouchers(organizationIdOf(req), req.query as unknown as { voucher_type: string | null; limit: number }))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the vouchers')
    }
  })

  // Saving a voucher also records its money, in the same step
  app.post('/api/books/vouchers', allow(Role.Admin), booksEnabled, validate({ body: voucherBody }), async (req, res) => {
    try {
      res.status(201).json(await createVoucher(organizationIdOf(req), req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the voucher')
    }
  })

  // "Make receipt" for lines already in the books: records no money
  app.post('/api/books/vouchers/for-entries', allow(Role.Admin), booksEnabled, validate({ body: voucherForEntriesBody }), async (req, res) => {
    try {
      res.status(201).json(await createVoucherForEntries(organizationIdOf(req), req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to make the receipt')
    }
  })

  // Reads a photo of a paper receipt to fill the voucher form. Saves nothing.
  app.post('/api/books/reader', allow(Role.Admin), booksEnabled, paperFile, async (req, res) => {
    try {
      const file = fileOf(req, res)
      if (!file) return
      res.json(await readPaper(organizationIdOf(req), file))
    } catch (err) {
      sendBooksError(res, err, 'Failed to read the photo')
    }
  })

  app.get('/api/books/vouchers/:id', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await loadVoucher(organizationIdOf(req), req.params.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the voucher')
    }
  })

  app.post('/api/books/vouchers/:id/cancel', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: reverseBody }), async (req, res) => {
    try {
      res.json(await cancelVoucher(organizationIdOf(req), req.params.id, req.user!.id, req.body.reason))
    } catch (err) {
      sendBooksError(res, err, 'Failed to cancel the voucher')
    }
  })

  app.get('/api/books/vouchers/:id/pdf', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      const { pdf, fileName } = await voucherPdf(organizationIdOf(req), req.params.id)
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `inline; filename="${fileName}"`)
      res.send(pdf)
    } catch (err) {
      sendBooksError(res, err, 'Failed to make the PDF')
    }
  })

  // The same paper as one picture (to send on WhatsApp or keep)
  app.get('/api/books/vouchers/:id/jpeg', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      const { jpeg, fileName } = await voucherJpeg(organizationIdOf(req), req.params.id)
      res.setHeader('Content-Type', 'image/jpeg')
      res.setHeader('Content-Disposition', `inline; filename="${fileName}"`)
      res.send(jpeg)
    } catch (err) {
      sendBooksError(res, err, 'Failed to make the JPEG')
    }
  })

  // What the receipt form shows before anything is typed: the next numbers, Nextudio's saved signature, the reader switch
  app.get('/api/books/receipt-form', allow(Role.Admin), booksEnabled, async (req, res) => {
    try {
      res.json(await receiptForm(organizationIdOf(req)))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the receipt form')
    }
  })

  // Nextudio's own signature, saved from the Receipts screen and filled in on every new receipt

  app.put('/api/books/signature', allow(Role.Admin), booksEnabled, validate({ body: savedSignatureBody }), async (req, res) => {
    try {
      res.json(await saveSavedSignature(organizationIdOf(req), req.body.image))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the signature')
    }
  })

  // Editing a transfer made in Books: the old move is reversed and the new one posted, together
  app.post('/api/books/entries/:id/replace-move', allow(Role.Admin), booksEnabled, validate({ params: idParams, body: moveReplaceBody }), async (req, res) => {
    try {
      res.json(await replaceMove(organizationIdOf(req), req.params.id, req.body, req.user!.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the changes')
    }
  })

  app.get('/api/books/vouchers/:id/share', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      res.json(await voucherShare(organizationIdOf(req), req.params.id))
    } catch (err) {
      sendBooksError(res, err, 'Failed to prepare the message')
    }
  })

  app.get('/api/books/vouchers/:id/signatures/:party', allow(Role.Admin), booksEnabled, validate({ params: voucherPartyParams }), async (req, res) => {
    try {
      const signature = await loadSignature(organizationIdOf(req), req.params.id, req.params.party)
      res.setHeader('Content-Type', signature.mime_type)
      res.setHeader('Cache-Control', 'private, max-age=3600')
      res.send(Buffer.from(signature.image))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the signature')
    }
  })

  app.get('/api/books/vouchers/:id/photo', allow(Role.Admin), booksEnabled, validate({ params: idParams }), async (req, res) => {
    try {
      const photo = await loadPhoto(organizationIdOf(req), req.params.id)
      res.setHeader('Content-Type', photo.mime_type)
      res.setHeader('Content-Disposition', 'inline')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.send(Buffer.from(photo.file))
    } catch (err) {
      sendBooksError(res, err, 'Failed to load the photo')
    }
  })

  app.post('/api/books/vouchers/:id/photo', allow(Role.Admin), booksEnabled, validate({ params: idParams }), paperFile, async (req, res) => {
    try {
      const file = fileOf(req, res)
      if (!file) return
      res.status(201).json(await attachPhoto(organizationIdOf(req), req.params.id, file))
    } catch (err) {
      sendBooksError(res, err, 'Failed to save the photo', 'This voucher already has its photo')
    }
  })
}
