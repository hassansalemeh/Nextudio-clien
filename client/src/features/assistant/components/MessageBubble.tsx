import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Link } from 'react-router-dom'
import { MessageRole } from '../messageRole'
import type { ChatBubble } from '../types'
import styles from '../Assistant.module.css'

type Props = {
  bubble: ChatBubble
  onRetry?: () => void // only given to the LAST bubble when it failed
}

// One message on the screen: a question (with who asked it), an answer (formatted, with its sources), or a failure
function MessageBubble({ bubble, onRetry }: Props) {
  const [copied, setCopied] = useState(false)

  if (bubble.role === MessageRole.User) {
    return (
      <div className={styles.userRow}>
        <div className={`${styles.bubble} ${styles.user}`}>{bubble.content}</div>
        {bubble.askedBy && <span className={styles.askedBy}>{bubble.askedBy}</span>}
      </div>
    )
  }

  if (bubble.failed) {
    return (
      <div className={`${styles.bubble} ${styles.failed}`} role="alert">
        <span>{bubble.content}</span>
        {onRetry && (
          <button type="button" className="btn-outline btn-sm" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    )
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(bubble.content)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // copying can be blocked by the browser: nothing to do
    }
  }

  return (
    <div className={`${styles.bubble} ${styles.assistant}`}>
      {/* Markdown is shown as formatted text; react-markdown never runs HTML or scripts from the answer */}
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{bubble.content}</ReactMarkdown>
      {bubble.sources && bubble.sources.length > 0 && (
        <div className={styles.sources}>
          {bubble.sources.map((source) => (
            <Link key={`${source.type}-${source.id}`} to={source.path} className={styles.source}>
              {source.label}
            </Link>
          ))}
        </div>
      )}
      <button type="button" className={styles.copy} onClick={() => void copy()}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}

export default MessageBubble