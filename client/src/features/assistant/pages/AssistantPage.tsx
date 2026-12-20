import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import PageHeader from '../../../shared/components/PageHeader'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { askAssistant, confirmAssistantAction, fetchAssistantStatus, updateAssistantSettings, uploadAssistantDocument, type ChatRole } from '../api'
import AssistantChart, { type ChartSpec } from '../AssistantChart'

type Source = { type: string; id: string; label: string; path: string }
// A write the assistant has prepared but never carried out - see server/src/modules/assistant/orchestrator.ts's
// Proposal type. status tracks only this page's own Confirm button, never anything the server stores.
type Proposal = { id: string; action: string; label: string; args: Record<string, unknown>; status?: 'confirming' | 'confirmed' | 'error'; error?: string }
type ChatMessage = { role: ChatRole; content: string; sources?: Source[]; charts?: ChartSpec[]; proposals?: Proposal[] }
type Status = { enabled: boolean; configured: boolean }

const EXAMPLE_QUESTIONS = [
  'Which invoices are overdue right now?',
  'How much have we spent on site expenses this month?',
  'Show me a chart of payments received this month',
  'What would a 300 sqm villa cost, based on similar projects?',
]

const THINKING_STEPS = ['Looking at the data...', 'Checking invoices and payments...', 'Putting the answer together...']

const QUESTION_MAX = 1000
const ASK_TIMEOUT_MS = 60000
const HISTORY_SIZE = 10
const MAX_PDF_BYTES = 10 * 1024 * 1024

function AssistantPage() {
  const [status, setStatus] = useState<Status | null>(null)
  const [statusError, setStatusError] = useState('')
  const [togglingOptIn, setTogglingOptIn] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [thinkingStep, setThinkingStep] = useState(0)
  const [error, setError] = useState('')
  const [lastQuestion, setLastQuestion] = useState<string | null>(null)
  const [attachedName, setAttachedName] = useState<string | null>(null)
  const [attachedText, setAttachedText] = useState<string | null>(null)
  const [attaching, setAttaching] = useState(false)
  const [attachError, setAttachError] = useState('')
  const bottomRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    fetchAssistantStatus()
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then(setStatus)
      .catch((err) => setStatusError(getErrorMessage(err, 'Could not load the assistant status.')))
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, loading, error])

  useEffect(() => {
    if (!loading) return
    const timer = setInterval(() => setThinkingStep((step) => (step + 1) % THINKING_STEPS.length), 2500)
    return () => clearInterval(timer)
  }, [loading])

  function send(question: string) {
    const trimmed = question.trim()
    if (!trimmed || loading) return

    setError('')
    setLastQuestion(trimmed)
    const history = messages.slice(-HISTORY_SIZE).map((message) => ({ role: message.role, content: message.content }))
    setMessages((current) => [...current, { role: 'user', content: trimmed }])
    setInput('')
    setLoading(true)
    setThinkingStep(0)

    const document = attachedText
    setAttachedName(null)
    setAttachedText(null)

    const controller = new AbortController()
    abortRef.current = controller
    const timeout = setTimeout(() => controller.abort(), ASK_TIMEOUT_MS)

    askAssistant(trimmed, history, document, controller.signal)
      .then((res) => (res.ok ? res.json() : res.json().then((body) => Promise.reject(new Error(body?.error)))))
      .then((result) => {
        setMessages((current) => [...current, { role: 'assistant', content: result.answer, sources: result.sources, charts: result.charts, proposals: result.proposals }])
      })
      .catch((err) => {
        setError(controller.signal.aborted ? 'This is taking longer than usual.' : getErrorMessage(err, 'Something went wrong.'))
      })
      .finally(() => {
        clearTimeout(timeout)
        setLoading(false)
        abortRef.current = null
      })
  }

  function attachFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    setAttachError('')
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setAttachError('Only PDF files can be attached.')
      return
    }
    if (file.size > MAX_PDF_BYTES) {
      setAttachError('The largest a PDF can be is 10 MB.')
      return
    }

    setAttachedName(file.name)
    setAttaching(true)
    uploadAssistantDocument(file)
      .then((res) => (res.ok ? res.json() : res.json().then((body) => Promise.reject(new Error(body?.error)))))
      .then((result) => setAttachedText(result.text))
      .catch((err) => {
        setAttachError(getErrorMessage(err, 'Could not read that PDF.'))
        setAttachedName(null)
      })
      .finally(() => setAttaching(false))
  }

  function removeAttachment() {
    setAttachedName(null)
    setAttachedText(null)
    setAttachError('')
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send(input)
    }
  }

  // Nothing changes until this runs - update_project_status and create_site_visit only ever prepare a
  // proposal (see the system prompt). Only clicking Confirm here calls the endpoint that actually writes.
  function confirmProposal(messageIndex: number, proposal: Proposal) {
    function patch(update: Partial<Proposal>) {
      setMessages((current) =>
        current.map((message, index) =>
          index !== messageIndex
            ? message
            : { ...message, proposals: message.proposals?.map((p) => (p.id === proposal.id ? { ...p, ...update } : p)) }
        )
      )
    }
    patch({ status: 'confirming', error: undefined })
    confirmAssistantAction(proposal.action, proposal.args)
      .then((res) => (res.ok ? res.json() : res.json().then((body) => Promise.reject(new Error(body?.error)))))
      .then(() => patch({ status: 'confirmed' }))
      .catch((err) => patch({ status: 'error', error: getErrorMessage(err, 'Could not carry out that action.') }))
  }

  function toggleOptIn() {
    if (!status) return
    setTogglingOptIn(true)
    updateAssistantSettings(!status.enabled)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then(setStatus)
      .catch(() => setStatusError('Could not update the assistant setting.'))
      .finally(() => setTogglingOptIn(false))
  }

  if (!status && !statusError) return <PageLoader label="Loading the assistant..." />

  return (
    <div className="assistant-page">
      <PageHeader title="Assistant" description="Ask about your company's projects, invoices, payments and site accounts." />

      {statusError && <p className="error-message">{statusError}</p>}

      {status && !status.configured && (
        <p className="error-message">The assistant is not configured yet. Ask an admin to set up the AI provider.</p>
      )}

      {status && status.configured && !status.enabled && (
        <div className="card assistant-opt-in">
          <p>The assistant is currently turned off for your company. Once on, answers come only from your own company's data.</p>
          <button type="button" className="btn-primary" onClick={toggleOptIn} disabled={togglingOptIn}>
            {togglingOptIn ? <Spinner /> : 'Turn on the assistant'}
          </button>
        </div>
      )}

      {status && status.configured && status.enabled && (
        <>
          <div className="card assistant-chat">
            <div className="assistant-messages" aria-live="polite">
              {messages.length === 0 && !loading && (
                <div className="assistant-empty">
                  <p>Ask a question about your projects, invoices, payments or site accounts.</p>
                  <div className="assistant-examples">
                    {EXAMPLE_QUESTIONS.map((question) => (
                      <button key={question} type="button" className="btn-sm btn-outline" onClick={() => send(question)}>
                        {question}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((message, index) => (
                <ChatBubble key={index} message={message} onConfirmProposal={(proposal) => confirmProposal(index, proposal)} />
              ))}

              {loading && (
                <div className="assistant-bubble assistant-bubble-assistant assistant-thinking">
                  <span className="assistant-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span>{THINKING_STEPS[thinkingStep]}</span>
                </div>
              )}

              {error && (
                <div className="assistant-bubble assistant-bubble-error">
                  <p>{error}</p>
                  <button type="button" className="btn-sm btn-outline" onClick={() => lastQuestion && send(lastQuestion)}>
                    Try again
                  </button>
                </div>
              )}

              <div ref={bottomRef} />
            </div>

            {attachError && <p className="error-message assistant-attach-error">{attachError}</p>}

            {attachedName && (
              <div className="assistant-attachment">
                <span className="assistant-file-chip">
                  {attaching ? <Spinner /> : null}
                  {attachedName}
                  <button type="button" aria-label={`Remove ${attachedName}`} onClick={removeAttachment} disabled={attaching}>
                    ×
                  </button>
                </span>
              </div>
            )}

            <div className="assistant-input-row">
              <textarea
                className="assistant-textarea"
                value={input}
                maxLength={QUESTION_MAX}
                placeholder="Ask about a project, invoice, payment or site..."
                aria-label="Your question"
                disabled={loading}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={handleKeyDown}
              />
              <div className="assistant-input-actions">
                <div className="assistant-input-actions-left">
                  <input ref={fileInputRef} type="file" accept="application/pdf,.pdf" onChange={attachFile} hidden />
                  <button
                    type="button"
                    className="btn-sm btn-outline"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={loading || attaching}
                    aria-label="Attach a PDF"
                    title="Attach a PDF"
                  >
                    Attach
                  </button>
                  <span className="assistant-char-count">
                    {input.length}/{QUESTION_MAX}
                  </span>
                </div>
                {loading ? (
                  <button type="button" className="btn-sm btn-outline" onClick={() => abortRef.current?.abort()}>
                    Stop
                  </button>
                ) : (
                  <button type="button" className="btn-sm btn-primary" onClick={() => send(input)} disabled={!input.trim() || attaching}>
                    Send
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="assistant-footer">
            <p className="assistant-disclaimer">Answers come only from your company's data. Check important numbers.</p>
            <button type="button" className="btn-sm btn-ghost" onClick={() => setMessages([])} disabled={messages.length === 0}>
              New conversation
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function ChatBubble({ message, onConfirmProposal }: { message: ChatMessage; onConfirmProposal: (proposal: Proposal) => void }) {
  const [copied, setCopied] = useState(false)

  function copy() {
    navigator.clipboard?.writeText(message.content).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <div className={`assistant-bubble assistant-bubble-${message.role}`}>
      <div className="assistant-bubble-text">{message.content}</div>
      {!!message.charts?.length && (
        <div className="assistant-charts">
          {message.charts.map((chart, index) => <AssistantChart key={index} chart={chart} />)}
        </div>
      )}
      {!!message.proposals?.length && (
        <div className="assistant-proposals">
          {message.proposals.map((proposal) => (
            <div key={proposal.id} className="assistant-proposal">
              <span className="assistant-proposal-label">{proposal.label}</span>
              {proposal.status === 'confirmed' ? (
                <span className="status-badge status-approved">Confirmed</span>
              ) : (
                <button
                  type="button"
                  className="btn-sm btn-solid"
                  disabled={proposal.status === 'confirming'}
                  onClick={() => onConfirmProposal(proposal)}
                >
                  {proposal.status === 'confirming' ? <Spinner /> : null} Confirm
                </button>
              )}
              {proposal.status === 'error' && <p className="error-message assistant-proposal-error">{proposal.error}</p>}
            </div>
          ))}
        </div>
      )}
      {message.role === 'assistant' && (
        <div className="assistant-bubble-actions">
          <button type="button" className="btn-sm btn-ghost" onClick={copy}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}
      {!!message.sources?.length && (
        <div className="assistant-sources">
          {message.sources.map((source) => (
            <Link key={`${source.type}-${source.id}`} to={source.path} className="assistant-source-chip">
              {source.label || source.type}
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}

export default AssistantPage
