// Reads the settings and builds the right client. Returns null when nothing is set up,
// so the route can answer "the assistant is not configured" (503) instead of crashing.

// What the file is for: it's the bridge between your code and the real AI. Your loop (orchestrator.ts) asks "AI, here are the messages". This file:

// translates them into the format the AI understands
// sends them to the provider chosen in .env (Anthropic now, Azure later)
// translates the reply back into your format (answer or tool_calls)

import OpenAI, { AzureOpenAI } from 'openai'
import type { ChatMessage, LlmClient, LlmReply, ToolCall, ToolDefinition } from './types'

// The real AI. One class for every provider that speaks the OpenAI "chat completions" format:
// Azure OpenAI (the private deployment), Anthropic (through its compatibility address),
// Ollama (a local model) and OpenAI itself. Only the settings in .env change.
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
      // No temperature override: some providers (confirmed against Anthropic's OpenAI-compatible
      // endpoint with a recent Claude model) now reject an explicit temperature as deprecated for that
      // model and refuse the whole request with a 400 - worse than the mild extra variance a fixed 0
      // was meant to avoid. The system prompt's own rules (answer only from tool data, cite sources) do
      // the real work of keeping answers grounded and consistent.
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

// Our message shape -> the OpenAI message shape
function toOpenAiMessage(message: ChatMessage): OpenAI.Chat.Completions.ChatCompletionMessageParam {
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.toolCallId, content: message.content }
  }
  if (message.role === 'assistant' && message.toolCalls?.length) {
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
  return { role: message.role, content: message.content }
}

// The AI sends tool arguments as text. Bad text becomes {} and runTool's Zod check refuses it.
function parseArgs(text: string): unknown {
  try {
    return JSON.parse(text || '{}')
  } catch {
    return {}
  }
}

// Reads the settings and builds the right client. Returns null when nothing is set up,
// so the route can answer "the assistant is not configured" (503) instead of crashing.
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