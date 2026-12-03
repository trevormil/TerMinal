import { test, expect } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

// ~/.claude.json is Claude Code's live, auth-bearing state. The registrar
// rewrites the whole file, so it must preserve every unrelated key — and via
// atomicWrite (temp+rename) the on-disk result must always be valid JSON.
// Run in a child process with HOME set at startup (os.homedir() reads it then),
// which both makes the override reliable and guarantees we never touch the real
// ~/.claude.json.
test('registerWithClaude preserves unrelated ~/.claude.json state and adds the server', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'terminal-mcp-')))
  try {
    mkdirSync(join(home, '.config', 'TerMinal', 'bin'), { recursive: true })
    writeFileSync(join(home, '.config', 'TerMinal', 'bin', 'terminal-mcp-server'), '#!/bin/sh\n')
    writeFileSync(
      join(home, '.claude.json'),
      JSON.stringify({
        authToken: 'keep-me',
        projects: { a: 1 },
        mcpServers: { other: { command: 'x', args: [] } },
      }),
    )

    const mod = resolve(import.meta.dir, 'mcp-register.ts')
    const out = execFileSync(
      'bun',
      [
        '-e',
        `import { registerWithClaude } from ${JSON.stringify(mod)}; console.log(JSON.stringify(registerWithClaude()))`,
      ],
      {
        env: {
          ...process.env,
          HOME: home,
          TERMINAL_CONFIG_DIR: join(home, '.config', 'TerMinal'),
        },
        encoding: 'utf8',
      },
    )
    expect(JSON.parse(out.trim()).ok).toBe(true)

    const json = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'))
    expect(json.authToken).toBe('keep-me') // unrelated auth state preserved
    expect(json.projects).toEqual({ a: 1 })
    expect(json.mcpServers.other).toBeDefined() // sibling MCP server preserved
    expect(json.mcpServers['terminal-harness']).toBeDefined() // ours added
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// ---- Antigravity (agy): ~/.gemini/config/mcp_config.json --------------------
// Ticket 0045: without this registration an agy session has no ticket tools and
// invents an in-repo backlog. Same child-process + temp-HOME isolation as above.
function runAgy(home: string): { ok: boolean; action: string; error?: string } {
  const mod = resolve(import.meta.dir, 'mcp-register.ts')
  const out = execFileSync(
    'bun',
    [
      '-e',
      `import { registerWithAgy } from ${JSON.stringify(mod)}; console.log(JSON.stringify(registerWithAgy()))`,
    ],
    {
      env: { ...process.env, HOME: home, TERMINAL_CONFIG_DIR: join(home, '.config', 'TerMinal') },
      encoding: 'utf8',
    },
  )
  return JSON.parse(out.trim())
}

function agyHome(): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'terminal-mcp-agy-')))
  mkdirSync(join(home, '.config', 'TerMinal', 'bin'), { recursive: true })
  writeFileSync(join(home, '.config', 'TerMinal', 'bin', 'terminal-mcp-server'), '#!/bin/sh\n')
  return home
}

const agyCfg = (home: string) => join(home, '.gemini', 'config', 'mcp_config.json')

test('registerWithAgy adds terminal-harness to the empty file agy ships', () => {
  const home = agyHome()
  try {
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true })
    writeFileSync(agyCfg(home), '') // agy's out-of-box state: a 0-byte file
    expect(runAgy(home)).toMatchObject({ ok: true, action: 'added' })
    const s = JSON.parse(readFileSync(agyCfg(home), 'utf8')).mcpServers['terminal-harness']
    expect(s.args).toEqual([join(home, '.config', 'TerMinal', 'bin', 'terminal-mcp-server')])
    expect(s.disabled).toBe(false) // matches what `agy mcp add` writes
    expect(runAgy(home)).toMatchObject({ ok: true, action: 'already-registered' })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('registerWithAgy preserves sibling servers and keeps a user disable on update', () => {
  const home = agyHome()
  try {
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true })
    writeFileSync(
      agyCfg(home),
      JSON.stringify({
        mcpServers: {
          fs: { command: 'npx', args: ['x'], disabled: false },
          'terminal-harness': { command: '/stale/bun', args: ['/stale/server'], disabled: true },
        },
      }),
    )
    expect(runAgy(home)).toMatchObject({ ok: true, action: 'updated' })
    const servers = JSON.parse(readFileSync(agyCfg(home), 'utf8')).mcpServers
    expect(servers.fs).toEqual({ command: 'npx', args: ['x'], disabled: false })
    expect(servers['terminal-harness'].args[0]).not.toBe('/stale/server')
    expect(servers['terminal-harness'].disabled).toBe(true) // user's choice kept
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('registerWithAgy does not create ~/.gemini when agy is not installed', () => {
  const home = agyHome()
  try {
    expect(runAgy(home)).toMatchObject({ ok: true, action: 'skip-not-installed' })
    expect(existsSync(join(home, '.gemini'))).toBe(false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('registerWithAgy leaves a malformed config untouched', () => {
  const home = agyHome()
  try {
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true })
    writeFileSync(agyCfg(home), '{ not json')
    expect(runAgy(home)).toMatchObject({ ok: false, action: 'skip' })
    expect(readFileSync(agyCfg(home), 'utf8')).toBe('{ not json')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
