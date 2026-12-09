// One message in the conversation we send to the AI
export type ChatMessage =
  | { role: 'system'; content: string } // our rules
  | { role: 'user'; content: string } // the admin's question
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] } // the AI's reply
  | { role: 'tool'; toolCallId: string; content: string } // a tool result we send back

// The AI asking us to run one tool
export type ToolCall = { id: string; name: string; args: unknown }

// How we describe a tool to the AI (built by toolDefinitionsForModel)
export type ToolDefinition = { name: string; description: string; parameters: unknown }

// What the AI replies: a final answer OR tool calls
export type LlmReply = (
  | { kind: 'answer'; text: string }
  | { kind: 'tool_calls'; calls: ToolCall[] }
) & { usage?: { promptTokens: number; completionTokens: number } }

// What ANY AI provider must do (Azure OpenAI, OpenAI, a self-hosted model, or the fake one)
export interface LlmClient {
  chat(messages: ChatMessage[], tools: ToolDefinition[]): Promise<LlmReply>
}