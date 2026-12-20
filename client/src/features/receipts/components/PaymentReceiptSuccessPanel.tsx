import { Link } from 'react-router-dom'
import type { CreatedReceipt } from '../hooks/useRecordPaymentReceipt'

type Props = {
  receipt: CreatedReceipt
  onSendEmail: () => void
  onDone: () => void
}

// Shown right after a "Record Payment" form creates its receipt: lets the admin download the PDF (the
// same preview/download page every other receipt uses) or send it by email, without leaving this page.
function PaymentReceiptSuccessPanel({ receipt, onSendEmail, onDone }: Props) {
  return (
    <div className="card entry-panel" role="status">
      <p className="doc-saved">
        Payment recorded, receipt <strong>{receipt.receipt_number}</strong> created.
      </p>
      <div className="edit-actions">
        <Link className="btn-sm btn-ghost" to={`/receipts/${receipt.id}/preview`} target="_blank" rel="noopener noreferrer">
          Download PDF
        </Link>
        <button type="button" className="btn-sm btn-ghost" onClick={onSendEmail}>
          Send by Email
        </button>
        <button type="button" className="btn-sm btn-solid" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  )
}

export default PaymentReceiptSuccessPanel
