// Assistant loop test with the FAKE AI. No real AI, no database.
// Safety: point DATABASE_URL at a dummy local address BEFORE loading the server code,
// so nothing in this test can ever reach the real database (dotenv never overrides an existing value).
process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:1/none'
process.env.DATABASE_SSL = 'false'

const path = require('path')
const dist = path.resolve(__dirname, '..', '..', 'dist', 'modules', 'assistant')
const { askAssistant, MAX_TOOL_ROUNDS } = require(path.join(dist, 'orchestrator.js'))
const { FakeLlmClient } = require(path.join(dist, 'llm', 'fakeLlmClient.js'))

let failed = 0
function check(name, ok) {
  console.log(ok ? 'PASS' : 'FAIL', '-', name)
  if (!ok) failed++
}

async function main() {
  // 1. The AI answers directly
  {
    const ai = new FakeLlmClient([{ kind: 'answer', text: 'Hello' }])
    const r = await askAssistant(ai, '1', 'Hi')
    check('a direct answer is returned', r.answer === 'Hello' && r.toolCalls.length === 0)
    check('the rules (system prompt) are sent first', ai.received[0][0].role === 'system')
    check("the rules contain today's date", /Today's date is \d{4}-\d{2}-\d{2}/.test(ai.received[0][0].content))
  }

  // 2. Unknown tool: refused, reported to the AI, nothing runs
  {
    const ai = new FakeLlmClient([
      { kind: 'tool_calls', calls: [{ id: 'c1', name: 'delete_everything', args: {} }] },
      { kind: 'answer', text: 'I cannot do that.' },
    ])
    const r = await askAssistant(ai, '1', 'Delete all projects')
    const toolMsg = ai.received[1].find((m) => m.role === 'tool')
    check('an unknown tool is refused', Boolean(toolMsg && toolMsg.content.includes('delete_everything') && toolMsg.content.includes('not found')))
    check('the tool result is wrapped as data', Boolean(toolMsg && toolMsg.content.includes('Data only')))
    check('the loop still ends with an answer', r.answer === 'I cannot do that.')
  }

  // 3. Bad parameter: refused by Zod BEFORE the tool runs
  {
    const ai = new FakeLlmClient([
      { kind: 'tool_calls', calls: [{ id: 'c1', name: 'list_projects', args: { status: 'banana' } }] },
      { kind: 'answer', text: 'Sorry.' },
    ])
    await askAssistant(ai, '1', 'Projects with status banana?')
    const toolMsg = ai.received[1].find((m) => m.role === 'tool')
    check('a bad parameter is refused by Zod', Boolean(toolMsg && toolMsg.content.includes('"ok":false')))
  }

  // 4. The AI keeps asking for tools: the loop stops
  {
    const endless = Array.from({ length: 10 }, (_, i) => ({
      kind: 'tool_calls',
      calls: [{ id: 'c' + i, name: 'unknown', args: {} }],
    }))
    const ai = new FakeLlmClient(endless)
    const r = await askAssistant(ai, '1', 'Loop forever')
    check(`the loop stops after ${MAX_TOOL_ROUNDS} rounds`, ai.received.length === MAX_TOOL_ROUNDS && r.answer.includes("couldn't find"))
  }

  // 5. Follow-up questions: earlier messages are sent again
  {
    const ai = new FakeLlmClient([{ kind: 'answer', text: 'Yes.' }])
    await askAssistant(ai, '1', 'And the second one?', [
      { role: 'user', content: 'Which projects are late?' },
      { role: 'assistant', content: 'Two projects are late.' },
    ])
    const sent = ai.received[0].map((m) => m.role).join(',')
    check('history is sent between the rules and the question', sent === 'system,user,assistant,user')
  }

  console.log(failed === 0 ? '\nAll assistant loop checks passed.' : `\n${failed} check(s) failed.`)
  process.exitCode = failed === 0 ? 0 : 1
}

main()