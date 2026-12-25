import { useState } from 'react'
import { useLoadData } from '../../shared/hooks/useLoadData'
import { booksGet } from './api'
import { money } from './format'
import { paperJpeg, paperPdf, saveFile, sendJpeg } from './paperPdf'
import { companyOf, docOfPaper, fileWords } from './papers'
import type { Paper, PaperDefaults, PaperDoc } from './papers'
import type { CompanyDetails, CustomerRow } from './types'

type Kind = 'invoice' | 'estimate'
const pathOf = (kind: Kind) => (kind === 'estimate' ? '/papers/estimates' : '/papers/invoices')

// What the Invoices and Estimates screens share: the company as its papers print it, what a new paper starts
// with, the customers to pick from, and the buttons of a row (Preview, PDF, JPEG, WhatsApp, Edit).
export function usePapers(kind: Kind) {
  const companyDetails = useLoadData(() => booksGet<CompanyDetails & { vat_rate?: number }>('/company', 'Could not load the company details.'), [], 'Could not load the company details.')
  const defaults = useLoadData(() => booksGet<PaperDefaults>(`/papers/defaults?kind=${kind}`, 'Could not load the next number.'), [kind], 'Could not load the next number.')
  const customers = useLoadData(() => booksGet<CustomerRow[]>('/customers', 'Could not load the customers.'), [], 'Could not load the customers.')
  const company = companyDetails.data ? companyOf(companyDetails.data, defaults.data?.vat_rate) : null

  // what just happened, said beside the list; with the link that opens WhatsApp when there is one
  const [message, setMessage] = useState<{ text: string; link?: string; error?: boolean }>({ text: '' })
  // the row whose paper is shown under it
  const [preview, setPreview] = useState<{ id: string; doc: PaperDoc } | null>(null)
  // the saved paper in the editor
  const [editing, setEditing] = useState<Paper | null>(null)
  // goes up when the editor must start again: after a save, and when Edit or Cancel is pressed
  const [version, setVersion] = useState(0)
  const [notice, setNotice] = useState('')

  const load = (id: string) => booksGet<Paper>(`${pathOf(kind)}/${id}`, 'Could not load the document.')
  const vatRate = company?.vatRate ?? defaults.data?.vat_rate ?? 0
  const say = (text: string, error = false) => setMessage({ text, error })

  async function showPreview(id: string) {
    try {
      setPreview({ id, doc: docOfPaper(await load(id), vatRate) })
    } catch (err) {
      say(err instanceof Error ? err.message : 'Could not load the document.', true)
    }
  }
  const togglePreview = (id: string) => (preview?.id === id ? setPreview(null) : showPreview(id))

  async function savePdf(id: string, number: string, project: string | null) {
    if (!company) return
    say('Making the PDF…')
    try {
      saveFile(`${number} ${fileWords(project ?? '')}.pdf`, await paperPdf(docOfPaper(await load(id), vatRate), company))
      say('PDF saved: ' + number)
    } catch {
      say("Couldn't make the PDF here.")
    }
  }

  async function saveJpeg(id: string, number: string, project: string | null) {
    if (!company) return
    say('Making the JPEG…')
    try {
      saveFile(`${number} ${fileWords(project ?? '')}.jpg`, await paperJpeg(docOfPaper(await load(id), vatRate), company))
      say('JPEG saved: ' + number)
    } catch {
      say("Couldn't make the JPEG here.")
    }
  }

  async function whatsapp(id: string, number: string, project: string | null, phone: string | null) {
    if (!company) return
    say('Making the JPEG…')
    try {
      const doc = docOfPaper(await load(id), vatRate)
      const words = (doc.estimate ? 'Nextudio estimate ' : 'Nextudio invoice ') + number + (doc.estimate ? ': total ' + money(doc.total) : ': amount due ' + money(doc.open))
      setMessage(await sendJpeg(await paperJpeg(doc, company), `${number} ${fileWords(project ?? '')}.jpg`, phone, words))
    } catch {
      say("Couldn't make the JPEG here.")
    }
  }

  async function edit(id: string) {
    try {
      setEditing(await load(id))
      setNotice('')
      setVersion((current) => current + 1)
      document.querySelector('[data-paper-editor]')?.scrollIntoView({ behavior: 'smooth' })
    } catch (err) {
      say(err instanceof Error ? err.message : 'Could not load the document.', true)
    }
  }

  // the editor starts again on a new paper, saying what was just saved
  async function startAgain(words: string) {
    await defaults.reload()
    setEditing(null)
    setNotice(words)
    setVersion((current) => current + 1)
  }

  return { company, defaults, customers, message, say, setMessage, preview, setPreview, showPreview, togglePreview, savePdf, saveJpeg, whatsapp, editing, edit, version, notice, startAgain }
}
