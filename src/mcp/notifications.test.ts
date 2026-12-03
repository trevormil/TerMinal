import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Ticket 0045: Antigravity (agy) sends `notifications/roots/list_changed` right
// after connecting. JSON-RPC forbids answering a notification (no `id`); the
// server used to reply with an id-less "Method not found" error, which agy
// treats as an invalid message and drops the connection — leaving its sessions
// with no ticket tools. This replays agy's actual opening sequence.
test('the server never replies to a notification, and still answers requests after one', () => {
  const cfg = mkdtempSync(join(tmpdir(), 'mcp-notif-'))
  try {
    const lines = [
      { jsonrpc: '2.0', method: 'notifications/roots/list_changed', params: {} },
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: {} },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 4, method: 'ping' },
    ]
    const r = spawnSync('bun', [resolve(import.meta.dir, 'index.ts')], {
      input: lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
      env: { ...process.env, TERMINAL_CONFIG_DIR: cfg },
      encoding: 'utf8',
      timeout: 20_000,
    })
    const out = r.stdout
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
    // Every reply carries an id — none answers a notification.
    expect(out.every((m) => m.id !== undefined)).toBe(true)
    expect(out.map((m) => m.id)).toEqual([2, 3, 4])
    expect(out[1].result.tools.length).toBeGreaterThan(0)
    expect(out[2]).toEqual({ jsonrpc: '2.0', id: 4, result: {} }) // MCP ping → empty result
  } finally {
    rmSync(cfg, { recursive: true, force: true })
  }
})
