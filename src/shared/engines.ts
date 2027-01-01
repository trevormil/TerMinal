// THE engine registry — one descriptor per coding agent, and the single source
// of truth for every other engine-aware site in the app.
//
// Before this existed, adding one engine meant editing ~38 files: eleven
// duplicate id unions (four of them stale in preload alone), four label maps,
// three hand-written settings blocks, and five headless command builders — one
// of which carried a "keep in sync by hand" comment. Everything derivable now
// derives from here, so a new engine is (mostly) one entry in this file.
//
// Pure and dependency-free (no node/electron imports) so main, preload, and the
// renderer can all import it — same rule as shared/notifications.ts. Anything
// needing the filesystem (binary probing, `~` expansion) consumes the DECLARED
// shape here and resolves it in main.

export type ModelOption = { id: string; label: string }

/** How an engine takes a model: `--model x`, `-m x`, or not at all. */
export type ModelFlag = '--model' | '-m' | null

/** How an engine takes its FIRST prompt at launch while staying interactive.
 *  Verified per-CLI from each tool's own --help (see engine-seed). */
export type SeedStyle =
  | 'positional' // claude/codex/cursor: `<bin> [flags] "<prompt>"`
  | 'flag:-z' // hermes
  | 'flag:--prompt' // opencode
  | 'flag:-i' // antigravity: `agy -i "<prompt>"` (--prompt-interactive)
  | 'none' // cannot be seeded (a bare shell)

/** How an engine takes a reasoning-effort level, or null when it has none.
 *  Verified per-CLI from each tool's own --help (like SeedStyle):
 *    flag:--effort   claude (and or-agent's passthrough)
 *    flag:--thinking pi
 *    flag:--variant  opencode
 *    codex-config    codex: `-c model_reasoning_effort=<v>` (TUI and exec) */
export type EffortStyle = 'flag:--effort' | 'flag:--thinking' | 'flag:--variant' | 'codex-config'

export type EffortSpec = {
  style: EffortStyle
  /** The exact level tokens the CLI accepts, in ascending order. */
  levels: readonly string[]
} | null

/** How an engine resumes an existing session. */
export type ResumeStyle =
  | 'flag:--resume' // cursor, hermes, claude
  | 'sub:resume' // codex: `codex resume <id>`
  | 'flag:-s' // opencode: `-s <id>`
  | 'flag:--conversation' // antigravity: `--conversation <id>`
  | 'flag:--session' // pi: `--session <path|id>` (bare --resume is an interactive picker)
  | 'none'

export type EngineDescriptor = {
  id: string
  /** Display name. NEVER render a bare lowercase id. */
  label: string
  /** One-line vendor/description for pickers. */
  vendor: string
  /** Binary resolution inputs — resolved against the filesystem in main
   *  (settings.enginePath). `candidates` may use `~`, expanded by the caller. */
  bin: { name: string; envVar?: string; candidates?: string[] }
  models: ModelOption[]
  /** Takes an arbitrary model slug → the UI shows a free-text field. */
  allowsCustomModel: boolean
  modelFlag: ModelFlag
  seed: SeedStyle
  resume: ResumeStyle
  /** Reasoning-effort control for the registry binary, or null when none. */
  effort: EffortSpec
  /** Static flags every interactive launch gets. */
  baseArgs: readonly string[]
  caps: {
    /** Has a session store TerMinal can list/resume from. */
    resumable: boolean
    /** Can be dispatched to a remote SSH host. */
    remote: boolean
    /** Rides the or-agent harness (OpenRouter / self-hosted endpoints). */
    orAgentHarness: boolean
  }
}

// NOTE: `local` is deliberately NOT here — it is a bare login shell, not a
// coding agent. SessionEngine = EngineId | 'local' keeps that distinction.
export const ENGINES = {
  claude: {
    id: 'claude',
    label: 'Claude',
    vendor: 'Anthropic Claude',
    bin: { name: 'claude', envVar: 'GT_CLAUDE_BIN' },
    // Aliases track the newest model of each family (claude --help: "an alias
    // for the latest model"), so `opus` already resolves to Opus 5. The pinned
    // id is listed too, for a run that must not drift when the alias moves.
    models: [
      { id: 'haiku', label: 'haiku' },
      { id: 'sonnet', label: 'sonnet' },
      { id: 'opus', label: 'opus (Opus 5)' },
      { id: 'claude-opus-5', label: 'claude-opus-5 (pinned)' },
      { id: 'fable', label: 'fable' },
    ],
    allowsCustomModel: false,
    modelFlag: '--model',
    seed: 'positional',
    resume: 'flag:--resume',
    // `claude --effort <level>` — same flag interactive and -p (verified 2.1.223).
    effort: { style: 'flag:--effort', levels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    baseArgs: ['--permission-mode', 'auto'],
    caps: { resumable: true, remote: true, orAgentHarness: false },
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    vendor: 'OpenAI Codex',
    bin: { name: 'codex' },
    // GPT-5.6 family (Sol = frontier reasoning/coding, Terra = balanced,
    // Luna = cost-sensitive); `gpt-5.6` is Sol's alias.
    models: [
      { id: 'gpt-5.6-sol', label: 'gpt-5.6 Sol' },
      { id: 'gpt-5.6-terra', label: 'gpt-5.6 Terra' },
      { id: 'gpt-5.6-luna', label: 'gpt-5.6 Luna' },
      { id: 'gpt-5-codex', label: 'gpt-5-codex' },
      { id: 'gpt-5', label: 'gpt-5' },
    ],
    // The catalog moves faster than releases — allow a raw slug too.
    allowsCustomModel: true,
    modelFlag: '--model',
    seed: 'positional',
    resume: 'sub:resume',
    // No dedicated flag — `-c model_reasoning_effort=<v>` works for both the
    // TUI and `codex exec` (config overrides apply everywhere; verified 0.145).
    effort: { style: 'codex-config', levels: ['minimal', 'low', 'medium', 'high', 'xhigh'] },
    baseArgs: ['-s', 'danger-full-access', '-a', 'never'],
    caps: { resumable: true, remote: true, orAgentHarness: false },
  },
  cursor: {
    id: 'cursor',
    label: 'Cursor',
    vendor: 'Cursor Agent',
    bin: { name: 'cursor-agent', envVar: 'GT_CURSOR_BIN' },
    models: [
      { id: 'sonnet-4', label: 'sonnet-4' },
      { id: 'gpt-5', label: 'gpt-5' },
    ],
    allowsCustomModel: false,
    modelFlag: '--model',
    seed: 'positional',
    resume: 'flag:--resume',
    // cursor-agent has no effort control — thinking is a model variant
    // (e.g. sonnet-4-thinking), not a level.
    effort: null,
    baseArgs: [],
    caps: { resumable: true, remote: true, orAgentHarness: false },
  },
  opencode: {
    id: 'opencode',
    // Their own wordmark is lowercase, but every other engine reads as a proper
    // noun in the picker ("Claude", "Cursor", "Hermes") and a lone lowercase
    // entry looked like a rendering bug. The id stays lowercase — it is the
    // binary name and the persisted value.
    label: 'Opencode',
    vendor: 'Opencode · any provider',
    // Installs to ~/.opencode/bin and is often NOT on a login shell's PATH.
    bin: { name: 'opencode', candidates: ['~/.opencode/bin/opencode'] },
    models: [],
    // `-m provider/model` takes any slug from `opencode models`.
    allowsCustomModel: true,
    modelFlag: '-m',
    seed: 'flag:--prompt',
    resume: 'flag:-s',
    // `--variant` = "model variant (provider-specific reasoning effort)". The
    // level set is provider-dependent; these are the tokens its help names plus
    // the common middle tiers.
    effort: { style: 'flag:--variant', levels: ['minimal', 'low', 'medium', 'high', 'max'] },
    baseArgs: [],
    caps: { resumable: true, remote: true, orAgentHarness: false },
  },
  pi: {
    id: 'pi',
    label: 'Pi',
    vendor: 'Pi · minimal terminal harness',
    // `npm i -g @earendil-works/pi-coding-agent` or the pi.dev installer; both
    // land it on PATH (homebrew's bin locally). The candidates cover an install
    // that a GUI-launched Electron process's PATH would otherwise miss.
    bin: {
      name: 'pi',
      envVar: 'GT_PI_BIN',
      candidates: ['~/.local/bin/pi', '/opt/homebrew/bin/pi'],
    },
    // Pi takes `provider/id` patterns and ships a catalog it updates itself
    // (`pi --list-models`), so pinning a list here would go stale by design.
    // These are the anchors; anything else goes in the free-text field.
    models: [
      { id: 'anthropic/claude-opus-5', label: 'claude-opus-5' },
      { id: 'anthropic/claude-sonnet-5', label: 'claude-sonnet-5' },
      { id: 'anthropic/claude-haiku-4-5', label: 'claude-haiku-4-5' },
    ],
    allowsCustomModel: true,
    modelFlag: '--model',
    seed: 'positional',
    // `-r/--resume` opens an interactive picker; `--session <path|id>` is the
    // one that resumes a KNOWN id non-interactively. Verified against
    // `pi --help` (0.83.0), not the docs, which omit --session-id entirely.
    resume: 'flag:--session',
    // `pi --thinking <level>` (verified 0.83.0 --help).
    effort: {
      style: 'flag:--thinking',
      levels: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    },
    // Pi has no sandbox/approval flag to disable: read/write/edit/bash are on by
    // default. `-a` trusts PROJECT-LOCAL extensions/skills/themes, which is what
    // a repo-scoped agent session wants and is off by default.
    baseArgs: ['-a'],
    caps: { resumable: true, remote: true, orAgentHarness: false },
  },
  hermes: {
    id: 'hermes',
    label: 'Hermes',
    vendor: 'Nous Hermes',
    bin: { name: 'hermes' },
    models: [],
    allowsCustomModel: true,
    modelFlag: '-m',
    seed: 'flag:-z',
    resume: 'flag:--resume',
    // hermes(1) exposes no reasoning-effort control.
    effort: null,
    baseArgs: ['--tui'],
    caps: { resumable: true, remote: false, orAgentHarness: false },
  },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity',
    vendor: 'Google Antigravity CLI',
    // Installer drops `agy` in ~/.local/bin, which a GUI-launched Electron
    // process's PATH can miss.
    bin: { name: 'agy', envVar: 'GT_AGY_BIN', candidates: ['~/.local/bin/agy'] },
    // Explicit kebab-case model IDs accepted by `agy` / ConversationService
    // CreateConversation. The reasoning level is part of the model slug, so
    // there is no separate effort control here; free text covers newer slugs.
    // Never store or pass the "pro" alias (it redirects to Helium instead of
    // Neon) or human display names (rejected with 400 invalid_argument).
    models: [
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
      { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
      { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
      { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
      { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
      { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
      { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
      { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
      { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
      { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
      { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon (Low)' },
      { id: 'gemini-helium-high', label: 'Gemini Helium (High)' },
      { id: 'gemini-helium-medium', label: 'Gemini Helium (Medium)' },
      { id: 'gemini-helium-low', label: 'Gemini Helium (Low)' },
      { id: 'gemini-helium-tiered-high', label: 'Gemini Helium Tiered (High)' },
      { id: 'gemini-3.8-flash-tiered', label: 'Gemini 3.8 Flash Tiered' },
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite' },
      { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
      { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
      { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)' },
      { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
      { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
      { id: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5 (Low)' },
    ],
    allowsCustomModel: true,
    modelFlag: '--model',
    seed: 'flag:-i',
    resume: 'flag:--conversation',
    effort: null,
    baseArgs: [],
    // Resume works when a conversation id is passed in (engine-launch), but
    // TerMinal has no reader for agy's session store, so no resume list.
    caps: { resumable: false, remote: false, orAgentHarness: false },
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    vendor: 'OpenRouter · Codex or Hermes harness',
    bin: {
      name: 'or-agent',
      candidates: ['~/.config/TerMinal/bin/or-agent', '~/.claude/bin/or-agent'],
    },
    models: [],
    allowsCustomModel: true,
    modelFlag: '-m',
    // Interactive OpenRouter runs through a harness (codex or hermes); the
    // seed/resume shape follows the chosen harness, resolved at launch.
    seed: 'positional',
    resume: 'none',
    // or-agent --effort → codex model_reasoning_effort (codex harness only;
    // callers skip effort when the hermes harness is selected).
    effort: { style: 'flag:--effort', levels: ['minimal', 'low', 'medium', 'high', 'xhigh'] },
    baseArgs: [],
    caps: { resumable: false, remote: false, orAgentHarness: true },
  },
  'openai-compat': {
    id: 'openai-compat',
    label: 'Self-hosted',
    vendor: 'Self-hosted · OpenAI-compatible endpoint · Codex harness',
    bin: {
      name: 'or-agent',
      candidates: ['~/.config/TerMinal/bin/or-agent', '~/.claude/bin/or-agent'],
    },
    models: [],
    allowsCustomModel: true,
    modelFlag: '-m',
    seed: 'positional',
    resume: 'none',
    // Same or-agent binary as openrouter → same --effort passthrough to codex.
    effort: { style: 'flag:--effort', levels: ['minimal', 'low', 'medium', 'high', 'xhigh'] },
    baseArgs: [],
    caps: { resumable: false, remote: false, orAgentHarness: true },
  },
} as const satisfies Record<string, EngineDescriptor>

export type EngineId = keyof typeof ENGINES
/** Every engine id. Order is the canonical UI ordering. */
export const ENGINE_IDS = Object.keys(ENGINES) as EngineId[]

/** A terminal session's engine — the agents above plus a bare login shell. */
export type SessionEngineId = EngineId | 'local'
export const SESSION_ENGINE_IDS: SessionEngineId[] = [...ENGINE_IDS, 'local']

export const isEngineId = (v: unknown): v is EngineId => typeof v === 'string' && v in ENGINES
export const isSessionEngineId = (v: unknown): v is SessionEngineId =>
  v === 'local' || isEngineId(v)

export const engineOf = (id: EngineId): EngineDescriptor => ENGINES[id]

/** Display label for any engine id (incl. 'local'); echoes the input if unknown
 *  so an unrecognised value never renders as blank. */
export function engineLabelOf(id: string): string {
  if (id === 'local') return 'Local'
  return isEngineId(id) ? ENGINES[id].label : id
}

export function engineVendorOf(id: string): string {
  return isEngineId(id) ? ENGINES[id].vendor : ''
}

export function engineModelsOf(id: string): readonly ModelOption[] {
  return isEngineId(id) ? ENGINES[id].models : []
}

export function engineAllowsCustomModelOf(id: string): boolean {
  return isEngineId(id) ? ENGINES[id].allowsCustomModel : false
}

/** Validate an untyped engine value (nav payloads, IPC, config) into a
 *  SessionEngineId, falling back to `fallback`. Derived from the registry, so a
 *  newly added engine can never be silently coerced away by a stale list. */
export function coerceSessionEngine(
  value: unknown,
  fallback: SessionEngineId = 'claude',
): SessionEngineId {
  return isSessionEngineId(value) ? value : fallback
}

// ---- launch-argument construction (shared by every invocation path) --------

/** The args that seed an engine's FIRST prompt while keeping it interactive.
 *  Empty when the engine can't be seeded or there's no prompt. */
export function seedArgs(id: string, prompt: string): string[] {
  if (!prompt || !isEngineId(id)) return []
  switch (ENGINES[id].seed) {
    case 'positional':
      return [prompt]
    case 'flag:-z':
      return ['-z', prompt]
    case 'flag:--prompt':
      return ['--prompt', prompt]
    case 'flag:-i':
      return ['-i', prompt]
    default:
      return []
  }
}

/** Every registered engine is seedable today; `local` (not registered) is not.
 *  The SeedStyle union keeps 'none' available for a future engine that can't. */
export const engineSupportsSeed = (id: string): boolean =>
  isEngineId(id) && seedArgs(id, 'x').length > 0

/** The args that resume an existing session, or [] when unsupported. */
export function resumeArgs(id: string, sessionId: string): string[] {
  if (!sessionId || !isEngineId(id)) return []
  switch (ENGINES[id].resume) {
    case 'flag:--resume':
      return ['--resume', sessionId]
    case 'sub:resume':
      return ['resume', sessionId]
    case 'flag:-s':
      return ['-s', sessionId]
    case 'flag:--session':
      return ['--session', sessionId]
    case 'flag:--conversation':
      return ['--conversation', sessionId]
    default:
      return []
  }
}

/** Explicit Neon model ID used when an Antigravity caller supplies the
 *  ambiguous "pro" alias (which Antigravity currently redirects to Helium
 *  instead of Neon). */
export const ANTIGRAVITY_PRO_MODEL = 'gemini-4-neon-high'

const ANTIGRAVITY_DISPLAY_NAME_TO_ID: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>()
  for (const m of ENGINES.antigravity.models) {
    const full = m.label.toLowerCase().replace(/\s+/g, ' ').trim()
    map.set(full, m.id)
    // Also accept display names without the generation number (e.g. "Gemini Neon (Medium)").
    const short = full.replace(/^gemini 4 /, 'gemini ')
    if (short !== full) map.set(short, m.id)
  }
  return map
})()

/** Normalize a model identifier for an engine before storing or passing to the
 *  CLI. For Antigravity, rewrites the ambiguous "pro" alias to an explicit
 *  Gemini Neon kebab-case ID and maps human display names (which
 *  CreateConversation rejects with 400 invalid_argument) to their explicit
 *  kebab-case IDs. Other engines pass trimmed slugs through unchanged. */
export function normalizeEngineModel(id: string | undefined, model: string | undefined): string {
  const trimmed = (model || '').trim()
  if (!trimmed) return ''
  if (id !== 'antigravity') return trimmed
  const lower = trimmed.toLowerCase().replace(/\s+/g, ' ')
  if (lower === 'pro') return ANTIGRAVITY_PRO_MODEL
  return ANTIGRAVITY_DISPLAY_NAME_TO_ID.get(lower) ?? trimmed
}

/** The args that select a model, or [] when the engine takes none. */
export function modelArgs(id: string, model: string): string[] {
  const normalized = normalizeEngineModel(id, model)
  if (!normalized || !isEngineId(id)) return []
  const flag = ENGINES[id].modelFlag
  return flag ? [flag, normalized] : []
}

/** The level tokens an engine's CLI accepts, ascending; [] when unsupported. */
export function engineEffortsOf(id: string): readonly string[] {
  return isEngineId(id) ? (ENGINES[id].effort?.levels ?? []) : []
}

export const engineSupportsEffort = (id: string): boolean => engineEffortsOf(id).length > 0

/** Validate an untyped effort value against the engine's level set — the
 *  settings/agent-config values are free strings and engines reject (or worse,
 *  silently ignore) tokens they don't know, so anything off-list is dropped. */
export function coerceEffort(id: string, effort: unknown): string | undefined {
  return typeof effort === 'string' && engineEffortsOf(id).includes(effort) ? effort : undefined
}

/** The args that select a reasoning-effort level for the REGISTRY binary, or
 *  [] when the engine has none / the level isn't in its set. Codex takes the
 *  config-key form, which both the TUI and `codex exec` accept. */
export function effortArgs(id: string, effort: string): string[] {
  if (!isEngineId(id) || !coerceEffort(id, effort)) return []
  switch (ENGINES[id].effort?.style) {
    case 'flag:--effort':
      return ['--effort', effort]
    case 'flag:--thinking':
      return ['--thinking', effort]
    case 'flag:--variant':
      return ['--variant', effort]
    case 'codex-config':
      return ['-c', `model_reasoning_effort=${effort}`]
    default:
      return []
  }
}
