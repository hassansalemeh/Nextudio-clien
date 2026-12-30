// Who wrote a message of a chat.
// The values must match what the backend sends (server/src/modules/assistant/messageRole.ts), so they stay
// lowercase strings. Same object-plus-type pattern as shared/lib/role.ts: the client does not allow a
// TypeScript `enum` ("erasableSyntaxOnly" in client/tsconfig.app.json).
export const MessageRole = {
  User: 'user', // the admin's question
  Assistant: 'assistant', // the AI's answer
} as const

export type MessageRole = (typeof MessageRole)[keyof typeof MessageRole]
