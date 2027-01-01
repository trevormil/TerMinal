import { describe, expect, test } from 'bun:test'
import {
  ANTIGRAVITY_PRO_MODEL,
  ENGINES,
  effortArgs,
  engineEffortsOf,
  engineSupportsEffort,
  coerceEffort,
  normalizeEngineModel,
  seedArgs,
  resumeArgs,
  modelArgs,
} from './engines'

// Reasoning-effort support (verified against each installed CLI's --help):
//   claude   --effort <low|medium|high|xhigh|max>
//   codex    -c model_reasoning_effort=<minimal|low|medium|high|xhigh>
//   pi       --thinking <off|minimal|low|medium|high|xhigh|max>
//   opencode --variant <minimal|low|medium|high|max>
//   openrouter/openai-compat: or-agent --effort (codex harness passthrough)
//   cursor/hermes: no effort control → null

describe('engine effort registry', () => {
  test('claude takes --effort with the Claude Code level set', () => {
    expect(effortArgs('claude', 'xhigh')).toEqual(['--effort', 'xhigh'])
    expect(engineEffortsOf('claude')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  })

  test('codex takes the config-key form usable by both TUI and exec', () => {
    expect(effortArgs('codex', 'high')).toEqual(['-c', 'model_reasoning_effort=high'])
    expect(engineEffortsOf('codex')).toContain('minimal')
    expect(engineEffortsOf('codex')).toContain('xhigh')
  })

  test('pi takes --thinking, opencode takes --variant', () => {
    expect(effortArgs('pi', 'max')).toEqual(['--thinking', 'max'])
    expect(effortArgs('opencode', 'high')).toEqual(['--variant', 'high'])
  })

  test('or-agent-harnessed engines take or-agent --effort', () => {
    expect(effortArgs('openrouter', 'high')).toEqual(['--effort', 'high'])
    expect(effortArgs('openai-compat', 'low')).toEqual(['--effort', 'low'])
  })

  test('cursor and hermes have no effort control', () => {
    expect(engineSupportsEffort('cursor')).toBe(false)
    expect(engineSupportsEffort('hermes')).toBe(false)
    expect(effortArgs('cursor', 'high')).toEqual([])
    expect(engineEffortsOf('cursor')).toEqual([])
  })

  test('empty/unknown inputs never emit args', () => {
    expect(effortArgs('claude', '')).toEqual([])
    expect(effortArgs('not-an-engine', 'high')).toEqual([])
    // a level the engine does not accept is dropped, not passed through
    expect(effortArgs('claude', 'minimal')).toEqual([])
    expect(effortArgs('codex', 'bogus')).toEqual([])
  })

  test('coerceEffort validates against the engine level set', () => {
    expect(coerceEffort('claude', 'high')).toBe('high')
    expect(coerceEffort('claude', 'minimal')).toBeUndefined()
    expect(coerceEffort('cursor', 'high')).toBeUndefined()
    expect(coerceEffort('claude', undefined)).toBeUndefined()
    expect(coerceEffort('claude', '')).toBeUndefined()
  })

  test('every engine declares effort explicitly (supported or null)', () => {
    for (const e of Object.values(ENGINES)) expect('effort' in e).toBe(true)
  })
})

describe('antigravity (agy)', () => {
  test('seeds with -i, resumes with --conversation, picks the model with --model', () => {
    expect(seedArgs('antigravity', 'hi')).toEqual(['-i', 'hi'])
    expect(resumeArgs('antigravity', 'abc')).toEqual(['--conversation', 'abc'])
    expect(modelArgs('antigravity', 'gemini-4-hydrogen-high')).toEqual([
      '--model',
      'gemini-4-hydrogen-high',
    ])
  })

  test('lists explicit kebab-case agy model IDs (including Neon) and has no effort control', () => {
    const ids = ENGINES.antigravity.models.map(({ id }) => id)
    expect(ids).toContain('gemini-4-neon-low')
    expect(ids).toContain('gemini-4-neon-medium')
    expect(ids).toContain('gemini-4-neon-high')
    expect(ids).toContain('gemini-4-neon-xhigh')
    expect(ids).toContain('gemini-4-carbon-medium')
    expect(ids).toContain('gemini-helium-high')
    expect(ids).toContain('gemini-helium-tiered-high')
    expect(ids).toContain('gemini-4-hydrogen-high')
    expect(ids).toContain('gemini-3.8-flash-tiered')
    expect(ids).toContain('gemini-3.5-flash-lite')
    expect(ids).toContain('claude-opus-5-5-high')
    expect(ids).toContain('claude-sonnet-5-5-medium')
    // Never ship the ambiguous "pro" alias or display names as IDs.
    expect(ids).not.toContain('pro')
    for (const id of ids) expect(id).not.toMatch(/\s/)
    expect(engineSupportsEffort('antigravity')).toBe(false)
    expect(ENGINES.antigravity.bin.candidates).toContain('~/.local/bin/agy')
  })

  test('normalizes the "pro" alias and human display names to explicit kebab-case IDs', () => {
    expect(normalizeEngineModel('antigravity', 'pro')).toBe(ANTIGRAVITY_PRO_MODEL)
    expect(normalizeEngineModel('antigravity', 'PRO')).toBe(ANTIGRAVITY_PRO_MODEL)
    expect(normalizeEngineModel('antigravity', 'Gemini Neon (Medium)')).toBe('gemini-4-neon-medium')
    expect(normalizeEngineModel('antigravity', 'Gemini 4 Neon (XHigh)')).toBe('gemini-4-neon-xhigh')
    expect(normalizeEngineModel('antigravity', 'Gemini Hydrogen (High)')).toBe(
      'gemini-4-hydrogen-high',
    )
    expect(normalizeEngineModel('antigravity', 'Claude Opus 5.5 (High)')).toBe(
      'claude-opus-5-5-high',
    )
    expect(normalizeEngineModel('antigravity', 'gemini-4-neon-low')).toBe('gemini-4-neon-low')
    expect(modelArgs('antigravity', 'pro')).toEqual(['--model', ANTIGRAVITY_PRO_MODEL])
    expect(modelArgs('antigravity', 'Gemini Neon (Medium)')).toEqual([
      '--model',
      'gemini-4-neon-medium',
    ])
    // Non-antigravity engines pass slugs through untouched.
    expect(normalizeEngineModel('claude', 'pro')).toBe('pro')
  })
})
