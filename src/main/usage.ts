import { execFile, execFileSync } from 'node:child_process'
import { userInfo } from 'node:os'
import { promisify } from 'node:util'
import { enginePath } from './settings'
import { parseAgyQuotaBucket, parseAgyQuotaMap, readStatusLine } from './statusline'
import type { SessionEngineId } from '../shared/engines'
import type { Usage, UsageWindow } from '../shared/types/app'
export type { Usage } from '../shared/types/app'

const execFileAsync = promisify(execFile)

// ---------------------------------------------------------------------------
// Plan usage — mirrors Claude Code's `/usage` and Antigravity's `agy usage`.
//
// Claude:
//   Primary: statusLine cache (zero API calls, never throttled).
//   Fallback: GET https://api.anthropic.com/api/oauth/usage with the OAuth
//   token in the macOS keychain ("Claude Code-credentials"). Cached + backoff
//   on 429.
//
// Antigravity (`agy`):
//   Primary: statusLine cache (`quota.{gemini,3p}-{5h,weekly}`).
//   Fallback: `agy usage --json` (cached for TTL).
// ---------------------------------------------------------------------------

const TTL = 30_000
let cache: Usage | null = null
let agyCache: Usage | null = null
let backoffUntil = 0

export function _resetUsageCacheForTest(): void {
  cache = null
  agyCache = null
  backoffUntil = 0
}

function keychainOauth(): {
  accessToken: string
  subscriptionType?: string
  rateLimitTier?: string
} | null {
  try {
    const raw = execFileSync(
      'security',
      ['find-generic-password', '-s', 'Claude Code-credentials', '-a', userInfo().username, '-w'],
      { encoding: 'utf8' },
    )
    const o = JSON.parse(raw)
    return o.claudeAiOauth || o
  } catch {
    return null
  }
}

function win(w: any): UsageWindow {
  if (!w) return null
  const pct =
    typeof w.used_percentage === 'number'
      ? w.used_percentage
      : typeof w.utilization === 'number'
        ? w.utilization * 100
        : 0
  const resetsAt = typeof w.resets_at === 'number' ? w.resets_at : null
  return { pct, resetsAt }
}

/** Parse stdout from `agy usage --json` into TerMinal's Usage shape. */
export function parseAgyUsageJson(raw: string, modelHint?: string, now = Date.now()): Usage {
  const j: any = JSON.parse(raw)
  const groups: any[] = Array.isArray(j?.command?.data?.groups) ? j.command.data.groups : []
  const byId: Record<string, any> = {}
  for (const g of groups) {
    if (!Array.isArray(g?.buckets)) continue
    for (const b of g.buckets) {
      if (b && typeof b.id === 'string') byId[b.id] = b
    }
  }
  let { fiveHour, sevenDay, quotaPool } = parseAgyQuotaMap(
    byId,
    modelHint ? { id: modelHint } : undefined,
    now,
  )
  // Fallback if bucket IDs ever change: match by `window` on the first group.
  if (!fiveHour && !sevenDay && groups[0]?.buckets) {
    for (const b of groups[0].buckets) {
      if (b?.window === '5h' && !fiveHour) fiveHour = parseAgyQuotaBucket(b, now)
      if (b?.window === 'weekly' && !sevenDay) sevenDay = parseAgyQuotaBucket(b, now)
    }
    if (fiveHour || sevenDay) quotaPool = groups[0].name || 'Antigravity'
  }
  if (!fiveHour && !sevenDay) {
    return {
      ok: false,
      plan: 'Antigravity',
      tier: '',
      fiveHour: null,
      sevenDay: null,
      overagePct: null,
      stale: false,
      error: 'no agy quota data',
      ts: now,
    }
  }
  return {
    ok: true,
    plan: quotaPool || 'Antigravity',
    tier: '',
    fiveHour,
    sevenDay,
    overagePct: null,
    stale: false,
    ts: now,
  }
}

export async function readAgyUsage(
  sessionId?: string,
  fetchJson?: () => Promise<string>,
): Promise<Usage> {
  const now = Date.now()

  if (sessionId) {
    const sl = readStatusLine(sessionId)
    if (sl && (sl.fiveHour || sl.sevenDay)) {
      return {
        ok: true,
        plan: sl.quotaPool || 'Antigravity',
        tier: '',
        fiveHour: sl.fiveHour ?? null,
        sevenDay: sl.sevenDay ?? null,
        overagePct: null,
        stale: false,
        ts: sl.ts,
      }
    }
  }

  if (agyCache && now - agyCache.ts < TTL) return agyCache

  try {
    const stdout = fetchJson
      ? await fetchJson()
      : (
          await execFileAsync(enginePath('antigravity'), ['usage', '--json'], {
            encoding: 'utf8',
            timeout: 10_000,
            maxBuffer: 1024 * 1024,
          })
        ).stdout
    const parsed = parseAgyUsageJson(stdout, undefined, now)
    if (parsed.ok) agyCache = parsed
    return parsed
  } catch (e) {
    return agyCache
      ? { ...agyCache, stale: true }
      : {
          ok: false,
          plan: 'Antigravity',
          tier: '',
          fiveHour: null,
          sevenDay: null,
          overagePct: null,
          stale: false,
          error: String((e as Error).message || 'agy usage failed'),
          ts: now,
        }
  }
}

export async function readUsage(sessionId?: string, engine?: SessionEngineId): Promise<Usage> {
  if (engine === 'antigravity') return readAgyUsage(sessionId)

  const now = Date.now()

  // Preferred source: the statusLine cache for the active session — zero API
  // calls, never throttled, and authoritative. Claude only emits rate_limits
  // after the first API response (and only for Pro/Max), so fall through to the
  // API when the cache lacks them.
  if (sessionId) {
    const sl = readStatusLine(sessionId)
    if (sl && (sl.fiveHour || sl.sevenDay)) {
      const creds = keychainOauth()
      return {
        ok: true,
        plan: creds?.subscriptionType || '',
        tier: creds?.rateLimitTier || '',
        fiveHour: sl.fiveHour ?? null,
        sevenDay: sl.sevenDay ?? null,
        overagePct: null,
        stale: false,
        ts: sl.ts,
      }
    }
  }

  if (cache && now - cache.ts < TTL) return cache
  if (now < backoffUntil && cache) return { ...cache, stale: true }

  const creds = keychainOauth()
  if (!creds?.accessToken) {
    cache = {
      ok: false,
      plan: '',
      tier: '',
      fiveHour: null,
      sevenDay: null,
      overagePct: null,
      stale: false,
      error: 'no Claude Code credentials',
      ts: now,
    }
    return cache
  }

  try {
    const res = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'anthropic-version': '2023-06-01',
        'User-Agent': 'TerMinal',
      },
    })
    if (res.status === 429) {
      backoffUntil = now + 90_000
      return cache
        ? { ...cache, stale: true }
        : { ...empty(creds), stale: true, error: 'rate limited', ts: now }
    }
    if (!res.ok) {
      return cache
        ? { ...cache, stale: true }
        : { ...empty(creds), error: `http ${res.status}`, ts: now }
    }
    const j: any = await res.json()
    const rl = j.rate_limits || j.rateLimits || {}
    const overage =
      typeof j.overage?.used_percentage === 'number'
        ? j.overage.used_percentage
        : typeof j.extra_usage?.used_percentage === 'number'
          ? j.extra_usage.used_percentage
          : null
    cache = {
      ok: true,
      plan: creds.subscriptionType || j.plan || '',
      tier: creds.rateLimitTier || '',
      fiveHour: win(rl.five_hour),
      sevenDay: win(rl.seven_day),
      overagePct: overage,
      stale: false,
      ts: now,
    }
    return cache
  } catch (e) {
    return cache
      ? { ...cache, stale: true }
      : { ...empty(creds), error: String((e as Error).message), ts: now }
  }
}

function empty(creds: { subscriptionType?: string; rateLimitTier?: string }): Usage {
  return {
    ok: false,
    plan: creds.subscriptionType || '',
    tier: creds.rateLimitTier || '',
    fiveHour: null,
    sevenDay: null,
    overagePct: null,
    stale: false,
    ts: Date.now(),
  }
}
