import type { MessageRole } from '../messageRole'

// One message in the conversation we send to the AI
//the contract (what an AI must do)
export type ChatMessage =
  | { role: 'system'; content: string } // our rules
  | { role: MessageRole.User; content: string } // the admin's question
  | { role: MessageRole.Assistant; content: string; toolCalls?: ToolCall[] } // the AI's reply
  | { role: 'tool'; toolCallId: string; content: string } // a tool result we send back

// The AI asking us to run one tool
export type ToolCall = { id: string; name: string; args: unknown }

// How we describe a tool to the AI
export type ToolDefinition = { name: string; description: string; parameters: unknown }

// What the AI replies: a final answer OR a request to run tools
export type LlmReply = (
  | { kind: 'answer'; text: string }
  | { kind: 'tool_calls'; calls: ToolCall[] }
) & { usage?: { promptTokens: number; completionTokens: number } }

// The contract: what ANY AI provider must do (Anthropic, Azure OpenAI, Ollama, or the fake one for tests)
export interface LlmClient {
  chat(messages: ChatMessage[], tools: ToolDefinition[]): Promise<LlmReply>
}