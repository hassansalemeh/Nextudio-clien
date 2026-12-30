// Who wrote a message of a chat, written ONCE (same idea as the Role and ToolName enums).
// The values must match what is stored in the database (assistant_messages.role has a check on them),
// so they stay lowercase strings.
export enum MessageRole {
  User = 'user', // the admin's question
  Assistant = 'assistant', // the AI's answer
}
