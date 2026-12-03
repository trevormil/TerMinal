import { mkdirSync, writeFileSync, chmodSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { terminalConfigDir } from './config-dir'

// ---------------------------------------------------------------------------
// Status-line shim — zero-API plan-usage + context source.
//
// Claude Code pipes a rich JSON blob to its configured `statusLine` command on
// every assistant message (model, context_window.*, rate_limits.*, cost.*).
// The `/api/oauth/usage` endpoint that backs the Plan Usage widget is heavily
// rate-limited (429s), so instead we point sessions we launch at a shim that
// tees that JSON to a per-session cache file. We read the cache (never the API)
// for the 5h/weekly gauges, and get the *authoritative* context_window_size
// (fixes the 200k-vs-1M guess). The shim then delegates to the user's own
// status line so their in-terminal display is preserved.
//
// Keyed by GT_TERMINAL_SESSION_ID — TerMinal sets it in the PTY env, and the
// statusLine command inherits it, so the shim needs no JSON parsing to know
// which file to write.
// ---------------------------------------------------------------------------

const CFG = (): string => terminalConfigDir()
const SHIM_PATH = (): string => join(CFG(), 'bin', 'statusline-shim.sh')
const AGY_SHIM_PATH = (): string => join(CFG(), 'bin', 'agy-statusline-shim.sh')
const CACHE_DIR = (): string => join(CFG(), 'statusline')

const SHIM = `#!/bin/bash
# Installed by TerMinal. Tees Claude Code's statusLine JSON to a per-session
# cache file, then delegates to the user's real status line. Do not edit —
# TerMinal rewrites this on launch.
input=$(cat)
dir="\${TERMINAL_CONFIG_DIR:-$HOME/.config/TerMinal}/statusline"
mkdir -p "$dir" 2>/dev/null
sid="\${GT_TERMINAL_SESSION_ID:-default}"
printf '%s' "$input" > "$dir/$sid.json.tmp" 2>/dev/null && mv -f "$dir/$sid.json.tmp" "$dir/$sid.json" 2>/dev/null
# Preserve the user's own status line, if any (read from disk so we never
# recurse into this shim). Falls back to a compact model · context line.
orig=$(jq -r '.statusLine.command // empty' "$HOME/.claude/settings.json" 2>/dev/null)
if [ -n "$orig" ] && [ "$orig" != "$0" ]; then
  printf '%s' "$input" | eval "$orig"
else
  printf '%s' "$input" | jq -r '"\\(.model.display_name) · \\(.context_window.used_percentage // 0)% ctx"' 2>/dev/null || true
fi
`

const AGY_SHIM = `#!/bin/bash
# Installed by TerMinal. Tees Antigravity CLI (agy) statusLine JSON to a
# per-session cache file, then delegates to the user's real agy status line.
# Do not edit — TerMinal rewrites this on launch.
input=$(cat)
dir="\${TERMINAL_CONFIG_DIR:-$HOME/.config/TerMinal}/statusline"
mkdir -p "$dir" 2>/dev/null
sid="\${GT_TERMINAL_SESSION_ID:-default}"
printf '%s' "$input" > "$dir/$sid.json.tmp" 2>/dev/null && mv -f "$dir/$sid.json.tmp" "$dir/$sid.json" 2>/dev/null
orig=$(jq -r '.statusLine.command // empty' "$HOME/.gemini/antigravity-cli/settings.json" 2>/dev/null)
if [ -n "$orig" ] && [ "$orig" != "$0" ]; then
  printf '%s' "$input" | eval "$orig"
else
  printf '%s' "$input" | jq -r '"\\(.model.display_name // .model.id // "agy") · \\(.context_window.used_percentage // 0)% ctx"' 2>/dev/null || true
fi
`

/** Write the statusline shims to the stable bin path. Idempotent; called on launch. */
export function installStatuslineShim(): void {
  try {
    mkdirSync(join(CFG(), 'bin'), { recursive: true })
    writeFileSync(SHIM_PATH(), SHIM, { mode: 0o755 })
    chmodSync(SHIM_PATH(), 0o755)
    writeFileSync(AGY_SHIM_PATH(), AGY_SHIM, { mode: 0o755 })
    chmodSync(AGY_SHIM_PATH(), 0o755)
  } catch {
    /* best effort */
  }
}

/** The `--settings` JSON string that wires a Claude or agy session to its shim. */
export function statuslineSettingsArg(engine: 'claude' | 'antigravity' = 'claude'): string {
  if (engine === 'antigravity') {
    return JSON.stringify({
      statusLine: { type: 'command', command: AGY_SHIM_PATH() },
    })
  }
  return JSON.stringify({
    statusLine: { type: 'command', command: SHIM_PATH(), padding: 1 },
  })
}

export type StatusLineWindow = { pct: number; resetsAt: number | null } | null

export type StatusLine = {
  ts: number // file mtime (ms)
  model?: { id?: string; display_name?: string }
  contextWindowSize?: number
  contextUsedPct?: number
  fiveHour?: StatusLineWindow
  sevenDay?: StatusLineWindow
  quotaPool?: string
  costUsd?: number
}

function win(w: any): StatusLineWindow {
  if (!w || typeof w.used_percentage !== 'number') return null
  return { pct: w.used_percentage, resetsAt: typeof w.resets_at === 'number' ? w.resets_at : null }
}

/** Parse an agy quota bucket (`remaining_fraction`, `reset_time`, `reset_in_seconds`). */
export function parseAgyQuotaBucket(b: any, nowMs = Date.now()): StatusLineWindow {
  if (!b || b.disabled === true || typeof b.remaining_fraction !== 'number') return null
  const pct = Math.max(0, Math.min(100, (1 - b.remaining_fraction) * 100))
  let resetsAt: number | null = null
  if (typeof b.reset_time === 'string' && b.reset_time) {
    const parsed = Date.parse(b.reset_time)
    if (Number.isFinite(parsed) && parsed > 0) resetsAt = Math.floor(parsed / 1000)
  }
  if (resetsAt === null && typeof b.reset_in_seconds === 'number' && b.reset_in_seconds > 0) {
    resetsAt = Math.floor(nowMs / 1000) + Math.floor(b.reset_in_seconds)
  }
  return { pct, resetsAt }
}

const THIRD_PARTY_MODEL_RE = /claude|gpt|openai|anthropic|opus|sonnet|haiku/i

/** Normalize agy's `quota` map (`gemini-5h`, `gemini-weekly`, `3p-5h`, `3p-weekly`). */
export function parseAgyQuotaMap(
  quota: any,
  model?: { id?: string; display_name?: string },
  nowMs = Date.now(),
): { fiveHour: StatusLineWindow; sevenDay: StatusLineWindow; quotaPool?: string } {
  if (!quota || typeof quota !== 'object') return { fiveHour: null, sevenDay: null }
  const modelHint = `${model?.id || ''} ${model?.display_name || ''}`
  const prefer3p = THIRD_PARTY_MODEL_RE.test(modelHint)
  const order: Array<{ prefix: 'gemini' | '3p'; label: string }> = prefer3p
    ? [
        { prefix: '3p', label: 'Claude & GPT' },
        { prefix: 'gemini', label: 'Gemini' },
      ]
    : [
        { prefix: 'gemini', label: 'Gemini' },
        { prefix: '3p', label: 'Claude & GPT' },
      ]
  for (const { prefix, label } of order) {
    const fiveHour = parseAgyQuotaBucket(quota[`${prefix}-5h`], nowMs)
    const sevenDay = parseAgyQuotaBucket(quota[`${prefix}-weekly`], nowMs)
    if (fiveHour || sevenDay) return { fiveHour, sevenDay, quotaPool: label }
  }
  return { fiveHour: null, sevenDay: null }
}

/** Read the cached statusLine JSON for a session, or null if absent/unreadable. */
export function readStatusLine(sessionId: string): StatusLine | null {
  if (!sessionId) return null
  const file = join(CACHE_DIR(), `${sessionId}.json`)
  try {
    const mtime = statSync(file).mtimeMs
    const j: any = JSON.parse(readFileSync(file, 'utf8'))
    const cw = j.context_window || {}
    const rl = j.rate_limits || {}
    let fiveHour = win(rl.five_hour)
    let sevenDay = win(rl.seven_day)
    let quotaPool: string | undefined
    if (!fiveHour && !sevenDay && j.quota && typeof j.quota === 'object') {
      const agy = parseAgyQuotaMap(j.quota, j.model, mtime)
      fiveHour = agy.fiveHour
      sevenDay = agy.sevenDay
      quotaPool = agy.quotaPool
    }
    return {
      ts: mtime,
      model: j.model,
      contextWindowSize:
        typeof cw.context_window_size === 'number' ? cw.context_window_size : undefined,
      contextUsedPct: typeof cw.used_percentage === 'number' ? cw.used_percentage : undefined,
      fiveHour,
      sevenDay,
      ...(quotaPool ? { quotaPool } : {}),
      costUsd: typeof j.cost?.total_cost_usd === 'number' ? j.cost.total_cost_usd : undefined,
    }
  } catch {
    return null
  }
}
