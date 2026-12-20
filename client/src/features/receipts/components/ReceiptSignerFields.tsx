import type { DocumentSigner } from '../../signatures-and-stamps/document-signers-api'

type Props = {
  signers: DocumentSigner[]
  receiverName: string
  setReceiverName: (value: string) => void
  receiverEmail: string
  setReceiverEmail: (value: string) => void
  issuedBySignerId: string
  setIssuedBySignerId: (value: string) => void
  receivedBySignerId: string
  setReceivedBySignerId: (value: string) => void
}

// The fields every "Record Payment" form needs to also create a receipt for it: who the money was
// received from, and the two signers who sign the receipt. Shared by the invoice page and the Payments
// page so both pick signers from the same active list (see useRecordPaymentReceipt).
function ReceiptSignerFields({
  signers,
  receiverName,
  setReceiverName,
  receiverEmail,
  setReceiverEmail,
  issuedBySignerId,
  setIssuedBySignerId,
  receivedBySignerId,
  setReceivedBySignerId,
}: Props) {
  return (
    <>
      <label className="form-field">
        Received From
        <input value={receiverName} onChange={(e) => setReceiverName(e.target.value)} placeholder="e.g. John Doe" />
      </label>
      <label className="form-field">
        Receiver Email (optional)
        <input
          type="email"
          value={receiverEmail}
          onChange={(e) => setReceiverEmail(e.target.value)}
          placeholder="Prefills the receipt email"
        />
      </label>
      <label className="form-field">
        Issued By
        <select value={issuedBySignerId} onChange={(e) => setIssuedBySignerId(e.target.value)}>
          <option value="">Choose a signer</option>
          {signers.map((signer) => (
            <option key={signer.id} value={signer.id}>
              {signer.display_name}
            </option>
          ))}
        </select>
      </label>
      <label className="form-field">
        Received By
        <select value={receivedBySignerId} onChange={(e) => setReceivedBySignerId(e.target.value)}>
          <option value="">Choose a signer</option>
          {signers.map((signer) => (
            <option key={signer.id} value={signer.id}>
              {signer.display_name}
            </option>
          ))}
        </select>
      </label>
    </>
  )
}

export default ReceiptSignerFields
