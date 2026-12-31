import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages'
import { END, MessagesValue, START, StateGraph, StateSchema, type Runtime } from '@langchain/langgraph'
import { ToolNode } from '@langchain/langgraph/prebuilt'
import { z } from 'zod'
import { AssistantContextSchema, type AssistantContext } from './context'
import { parseJson, replyToAiMessage, toChatMessages, toLangChain } from './llm/messageAdapter'
import { buildSystemPrompt } from './llm/systemPrompt'
import type { ChatMessage, LlmClient } from './llm/types'
import { toolDefinitionsForModel, tools } from './tools/index'

// Safety limit: the AI may ask for tools at most 5 times per question
export const MAX_TOOL_ROUNDS = 5

// A link to the record an answer is based on (shown as a chip under the answer)
export type Source = { type: string; id: string; label: string; path: string }

export type AskResult = {
  answer: string
  toolCalls: { name: string; args: unknown; ok: boolean }[]
  sources: Source[]
  usage: { promptTokens: number; completionTokens: number }
}

// THE STATE: what the graph carries from node to node while it answers ONE question
const AssistantState = new StateSchema({
  messages: MessagesValue, // the conversation so far (each node ADDS to it)
  rounds: z.number().default(0), // how many times we asked the AI
})
type State = typeof AssistantState.State

// NODE 1 - the model: send the whole conversation to the AI and add its reply
async function modelNode(state: State, runtime: Runtime<AssistantContext>) {
  const reply = await runtime.context!.llm.chat(toChatMessages(state.messages), toolDefinitionsForModel())
  return { messages: [replyToAiMessage(reply)], rounds: state.rounds + 1 }
}

// NODE 2 - the tools: LangGraph's ready-made node. It finds the tool in OUR list,
// checks the inputs with Zod, runs it, and adds the result. Errors go back to the AI as text.
const toolsNode = new ToolNode(tools)

// EDGE after the model: did the AI ask for a tool?
function afterModel(state: State) {
  const last = state.messages.at(-1)
  return AIMessage.isInstance(last) && last.tool_calls?.length ? 'tools' : END
}

// EDGE after the tools: go back to the AI, unless it already used all its rounds
function afterTools(state: State) {
  return state.rounds >= MAX_TOOL_ROUNDS ? END : 'model'
}

// THE GRAPH: built once, when the server starts
const graph = new StateGraph(AssistantState, AssistantContextSchema)
  .addNode('model', modelNode)
  .addNode('tools', toolsNode)
  .addEdge(START, 'model')
  .addConditionalEdges('model', afterModel, ['tools', END])
  .addConditionalEdges('tools', afterTools, ['model', END])
  .compile()

// The manager: starts the graph for one question, then reads the answer out of the final state
export async function askAssistant(llm: LlmClient, organizationId: string, question: string, history: ChatMessage[] = []): Promise<AskResult> {
  // 1. The conversation starts with our rules, then the earlier messages (follow-ups), then the question
  const start = [new SystemMessage(buildSystemPrompt()), ...toLangChain(history), new HumanMessage(question)]

  // 2. Run the graph. The company and the AI client travel in the context, never in a message.
  const final = await graph.invoke({ messages: start }, { context: { organizationId, llm } })
  const added = final.messages.slice(start.length) // only what THIS question added

  // 3. Read what happened: tokens used, tools asked, and the sources found in the tool results
  const usage = { promptTokens: 0, completionTokens: 0 }
  const toolCalls: AskResult['toolCalls'] = []
  const found = new Map<string, Source>()
  for (const message of added) {
    if (AIMessage.isInstance(message)) {
      usage.promptTokens += message.usage_metadata?.input_tokens ?? 0
      usage.completionTokens += message.usage_metadata?.output_tokens ?? 0
      for (const call of message.tool_calls ?? []) {
        const result = added.find((m) => ToolMessage.isInstance(m) && m.tool_call_id === call.id) as ToolMessage | undefined
        const ok = result !== undefined && result.status !== 'error'
        toolCalls.push({ name: call.name, args: call.args, ok })
        if (ok) collectSources(parseJson(String(result.content)), found)
      }
    }
  }

  // 4. Final answer? Keep only the sources the answer actually mentions
  const last = added.at(-1)
  if (AIMessage.isInstance(last) && !last.tool_calls?.length) {
    const sources = [...found.values()].filter((source) => last.text.includes(source.label))
    return { answer: last.text, toolCalls, sources, usage }
  }

  // 5. Too many rounds: stop instead of running forever
  return {
    answer: "I couldn't find the answer within the allowed number of steps. Please try a more specific question.",
    toolCalls,
    sources: [],
    usage,
  }
}

// Remember every "source" found in a tool's rows
function collectSources(data: unknown, into: Map<string, Source>) {
  const rows = Array.isArray(data) ? data : [data]
  for (const row of rows) {
    const source = (row as { source?: Source } | null)?.source
    if (source && typeof source.label === 'string') into.set(`${source.type}:${source.id}`, source)
  }
}