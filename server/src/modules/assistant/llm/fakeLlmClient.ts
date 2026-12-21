import type { ChatMessage, LlmClient, LlmReply } from './types'

// A fake AI for tests: it returns replies we wrote in advance, in order.
// It also keeps every message it received, so a test can check
// exactly what would have been sent to a real AI (e.g. that no email was ever sent).
export class FakeLlmClient implements LlmClient {
  received: ChatMessage[][] = []
  private script: LlmReply[]

  constructor(script: LlmReply[]) {
    this.script = [...script]
  }

  async chat(messages: ChatMessage[]): Promise<LlmReply> {
    this.received.push(structuredClone(messages))
    const next = this.script.shift()
    if (!next) throw new Error('FakeLlmClient: no more scripted replies')
    return next
  }
}