import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { configPath } from './config-dir'

// Write via temp-file + rename. Both targets — ~/.claude.json (Claude Code's
// live, auth-bearing state) and ~/.codex/config.toml (holds unrelated
// projects/hooks/features blocks) — are rewritten whole; a plain writeFileSync
// truncates-then-writes, so a crash/kill mid-write can leave them empty or
// partial, destroying config we don't own. rename is atomic within a
// filesystem, and the temp sits in the same dir so the rename stays intra-fs.
function atomicWrite(path: string, data: string): void {
  const tmp = `${path}.terminal-tmp-${process.pid}`
  try {
    writeFileSync(tmp, data)
    renameSync(tmp, path)
  } catch (e) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      /* best effort */
    }
    throw e
  }
}

// Auto-register terminal-mcp-server with Claude Code, Codex CLI and Antigravity (agy) so every
// session — TerMinal-spawned or ad-hoc — discovers the harness tools natively
// (no per-repo .mcp.json, no operator config step). Runs at TerMinal startup
// after the binary is installed under ~/.config/TerMinal/bin.
//
// Both writes are idempotent: present-with-same-args → no-op; absent → patch;
// present-with-different-args → patch (covers a stale registration after a
// bun-path change or repo move). Safe to call on every boot.

const SERVER_NAME = 'terminal-harness'

function resolveBun(): string {
  try {
    const out = execFileSync('/usr/bin/which', ['bun'], { encoding: 'utf8' }).trim()
    if (out) return out
  } catch {
    /* fall through */
  }
  // Common installer locations as fallbacks (in priority order).
  const guesses = [
    join(homedir(), '.bun', 'bin', 'bun'),
    '/opt/homebrew/bin/bun',
    '/usr/local/bin/bun',
  ]
  for (const g of guesses) if (existsSync(g)) return g
  return 'bun' // last-ditch: hope PATH carries it (rare on cron-spawned shells)
}

function mcpServerPath(): string {
  return configPath('bin', 'terminal-mcp-server')
}

type RegisterResult = { ok: boolean; action: string; error?: string }

// Patch `mcpServers.terminal-harness` in a JSON config shaped
// `{ ..., "mcpServers": { "<name>": { "command": ..., "args": [...] } } }` —
// the shape both Claude Code and Antigravity (agy) use. Every unrelated key is
// preserved; the file is rewritten atomically. `extra` fields (agy's
// `disabled`) are only seeded on add — an existing value is kept, so a server
// the user turned off with `agy mcp disable` stays off.
function registerInJsonConfig(
  path: string,
  label: string,
  extra: Record<string, unknown> = {},
): RegisterResult {
  const serverPath = mcpServerPath()
  if (!existsSync(serverPath))
    return { ok: false, action: 'skip', error: `mcp server not installed at ${serverPath}` }
  const desired = { command: resolveBun(), args: [serverPath] }

  let json: Record<string, unknown> = {}
  if (existsSync(path)) {
    try {
      const text = readFileSync(path, 'utf8')
      // agy ships an empty (0-byte) mcp_config.json before any server is added.
      if (text.trim()) json = JSON.parse(text)
    } catch (e) {
      return {
        ok: false,
        action: 'skip',
        error: `${label} unreadable: ${(e as Error).message}`,
      }
    }
  }
  // The mcpServers field can ship as an object OR an empty array depending on
  // how the CLI initialized it. Normalize to object before we patch.
  const raw = (json as { mcpServers?: unknown }).mcpServers
  const servers: Record<string, unknown> =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const existing = servers[SERVER_NAME] as
    ({ command?: string; args?: string[] } & Record<string, unknown>) | undefined
  const sameCmd = existing?.command === desired.command
  const sameArgs =
    Array.isArray(existing?.args) && existing!.args.length === 1 && existing!.args[0] === serverPath
  if (existing && sameCmd && sameArgs) return { ok: true, action: 'already-registered' }
  servers[SERVER_NAME] = existing ? { ...existing, ...desired } : { ...desired, ...extra }
  ;(json as Record<string, unknown>).mcpServers = servers
  try {
    atomicWrite(path, JSON.stringify(json, null, 2))
    return { ok: true, action: existing ? 'updated' : 'added' }
  } catch (e) {
    return { ok: false, action: 'write-failed', error: (e as Error).message }
  }
}

// ---- Claude Code (~/.claude.json) -----------------------------------------
export function registerWithClaude(): RegisterResult {
  return registerInJsonConfig(join(homedir(), '.claude.json'), '~/.claude.json')
}

// ---- Antigravity CLI (~/.gemini/config/mcp_config.json) -------------------
// The file `agy mcp add` writes. Without this an agy session has no ticket
// tools and invents an in-repo backlog (ticket 0045). Skipped when ~/.gemini
// doesn't exist — never create agy's config dir for a user who hasn't
// installed it.
export function registerWithAgy(): RegisterResult {
  const gemini = join(homedir(), '.gemini')
  if (!existsSync(gemini)) return { ok: true, action: 'skip-not-installed' }
  const dir = join(gemini, 'config')
  try {
    mkdirSync(dir, { recursive: true })
  } catch (e) {
    return { ok: false, action: 'write-failed', error: (e as Error).message }
  }
  return registerInJsonConfig(join(dir, 'mcp_config.json'), '~/.gemini/config/mcp_config.json', {
    disabled: false,
  })
}

// ---- Codex CLI (~/.codex/config.toml) -------------------------------------
// Shape: TOML block [mcp_servers.<name>] with command = "..." + args = [...]
// We don't pull in a TOML parser for one block — match by literal heading +
// command/args lines; rewrite the block atomically. The codex config has
// many other unrelated blocks (projects, hooks, features), so we splice
// inside the existing file rather than rewriting it.
export function registerWithCodex(): { ok: boolean; action: string; error?: string } {
  const path = join(homedir(), '.codex', 'config.toml')
  const serverPath = mcpServerPath()
  if (!existsSync(serverPath))
    return { ok: false, action: 'skip', error: `mcp server not installed at ${serverPath}` }
  const bunPath = resolveBun()
  const heading = `[mcp_servers.${SERVER_NAME}]`
  const block = `${heading}\ncommand = ${JSON.stringify(bunPath)}\nargs = [${JSON.stringify(serverPath)}]\n`

  let text = ''
  if (existsSync(path)) {
    try {
      text = readFileSync(path, 'utf8')
    } catch (e) {
      return {
        ok: false,
        action: 'skip',
        error: `codex config unreadable: ${(e as Error).message}`,
      }
    }
  }

  // Find the existing block by heading. A TOML block ends at the next [...]
  // heading or EOF. We splice in-place so unrelated state stays intact.
  const headingIdx = text.indexOf(heading)
  if (headingIdx >= 0) {
    // Find the next heading after ours, OR EOF.
    const restStart = headingIdx + heading.length
    const nextHeadingMatch = text.slice(restStart).search(/\n\[/)
    const blockEnd = nextHeadingMatch >= 0 ? restStart + nextHeadingMatch + 1 : text.length
    const existing = text.slice(headingIdx, blockEnd).trim()
    const desired = block.trim()
    if (existing === desired) return { ok: true, action: 'already-registered' }
    text = text.slice(0, headingIdx) + block + text.slice(blockEnd)
  } else {
    // Append. Ensure exactly one blank line of separation if the file is
    // non-empty and doesn't already end in a newline.
    if (text && !text.endsWith('\n')) text += '\n'
    if (text && !text.endsWith('\n\n')) text += '\n'
    text += block
  }

  try {
    atomicWrite(path, text)
    return { ok: true, action: headingIdx >= 0 ? 'updated' : 'added' }
  } catch (e) {
    return { ok: false, action: 'write-failed', error: (e as Error).message }
  }
}

export function registerMcpEverywhere(): {
  claude: RegisterResult
  codex: RegisterResult
  agy: RegisterResult
} {
  return {
    claude: registerWithClaude(),
    codex: registerWithCodex(),
    agy: registerWithAgy(),
  }
}
