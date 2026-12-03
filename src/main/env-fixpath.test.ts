import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Ticket 0046: fixPath() runs a login-shell probe synchronously at app start,
// before any window exists. An interactive zsh can ignore SIGTERM, and with the
// default kill signal the 5 s timeout then never freed the main thread — the
// installed app hung with no window. This fake $SHELL ignores SIGTERM the same
// way; fixPath() must still return shortly after its timeout.
test('fixPath returns after its timeout even when the shell ignores SIGTERM', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fixpath-'))
  try {
    const shell = join(dir, 'stubborn-shell')
    writeFileSync(shell, "#!/bin/sh\ntrap '' TERM\nwhile :; do sleep 1; done\n")
    chmodSync(shell, 0o755)
    const mod = resolve(import.meta.dir, 'env.ts')
    const t0 = Date.now()
    const r = spawnSync(
      'bun',
      [
        '-e',
        `import { fixPath } from ${JSON.stringify(mod)}; fixPath(500); console.log(process.env.PATH)`,
      ],
      {
        env: { ...process.env, SHELL: shell, TERMINAL_CONFIG_DIR: dir },
        encoding: 'utf8',
        timeout: 15_000, // the bug: without SIGKILL this would run until here
      },
    )
    const elapsed = Date.now() - t0
    expect(r.signal).toBeNull() // not killed by the test's own guard
    expect(elapsed).toBeLessThan(10_000)
    // The well-known fallback dirs are still merged in when the probe fails.
    expect(r.stdout).toContain('/usr/local/bin')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 20_000)
