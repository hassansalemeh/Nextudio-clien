// the translator (the real AI that keeps the contract)

import OpenAI, { AzureOpenAI } from 'openai'
import { MessageRole } from '../messageRole'
import type { ChatMessage, LlmClient, LlmReply, ToolCall, ToolDefinition } from './types'

// The real AI. One class for every provider that speaks the OpenAI "chat completions" format:
// Azure OpenAI (the private deployment), Anthropic (through its compatibility address),
// Ollama (a local model) and OpenAI itself. Only the settings change.
export class OpenAiLlmClient implements LlmClient {
  constructor(
    private client: OpenAI,
    private model: string
  ) {}

  async chat(messages: ChatMessage[], tools: ToolDefinition[]): Promise<LlmReply> {
    const response = await this.client.chat.completions.create({
      model: this.model,
      messages: messages.map(toOpenAiMessage),
      tools: tools.map((tool) => ({
        type: 'function' as const,
        function: { name: tool.name, description: tool.description, parameters: tool.parameters as Record<string, unknown> },
      })),
      // No "temperature" setting: Anthropic refuses it for recent Claude models.
      // Grounding comes from the system prompt rules (answer only from tool data), not from temperature.
    })

    const message = response.choices[0]?.message
    const usage = {
      promptTokens: response.usage?.prompt_tokens ?? 0,
      completionTokens: response.usage?.completion_tokens ?? 0,
    }

    // The AI asked us to run tools
    const calls: ToolCall[] = []
    for (const call of message?.tool_calls ?? []) {
      if (call.type !== 'function') continue
      calls.push({ id: call.id, name: call.function.name, args: parseArgs(call.function.arguments) })
    }
    if (calls.length > 0) return { kind: 'tool_calls', calls, usage }

    // Otherwise it is the final answer
    return { kind: 'answer', text: message?.content ?? '', usage }
  }
}

// Our message shape -> the provider's message shape.
// The quoted roles on the right ('user', 'assistant', ...) are the PROVIDER's words, checked by its own types:
// this is the one place where our MessageRole is turned into them.
function toOpenAiMessage(message: ChatMessage): OpenAI.Chat.Completions.ChatCompletionMessageParam {
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.toolCallId, content: message.content }
  }
  if (message.role === MessageRole.Assistant && message.toolCalls?.length) {
    return {
      role: 'assistant',
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
      })),
    }
  }
  if (message.role === MessageRole.User) return { role: 'user', content: message.content }
  if (message.role === MessageRole.Assistant) return { role: 'assistant', content: message.content }
  return { role: 'system', content: message.content }
}

// The AI sends tool arguments as text. Broken text becomes {} and the tool's own check refuses it.
function parseArgs(text: string): unknown {
  try {
    return JSON.parse(text || '{}')
  } catch {
    return {}
  }
}

// Reads the settings and builds the right client. Returns null when nothing is set up,
// so the app can answer "the assistant is not configured" instead of crashing.
export function createLlmClientFromEnv(): { llm: LlmClient; model: string } | null {
  if (process.env.AI_PROVIDER === 'azure') {
    const endpoint = process.env.AZURE_OPENAI_ENDPOINT
    const apiKey = process.env.AZURE_OPENAI_API_KEY
    const deployment = process.env.AZURE_OPENAI_DEPLOYMENT
    const apiVersion = process.env.AZURE_OPENAI_API_VERSION
    if (!endpoint || !apiKey || !deployment || !apiVersion) return null
    const client = new AzureOpenAI({ endpoint, apiKey, deployment, apiVersion })
    return { llm: new OpenAiLlmClient(client, deployment), model: `azure:${deployment}` }
  }

  const apiKey = process.env.AI_API_KEY
  const model = process.env.AI_MODEL
  if (!apiKey || !model) return null
  const client = new OpenAI({ apiKey, baseURL: process.env.AI_BASE_URL || undefined })
  return { llm: new OpenAiLlmClient(client, model), model }
}