import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// What the template CONTAINS is what a new repo gets: `scaffoldProject` copies
// the directory wholesale (cpSync, recursive), and `gh repo create --template`
// does the same. bootstrap.sh is the only path that picks individual files, so
// checking bootstrap alone proves nothing about the other two.
//
// The template used to carry `.TerMinal/backlog/.next-id`, `.TerMinal/sessions/`
// and README scaffolds for reviews/checks/reports. bootstrap stopped copying
// them, but every repo scaffolded from the app still got them — an in-repo
// backlog root, complete with an id counter, in the exact layout the sidecar
// exists to replace.

const TEMPLATE = join(import.meta.dir, '..', 'templates', 'project-template')
const STATE_AREAS = ['backlog', 'sessions', 'reviews', 'checks', 'reports']

describe('the project template ships no workflow state', () => {
  test('no in-repo state directories, in either layout', () => {
    const offenders: string[] = []
    for (const area of STATE_AREAS) {
      for (const rel of [area, `.${area}`, join('.TerMinal', area)]) {
        if (existsSync(join(TEMPLATE, rel))) offenders.push(rel)
      }
    }
    expect(offenders).toEqual([])
  })

  test('no .TerMinal at all — v2 is the default layout, no marker needed', () => {
    expect(existsSync(join(TEMPLATE, '.TerMinal'))).toBe(false)
  })

  test('no per-repo harness or agent boilerplate — all global now', () => {
    // Skills/hooks/bin ship with the tm plugin; default script agents are
    // seeded once into ~/.config/TerMinal/scripts by the plugin install; the
    // forge selector is auto-detected (sidecar override); the Codex stop hook
    // is plugin-served. A new repo gets NONE of these directories.
    expect(existsSync(join(TEMPLATE, '.claude'))).toBe(false)
    expect(existsSync(join(TEMPLATE, '.codex'))).toBe(false)
    expect(existsSync(join(TEMPLATE, '.agents'))).toBe(false)
  })

  test('what it DOES ship is repo-owned content (a guard matching nothing is not a guard)', () => {
    expect(statSync(join(TEMPLATE, 'docs')).isDirectory()).toBe(true)
    expect(statSync(join(TEMPLATE, '.github')).isDirectory()).toBe(true)
    expect(existsSync(join(TEMPLATE, 'CLAUDE.md'))).toBe(true)
  })
})

// CLAUDE.md is the first thing every agent reads in a bootstrapped repo, and it
// linked `[.agents/forge.md](./.agents/forge.md)` long after bootstrap stopped
// creating that file. A relative link to something the repo will not contain
// sends the model to a dead path on its very first lookup.
describe('template docs only link to files a bootstrapped repo will have', () => {
  const RELATIVE_LINK = /\]\((\.\/[^)]+)\)/g

  for (const doc of ['CLAUDE.md', 'README.md', 'AGENTS.md']) {
    test(doc, () => {
      const body = readFileSync(join(TEMPLATE, doc), 'utf8')
      const missing: string[] = []
      for (const [, target] of body.matchAll(RELATIVE_LINK)) {
        // Strip any anchor; a link to a heading in another file still needs
        // the file itself.
        const rel = target.replace(/#.*$/, '').replace(/^\.\//, '')
        if (!rel || rel.startsWith('http')) continue
        if (!existsSync(join(TEMPLATE, rel))) missing.push(target)
      }
      expect(missing).toEqual([])
    })
  }

  test('the guard sees relative links at all (a guard matching nothing is not a guard)', () => {
    const found = [...'see [x](./docs/architecture.md) and [y](./nope.md)'.matchAll(RELATIVE_LINK)]
    expect(found.map((m) => m[1])).toEqual(['./docs/architecture.md', './nope.md'])
  })
})

// Codex and Antigravity (agy) load AGENTS.md, never CLAUDE.md. Each AGENTS.md is
// a pointer: agy expands the @[..](CLAUDE.md) include and Codex follows the
// sentence. It must never become a second copy of the rules that can drift.
describe('AGENTS.md points at CLAUDE.md instead of copying it (#0049)', () => {
  const REPO = join(import.meta.dir, '..')
  for (const [label, dir] of [
    ['template', TEMPLATE],
    ['TerMinal itself', REPO],
  ] as const) {
    test(label, () => {
      const body = readFileSync(join(dir, 'AGENTS.md'), 'utf8')
      expect(body).toContain('@[CLAUDE.md](CLAUDE.md)')
      expect(body).toContain('Read CLAUDE.md first')
      expect(body.split('\n').length).toBeLessThan(15)
    })
  }

  // agy caps one rule file at 24,000 bytes AFTER expanding includes and
  // truncates the rest, so the pointed-at CLAUDE.md has to fit.
  test("the CLAUDE.md files it expands fit agy's 24 KB per-file rule cap", () => {
    for (const dir of [TEMPLATE, REPO])
      expect(statSync(join(dir, 'CLAUDE.md')).size).toBeLessThan(24_000 - 1_000)
  })

  describe("bootstrap.sh seeds it without clobbering a repo's own", () => {
    const boot = (dst: string) => {
      const home = mkdtempSync(join(tmpdir(), 'tm-boot-home-'))
      execFileSync('bash', [join(TEMPLATE, 'bootstrap.sh'), dst], {
        env: { PATH: process.env.PATH ?? '', HOME: home, TERMINAL_CONFIG_DIR: join(home, 'cfg') },
        stdio: 'ignore',
      })
      rmSync(home, { recursive: true, force: true })
    }

    test('a repo without one gets the pointer', () => {
      const dst = mkdtempSync(join(tmpdir(), 'tm-boot-dst-'))
      boot(dst)
      expect(readFileSync(join(dst, 'AGENTS.md'), 'utf8')).toBe(
        readFileSync(join(TEMPLATE, 'AGENTS.md'), 'utf8'),
      )
      rmSync(dst, { recursive: true, force: true })
    })

    test('an existing AGENTS.md is left exactly as it was', () => {
      const dst = mkdtempSync(join(tmpdir(), 'tm-boot-dst-'))
      writeFileSync(join(dst, 'AGENTS.md'), 'my own rules\n')
      boot(dst)
      expect(readFileSync(join(dst, 'AGENTS.md'), 'utf8')).toBe('my own rules\n')
      rmSync(dst, { recursive: true, force: true })
    })
  })
})
