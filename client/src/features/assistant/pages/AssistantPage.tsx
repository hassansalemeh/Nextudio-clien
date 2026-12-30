import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import PageLoader from '../../../shared/components/PageLoader'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { circleNavigate } from '../../site-accounts/circleTransition'
import { deleteConversation, fetchAssistantStatus, renameConversation, setAssistantEnabled } from '../api'
import ChatSidebar from '../components/ChatSidebar'
import MessageBubble from '../components/MessageBubble'
import { useChat } from '../hooks/useChat'
import { useConversations } from '../hooks/useConversations'
import type { AssistantStatus } from '../types'
import styles from '../Assistant.module.css'

const MAX_QUESTION = 1000
const EXAMPLES = [
  'Which projects are in progress?',
  'List our projects with their fees',
  'Which project has the highest fee?',
  'Are any projects on hold?',
]

// The Assistant: a full-screen space of its own (like Site Accounts), not a page inside the app.
// /assistant = a new chat, /assistant/12 = chat 12. The address decides, so Back and refresh both work.
function AssistantPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const match = /^\/assistant\/(\d+)/.exec(location.pathname)
  const conversationId = match ? match[1] : null

  const [status, setStatus] = useState<AssistantStatus | null>(null)
  const [statusError, setStatusError] = useState('')
  const [turnOnError, setTurnOnError] = useState('')
  const [draft, setDraft] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)

  const chats = useConversations()
  const chat = useChat(conversationId, (savedId) => {
    void chats.refresh() // the chat moves to the top of the list (or appears, if it's new)
    if (savedId !== conversationId) navigate(`/assistant/${savedId}`, { replace: true })
  })

  useEffect(() => {
    fetchAssistantStatus()
      .then(setStatus)
      .catch((err) => setStatusError(getErrorMessage(err, 'Failed to load the assistant')))
  }, [])

  // Always show the newest message
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [chat.bubbles, chat.waiting])

  function openChat(id: string | null) {
    setSidebarOpen(false)
    navigate(id ? `/assistant/${id}` : '/assistant')
  }

  function goBack(event: React.MouseEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    const origin = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    circleNavigate(navigate, '/dashboard', origin, 'close')
  }

  async function rename(id: string, title: string) {
    await renameConversation(id, title)
    await chats.refresh()
  }

  async function remove(id: string) {
    const deleted = await confirm({
      title: 'Delete this chat?',
      message: 'It disappears for every admin of your company.',
      confirmLabel: 'Delete',
      tone: 'danger',
      onConfirm: () => deleteConversation(id),
    })
    if (!deleted) return
    await chats.refresh()
    if (id === conversationId) openChat(null)
  }

  async function turnOn() {
    setTurnOnError('')
    try {
      await setAssistantEnabled(true)
      setStatus((current) => (current ? { ...current, enabled: true } : current))
    } catch (err) {
      setTurnOnError(getErrorMessage(err, 'Failed to turn the assistant on'))
    }
  }

  function submit() {
    if (!draft.trim() || chat.waiting) return
    chat.send(draft)
    setDraft('')
  }

  // Enter sends, Shift+Enter makes a new line
  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submit()
    }
  }

  const listedTitle = chats.conversations?.find((conversation) => conversation.id === conversationId)?.title
  const title = conversationId ? (listedTitle ?? chat.title) : 'New chat'
  const ready = status?.configured && status.enabled
  const lastIndex = chat.bubbles.length - 1

  function renderBody() {
    if (statusError) return <p className="error-message">{statusError}</p>
    if (!status) return <PageLoader label="Loading the assistant..." />
    if (!status.configured) {
      return <div className={styles.notice}>The assistant is not configured yet. An AI provider must be set up on the server first.</div>
    }
    if (!status.enabled) {
      return (
        <div className={styles.notice}>
          <p>The assistant is turned off for your company.</p>
          <p>When it is on, a question and the few records needed to answer it are sent to the AI provider. Nothing is sent while it is off.</p>
          <button type="button" className="btn-primary" onClick={() => void turnOn()}>
            Turn the assistant on
          </button>
          {turnOnError && <p className="error-message">{turnOnError}</p>}
        </div>
      )
    }
    if (chat.error) return <p className="error-message">{chat.error}</p>
    if (chat.loading && chat.bubbles.length === 0) return <PageLoader label="Opening the chat..." />
    if (chat.bubbles.length === 0 && !chat.waiting) {
      return (
        <div className={styles.welcome}>
          <h2>What would you like to know?</h2>
          <p>Answers come only from your company's data.</p>
          <div className={styles.examples}>
            {EXAMPLES.map((example) => (
              <button key={example} type="button" className="btn-outline btn-sm" onClick={() => chat.send(example)}>
                {example}
              </button>
            ))}
          </div>
        </div>
      )
    }
    return (
      <>
        {chat.bubbles.map((bubble, index) => (
          <MessageBubble key={bubble.key} bubble={bubble} onRetry={index === lastIndex && !chat.waiting ? chat.retry : undefined} />
        ))}
        {chat.waiting && (
          <div className={styles.thinking}>
            <span className={styles.dots} aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span>{chat.slow ? 'This is taking longer than usual...' : 'Looking at your data...'}</span>
            <button type="button" className="btn-outline btn-sm" onClick={chat.stop}>
              Stop
            </button>
          </div>
        )}
      </>
    )
  }

  return (
    <div className={styles.space}>
      <ChatSidebar
        conversations={chats.conversations}
        error={chats.error}
        activeId={conversationId}
        open={sidebarOpen}
        onNew={() => openChat(null)}
        onOpen={openChat}
        onRename={rename}
        onDelete={(id) => void remove(id)}
        onBack={goBack}
      />
      {sidebarOpen && <div className={styles.backdrop} onClick={() => setSidebarOpen(false)} />}

      <section className={styles.main}>
        <header className={styles.topbar}>
          <button type="button" className={styles.chatsToggle} onClick={() => setSidebarOpen(true)} aria-label="Show chats">
            ☰
          </button>
          <h1 className={styles.title}>{title}</h1>
        </header>

        <div className={styles.messages} aria-live="polite">
          <div className={styles.column}>
            {renderBody()}
            <div ref={bottomRef} />
          </div>
        </div>

        {ready && (
          <footer className={styles.composer}>
            <div className={styles.column}>
              <div className={styles.inputBox}>
                <textarea
                  className={styles.input}
                  value={draft}
                  maxLength={MAX_QUESTION}
                  rows={2}
                  placeholder="Ask about your projects... (Enter to send, Shift+Enter for a new line)"
                  aria-label="Your question"
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={onKeyDown}
                  disabled={chat.waiting}
                />
                <button type="button" className="btn-primary" onClick={submit} disabled={!draft.trim() || chat.waiting}>
                  Send
                </button>
              </div>
              <div className={styles.inputHint}>
                <span>Answers come only from your company's data. Check important numbers.</span>
                <span>
                  {draft.length}/{MAX_QUESTION}
                </span>
              </div>
            </div>
          </footer>
        )}
      </section>
    </div>
  )
}

export default AssistantPage