import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { terminalConfigDir } from './config-dir'

// Installs the tm plugin globally: copy the bundled plugin/ tree to the stable
// ~/.config/TerMinal/plugin path, then expose it to Claude Code as a
// skills-dir plugin via a ~/.claude/skills/tm symlink (auto-loads in every
// session as tm@skills-dir, skills namespaced /tm:*). Replaces the old
// per-repo bootstrap copies of skills/hooks/bin.

export type PluginPaths = {
  configDir?: string
  claudeSkillsDir?: string
  codexSkillsDir?: string
  pluginsDir?: string
  /** Antigravity's config dir (~/.gemini/config); plugins land in <it>/plugins/tm. */
  agyConfigDir?: string
}
export type PluginInstallResult = { ok: true; version: string } | { ok: false; error: string }
export type PluginStatus = {
  installed: boolean
  linked: boolean
  version?: string
  path?: string
  codexSkills?: number
  /** tm skills installed as a native Antigravity (agy) plugin; 0 when agy is absent. */
  agySkills?: number
  /** An unmanaged ~/.gemini/config/plugins/tm (e.g. a manual `agy plugin install`) we left alone. */
  agyForeign?: boolean
  /** A marketplace-installed plugin also named tm, which Claude loads instead. */
  shadowedBy?: string
}

function resolvePaths(opts?: PluginPaths): {
  configDir: string
  claudeSkillsDir: string
  codexSkillsDir: string
  pluginsDir: string
  agyConfigDir: string
} {
  // Env overrides are the same seam as terminalConfigDir(): syncCodexSkills
  // DELETES managed tm-* dirs, so a caller that forgets to pass a path must
  // not fall through to the developer's real ~/.codex/skills. src/
  // test-preload.ts points these at throwaway dirs for the whole suite.
  return {
    configDir: opts?.configDir ?? terminalConfigDir(),
    claudeSkillsDir:
      opts?.claudeSkillsDir ??
      process.env.TERMINAL_CLAUDE_SKILLS_DIR ??
      join(homedir(), '.claude', 'skills'),
    codexSkillsDir:
      opts?.codexSkillsDir ??
      process.env.TERMINAL_CODEX_SKILLS_DIR ??
      join(homedir(), '.codex', 'skills'),
    pluginsDir:
      opts?.pluginsDir ??
      process.env.TERMINAL_CLAUDE_PLUGINS_DIR ??
      join(homedir(), '.claude', 'plugins'),
    agyConfigDir: opts?.agyConfigDir ?? agyConfigDir(),
  }
}

// Antigravity's (agy) config dir. Same env seam as the paths above: the agy
// sync replaces <it>/plugins/tm, so a test must never fall through to the real
// one. Also read by skills.ts to list agy skills.
export function agyConfigDir(): string {
  return process.env.TERMINAL_AGY_CONFIG_DIR ?? join(homedir(), '.gemini', 'config')
}

// A plugin installed from a marketplace under the name `tm` wins over the
// skills-dir copy this app manages, and Claude then ignores
// ~/.claude/skills/tm entirely. Without this the panel would report a healthy
// link while a different (possibly stale) copy is what actually loads.
function findShadowingInstall(pluginsDir: string): string | undefined {
  try {
    const registry = JSON.parse(
      readFileSync(join(pluginsDir, 'installed_plugins.json'), 'utf8'),
    ) as { plugins?: Record<string, unknown> }
    return Object.keys(registry.plugins ?? {}).find((id) => id === 'tm' || id.startsWith('tm@'))
  } catch {
    return undefined // no registry, unreadable, or no marketplace plugins
  }
}

function readVersion(pluginDir: string): string | undefined {
  try {
    const manifest = JSON.parse(
      readFileSync(join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf8'),
    )
    return typeof manifest.version === 'string' ? manifest.version : undefined
  } catch {
    return undefined
  }
}

export function installTmPlugin(srcDir: string, opts?: PluginPaths): PluginInstallResult {
  const { configDir, claudeSkillsDir, codexSkillsDir, agyConfigDir } = resolvePaths(opts)
  const manifest = join(srcDir, '.claude-plugin', 'plugin.json')
  if (!existsSync(manifest))
    return { ok: false, error: `plugin source missing manifest: ${manifest}` }
  const version = readVersion(srcDir)
  if (!version) return { ok: false, error: `unreadable plugin.json version in ${srcDir}` }

  const dest = join(configDir, 'plugin')
  // pid-suffixed staging so two app *instances* (no single-instance lock)
  // never interleave writes into the same staging tree; within one process
  // this is synchronous and can't race.
  const staging = `${dest}.staging-${process.pid}`
  const old = `${dest}.old-${process.pid}`
  try {
    // Stage, then swap via two renames so the path a running Claude session
    // resolves through ~/.claude/skills/tm is only ever a complete tree — the
    // gap is between two rename syscalls, not a full recursive delete.
    rmSync(staging, { recursive: true, force: true })
    rmSync(old, { recursive: true, force: true })
    mkdirSync(configDir, { recursive: true })
    cpSync(srcDir, staging, { recursive: true })
    if (existsSync(dest)) renameSync(dest, old)
    renameSync(staging, dest)
  } catch (e) {
    // Roll the old tree back if the swap died between the renames.
    if (!existsSync(dest) && existsSync(old)) renameSync(old, dest)
    rmSync(staging, { recursive: true, force: true })
    return { ok: false, error: `plugin copy failed: ${e instanceof Error ? e.message : String(e)}` }
  }
  // Post-swap cleanup is best-effort: the install already succeeded, so a
  // failed delete must not fail the call. Sweeps this run's old tree plus any
  // staging/old leftovers from crashed runs whose pid is no longer alive.
  try {
    rmSync(old, { recursive: true, force: true })
    for (const entry of readdirSync(configDir)) {
      const m = entry.match(/^plugin\.(?:staging|old)-(\d+)$/)
      if (m && Number(m[1]) !== process.pid && !isProcessAlive(Number(m[1])))
        rmSync(join(configDir, entry), { recursive: true, force: true })
    }
  } catch {
    /* best effort */
  }

  const link = join(claudeSkillsDir, 'tm')
  try {
    mkdirSync(claudeSkillsDir, { recursive: true })
    let st
    try {
      st = lstatSync(link)
    } catch {
      st = null
    }
    if (st) {
      if (!st.isSymbolicLink()) {
        // A real ~/.claude/skills/tm is the user's own — never overwrite it.
        return {
          ok: false,
          error: `~/.claude/skills/tm exists and is not a symlink — move it aside to enable the tm plugin`,
        }
      }
      // A symlink pointing elsewhere is repointed (deliberate: symlinks here
      // are install wiring, not content; a user's real skill dir is protected
      // above).
      if (readlinkSync(link) !== dest) rmSync(link)
    }
    if (!existsSync(link)) symlinkSync(dest, link)
  } catch (e) {
    return {
      ok: false,
      error: `plugin symlink failed: ${e instanceof Error ? e.message : String(e)}`,
    }
  }

  // Vendor adapters beyond Claude. Codex has no plugin/namespace mechanism, so
  // the same skills sync in as tm-<name> dirs with ${CLAUDE_PLUGIN_ROOT}
  // resolved to the real install path. Best-effort — a broken codex install
  // must never fail the Claude-side install.
  try {
    syncCodexSkills(dest, codexSkillsDir)
  } catch {
    /* best effort */
  }
  // Antigravity loads native plugins from <config>/plugins/<name>/ — same
  // best-effort contract as codex.
  try {
    syncAgyPlugin(dest, agyConfigDir, version)
  } catch {
    /* best effort */
  }

  linkStateResolvers(dest, join(configDir, 'bin'))
  seedGlobalScripts(dest, join(configDir, 'scripts'))

  return { ok: true, version }
}

// Default script agents (health, drift, coverage, …) used to be copied into
// every repo's .agents/ by bootstrap. They are generic, so they now ship with
// the plugin and land ONCE in the global scripts dir — which every runtime
// (agent registry, cron, MCP server, remote host) already reads. Seed-if-absent
// only: a user's customized copy is never clobbered, and deleting a seeded
// script is respected until the next fresh install of that name.
export function seedGlobalScripts(pluginDir: string, scriptsDir: string): void {
  const src = join(pluginDir, 'scripts')
  let names: string[]
  try {
    names = readdirSync(src)
  } catch {
    return
  }
  try {
    mkdirSync(scriptsDir, { recursive: true })
    for (const name of names) {
      const dest = join(scriptsDir, name)
      if (existsSync(dest)) continue
      cpSync(join(src, name), dest)
      if (name.endsWith('.sh')) chmodSync(dest, 0o755)
    }
  } catch {
    /* best effort — a failed seed must not fail the install */
  }
}

// Skills tell the model to fall back to `tm-state-dir <area>` when the injected
// TERMINAL_<AREA>_DIR vars are absent — written bare, as a command. That only
// resolves if it is on PATH, and it was not: the app prepends <config>/bin
// (where terminal-cli and friends live) while the resolvers shipped only inside
// <config>/plugin/bin. So the one documented fallback was "command not found",
// and an agent following it wrote wherever the shell landed instead.
//
// Only the `tm-`prefixed resolvers are linked. The rest of plugin/bin
// (`status`, `activity`, `forge`, `hitl`) carries generic names that would
// shadow real commands on a PATH, and skills address those by absolute path.
export const LINKED_RESOLVERS = ['tm-state-dir', 'tm-state-dirs', 'tm-agent-spec'] as const

export function linkStateResolvers(pluginDir: string, binDir: string): void {
  try {
    mkdirSync(binDir, { recursive: true })
    for (const name of LINKED_RESOLVERS) {
      const target = join(pluginDir, 'bin', name)
      if (!existsSync(target)) continue
      const link = join(binDir, name)
      let st
      try {
        st = lstatSync(link)
      } catch {
        st = null
      }
      // A real file here is the user's own — never overwrite it. A symlink is
      // install wiring, so a stale one gets repointed rather than left behind.
      if (st && !st.isSymbolicLink()) continue
      if (st) {
        if (readlinkSync(link) === target) continue
        rmSync(link)
      }
      symlinkSync(target, link)
    }
  } catch {
    /* best effort — injected vars already cover every session the app spawns */
  }
}

// Copy plugin skills into a Codex global skills dir as tm-<name>, rewriting
// ${CLAUDE_PLUGIN_ROOT} (a Claude-only substitution) to the literal plugin
// path and the frontmatter name to the prefixed one. Only tm-* dirs are
// managed: stale ones are removed, everything else is left alone. No-ops when
// the harness isn't installed (parent dir missing).
export function syncCodexSkills(pluginDir: string, codexSkillsDir: string): void {
  if (!existsSync(dirname(codexSkillsDir))) return
  const srcSkills = join(pluginDir, 'skills')
  if (!existsSync(srcSkills)) return
  mkdirSync(codexSkillsDir, { recursive: true })

  const wanted = new Set<string>()
  for (const name of readdirSync(srcSkills)) {
    if (!statSync(join(srcSkills, name)).isDirectory()) continue
    const destName = `tm-${name}`
    wanted.add(destName)
    const dest = join(codexSkillsDir, destName)
    // Stage + rename per dir so a concurrent codex agent never reads a
    // half-copied skill.
    const stagingDir = `${dest}.staging-${process.pid}`
    rmSync(stagingDir, { recursive: true, force: true })
    cpSync(join(srcSkills, name), stagingDir, { recursive: true })
    resolvePluginRoot(stagingDir, pluginDir)
    const skillMd = join(stagingDir, 'SKILL.md')
    if (existsSync(skillMd)) {
      const body = readFileSync(skillMd, 'utf8')
      const next = body.replace(/^name:\s*\S+\s*$/m, `name: ${destName}`)
      if (next !== body) writeFileSync(skillMd, next)
    }
    rmSync(dest, { recursive: true, force: true })
    renameSync(stagingDir, dest)
  }
  for (const entry of readdirSync(codexSkillsDir)) {
    if (!entry.startsWith('tm-') || wanted.has(entry)) continue
    // Only directories are managed — a user's stray tm-*.md file is theirs.
    if (!lstatSync(join(codexSkillsDir, entry)).isDirectory()) continue
    // Another live process's staging dir is off-limits; stale staging dirs
    // from dead runs get swept with the rest.
    if (entry.includes('.staging-') && !entry.endsWith(`.staging-${process.pid}`)) {
      const pid = Number(entry.split('.staging-')[1])
      if (pid && isProcessAlive(pid)) continue
    }
    rmSync(join(codexSkillsDir, entry), { recursive: true, force: true })
  }
}

// ${CLAUDE_PLUGIN_ROOT} is a Claude-only substitution; every other harness sees
// it literally. Rewrite it to the real plugin path in a copied tree.
function resolvePluginRoot(dir: string, pluginDir: string): void {
  for (const file of walkFiles(dir)) {
    const body = readFileSync(file, 'utf8')
    const next = body.replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginDir)
    if (next !== body) writeFileSync(file, next)
  }
}

// Written into the agy plugin dir we own. A plugins/tm without it belongs to
// the user (say, their own `agy plugin install`) and is never replaced.
export const AGY_MANAGED_MARKER = '.terminal-managed'

// Install the tm skills as a native Antigravity plugin at
// <agyConfigDir>/plugins/tm: a root plugin.json (agy does not load the Claude
// .claude-plugin/ layout as-is), skills/ with ${CLAUDE_PLUGIN_ROOT} resolved,
// and hooks.json. agy namespaces plugin skills itself, so names stay unprefixed. The
// plugin's agents/ are TerMinal contracts, not agy subagents, and stay out.
// No-op when agy isn't installed (config dir missing) — never create it.
export function syncAgyPlugin(pluginDir: string, agyConfigDir: string, version: string): void {
  if (!existsSync(agyConfigDir)) return
  const srcSkills = join(pluginDir, 'skills')
  if (!existsSync(srcSkills)) return
  const pluginsDir = join(agyConfigDir, 'plugins')
  const dest = join(pluginsDir, 'tm')
  if (existsSync(dest) && !existsSync(join(dest, AGY_MANAGED_MARKER))) return

  // Staged OUTSIDE plugins/ so agy never discovers a half-written plugin, then
  // swapped in with two renames (same shape as installTmPlugin).
  const staging = join(agyConfigDir, `.tm-plugin.staging-${process.pid}`)
  const old = join(agyConfigDir, `.tm-plugin.old-${process.pid}`)
  rmSync(staging, { recursive: true, force: true })
  rmSync(old, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  cpSync(srcSkills, join(staging, 'skills'), { recursive: true })
  resolvePluginRoot(join(staging, 'skills'), pluginDir)
  let description = ''
  try {
    const m = JSON.parse(readFileSync(join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf8'))
    if (typeof m.description === 'string') description = m.description
  } catch {
    /* manifest already validated by the caller */
  }
  writeFileSync(
    join(staging, 'plugin.json'),
    JSON.stringify({ name: 'tm', version, author: 'TerMinal', description }, null, 2) + '\n',
  )
  writeFileSync(join(staging, AGY_MANAGED_MARKER), `Managed by TerMinal from ${pluginDir}\n`)
  // Lifecycle hooks (#0048). agy only loads hooks.json from the plugin ROOT and
  // in its own named-hook format, so plugin/hooks/agy-hooks.json ships in that
  // format and lands here with its script paths resolved.
  const agyHooks = join(pluginDir, 'hooks', 'agy-hooks.json')
  if (existsSync(agyHooks)) {
    writeFileSync(
      join(staging, 'hooks.json'),
      readFileSync(agyHooks, 'utf8').replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginDir),
    )
  }
  mkdirSync(pluginsDir, { recursive: true })
  try {
    if (existsSync(dest)) renameSync(dest, old)
    renameSync(staging, dest)
  } catch (e) {
    if (!existsSync(dest) && existsSync(old)) renameSync(old, dest)
    rmSync(staging, { recursive: true, force: true })
    throw e
  }
  rmSync(old, { recursive: true, force: true })
  for (const entry of readdirSync(agyConfigDir)) {
    const m = entry.match(/^\.tm-plugin\.(?:staging|old)-(\d+)$/)
    if (m && Number(m[1]) !== process.pid && !isProcessAlive(Number(m[1])))
      rmSync(join(agyConfigDir, entry), { recursive: true, force: true })
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function* walkFiles(dir: string): Generator<string> {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) yield* walkFiles(p)
    else yield p
  }
}

export function tmPluginStatus(opts?: PluginPaths): PluginStatus {
  const { configDir, claudeSkillsDir, codexSkillsDir, pluginsDir, agyConfigDir } =
    resolvePaths(opts)
  const dest = join(configDir, 'plugin')
  const installed = existsSync(join(dest, '.claude-plugin', 'plugin.json'))
  let linked = false
  try {
    const link = join(claudeSkillsDir, 'tm')
    linked = lstatSync(link).isSymbolicLink() && readlinkSync(link) === dest
  } catch {
    /* not linked */
  }
  let codexSkills = 0
  try {
    codexSkills = readdirSync(codexSkillsDir).filter(
      (e) =>
        e.startsWith('tm-') &&
        !e.includes('.staging-') &&
        lstatSync(join(codexSkillsDir, e)).isDirectory(),
    ).length
  } catch {
    /* codex not installed */
  }
  let agySkills = 0
  let agyForeign = false
  const agyTm = join(agyConfigDir, 'plugins', 'tm')
  if (existsSync(agyTm)) {
    if (!existsSync(join(agyTm, AGY_MANAGED_MARKER))) agyForeign = true
    else
      try {
        agySkills = readdirSync(join(agyTm, 'skills')).filter((e) =>
          existsSync(join(agyTm, 'skills', e, 'SKILL.md')),
        ).length
      } catch {
        /* no skills dir */
      }
  }
  const shadowedBy = findShadowingInstall(pluginsDir)
  return {
    installed,
    linked,
    codexSkills,
    agySkills,
    ...(agyForeign ? { agyForeign } : {}),
    ...(shadowedBy ? { shadowedBy } : {}),
    ...(installed ? { version: readVersion(dest), path: dest } : {}),
  }
}
