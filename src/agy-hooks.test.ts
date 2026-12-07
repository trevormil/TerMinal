import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The Antigravity (agy) adapter for the tm lifecycle hooks (#0048). agy sends
// camelCase input and expects every decision as JSON on stdout (exit 0), and
// FAILS OPEN on anything else — so a wrong shape here silently disables the
// main-branch guard. These drive the real script with agy-shaped payloads.

const HOOKS = join(import.meta.dir, '..', 'plugin', 'hooks')
const ADAPTER = join(HOOKS, 'agy-hook.sh')

let tmp: string
let home: string
let repo: string

function git(...args: string[]) {
  spawnSync('git', args, { cwd: repo, stdio: 'ignore' })
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'tm-agy-hooks-'))
  home = join(tmp, 'home')
  repo = join(tmp, 'repo')
  mkdirSync(home, { recursive: true })
  mkdirSync(repo, { recursive: true })
  git('init', '-q', '-b', 'main')
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init')
})

afterEach(() => rmSync(tmp, { recursive: true, force: true }))

// A controlled env: no inherited TerMinal session ids or FORCE override from
// the shell running the suite.
function run(mode: string, payload: unknown, env: Record<string, string> = {}) {
  const r = spawnSync('bash', [ADAPTER, mode], {
    input: JSON.stringify(payload),
    env: { PATH: process.env.PATH ?? '', HOME: home, TMPDIR: tmp, ...env },
    encoding: 'utf8',
  })
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr }
}

const toolCall = (cmd: string, cwd = repo) => ({
  conversationId: 'conv-1',
  hookEventName: 'PreToolUse',
  cwd,
  toolCall: { id: 't1', name: 'run_command', args: { CommandLine: cmd } },
})

describe('agy pre-tool-use → block-main-merge', () => {
  for (const cmd of [
    'git push origin main',
    'git push origin HEAD:master',
    'gh pr merge 12 --squash',
    'glab mr merge 3',
    'git push --all origin',
  ]) {
    test(`denies: ${cmd}`, () => {
      const r = run('pre-tool-use', toolCall(cmd))
      expect(r.status).toBe(0) // agy reads decisions from stdout, never the exit code
      const out = JSON.parse(r.stdout)
      expect(out.decision).toBe('deny')
      expect(out.reason).toContain('BLOCKED')
    })
  }

  test('denies a bare git push while the cwd is on main', () => {
    expect(JSON.parse(run('pre-tool-use', toolCall('git push')).stdout).decision).toBe('deny')
  })

  test('bare git push on a feature branch is not blocked', () => {
    git('checkout', '-q', '-b', 'feat/x')
    expect(run('pre-tool-use', toolCall('git push')).stdout).toBe('')
  })

  // agy's "allow" AUTO-APPROVES the call, skipping the user's permission
  // prompt. An unblocked command must get no decision at all.
  test('an unblocked command gets no decision (never "allow")', () => {
    const r = run('pre-tool-use', toolCall('git push origin feat/x'))
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })

  test('TERMINAL_FORCE_MAIN=1 in the env lets it through', () => {
    const r = run('pre-tool-use', toolCall('git push origin main'), { TERMINAL_FORCE_MAIN: '1' })
    expect(r.stdout).toBe('')
  })

  test('inline TERMINAL_FORCE_MAIN=1 lets it through', () => {
    expect(run('pre-tool-use', toolCall('TERMINAL_FORCE_MAIN=1 git push origin main')).stdout).toBe(
      '',
    )
  })

  test('the allow-direct-main allowlist lets a listed repo push bare on main', () => {
    mkdirSync(join(home, '.config', 'TerMinal'), { recursive: true })
    writeFileSync(join(home, '.config', 'TerMinal', 'allow-direct-main'), `${repo}\n`)
    expect(run('pre-tool-use', toolCall('git push')).stdout).toBe('')
  })

  // agy fails open, so an unreadable command must not mean "allowed".
  test('a renamed command field is still checked', () => {
    const r = run('pre-tool-use', {
      cwd: repo,
      toolCall: { name: 'run_command', args: { commandLine: 'git push origin main' } },
    })
    expect(JSON.parse(r.stdout).decision).toBe('deny')
  })

  describe('without jq on PATH', () => {
    // A PATH holding only what the adapter needs besides jq.
    let noJq: string
    beforeEach(() => {
      noJq = join(tmp, 'nojq-bin')
      mkdirSync(noJq)
      for (const tool of ['bash', 'cat', 'dirname', 'grep']) {
        const which = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' })
        symlinkSync(which.stdout.trim(), join(noJq, tool))
      }
    })

    test('push/merge commands fail closed', () => {
      const r = run('pre-tool-use', toolCall('gh pr merge 1'), { PATH: noJq })
      expect(r.status).toBe(0)
      const out = JSON.parse(r.stdout)
      expect(out.decision).toBe('deny')
      expect(out.reason).toContain('jq')
    })

    test('other commands are left alone', () => {
      expect(run('pre-tool-use', toolCall('ls -la'), { PATH: noJq }).stdout).toBe('')
    })
  })

  test('a payload without a command is a no-op', () => {
    const r = run('pre-tool-use', { toolCall: { name: 'view_file', args: {} } })
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })
})

describe('agy stop-notify', () => {
  let log: string
  beforeEach(() => {
    const bin = join(home, '.config', 'TerMinal', 'bin')
    mkdirSync(bin, { recursive: true })
    log = join(tmp, 'cli.log')
    writeFileSync(
      join(bin, 'terminal-cli'),
      `#!/bin/bash\necho "$*" >> "${log}"\ncat >> "${log}"\n`,
    )
    chmodSync(join(bin, 'terminal-cli'), 0o755)
  })

  test('files a completion item as Antigravity and lets the agent stop', () => {
    const payload = {
      conversationId: 'conv-9',
      cwd: repo,
      terminationReason: 'NO_TOOL_CALL',
      transcriptPath: '/x/t.jsonl',
    }
    const r = run('stop-notify', payload)
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({ decision: 'stop' })
    const called = readFileSync(log, 'utf8')
    expect(called).toContain('completion-hitl Antigravity')
    expect(called).toContain('conv-9') // the payload is piped through
  })

  test('a user-cancelled turn files nothing', () => {
    const r = run('stop-notify', { cwd: repo, terminationReason: 'USER_CANCELED' })
    expect(JSON.parse(r.stdout)).toEqual({ decision: 'stop' })
    expect(existsSync(log)).toBe(false)
  })
})

describe('agy remote-check', () => {
  let log: string
  const writeCli = (reply: string) => {
    mkdirSync(join(repo, 'bin'), { recursive: true })
    log = join(tmp, 'remote.log')
    // remote-check.sh prefers $CLAUDE_PROJECT_DIR/bin/terminal-cli; the adapter
    // sets that to agy's cwd.
    writeFileSync(
      join(repo, 'bin', 'terminal-cli'),
      `#!/bin/bash\n[ "$2" = list ] && exit 0\necho "$*" >> "${log}"\nprintf '%s' '${reply}'\n`,
    )
    chmodSync(join(repo, 'bin', 'terminal-cli'), 0o755)
  }
  // A function: `repo` is only set in beforeEach.
  const stopPayload = () => ({
    conversationId: 'conv-42',
    cwd: repo,
    terminationReason: 'NO_TOOL_CALL',
  })

  test('a phone message keeps the agent going with "continue"', () => {
    writeCli('hello from phone')
    const r = run('remote-check', stopPayload())
    expect(r.status).toBe(0)
    const out = JSON.parse(r.stdout)
    expect(out.decision).toBe('continue')
    expect(out.reason).toContain('hello from phone')
    const args = readFileSync(log, 'utf8')
    expect(args).toContain('--agent-session conv-42')
    expect(args).toContain(`--cwd ${repo}`)
  })

  test('matches on the TerMinal session id first, when agy runs in a TerMinal pty', () => {
    writeCli('hi')
    run('remote-check', stopPayload(), { GT_TERMINAL_SESSION_ID: 'pty-7' })
    expect(readFileSync(log, 'utf8')).toContain('--agent-session pty-7')
  })

  test('nothing to hand over lets the agent stop', () => {
    writeCli('')
    expect(JSON.parse(run('remote-check', stopPayload()).stdout)).toEqual({ decision: 'stop' })
  })

  test('no terminal-cli anywhere is a silent stop', () => {
    const r = run('remote-check', stopPayload(), { PATH: '/usr/bin:/bin' })
    expect(JSON.parse(r.stdout)).toEqual({ decision: 'stop' })
  })
})

describe('agy-hooks.json', () => {
  const cfg = JSON.parse(readFileSync(join(HOOKS, 'agy-hooks.json'), 'utf8'))
  const named = cfg.tm

  test("is agy's named-hook format: grouped PreToolUse on run_command, flat Stop", () => {
    expect(named.PreToolUse).toHaveLength(1)
    expect(named.PreToolUse[0].matcher).toBe('run_command')
    expect(named.PreToolUse[0].hooks[0].type).toBe('command')
    for (const h of named.Stop) {
      expect(h.type).toBe('command')
      expect(h.hooks).toBeUndefined()
    }
  })

  test('every command runs the executable adapter with a known mode', () => {
    const commands: string[] = [
      ...named.PreToolUse.flatMap((g: { hooks: { command: string }[] }) =>
        g.hooks.map((h) => h.command),
      ),
      ...named.Stop.map((h: { command: string }) => h.command),
    ]
    expect(commands).toEqual([
      '${CLAUDE_PLUGIN_ROOT}/hooks/agy-hook.sh pre-tool-use',
      '${CLAUDE_PLUGIN_ROOT}/hooks/agy-hook.sh stop-notify',
      '${CLAUDE_PLUGIN_ROOT}/hooks/agy-hook.sh remote-check',
    ])
    expect(statSync(ADAPTER).mode & 0o111).toBeGreaterThan(0)
  })
})
