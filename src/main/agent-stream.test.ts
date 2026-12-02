import { describe, expect, it } from 'bun:test'
import { createAgentStreamDecoder } from './agent-stream'

describe('createAgentStreamDecoder', () => {
  it('decodes Claude stream-json assistant text and tool breadcrumbs', () => {
    const decoder = createAgentStreamDecoder('claude', true)
    const out = decoder.write(
      [
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'hello' }] },
        }),
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'tool_use', name: 'Bash' }] },
        }),
        '',
      ].join('\n'),
    )

    expect(out).toBe('hello\n[tool] Bash\n')
    expect(decoder.end()).toBe('')
  })

  it('decodes Cursor stream-json text deltas split across chunks', () => {
    const decoder = createAgentStreamDecoder('cursor', true)
    const first = JSON.stringify({ type: 'text', text: 'hel' })
    const second = JSON.stringify({ type: 'text', text: 'lo' })

    expect(decoder.write(`${first}\n${second.slice(0, 8)}`)).toBe('hel')
    expect(decoder.write(`${second.slice(8)}\n`)).toBe('lo')
  })

  it('passes through non-json mode unchanged', () => {
    const decoder = createAgentStreamDecoder('codex', false)

    expect(decoder.write('plain output\n')).toBe('plain output\n')
    expect(decoder.end()).toBe('')
  })

  it('strips codex/or-agent harness noise but keeps the transcript', () => {
    const decoder = createAgentStreamDecoder('openrouter', false)
    const out = decoder.write(
      [
        'hook: PreToolUse',
        'deprecated: `[features].codex_hooks` is deprecated.',
        'ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed',
        'Reading additional input from stdin...',
        'codex',
        'I edited add.ts and ran the tests.',
        '',
      ].join('\n'),
    )
    expect(out).toBe('codex\nI edited add.ts and ran the tests.\n')
  })
})

// Captured from a real `agy -p … --output-format stream-json` run (agy 1.5.22,
// 2026-12-02, gemini-4-hydrogen-low): write a file, run `ls`, reply "done".
// Paths are scrubbed to /wt and the init tool list is cut to three entries.
const AGY_RUN = [
  '{"event":"init","conversation_id":"ccb963be-da7f-4b3e-b244-7f46055f362c","init":{"model":"gemini-4-hydrogen-low","cwd":"/wt","tools":["ask_custom_permission","ask_permission","ask_question"],"permission_mode":"request-review"}}',
  '{"event":"step_update","step_update":{"conversation_id":"ccb963be-da7f-4b3e-b244-7f46055f362c","step_index":0,"state":"DONE","step_type":"user_input"}}',
  '{"event":"step_update","step_update":{"conversation_id":"ccb963be-da7f-4b3e-b244-7f46055f362c","step_index":1,"state":"DONE","step_type":"agent_response","duration_seconds":2.791042,"usage":{"input_tokens":11162,"output_tokens":287,"thinking_tokens":188,"cache_read_tokens":0,"total_tokens":11449}}}',
  '{"event":"step_update","step_update":{"conversation_id":"ccb963be-da7f-4b3e-b244-7f46055f362c","step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"write_file","tool_info":{"name":"write_file","parameters":{"Path":"/wt/b.txt"}}}}',
  '{"event":"step_update","step_update":{"conversation_id":"ccb963be-da7f-4b3e-b244-7f46055f362c","step_index":2,"state":"DONE","step_type":"tool","tool_name":"write_file","duration_seconds":1.646808,"tool_info":{"name":"write_file","parameters":{"Path":"/wt/b.txt"}}}}',
  '{"event":"step_update","step_update":{"conversation_id":"ccb963be-da7f-4b3e-b244-7f46055f362c","step_index":3,"state":"DONE","step_type":"agent_response","duration_seconds":2.567028,"usage":{"input_tokens":2419,"output_tokens":44,"thinking_tokens":5,"cache_read_tokens":9113,"total_tokens":2463}}}',
  '{"event":"step_update","step_update":{"conversation_id":"ccb963be-da7f-4b3e-b244-7f46055f362c","step_index":4,"state":"ACTIVE","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"ls"}}}}',
  '{"event":"step_update","step_update":{"conversation_id":"ccb963be-da7f-4b3e-b244-7f46055f362c","step_index":4,"state":"DONE","step_type":"tool","tool_name":"run_command","duration_seconds":0.749906,"tool_info":{"name":"run_command","parameters":{"CommandLine":"ls"},"output":"Created At: 2026-12-02T11:25:53-08:00\\nCompleted At: 2026-12-02T11:25:53-08:00\\nCommand exited with code 0.\\n\\nCommand output:\\na.txt\\tb.txt\\r\\n"}}}',
  '{"event":"step_update","step_update":{"conversation_id":"ccb963be-da7f-4b3e-b244-7f46055f362c","step_index":5,"state":"ACTIVE","step_type":"agent_response","text_delta":"done"}}',
  '{"event":"step_update","step_update":{"conversation_id":"ccb963be-da7f-4b3e-b244-7f46055f362c","step_index":5,"state":"DONE","step_type":"agent_response","text_delta":"\\n","duration_seconds":4.452472,"usage":{"input_tokens":2193,"output_tokens":10,"thinking_tokens":8,"cache_read_tokens":9483,"total_tokens":2203}}}',
  '{"event":"result","result":{"conversation_id":"ccb963be-da7f-4b3e-b244-7f46055f362c","status":"SUCCESS","response":"done\\n","duration_seconds":11.665064,"num_turns":1,"usage":{"input_tokens":15774,"output_tokens":341,"thinking_tokens":201,"cache_read_tokens":18596,"total_tokens":16115}}}',
]

// Real `--print-timeout 2s` run: agy exits 3 and the result carries the error.
const AGY_TIMEOUT_RESULT =
  '{"event":"result","result":{"conversation_id":"abcc89ca-4796-4aaf-9943-4a65385d7616","status":"ERROR","response":"","error":"print timeout after 2s with the turn still in progress; the response is partial","duration_seconds":0,"num_turns":1,"usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0},"finished_reason":"print_timeout"}}'

describe('createAgentStreamDecoder — antigravity (agy stream-json)', () => {
  it('renders tool breadcrumbs, streamed text once, and a usage line', () => {
    const decoder = createAgentStreamDecoder('antigravity', true)
    const out = decoder.write(`${AGY_RUN.join('\n')}\n`) + decoder.end()
    expect(out).toBe(
      '\n[tool] write_file\n\n[tool] run_command\ndone\n\n[usage · 11.7s · 16115 tok]\n',
    )
  })

  it('survives a line split across chunks', () => {
    const decoder = createAgentStreamDecoder('antigravity', true)
    const line = AGY_RUN[8]
    expect(decoder.write(line.slice(0, 40))).toBe('')
    expect(decoder.write(`${line.slice(40)}\n`)).toBe('done')
  })

  it('surfaces an ERROR result instead of swallowing it', () => {
    const decoder = createAgentStreamDecoder('antigravity', true)
    expect(decoder.write(`${AGY_TIMEOUT_RESULT}\n`)).toBe(
      '\n[error] print timeout after 2s with the turn still in progress; the response is partial\n',
    )
  })

  it('falls back to the final response when nothing streamed', () => {
    const decoder = createAgentStreamDecoder('antigravity', true)
    const result = JSON.stringify({
      event: 'result',
      result: { status: 'SUCCESS', response: 'all done\n', duration_seconds: 1, usage: {} },
    })
    expect(decoder.write(`${result}\n`)).toBe('all done\n\n[usage · 1.0s]\n')
  })
})

// macOS `script -q /dev/null …` with stdin closed writes "^D\b\b" to the pty
// ahead of the child's first byte, so the first JSON line arrives prefixed.
describe('createAgentStreamDecoder — pty prefix on the first line', () => {
  it('still decodes a JSON line behind the ^D backspace prefix', () => {
    const decoder = createAgentStreamDecoder('antigravity', true)
    expect(decoder.write(`^D\b\b${AGY_RUN[0]}\n${AGY_RUN[8]}\n`)).toBe('done')
  })

  it('leaves a genuinely non-JSON line alone', () => {
    const decoder = createAgentStreamDecoder('claude', true)
    expect(decoder.write('warning: {not json\n')).toBe('warning: {not json\n')
  })
})
