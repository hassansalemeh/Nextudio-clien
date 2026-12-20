import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import PageHeader from '../../../shared/components/PageHeader'
import PageLoader from '../../../shared/components/PageLoader'
import Spinner from '../../../shared/components/Spinner'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { askAssistant, fetchAssistantStatus, updateAssistantSettings, type ChatRole } from '../api'
import AssistantChart, { type ChartSpec } from '../AssistantChart'

type Source = { type: string; id: string; label: string; path: string }
type ChatMessage = { role: ChatRole; content: string; sources?: Source[]; charts?: ChartSpec[] }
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
  const bottomRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)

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

    const controller = new AbortController()
    abortRef.current = controller
    const timeout = setTimeout(() => controller.abort(), ASK_TIMEOUT_MS)

    askAssistant(trimmed, history, controller.signal)
      .then((res) => (res.ok ? res.json() : res.json().then((body) => Promise.reject(new Error(body?.error)))))
      .then((result) => {
        setMessages((current) => [...current, { role: 'assistant', content: result.answer, sources: result.sources, charts: result.charts }])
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

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send(input)
    }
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
                <ChatBubble key={index} message={message} />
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
                <span className="assistant-char-count">
                  {input.length}/{QUESTION_MAX}
                </span>
                {loading ? (
                  <button type="button" className="btn-sm btn-outline" onClick={() => abortRef.current?.abort()}>
                    Stop
                  </button>
                ) : (
                  <button type="button" className="btn-sm btn-primary" onClick={() => send(input)} disabled={!input.trim()}>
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

function ChatBubble({ message }: { message: ChatMessage }) {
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
