import { describe, expect, test } from 'bun:test'
import { bgTaskCommand } from './bg-task-command'

// The tail of this builder is codex. An engine without its own branch runs
// codex under its own name, which is how Antigravity background tasks became
// `agy exec -s danger-full-access …` (agy has no exec subcommand).
const bin = (e: string): string => `/bin/${e}`

describe('bgTaskCommand', () => {
  test('antigravity: agy print mode, plain text so the log watcher sees MR:/DONE: lines', () => {
    expect(bgTaskCommand('antigravity', '/wt', 'P', 'gemini-4-hydrogen-low', bin)).toEqual({
      bin: '/bin/antigravity',
      args: ['-p', 'P', '--output-format', 'text', '--model', 'gemini-4-hydrogen-low'],
    })
    expect(bgTaskCommand('antigravity', '/wt', 'P', undefined, bin).args).toEqual([
      '-p',
      'P',
      '--output-format',
      'text',
    ])
    // Never pass "pro" or human display names to agy.
    expect(bgTaskCommand('antigravity', '/wt', 'P', 'pro', bin).args).toEqual([
      '-p',
      'P',
      '--output-format',
      'text',
      '--model',
      'gemini-4-neon-high',
    ])
    expect(bgTaskCommand('antigravity', '/wt', 'P', 'Gemini Neon (Medium)', bin).args).toEqual([
      '-p',
      'P',
      '--output-format',
      'text',
      '--model',
      'gemini-4-neon-medium',
    ])
  })

  test('each engine keeps its own binary; only codex lands on codex', () => {
    for (const e of ['claude', 'cursor', 'hermes', 'openrouter', 'antigravity'] as const)
      expect(bgTaskCommand(e, '/wt', 'P', undefined, bin).bin).not.toBe('/bin/codex')
    expect(bgTaskCommand('codex', '/wt', 'P', 'gpt-5', bin)).toEqual({
      bin: '/bin/codex',
      args: ['exec', '-s', 'danger-full-access', '-C', '/wt', '--model', 'gpt-5', 'P'],
    })
  })
})
