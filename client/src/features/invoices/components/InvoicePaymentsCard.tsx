import Spinner from '../../../shared/components/Spinner'
import EmptyState from '../../../shared/components/EmptyState'
import PaymentReceiptSuccessPanel from '../../receipts/components/PaymentReceiptSuccessPanel'
import ReceiptSignerFields from '../../receipts/components/ReceiptSignerFields'
import type { useRecordPaymentReceipt } from '../../receipts/hooks/useRecordPaymentReceipt'
import { METHODS, METHOD_LABELS } from '../constants'
import type { InvoiceDetail } from '../types'

type Props = {
  invoice: InvoiceDetail
  money: (value: number | string) => string
  paymentDate: string
  setPaymentDate: (value: string) => void
  amount: string
  setAmount: (value: string) => void
  method: string
  setMethod: (value: string) => void
  reason: string
  setReason: (value: string) => void
  reference: string
  setReference: (value: string) => void
  paymentError: string
  saving: boolean
  recordPayment: (event: React.FormEvent) => void
  paymentReceipt: ReturnType<typeof useRecordPaymentReceipt>
  onSendReceiptEmail: () => void
  onDismissReceipt: () => void
}

function InvoicePaymentsCard({
  invoice,
  money,
  paymentDate,
  setPaymentDate,
  amount,
  setAmount,
  method,
  setMethod,
  reason,
  setReason,
  reference,
  setReference,
  paymentError,
  saving,
  recordPayment,
  paymentReceipt,
  onSendReceiptEmail,
  onDismissReceipt,
}: Props) {
  return (
    <div className="card">
      <h2>Payments</h2>
      {invoice.payments.length === 0 ? (
        <EmptyState message="No payments recorded yet." />
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Reason</th>
              <th>Method</th>
              <th>Reference / Note</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {invoice.payments.map((payment) => (
              <tr key={payment.id} className={payment.cancelled_at ? 'row-cancelled' : undefined}>
                <td data-label="Date">{payment.payment_date}</td>
                <td data-label="Reason">
                  {payment.reason}
                  {payment.cancelled_at && (
                    <span className="status-badge status-rejected" title={payment.cancel_reason ?? ''}>
                      Cancelled
                    </span>
                  )}
                </td>
                <td data-label="Method">{payment.method ? (METHOD_LABELS[payment.method] ?? payment.method) : '—'}</td>
                <td data-label="Reference / Note">{payment.reference || '—'}</td>
                <td data-label="Amount" className="num">{money(payment.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {paymentReceipt.createdReceipt ? (
        <div style={{ marginTop: '1.25rem' }}>
          <PaymentReceiptSuccessPanel receipt={paymentReceipt.createdReceipt} onSendEmail={onSendReceiptEmail} onDone={onDismissReceipt} />
        </div>
      ) : invoice.amount_due > 0 ? (
        <form onSubmit={recordPayment} noValidate style={{ marginTop: '1.25rem' }}>
          <h2>Record Payment</h2>
          <p className="empty-state">Recording a payment creates its receipt in the same step.</p>
          <div className="form-grid">
            <label className="form-field">
              Payment Date
              <input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
            </label>
            <label className="form-field">
              Amount
              <input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </label>
            <label className="form-field">
              Reason
              <input value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
            <label className="form-field">
              Payment Method (optional)
              <select value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="">Not specified</option>
                {METHODS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              Reference / Note (optional)
              <input value={reference} onChange={(e) => setReference(e.target.value)} />
            </label>
            <ReceiptSignerFields
              signers={paymentReceipt.signers}
              receiverName={paymentReceipt.receiverName}
              setReceiverName={paymentReceipt.setReceiverName}
              receiverEmail={paymentReceipt.receiverEmail}
              setReceiverEmail={paymentReceipt.setReceiverEmail}
              issuedBySignerId={paymentReceipt.issuedBySignerId}
              setIssuedBySignerId={paymentReceipt.setIssuedBySignerId}
              receivedBySignerId={paymentReceipt.receivedBySignerId}
              setReceivedBySignerId={paymentReceipt.setReceivedBySignerId}
            />
          </div>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving && <Spinner />} Record Payment
          </button>
          {paymentError && <p className="error-message">{paymentError}</p>}
          <p className="empty-state">Payments are recorded once: they also appear on the Payments page and on the project.</p>
        </form>
      ) : (
        <p className="empty-state">This invoice is fully paid.</p>
      )}
    </div>
  )
}

export default InvoicePaymentsCard
