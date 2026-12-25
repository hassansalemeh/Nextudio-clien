import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import PageLoader from '../../../shared/components/PageLoader'
import { useLoadData } from '../../../shared/hooks/useLoadData'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksBlob, booksGet } from '../api'
import styles from '../Books.module.css'
import { dayShort, money } from '../format'
import { whatsappNumber } from '../moneyAccounts'
import type { BooksData, CompanyDetails, Entry, Voucher } from '../types'
import ReceiptPaper from './ReceiptPaper'
import VoucherForm from './VoucherForm'
import type { Prefill } from './VoucherForm'

const MOVES: Entry['kind'][] = ['transfer', 'fee_from_site', 'fee_move']

// how the money of a saved receipt moved, in the words the paper uses
function wayOf(voucher: Voucher) {
  const name = voucher.money_account_name ?? ''
  if (voucher.money_account_type === 'cash') return voucher.money_account_is_safe ? 'cash' : `cash (${name.toLowerCase()})`
  if (voucher.money_account_type === 'bank') return `bank transfer (${name})`
  if (voucher.money_account_type === 'card') return 'internet card'
  return name || 'cash'
}

// The form filled in for lines that are already in the books ("Make receipt", or one combined receipt)
function prefillFrom(entries: Entry[]): Prefill {
  const sorted = [...entries].sort((a, b) => a.entry_date.localeCompare(b.entry_date))
  const last = sorted[sorted.length - 1]
  const transfer = MOVES.includes(last.kind)
  const lines = sorted.flatMap((entry) => entry.lines.filter((line) => line.account_kind === 'money'))
  const from = lines.find((line) => Number(line.credit) > 0)
  const to = lines.find((line) => Number(line.debit) > 0)
  // a move the imported books hold as one line may be several entries here: its amount is said once
  const total = transfer ? Number(last.amount) : sorted.reduce((sum, entry) => sum + Math.round(Number(entry.amount) * 100), 0) / 100
  const type = (entry: Entry) => entry.source_type ?? entry.source_label ?? entry.category_name ?? ''
  const combined = transfer ? 1 : sorted.length
  return {
    entryIds: sorted.map((entry) => entry.id),
    kind: last.kind === 'money_in' ? 'in' : 'out',
    transfer,
    date: last.entry_date,
    projectId: last.project_id,
    // of a move: who it was for, else the account the money arrived in
    party: transfer ? (last.who || to?.account_name || '') : (last.who ?? ''),
    accountId: (transfer ? from ?? to : lines[0])?.account_id ?? null,
    categoryId: transfer ? null : last.category_id,
    categoryName: transfer ? null : last.category_name,
    typeName: transfer ? null : type(last),
    items: combined > 1
      ? sorted.map((entry) => ({ description: `${dayShort(entry.entry_date)} · ${entry.description || type(entry) || 'Payment'}`, amount: String(Number(entry.amount)) }))
      : [{ description: last.description || type(last), amount: String(total) }],
    total,
    combined,
    dates: sorted.map((entry) => entry.entry_date),
    imported: Boolean(last.source_part === 'history'),
  }
}

function download(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

const dataUrlOf = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

type Note = { text: string; link?: string }
const SEND_NOTE = 'Send on WhatsApp makes a JPEG of this receipt. On a phone the share menu opens: pick WhatsApp. On a computer the image is copied and WhatsApp opens to the number on the receipt: press Ctrl+V in the chat, then send. Nothing is saved.'

// A saved receipt as it reads, with its PDF, its JPEG and the way to send it on WhatsApp
function SavedReceipt({ voucher, company, onNew }: { voucher: Voucher; company: CompanyDetails | null; onNew: () => void }) {
  const [signatures, setSignatures] = useState<{ other: string | null; company: string | null }>({ other: null, company: null })
  const [note, setNote] = useState<Note>({ text: SEND_NOTE })
  const inn = voucher.voucher_type === 'receipt'
  const fileBase = `${voucher.voucher_number} ${voucher.party_name}`.replace(/[\\/:*?"<>|]+/g, ' ').trim()

  useEffect(() => {
    let current = true
    const load = async (party: string, signed: string | null) => {
      if (!signed) return null
      // as a picture address that holds the picture itself: the app shows no picture from a blob address
      return dataUrlOf(await booksBlob(`/vouchers/${voucher.id}/signatures/${party}`))
    }
    Promise.all([load('other_party', voucher.other_party_signed_by).catch(() => null), load('company', voucher.company_signed_by).catch(() => null)]).then(([other, mine]) => current && setSignatures({ other, company: mine }))
    return () => {
      current = false

    }
  }, [voucher.id, voucher.other_party_signed_by, voucher.company_signed_by])

  async function savePdf() {
    try {
      download(await booksBlob(`/vouchers/${voucher.id}/pdf`), `${fileBase}.pdf`)
      setNote({ text: 'PDF saved.' })
    } catch (err) {
      setNote({ text: getErrorMessage(err, "Couldn't make the PDF here.") })
    }
  }

  async function saveJpeg() {
    setNote({ text: 'Making the JPEG…' })
    try {
      download(await booksBlob(`/vouchers/${voucher.id}/jpeg`), `${fileBase}.jpg`)
      setNote({ text: 'JPEG saved.' })
    } catch (err) {
      setNote({ text: getErrorMessage(err, "Couldn't make the image here.") })
    }
  }

  // On a phone the picture goes to the share menu. On a computer it is copied, and WhatsApp opens to the number
  // on the receipt with the words typed in.
  async function send() {
    setNote({ text: 'Making the JPEG…' })
    let blob: Blob
    try {
      blob = await booksBlob(`/vouchers/${voucher.id}/jpeg`)
    } catch (err) {
      return setNote({ text: getErrorMessage(err, "Couldn't make the image here.") })
    }
    const text = `Nextudio ${inn ? 'receipt' : 'payment voucher'} ${voucher.voucher_number}: ${money(voucher.amount)}`
    const file = new File([blob], `${fileBase}.jpg`, { type: 'image/jpeg' })
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], text })
        return setNote({ text: 'Sent to the share menu: pick WhatsApp and the chat.' })
      }
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return setNote({ text: 'Not sent.' })
    }
    let copied = false
    try {
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        const png = await new Promise<Blob | null>((resolve) => {
          const image = new Image()
          image.onload = () => {
            const canvas = document.createElement('canvas')
            canvas.width = image.width
            canvas.height = image.height
            canvas.getContext('2d')?.drawImage(image, 0, 0)
            canvas.toBlob(resolve, 'image/png')
          }
          image.onerror = () => resolve(null)
          dataUrlOf(blob).then((url) => { image.src = url }).catch(() => resolve(null))
        })
        if (png) {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
          copied = true
        }
      }
    } catch {
      // the picture could not be copied here: it is saved as a file instead
    }
    if (!copied) download(blob, `${fileBase}.jpg`)
    const link = `https://wa.me/${whatsappNumber(voucher.party_phone)}?text=${encodeURIComponent(text)}`
    if (copied) window.open(link, '_blank', 'noopener')
    setNote({ link, text: copied ? 'The image is ready: in the WhatsApp chat press Ctrl+V, then send.' : `JPEG saved (${fileBase}.jpg). In the WhatsApp chat, attach it, then send.` })
  }

  return (
    <>
      <h2>{voucher.voucher_number}</h2>
      <ReceiptPaper
        data={{ kind: inn ? 'in' : 'out', transfer: Boolean(voucher.is_transfer), number: voucher.voucher_number, date: voucher.entry_date, project: voucher.project_name ?? '', party: voucher.party_name, phone: voucher.party_phone ?? '', service: voucher.service ?? '', way: wayOf(voucher), items: voucher.items.map((item) => ({ description: item.description, amount: Number(item.amount) })), total: Number(voucher.amount), signerName: voucher.other_party_signed_by ?? '', cancelled: voucher.cancelled }}
        company={company}
        otherSignature={signatures.other}
        companySignature={signatures.company}
      />
      <div className={styles.acts}>
        <button type="button" className="btn-primary" onClick={savePdf}>Save as PDF</button>
        <button type="button" className="btn-primary" onClick={send}>Send on WhatsApp (JPEG)</button>
        <button type="button" className="btn-ghost" onClick={saveJpeg}>Save as JPEG</button>
        <button type="button" className="btn-ghost" onClick={onNew}>New receipt</button>
      </div>
      <p className="stat-note" data-receipt-send-note>
        {note.link && <><a className="btn-sm btn-primary" href={note.link} target="_blank" rel="noopener noreferrer">Open WhatsApp</a>{' '}</>}
        {note.text}
      </p>
    </>
  )
}

// Receipts: the form with the receipt as it will read beside it, then every receipt saved. A payment voucher
// (money out) and a receipt voucher (money in) are numbered, signed, and saved as a PDF or sent as a JPEG.
function VouchersTab({ data }: { data: BooksData }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const askedEntries = searchParams.get('entries')
  const askedShow = searchParams.get('show')
  const vouchers = useLoadData(() => booksGet<Voucher[]>('/vouchers'), [], 'Could not load the receipts.')
  const company = useLoadData(() => booksGet<CompanyDetails>('/company'), [], 'Could not load the company details.')
  const [prefill, setPrefill] = useState<Prefill | null>(null)
  const [shown, setShown] = useState<Voucher | null>(null)
  const [error, setError] = useState('')
  // a new form for each receipt: changing the key empties it
  const [formKey, setFormKey] = useState(0)

  // another screen asked for a receipt for lines already in the books, or to show one receipt
  useEffect(() => {
    let current = true
    if (askedEntries) {
      Promise.all(askedEntries.split(',').filter(Boolean).map((id) => booksGet<Entry>(`/entries/${id}`, 'Could not load the line.')))
        .then((entries) => {
          if (!current || entries.length === 0) return
          setPrefill(prefillFrom(entries))
          setShown(null)
          setFormKey((key) => key + 1)
        })
        .catch((err) => current && setError(getErrorMessage(err, 'Could not load the line.')))
    } else if (askedShow) {
      booksGet<Voucher>(`/vouchers/${askedShow}`, 'Could not load the receipt.').then((voucher) => current && setShown(voucher)).catch((err) => current && setError(getErrorMessage(err, 'Could not load the receipt.')))
    }
    return () => {
      current = false
    }
  }, [askedEntries, askedShow])

  async function saved(voucher: Voucher) {
    setShown(voucher)
    await Promise.all([vouchers.reload(), data.reload()])
  }

  function startNew() {
    setPrefill(null)
    setShown(null)
    setError('')
    setFormKey((key) => key + 1)
    if (askedEntries || askedShow) setSearchParams({}, { replace: true })
  }

  // newest number first
  const list = [...(vouchers.data ?? [])].sort((a, b) => b.voucher_number.localeCompare(a.voucher_number))
  const waiting = Boolean(askedEntries) && prefill === null && !error

  return (
    <>
      <h1>Receipts</h1>
      <p className={styles.sub}>Make a signed digital receipt for every payment out (payment voucher) and every payment in (receipt voucher). Saving it also records the money in the books.</p>
      {error && <p className="error-message">{error}</p>}
      {waiting ? <PageLoader label="Loading the line..." /> : (
        <VoucherForm key={formKey} data={data} company={company.data ?? null} prefill={prefill} shown={shown ? <SavedReceipt key={shown.id} voucher={shown} company={company.data ?? null} onNew={startNew} /> : null} onSaved={saved} />
      )}
      <div className="card">
        <h2>Saved receipts</h2>
        {vouchers.error && <p className="error-message">{vouchers.error}</p>}
        {vouchers.loading && !vouchers.data ? <PageLoader label="Loading receipts..." /> : list.length === 0 ? <p className="stat-note">No receipts yet.</p> : (
          <div className={styles.scroll}>
            <table className={`data-table ${styles.lines}`}>
              <thead><tr><th>No.</th><th>Date</th><th>Kind</th><th>Party</th><th>Project</th><th>Service</th><th className="num">Total</th><th>Signed</th><th></th></tr></thead>
              <tbody>
                {list.map((voucher) => (
                  <tr key={voucher.id} className={voucher.cancelled ? 'row-cancelled' : undefined}>
                    <td data-label="No.">{voucher.voucher_number}{voucher.cancelled && <> <span className={styles.pill} title={voucher.cancel_reason ?? ''}>Cancelled</span></>}</td>
                    <td data-label="Date">{voucher.entry_date}</td>
                    <td data-label="Kind">{voucher.voucher_type === 'receipt' ? 'Money in' : voucher.is_transfer ? 'Transfer' : 'Money out'}</td>
                    <td data-label="Party">{voucher.party_name}</td>
                    <td data-label="Project">{voucher.project_name ?? ''}</td>
                    <td data-label="Service">{voucher.service ?? ''}</td>
                    <td data-label="Total" className="num">{money(voucher.amount)}</td>
                    <td data-label="Signed">{voucher.other_party_signed_by ? 'Yes' : 'No'}</td>
                    <td data-label="Actions"><button type="button" className="btn-sm btn-ghost" onClick={() => { setShown(voucher); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>Open</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}

export default VouchersTab
