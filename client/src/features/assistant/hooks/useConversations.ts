import { useCallback, useEffect, useState } from 'react'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { fetchConversations } from '../api'
import type { ConversationSummary } from '../types'

// The left panel: the company's chats (shared by all its admins). null = still loading.
export function useConversations() {
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null)
  const [error, setError] = useState('')

  // Called again after every answer, rename or delete, so the list is always up to date
  const refresh = useCallback(async () => {
    try {
      setConversations(await fetchConversations())
      setError('')
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to load the chats'))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  return { conversations, error, refresh }
}