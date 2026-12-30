import { useEffect, useRef, useState } from 'react'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { askAssistant, fetchConversation } from '../api'
import { MessageRole } from '../messageRole'
import type { ChatBubble, Conversation } from '../types'

const SLOW_AFTER_MS = 20000 // after 20 s, tell the admin it's taking longer than usual

function toBubbles(conversation: Conversation): ChatBubble[] {
  return conversation.messages.map((message) => ({
    key: message.id,
    role: message.role,
    content: message.content,
    sources: message.sources,
    askedBy: message.asked_by,
  }))
}

// One chat: its messages, and asking a question in it.
// conversationId null = a new, empty chat. onAnswered tells the page which chat the answer was saved in.
export function useChat(conversationId: string | null, onAnswered: (savedConversationId: string) => void) {
  const [title, setTitle] = useState('')
  const [bubbles, setBubbles] = useState<ChatBubble[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [slow, setSlow] = useState(false)
  const runRef = useRef(0) // the number of the latest question: an answer to an older one is ignored
  const controllerRef = useRef<AbortController | null>(null)

  // Opening another chat (or a new one): stop any question still running, then load that chat's messages
  useEffect(() => {
    runRef.current += 1
    controllerRef.current?.abort()
    setWaiting(false)
    setSlow(false)
    setError('')
    if (!conversationId) {
      setBubbles([])
      setTitle('')
      return
    }
    let cancelled = false
    setLoading(true)
    fetchConversation(conversationId)
      .then((conversation) => {
        if (cancelled) return
        setBubbles(toBubbles(conversation))
        setTitle(conversation.title)
      })
      .catch((err) => {
        if (cancelled) return
        setBubbles([])
        setTitle('')
        setError(getErrorMessage(err, 'Failed to open this chat'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [conversationId])

  // Leaving the Assistant while a question runs: cancel it
  useEffect(() => () => controllerRef.current?.abort(), [])

  async function ask(question: string, previous: ChatBubble[]) {
    const runId = ++runRef.current
    const controller = new AbortController()
    controllerRef.current = controller
    const askedIn = conversationId

    // The question shows at once; the answer comes when the server replies
    setBubbles([...previous, { key: `asking-${runId}`, role: MessageRole.User, content: question }])
    setWaiting(true)
    setSlow(false)
    const timer = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS)

    try {
      const result = await askAssistant(question, askedIn, controller.signal)
      if (runId !== runRef.current) return
      setBubbles((current) => [...current, { key: `answer-${runId}`, role: MessageRole.Assistant, content: result.answer, sources: result.sources }])
      setWaiting(false)
      onAnswered(result.conversationId)
      if (askedIn === result.conversationId) {
        // Same chat: read it again quietly, so the new question shows who asked it
        const saved = await fetchConversation(result.conversationId).catch(() => null)
        if (saved && runId === runRef.current) setBubbles(toBubbles(saved))
      }
    } catch (err) {
      if (runId !== runRef.current) return
      const message = controller.signal.aborted ? 'Stopped.' : getErrorMessage(err, 'The assistant could not answer right now.')
      setBubbles((current) => [...current, { key: `failed-${runId}`, role: MessageRole.Assistant, content: message, failed: true }])
    } finally {
      window.clearTimeout(timer)
      if (runId === runRef.current) {
        setWaiting(false)
        setSlow(false)
      }
    }
  }

  function send(text: string) {
    const question = text.trim()
    if (!question || waiting) return
    void ask(question, bubbles)
  }

  // "Try again" on a failed answer: remove the failed pair and ask the same question again
  function retry() {
    const failed = bubbles[bubbles.length - 1]
    const question = bubbles[bubbles.length - 2]
    if (waiting || !failed?.failed || question?.role !== MessageRole.User) return
    void ask(question.content, bubbles.slice(0, -2))
  }

  function stop() {
    controllerRef.current?.abort()
  }

  return { title, bubbles, loading, error, waiting, slow, send, retry, stop }
}