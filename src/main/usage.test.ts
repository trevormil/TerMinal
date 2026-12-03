import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { configPath } from './config-dir'
import { _resetUsageCacheForTest, parseAgyUsageJson, readAgyUsage, readUsage } from './usage'

const CACHE_DIR = configPath('statusline')
const SID = '__usage_agy_test__'
const file = join(CACHE_DIR, `${SID}.json`)

// Real payload captured from `agy usage --json`.
const REAL_AGY_USAGE_JSON = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.9769270420074463,
              reset_time: '2026-12-10T01:14:00Z',
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.9377081990242004,
              reset_time: '2026-12-03T06:14:00Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 1,
              reset_time: '1970-01-01T00:00:00Z',
            },
            {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 1,
              reset_time: '1970-01-01T00:00:00Z',
            },
          ],
        },
      ],
    },
  },
})

afterEach(() => {
  _resetUsageCacheForTest()
  try {
    rmSync(file)
  } catch {
    /* not written */
  }
})

describe('parseAgyUsageJson', () => {
  test('parses real `agy usage --json` output into 5h and weekly windows', () => {
    const u = parseAgyUsageJson(REAL_AGY_USAGE_JSON)
    expect(u.ok).toBe(true)
    expect(u.plan).toBe('Gemini')
    expect(u.fiveHour?.pct).toBeCloseTo((1 - 0.9377081990242004) * 100, 4)
    expect(u.fiveHour?.resetsAt).toBe(Math.floor(Date.parse('2026-12-03T06:14:00Z') / 1000))
    expect(u.sevenDay?.pct).toBeCloseTo((1 - 0.9769270420074463) * 100, 4)
    expect(u.sevenDay?.resetsAt).toBe(Math.floor(Date.parse('2026-12-10T01:14:00Z') / 1000))
  })

  test('selects 3p pool when modelHint is Claude/GPT and treats epoch-0 reset as null', () => {
    const u = parseAgyUsageJson(REAL_AGY_USAGE_JSON, 'claude-opus-5-5')
    expect(u.ok).toBe(true)
    expect(u.plan).toBe('Claude & GPT')
    expect(u.fiveHour).toEqual({ pct: 0, resetsAt: null })
    expect(u.sevenDay).toEqual({ pct: 0, resetsAt: null })
  })

  test('returns ok:false when no quota groups are present', () => {
    const u = parseAgyUsageJson(JSON.stringify({ status: 'SUCCESS', command: { data: {} } }))
    expect(u.ok).toBe(false)
    expect(u.error).toBe('no agy quota data')
  })
})

describe('readAgyUsage & readUsage dispatch', () => {
  test('prefers statusline cache over invoking `agy usage --json`', async () => {
    mkdirSync(CACHE_DIR, { recursive: true })
    writeFileSync(
      file,
      JSON.stringify({
        quota: {
          'gemini-5h': { remaining_fraction: 0.75, reset_time: '2026-12-03T06:14:00Z' },
          'gemini-weekly': { remaining_fraction: 0.6, reset_time: '2026-12-10T01:14:00Z' },
        },
      }),
    )
    let called = false
    const u = await readAgyUsage(SID, async () => {
      called = true
      return REAL_AGY_USAGE_JSON
    })
    expect(called).toBe(false)
    expect(u.ok).toBe(true)
    expect(u.fiveHour?.pct).toBeCloseTo(25, 5)
    expect(u.sevenDay?.pct).toBeCloseTo(40, 5)

    // Also verify readUsage(sid, 'antigravity') dispatches to the agy path.
    const u2 = await readUsage(SID, 'antigravity')
    expect(u2.ok).toBe(true)
    expect(u2.fiveHour?.pct).toBeCloseTo(25, 5)
  })

  test('falls back to `agy usage --json` and caches within TTL', async () => {
    let calls = 0
    const fetcher = async () => {
      calls++
      return REAL_AGY_USAGE_JSON
    }
    const first = await readAgyUsage(undefined, fetcher)
    const second = await readAgyUsage(undefined, fetcher)
    expect(calls).toBe(1)
    expect(first.ok).toBe(true)
    expect(second.fiveHour?.pct).toBeCloseTo(first.fiveHour!.pct, 5)
  })

  test('returns error when CLI fails and no cache exists', async () => {
    const u = await readAgyUsage(undefined, async () => {
      throw new Error('agy not found')
    })
    expect(u.ok).toBe(false)
    expect(u.error).toContain('agy not found')
  })
})
