import { useCallback, useEffect, useState } from 'react'
import { cancelEntry, fetchStatement, receiptFileUrl, recordPayment } from '../api'
import { owedLabel } from '../balance'
import type { Statement, StatementEntry } from '../types'
import styles from '../SiteAccounts.module.css'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

const today = () => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

// '2026-12' -> 'December 2026'
function monthName(month: string) {
  const [year, number] = month.split('-').map(Number)
  return new Date(Date.UTC(year, number - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

// A balance as words: what is owed, or what was paid ahead
function balanceText(balance: string) {
  const value = Number(balance)
  return value < 0 ? `${usd.format(-value)} in advance` : usd.format(value)
}

// One supplier's statement of account: every bill and payment with the balance after each one, for the
// whole history or one month, and the place where a payment to them is recorded.
function SupplierStatementView({ supplierId, onBack }: { supplierId: string; onBack: () => void }) {
  const [statement, setStatement] = useState<Statement | null>(null)
  const [month, setMonth] = useState('')
  const [loadError, setLoadError] = useState('')
  const [paying, setPaying] = useState(false)
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today())
  const [note, setNote] = useState('')
  // the site whose money pays it: preselected when the supplier works on one site only
  const [paySite, setPaySite] = useState<string | null>(null)
  const [cancelTarget, setCancelTarget] = useState<StatementEntry | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const paySiteValue = paySite ?? (statement?.sites.length === 1 ? statement.sites[0].id : statement?.sites[0]?.id ?? '')

  const load = useCallback(async (forMonth: string) => {
    try {
      setStatement(await fetchStatement(supplierId, forMonth))
      setLoadError('')
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load the statement.')
    }
  }, [supplierId])

  useEffect(() => {
    load(month)
  }, [load, month])

  async function handlePay(event: React.FormEvent) {
    event.preventDefault()
    const value = Number(amount)
    if (amount === '' || Number.isNaN(value) || value <= 0) return setError('Enter the amount paid.')
    if (!date) return setError('Enter the date of the payment.')
    setError('')
    setBusy(true)
    try {
      await recordPayment(supplierId, { amount: value, payment_date: date, note, project_id: paySiteValue || null })
      setPaying(false)
      setAmount('')
      setNote('')
      setDate(today())
      await load(month)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record the payment.')
    } finally {
      setBusy(false)
    }
  }

  async function handleCancel(event: React.FormEvent) {
    event.preventDefault()
    if (!cancelTarget) return
    if (!reason.trim()) return setError('Say why it is being cancelled.')
    setError('')
    setBusy(true)
    try {
      // bought and paid at once: the receipt goes, and its payment with it. A payment saved with its
      // receipt is cancelled by the server along with it; one from the loaded history is cancelled here.
      await cancelEntry(cancelTarget.kind === 'payment' ? 'payment' : 'bill', cancelTarget.id, reason)
      if (cancelTarget.kind === 'paid' && !cancelTarget.with_bill && cancelTarget.payment_id) await cancelEntry('payment', cancelTarget.payment_id, reason)
      setCancelTarget(null)
      setReason('')
      await load(month)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel it.')
    } finally {
      setBusy(false)
    }
  }

  function startCancel(entry: StatementEntry) {
    setPaying(false)
    setError('')
    setReason('')
    setCancelTarget(entry)
  }

  if (!statement) {
    return (
      <>
        <button type="button" className={styles.textButton} onClick={onBack}>← All suppliers</button>
        {loadError ? <p className={styles.formError} role="alert">{loadError}</p> : <p className={styles.empty} role="status">Loading the statement...</p>}
      </>
    )
  }

  const { supplier } = statement
  const owed = owedLabel(supplier.owed)
  const owedNow = Number(supplier.owed)

  return (
    <>
      <button type="button" className={styles.textButton} onClick={onBack}>← All suppliers</button>

      <div className={styles.intro}>
        <div>
          <h1 className={styles.title}>{supplier.name}</h1>
          {(supplier.trade || supplier.phone) && <p className={styles.lead}>{[supplier.trade, supplier.phone].filter(Boolean).join(' · ')}</p>}
        </div>
        {!paying && (
          <button type="button" className={styles.scan} onClick={() => { setCancelTarget(null); setError(''); setPaying(true) }}>Record a payment</button>
        )}
      </div>

      <dl className={`${styles.facts} ${styles.supplierFacts}`}>
        <div>
          <dt>Billed</dt>
          <dd>{usd.format(Number(supplier.billed))}</dd>
        </div>
        <div>
          <dt>Paid</dt>
          <dd>{usd.format(Number(supplier.paid))}</dd>
        </div>
        <div className={styles[owed.tone]}>
          <dt>{owed.note}</dt>
          <dd>{owed.text}</dd>
        </div>
      </dl>

      {loadError && <p className={styles.formError} role="alert">{loadError}</p>}

      {paying && (
        <form className={styles.addSite} onSubmit={handlePay} noValidate>
          <h2 className={styles.panelTitle}>Payment to {supplier.name}</h2>
          <div className={styles.fieldRow}>
            <div className={styles.field}>
              <label htmlFor="payment-amount">Amount (USD)</label>
              <input id="payment-amount" type="number" min="0" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
              {owedNow > 0 && (
                <button type="button" className={styles.textButton} onClick={() => setAmount(String(owedNow))}>Everything owed ({usd.format(owedNow)})</button>
              )}
            </div>
            <label className={styles.field}>
              Date
              <input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
            </label>
          </div>
          {statement.sites.length > 0 && (
            <label className={styles.field}>
              Paid from which site's money?
              <select value={paySiteValue} onChange={(e) => setPaySite(e.target.value)}>
                {statement.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
                <option value="">Not from a site's money</option>
              </select>
            </label>
          )}
          <label className={styles.field}>
            Note (optional)
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. Second part, cash" />
          </label>
          {error && <p className={styles.formError} role="alert">{error}</p>}
          <div className={styles.formActions}>
            <button type="submit" className={styles.scan} disabled={busy}>{busy ? 'Saving...' : 'Save payment'}</button>
            <button type="button" className={styles.back} onClick={() => setPaying(false)} disabled={busy}>Cancel</button>
          </div>
        </form>
      )}

      {cancelTarget && (
        <form className={styles.addSite} onSubmit={handleCancel} noValidate>
          <h2 className={styles.panelTitle}>
            Cancel this {cancelTarget.kind === 'payment' ? 'payment' : 'receipt'} of {usd.format(Number(cancelTarget.amount))} from {cancelTarget.date}?
          </h2>
          <p className={styles.empty}>
            It stays in the statement, marked as cancelled, and stops counting.
            {cancelTarget.kind === 'paid' && ' It was paid on the spot: the payment is cancelled with it.'}
          </p>
          <label className={styles.field}>
            Why is it being cancelled?
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />
          </label>
          {error && <p className={styles.formError} role="alert">{error}</p>}
          <div className={styles.formActions}>
            <button type="submit" className={styles.scan} disabled={busy}>{busy ? 'Cancelling...' : 'Cancel it'}</button>
            <button type="button" className={styles.back} onClick={() => setCancelTarget(null)} disabled={busy}>Keep it</button>
          </div>
        </form>
      )}

      <div className={styles.statementHead}>
        <h2 className={styles.siteName}>Statement of account</h2>
        <label className={styles.field}>
          Period
          <select value={month} onChange={(e) => setMonth(e.target.value)}>
            <option value="">Whole history</option>
            {statement.months.map((value) => (
              <option key={value} value={value}>{monthName(value)}</option>
            ))}
          </select>
        </label>
      </div>

      {statement.entries.length === 0 && !statement.month ? (
        <p className={styles.placeholder}>Nothing yet. Bills appear here when a receipt names this supplier, and payments when you record them.</p>
      ) : (
        <table className={styles.statement}>
          <thead>
            <tr>
              <th>Date</th>
              <th>What</th>
              <th className={styles.num}>Bill</th>
              <th className={styles.num}>Payment</th>
              <th className={styles.num}>Balance</th>
              <th><span className={styles.srOnly}>Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {statement.month && (
              <tr className={styles.carryRow}>
                <td colSpan={4}>Owed at the start of {monthName(statement.month)}</td>
                <td className={styles.num} data-label="Balance">{balanceText(statement.opening_balance)}</td>
                <td></td>
              </tr>
            )}
            {statement.entries.map((entry) => (
              <tr key={`${entry.kind}-${entry.id}`} className={entry.cancelled_at ? styles.cancelledRow : undefined}>
                <td data-label="Date">{entry.date}</td>
                <td data-label="What">
                  {entry.kind !== 'payment' ? (
                    <>
                      <span>{entry.kind === 'paid' ? 'Bought and paid' : 'Bill'} · {entry.project_name} · {entry.division_name}</span>
                      {entry.kind === 'paid' && entry.paid_from && entry.paid_from !== entry.project_name && <span className={styles.divisionNote}>Paid from {entry.paid_from}</span>}
                      {entry.note && <span className={styles.divisionNote}>{entry.note}</span>}
                      {entry.reference && <span className={styles.divisionNote}>No. {entry.reference}</span>}
                      {entry.has_file && (
                        <a className={styles.textButton} href={receiptFileUrl(entry.id)} target="_blank" rel="noreferrer">View the receipt</a>
                      )}
                    </>
                  ) : (
                    <>
                      <span>Payment{entry.project_name ? ` · from ${entry.project_name}` : ''}{entry.with_bill ? ' · paid with the receipt' : ''}</span>
                      {entry.note && <span className={styles.divisionNote}>{entry.note}</span>}
                    </>
                  )}
                  {entry.cancelled_at && <span className={styles.cancelledTag}>Cancelled: {entry.cancel_reason}</span>}
                </td>
                <td className={styles.num} data-label="Bill">{entry.kind !== 'payment' ? usd.format(Number(entry.amount)) : ''}</td>
                {/* bought and paid at once: the amount is written once, so it cannot be read as paid twice */}
                <td className={styles.num} data-label="Payment">
                  {entry.kind === 'payment' ? usd.format(Number(entry.amount)) : entry.kind === 'paid' ? <span className={styles.divisionNote}>paid the same day</span> : ''}
                </td>
                <td className={styles.num} data-label="Balance">{entry.cancelled_at ? '' : balanceText(entry.balance)}</td>
                <td data-label="">
                  {/* a payment made with its receipt is cancelled through that receipt, not alone */}
                  {!entry.cancelled_at && (entry.kind !== 'payment' || !entry.with_bill) && (
                    <button type="button" className={styles.textButton} onClick={() => startCancel(entry)}>Cancel</button>
                  )}
                </td>
              </tr>
            ))}
            {statement.month && (
              <tr className={styles.carryRow}>
                <td colSpan={4}>Owed at the end of {monthName(statement.month)}</td>
                <td className={styles.num} data-label="Balance">{balanceText(statement.closing_balance)}</td>
                <td></td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </>
  )
}

export default SupplierStatementView
