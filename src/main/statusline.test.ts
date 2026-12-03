import { test, expect, describe, afterEach } from 'bun:test'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { readStatusLine, statuslineSettingsArg } from './statusline'
import { configPath } from './config-dir'

// Through the seam, not homedir(): this test used to write into the operator's
// REAL ~/.config/TerMinal/statusline/ on every run. It only started failing once
// statusline.ts began honouring TERMINAL_CONFIG_DIR — which is exactly the
// pollution ticket 108 exists to make impossible.
const CACHE_DIR = configPath('statusline')
const SID = '__statusline_test__'
const file = join(CACHE_DIR, `${SID}.json`)

function writeCache(obj: unknown) {
  mkdirSync(CACHE_DIR, { recursive: true })
  writeFileSync(file, JSON.stringify(obj))
}

afterEach(() => {
  try {
    rmSync(file)
  } catch {
    /* not written */
  }
})

describe('readStatusLine', () => {
  test('parses rate_limits and context_window', () => {
    writeCache({
      model: { id: 'claude-opus-4-8', display_name: 'Opus' },
      context_window: { context_window_size: 1_000_000, used_percentage: 12 },
      rate_limits: {
        five_hour: { used_percentage: 23.5, resets_at: 1738425600 },
        seven_day: { used_percentage: 41.2, resets_at: 1738857600 },
      },
      cost: { total_cost_usd: 0.42 },
    })
    const sl = readStatusLine(SID)
    expect(sl?.contextWindowSize).toBe(1_000_000)
    expect(sl?.contextUsedPct).toBe(12)
    expect(sl?.fiveHour).toEqual({ pct: 23.5, resetsAt: 1738425600 })
    expect(sl?.sevenDay).toEqual({ pct: 41.2, resetsAt: 1738857600 })
    expect(sl?.costUsd).toBe(0.42)
  })

  test('rate_limits absent (pre-first-response) → null windows, still reads context', () => {
    writeCache({
      model: { display_name: 'Opus' },
      context_window: { context_window_size: 200_000, used_percentage: 3 },
    })
    const sl = readStatusLine(SID)
    expect(sl?.fiveHour).toBeNull()
    expect(sl?.sevenDay).toBeNull()
    expect(sl?.contextWindowSize).toBe(200_000)
  })

  test('missing file → null', () => {
    expect(readStatusLine('__definitely_absent__')).toBeNull()
  })

  test('empty sessionId → null (no active session)', () => {
    expect(readStatusLine('')).toBeNull()
  })

  test('garbage json → null', () => {
    mkdirSync(CACHE_DIR, { recursive: true })
    writeFileSync(file, 'not json{')
    expect(readStatusLine(SID)).toBeNull()
  })

  test('parses agy quota map (Gemini model prefers gemini-* buckets)', () => {
    writeCache({
      model: { id: 'gemini-4-neon', display_name: 'Gemini 4 Neon' },
      context_window: { context_window_size: 1_000_000, used_percentage: 24.5 },
      quota: {
        'gemini-5h': {
          remaining_fraction: 0.88,
          reset_time: '2026-12-03T06:14:00Z',
          reset_in_seconds: 14400,
        },
        'gemini-weekly': {
          remaining_fraction: 0.71,
          reset_time: '2026-12-10T01:14:00Z',
          reset_in_seconds: 432000,
        },
        '3p-5h': {
          remaining_fraction: 1,
          reset_time: '1970-01-01T00:00:00Z',
        },
      },
    })
    const sl = readStatusLine(SID)
    expect(sl?.quotaPool).toBe('Gemini')
    expect(sl?.fiveHour?.pct).toBeCloseTo(12, 5)
    expect(sl?.fiveHour?.resetsAt).toBe(Math.floor(Date.parse('2026-12-03T06:14:00Z') / 1000))
    expect(sl?.sevenDay?.pct).toBeCloseTo(29, 5)
    expect(sl?.sevenDay?.resetsAt).toBe(Math.floor(Date.parse('2026-12-10T01:14:00Z') / 1000))
    expect(sl?.contextWindowSize).toBe(1_000_000)
    expect(sl?.contextUsedPct).toBe(24.5)
  })

  test('parses agy quota map (Claude/GPT model prefers 3p-* buckets and ignores epoch-0 reset)', () => {
    writeCache({
      model: { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
      quota: {
        'gemini-5h': { remaining_fraction: 0.5, reset_time: '2026-12-03T06:14:00Z' },
        '3p-5h': { remaining_fraction: 0.9, reset_time: '1970-01-01T00:00:00Z' },
        '3p-weekly': { remaining_fraction: 0.8, reset_in_seconds: 3600 },
      },
    })
    const sl = readStatusLine(SID)
    expect(sl?.quotaPool).toBe('Claude & GPT')
    expect(sl?.fiveHour?.pct).toBeCloseTo(10, 5)
    expect(sl?.fiveHour?.resetsAt).toBeNull()
    expect(sl?.sevenDay?.pct).toBeCloseTo(20, 5)
    expect(sl?.sevenDay?.resetsAt).toBeGreaterThan(0)
  })
})

describe('statuslineSettingsArg', () => {
  test('points statusLine.command at the installed shim', () => {
    const j = JSON.parse(statuslineSettingsArg())
    expect(j.statusLine.type).toBe('command')
    expect(j.statusLine.command).toContain('statusline-shim.sh')
  })

  test('points agy statusLine.command at the agy shim', () => {
    const j = JSON.parse(statuslineSettingsArg('antigravity'))
    expect(j.statusLine.type).toBe('command')
    expect(j.statusLine.command).toContain('agy-statusline-shim.sh')
  })
})
