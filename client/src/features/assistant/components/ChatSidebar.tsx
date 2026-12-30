import { useState } from 'react'
import type { ConversationSummary } from '../types'
import styles from '../Assistant.module.css'

type Props = {
  conversations: ConversationSummary[] | null
  error: string
  activeId: string | null
  open: boolean // on a phone the panel slides in only when open
  onNew: () => void
  onOpen: (id: string) => void
  onRename: (id: string, title: string) => Promise<void>
  onDelete: (id: string) => void
  onBack: (event: React.MouseEvent<HTMLButtonElement>) => void
}

const DAY_MS = 24 * 60 * 60 * 1000
const GROUPS = ['Today', 'Yesterday', 'Previous 7 days', 'Older']

// Which heading a chat goes under, from when it was last used
function groupOf(iso: string, now: Date): string {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const time = new Date(iso).getTime()
  if (time >= startOfToday) return 'Today'
  if (time >= startOfToday - DAY_MS) return 'Yesterday'
  if (time >= startOfToday - 7 * DAY_MS) return 'Previous 7 days'
  return 'Older'
}

// The left panel: back to the app, new chat, and the company's chats grouped by day
function ChatSidebar({ conversations, error, activeId, open, onNew, onOpen, onRename, onDelete, onBack }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [renameError, setRenameError] = useState('')

  function startRename(conversation: ConversationSummary) {
    setEditingId(conversation.id)
    setDraftTitle(conversation.title)
    setRenameError('')
  }

  async function saveRename() {
    if (!editingId) return
    const title = draftTitle.trim()
    if (!title) return setEditingId(null)
    try {
      await onRename(editingId, title)
      setEditingId(null)
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : 'Failed to rename the chat')
    }
  }

  const now = new Date()
  const list = conversations ?? []

  return (
    <aside className={`${styles.sidebar} ${open ? styles.sidebarOpen : ''}`} aria-label="Chats">
      <button type="button" className={styles.back} onClick={onBack}>
        <span aria-hidden="true">←</span> Back to the app
      </button>
      <button type="button" className={styles.newChat} onClick={onNew}>
        + New chat
      </button>

      <nav className={styles.chatList}>
        {conversations === null && !error && <p className={styles.sidebarNote}>Loading chats...</p>}
        {error && <p className={styles.sidebarError}>{error}</p>}
        {conversations !== null && list.length === 0 && <p className={styles.sidebarNote}>No chats yet. Ask your first question.</p>}

        {GROUPS.map((group) => {
          const inGroup = list.filter((conversation) => groupOf(conversation.updated_at, now) === group)
          if (inGroup.length === 0) return null
          return (
            <div key={group} className={styles.group}>
              <h2 className={styles.groupTitle}>{group}</h2>
              <ul>
                {inGroup.map((conversation) => {
                  const active = conversation.id === activeId
                  if (conversation.id === editingId) {
                    return (
                      <li key={conversation.id} className={styles.renameRow}>
                        <input
                          className={styles.renameInput}
                          value={draftTitle}
                          maxLength={60}
                          autoFocus
                          aria-label="Chat name"
                          onChange={(event) => setDraftTitle(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') void saveRename()
                            if (event.key === 'Escape') setEditingId(null)
                          }}
                          onBlur={() => void saveRename()}
                        />
                        {renameError && <span className={styles.sidebarError}>{renameError}</span>}
                      </li>
                    )
                  }
                  return (
                    <li key={conversation.id} className={`${styles.chatItem} ${active ? styles.chatItemActive : ''}`}>
                      <button
                        type="button"
                        className={styles.chatOpen}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => onOpen(conversation.id)}
                      >
                        <span className={styles.chatTitle}>{conversation.title}</span>
                        <span className={styles.chatBy}>by {conversation.created_by}</span>
                      </button>
                      <span className={styles.chatActions}>
                        <button type="button" onClick={() => startRename(conversation)} aria-label={`Rename ${conversation.title}`}>
                          Rename
                        </button>
                        <button type="button" onClick={() => onDelete(conversation.id)} aria-label={`Delete ${conversation.title}`}>
                          Delete
                        </button>
                      </span>
                    </li>
                  )
                })}
              </ul>
            </div>
          )
        })}
      </nav>

      <p className={styles.sidebarFoot}>Chats are shared with all admins of your company.</p>
    </aside>
  )
}

export default ChatSidebar