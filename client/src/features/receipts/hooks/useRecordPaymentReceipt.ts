import { useEffect, useState } from 'react'
import { fetchSigners } from '../../signatures-and-stamps/document-signers-api'
import type { DocumentSigner } from '../../signatures-and-stamps/document-signers-api'
import { saveReceipt } from '../api'

export type RecordPaymentReceiptInput = {
  project_id: string
  invoice_id: string | null
  receipt_date: string
  amount: number
  reason: string
  method: string | null
  reference: string
}

export type CreatedReceipt = { id: string; receipt_number: string }

// Every new payment gets its receipt created in the same step: the business rule every "Record Payment"
// form in the app now follows (the invoice page, the Payments page), instead of posting to /api/payments
// directly. Shared here so both forms pick issued-by/received-by signers and a receiver the same way, and
// both show the same "receipt created" result (see PaymentReceiptSuccessPanel).
export function useRecordPaymentReceipt() {
  const [signers, setSigners] = useState<DocumentSigner[]>([])
  const [issuedBySignerId, setIssuedBySignerId] = useState('')
  const [receivedBySignerId, setReceivedBySignerId] = useState('')
  const [receiverName, setReceiverName] = useState('')
  const [receiverEmail, setReceiverEmail] = useState('')
  const [createdReceipt, setCreatedReceipt] = useState<CreatedReceipt | null>(null)

  useEffect(() => {
    fetchSigners()
      .then(setSigners)
      .catch(() => undefined)
  }, [])

  const activeSigners = signers.filter((signer) => signer.is_active)

  // Prefills the receiver's name/email (e.g. from the client the project/invoice belongs to) - only when
  // the admin hasn't already typed something there, same "never overwrite what was typed" rule the receipt
  // editor itself follows for its own client-picker prefill.
  function prefillReceiver(name: string, email: string | null) {
    setReceiverName((previous) => previous || name)
    setReceiverEmail((previous) => previous || email || '')
  }

  async function submit(input: RecordPaymentReceiptInput): Promise<string | null> {
    if (!receiverName.trim()) return 'Enter who the payment was received from.'
    if (!issuedBySignerId) return 'Choose who issued the receipt.'
    if (!receivedBySignerId) return 'Choose who received the payment.'

    try {
      const receipt = await saveReceipt(undefined, true, {
        receipt_date: input.receipt_date,
        project_id: input.project_id,
        invoice_id: input.invoice_id,
        receiver_name: receiverName,
        receiver_email: receiverEmail || null,
        amount: input.amount,
        reason: input.reason,
        method: input.method,
        reference: input.reference,
        issued_by_signer_id: issuedBySignerId,
        received_by_signer_id: receivedBySignerId,
        receipt_number: null,
      })
      setCreatedReceipt(receipt)
      return null
    } catch (err) {
      return err instanceof Error ? err.message : 'Could not record the payment.'
    }
  }

  // Clears everything, including the "receipt created" panel - called once the admin clicks "Done".
  function reset() {
    setCreatedReceipt(null)
    setReceiverName('')
    setReceiverEmail('')
    setIssuedBySignerId('')
    setReceivedBySignerId('')
  }

  return {
    signers: activeSigners,
    issuedBySignerId,
    setIssuedBySignerId,
    receivedBySignerId,
    setReceivedBySignerId,
    receiverName,
    setReceiverName,
    receiverEmail,
    setReceiverEmail,
    prefillReceiver,
    createdReceipt,
    submit,
    reset,
  }
}
