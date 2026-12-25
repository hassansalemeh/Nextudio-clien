import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, booksPost } from '../api'
import styles from '../Books.module.css'
import paper from '../Papers.module.css'
import { money } from '../format'
import { feePaperPdf, saveFile } from '../paperPdf'
import { fileWords, m2, r2 } from '../papers'
import type { FeeDoc, PaperCompany } from '../papers'
import type { BooksData } from '../types'
import { FeePaperView } from './PaperView'

// What the server keeps of a project's fees: every fee line, what was moved to Nextudio, the official fee invoices
type FeeCard = {
  project_id: string
  project_name: string
  client_name: string
  percent: number
  start: string | null
  lines: { date: string; on_site_cost: boolean; description: string; base_amount: number; percent: number; paid_to: string; amount: number; taken: boolean }[]
  moves: { date: string; amount: number }[]
  officials: { invoice_id: string; number: string; from: string | null; to: string | null; amount: number }[]
  next_number: string
}

const sum = (rows: { amount: number }[]) => r2(rows.reduce((total, row) => total + row.amount, 0))

// how a fee line reads on the invoice
function wordsOf(line: FeeCard['lines'][number]) {
  if (line.on_site_cost) return `${line.percent}% on site cost ${money(line.base_amount)}${line.paid_to ? ' paid to ' + line.paid_to : ''}`
  if (!line.taken) return line.description
  // a transfer saved without words of its own carries the name of its kind: that is not repeated
  const own = /fee taken from site money/i.test(line.description) ? '' : line.description
  return 'Fee taken from site money' + (own ? ' · ' + own : '')
}

// The fee invoice of a project account: the automatic fees on its site costs, as the invoice they make. It is
// cumulative: fees before the dates picked, fees in them, what was already paid to Nextudio, and what is due.
// "Make it official" saves it under the next invoice number; "Pay it" opens the transfer that moves the money.
function FeeInvoiceCard({ data, company, version, onOfficial }: { data: BooksData; company: PaperCompany; version: number; onOfficial: () => Promise<void> | void }) {
  const navigate = useNavigate()
  const today = localDateString()
  const accounts = data.accounts.filter((account) => account.kind === 'money' && account.project_id !== null && account.is_active).sort((a, b) => Number(a.id) - Number(b.id))
  const accountKey = accounts.map((account) => account.project_id).join(',')
  const cards = useLoadData(
    async () => {
      const ids = [...new Set(accounts.map((account) => String(account.project_id)))]
      const loaded = await Promise.all(ids.map((id) => booksGet<FeeCard>(`/papers/fee-card/${id}`, 'Could not load the fees.')))
      return new Map(loaded.map((card) => [card.project_id, card]))
    },
    [accountKey, version],
    'Could not load the fees.'
  )
  const [accountId, setAccountId] = useState('')
  const [fromDay, setFromDay] = useState('')
  const [toDay, setToDay] = useState('')
  const [discountTyped, setDiscountTyped] = useState(0)
  const [message, setMessage] = useState('')

  // only the project accounts that charge a fee, or that were charged one
  const charging = accounts.filter((account) => {
    const card = cards.data?.get(String(account.project_id))
    return card !== undefined && (card.percent > 0 || card.lines.some((line) => !line.taken))
  })
  const account = charging.find((candidate) => candidate.id === accountId) ?? charging[0]
  const card = account ? cards.data?.get(String(account.project_id)) : undefined
  if (!account || !card) return null

  // the invoice starts on the first day after the closed books; without them, on the first day of this month
  const from = fromDay || card.start || `${today.slice(0, 7)}-01`
  const to = toDay || today
  const all = card.lines.map((line) => ({ date: line.date, description: wordsOf(line), amount: line.amount, taken: line.taken }))
  const lines = all.filter((line) => line.date >= from && line.date <= to)
  const before = sum(all.filter((line) => line.date < from))
  const now = sum(lines)
  // already paid to Nextudio: the fees taken straight from site money, and the earned fees moved
  const moved = r2(sum(all.filter((line) => line.taken && line.date <= to)) + sum(card.moves.filter((move) => move.date <= to)))
  const official = card.officials.find((candidate) => candidate.from === from && candidate.to === to)
  const gross = r2(before + now - moved)
  const discount = official ? 0 : Math.min(Math.max(0, r2(discountTyped)), Math.max(0, gross))
  const due = r2(gross - discount)
  const number = official ? official.number : card.next_number
  const doc: FeeDoc = { number, account: account.name, client: card.client_name, percent: card.percent, from, to, today, lines, before, now, total: r2(before + now), moved, discount, due }

  async function makeOfficial() {
    if (official) return setMessage('Already saved.')
    try {
      await booksPost(`/papers/fee-card/${card!.project_id}/official`, { from, to, discount }, 'try again')
      setDiscountTyped(0)
      await Promise.all([cards.reload(), data.reload(), onOfficial()])
      setMessage('Saved as an official invoice. Pay it with the button when the money moves.')
    } catch (err) {
      setMessage('Could not save: ' + getErrorMessage(err, 'try again'))
    }
  }

  async function savePdf() {
    setMessage('Making the PDF…')
    try {
      saveFile(`${number} ${fileWords(account!.name)}.pdf`, await feePaperPdf(doc, company))
      setMessage('PDF saved.')
    } catch {
      setMessage("Couldn't make the PDF here.")
    }
  }

  // the Transfers page opens with the move filled in: from the project account to Nextudio's safe
  const pay = () => navigate(`/books/transfers?kind=move_fees&from=${account.id}&amount=${due}&description=${encodeURIComponent('Fee invoice ' + number)}`)

  return (
    <div className="card" data-fee-invoice>
      <h2>Contracting fee invoice</h2>
      <p className="stat-note">During the month, preview it any time. At month end press Make it official, then Pay it to move the money from the project account to Nextudio. Pick a project and dates. The invoice adds up the automatic fees on every site cost, and it is cumulative: it shows the fees before these dates, this period, the total to date, what was already paid to Nextudio, and what is due now. The preview updates live.</p>
      <form className={styles.form} onSubmit={(e) => e.preventDefault()}>
        <label>
          Project account
          <select value={account.id} onChange={(e) => { setAccountId(e.target.value); setDiscountTyped(0); setMessage('') }}>
            {charging.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name} ({cards.data?.get(String(candidate.project_id))?.percent ?? 0}%)</option>)}
          </select>
        </label>
        <label>From<input type="date" value={from} onChange={(e) => setFromDay(e.target.value)} /></label>
        <label>To<input type="date" placeholder="today" value={toDay} onChange={(e) => setToDay(e.target.value)} /></label>
        {!official && (
          <>
            <label>Discount (USD)<input type="number" step="0.01" min="0" placeholder="0.00" value={discount || ''} onChange={(e) => setDiscountTyped(Math.max(0, Number(e.target.value) || 0))} /></label>
            <button type="button" className="btn-sm btn-ghost" onClick={() => setDiscountTyped(r2(gross - Math.floor(gross / 5 + 1e-9) * 5))}>Round down to $5</button>
          </>
        )}
      </form>
      <div className={styles.actions}>
        <button type="button" className="btn-primary" onClick={savePdf}>Save invoice as PDF</button>
        {official ? <span className={styles.pill} data-official>Official invoice {number} saved · {m2(official.amount)}</span> : <button type="button" className="btn-primary btn-ghost" disabled={!(due > 0.004)} onClick={makeOfficial}>Make it official (save {number})</button>}
        <button type="button" className="btn-primary btn-ghost" disabled={!(due > 0.004)} onClick={pay}>Pay it: move {m2(due)} from {account.name} to Nextudio</button>
        <span className="stat-note" role="status" data-fee-message>{message}</span>
      </div>
      <div className={paper.ivStp}><FeePaperView doc={doc} company={company} /></div>
    </div>
  )
}

export default FeeInvoiceCard
