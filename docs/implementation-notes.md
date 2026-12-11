# Implementation notes

Human-facing running log of non-obvious decisions and deviations, per
CLAUDE.md §2. Newest first.

## 2026-12-07 — #47/#48 live test against agy 1.5.25

The plugin was installed with `syncAgyPlugin` into a scratch git repo's
workspace plugins dir (`.agents/plugins/tm`). Writing to the real `~/.gemini`
was blocked by the auto-mode classifier. Then real `agy -p` sessions were run:

- **Skills:** discovered under their plain names (`ticket`, `pr-creation`,
  `code-review`, `factory`), not `tm:`-prefixed.
- **Branch guard:** a push to main was refused: "tool call denied by pre-tool
  hook: BLOCKED: git push targeting main/master refspec".
- **Unblocked commands:** `echo` ran normally. A hook that prints no decision
  leaves agy's normal flow alone, as designed.
- **Hook env:** hooks inherit agy's environment (`GT_TERMINAL_*` seen in a probe
  hook), so `TERMINAL_FORCE_MAIN` and the Remote session id reach the adapter.
- **Stop:** fires with the documented payload (`terminationReason`,
  `conversationId`, `transcriptPath`). The adapter calls `terminal-cli
  completion-hitl Antigravity`. No Inbox item appeared because this machine has
  `inbox.completionHook: false`, which is the correct behaviour.
- **Not live-tested:** the global `~/.gemini/config/plugins/tm` install by the
  app (only `agy plugin validate` on that layout), and Remote's `"continue"`
  path (unit tests only).

## 2026-12-07 — Ticket #49: AGENTS.md → CLAUDE.md

- **A pointer file, not a symlink.** Each `AGENTS.md` (repo root + template)
  holds one sentence for Codex ("Read CLAUDE.md first") plus agy's
  `@[CLAUDE.md](CLAUDE.md)` include, which agy expands inline. No committed
  symlinks exist in the repo, and bootstrap copies files one at a time.
- **Added beyond the ticket:** `bootstrap.sh` seeds `AGENTS.md` too (the ticket
  only named the template dir, which `bootstrap.sh` doesn't copy wholesale). A
  repo's existing `AGENTS.md` is never touched.
- **Size guard:** agy caps one rule file at 24 KB after expanding includes. A
  test keeps both CLAUDE.md files under 23 KB (today 9.7 KB and 14 KB).
- **Verified live:** `agy -p` in the branch quoted a detail that exists only
  in CLAUDE.md (Runs tab order 3.45). The same prompt on a checkout without
  AGENTS.md answered "NOT IN CONTEXT".

## 2026-12-07 — Ticket #48: agy lifecycle hooks

- **One adapter, not dual-format scripts.** `plugin/hooks/agy-hook.sh
  <pre-tool-use|stop-notify|remote-check>` turns agy input into Claude's
  shape, runs the SAME `block-main-merge.sh` / `remote-check.sh` Claude runs,
  and turns the answer back. Claude's hooks are byte-identical, and the branch
  rules can't drift between harnesses.
- **Deviation from the ticket: an unblocked command gets NO decision, not
  `{"decision":"allow"}`.** In agy, `allow` auto-approves the call, so it would
  have silently bypassed the user's own permission prompts for every shell
  command. agy documents that output with no valid decision "fails open", which
  leaves its normal flow untouched.
- **Remote session key:** `GT_TERMINAL_SESSION_ID` first, then agy's
  `conversationId`. Remote registers sessions under the TerMinal pty id first
  (`src/cli/remote.ts`), so matching on `conversationId` alone would never hit
  and would fall back to the looser cwd match.
- **stop-notify skips `USER_CANCELED` turns** and emits `{"decision":"stop"}`
  (agy's schema requires a decision).
- **Wiring:** `plugin/hooks/agy-hooks.json` ships in agy's named-hook format and
  the #47 sync places it at the plugin root with its paths resolved.
  `agy plugin validate --strict` passes on the result.
- **Not verified live:** that agy passes its own env (e.g.
  `TERMINAL_FORCE_MAIN`) to hooks, and the empty-output fail-open behaviour in
  a real session. My probe run used `--dangerously-skip-permissions` and the
  auto-mode classifier blocked it. Worth one manual `agy` session after release.
- **Fail closed when the command can't be read (from review).** agy fails
  open, so a missing `jq` or a renamed `CommandLine` field would have switched
  the guard off silently. Now: without `jq`, push/merge commands are denied
  with an "install jq" reason (other commands are untouched), and a missing
  `CommandLine` falls back to checking every string argument of the call.
- **Known and accepted (from review):** two TerMinal instances syncing at the
  same moment can briefly leave `plugins/tm` missing, and the next sync heals
  it. Hook paths in hooks.json are unquoted, so a HOME containing a space would
  break them. It isn't known whether agy runs commands through a shell, so
  quoting could break the normal case; left as is.
- **Residual gap:** the guard matches agy's `run_command` tool only. If agy
  grows another way to run shell (e.g. a persistent-terminal tool), that path
  is unguarded.

## 2026-12-07 — Ticket #47: tm skills as a native Antigravity (agy) plugin

- **Hand-staged plugin, not `agy plugin install`.** A trial `agy plugin install`
  of plugin/ (scratch HOME) converts the Claude layout but leaves
  `${CLAUDE_PLUGIN_ROOT}` literal in 16 skill files, and shelling out at launch
  would depend on `agy` being on PATH (the #0046 class of startup bug). TerMinal
  writes `~/.gemini/config/plugins/tm` itself: root `plugin.json`, `skills/` with
  the plugin root resolved (shared `resolvePluginRoot` helper, also used by the
  codex sync), and a `.terminal-managed` marker.
- **Ownership:** an unmarked `plugins/tm` (e.g. the user's own `agy plugin
  install`) is never replaced; Settings → Updates shows it as left alone.
- **agents/ is not copied:** those are TerMinal contracts, which agy would flag
  as "never loaded" subagents.
- **One test seam, `TERMINAL_AGY_CONFIG_DIR`** (default `~/.gemini/config`),
  shared by the install and the Skills scan. No-op when that dir is missing.
- **Verified:** `agy plugin validate` on the staged real plugin passes (35
  skills; only a "no logo" note). **Not yet verified:** how agy names the skills
  in a live session (`/tm:ticket` vs `/ticket`). Needs a release + a real agy
  session.

## 2026-07-20 — Ticket #36: openai-compat engine (self-hosted models)

- **The ticket's "sealed key never returned to the renderer" claim doesn't
  match the existing pattern**: `settings:get` returns the full decrypted
  Settings (including `openrouterApiKey`) to the renderer for the Settings
  input fields. The new `openaiCompatApiKey` follows the actual
  `openrouterApiKey` pattern — sealed at rest (tested), decrypted in-process,
  visible to the renderer's Settings panel. Hardening the IPC surface for ALL
  sealed keys would be its own change; deliberately not invented here for one
  key.
- **Interactive sessions shipped too** (ticket allowed one-shot-only): the
  Codex TUI accepts the same inline `model_providers.openai-compat.*` overrides
  or-agent uses, so interactive support was ~15 lines. `wire_api = chat`
  because self-hosted servers implement chat completions, not the responses
  API.
- **or-agent requires `--model` with a custom base URL** — the registry
  `defaults.agentic` is an OpenRouter slug a private server won't know; failing
  fast beats a confusing 404 from vLLM.
- **Cron runs**: base URL is plain in settings.json so the headless runner
  reads it, but the sealed key is not decryptable out-of-process (same
  constraint that created the telegram sidecar). Keyed servers need
  OPENAI_API_KEY in the shell profile or per-schedule env; the command guard
  fails loudly when the base URL is unconfigured rather than letting or-agent
  silently fall back to OpenRouter.
- **EngineModelPicker shows only "Default" for this engine** (empty catalog by
  design); the full free-text slug input lives in the run dialog's model step.
  Set the engine default model in Settings for pickers without free-text.
- Engine cost attribution: `openai-compat` joined cursor/openrouter/hermes in
  the `recordRunnerInvocation` exclusion — there is no cloud spend to record.
- **Composes with #35's resolver:** the missing-model fail-fast consults the
  full resolveModel chain (override → owner policy/tier → agent model → engine
  default), so a policy-supplied model satisfies it.

## 2026-07-20 — Ticket #35: resolveModel() — tier→model routing seam

- **No catalog validation.** `resolveModel` returns the policy string as-is;
  `ENGINE_MODELS` lives renderer-side only (`src/renderer/src/lib/engines.ts`),
  so validating resolved slugs against real options would need the catalog
  shared into main. Deliberately deferred to a follow-up ticket — a bad slug
  fails loudly at engine launch, which is acceptable for v1.
- **Cross-engine guard (not in the original ticket).** Policy slugs are
  engine-specific (`gpt-5-codex`), but the run dialog can relaunch a ticket on
  a different engine. `resolveModel` therefore drops the policy (and its
  `allowOverride` lock) when the run engine differs from the agent's own
  engine, instead of emitting e.g. `claude --model gpt-5-codex`.
- **Intended behavior changes** (the point of the ticket): agents that declare
  a `modelPolicy` now launch with `policy.default` even when the per-engine
  Settings default differs; `allowOverride: false` is enforced for the first
  time. Agents without a policy resolve exactly as before. `AgentRun.model` now
  records the *resolved* model rather than the raw override, so the Runs tab
  shows what actually launched.
- `cheap-agentic` and `cheap-raw` both map to the policy's single `cheap` slot
  (documented in `TIER_TO_POLICY`); remote-host daemon ticket runs don't thread
  `modelTier` yet (separate protocol surface).

## 2026-07-07 — Ticket #14: Structural (difftastic) diff mode

- **Content source is the forge API, not local git.** difft needs both full
  file versions; the PR's commits may not be fetched into the local clone, so
  `forge.fileContent()` pulls blobs via `gh api .../contents` / `glab api
  .../repository/files` (base64-decoded). Required adding `baseRefOid` to
  `GH_VIEW_FIELDS` and surfacing `baseShort` on `RawMrDetail`.
- **Rendering reuses xterm** (`StructuralFileDiff` in `MrDetail.tsx`) rather
  than a custom ANSI→HTML converter — difft's `--color=always` output drops
  straight into a read-only `@xterm/xterm` instance, matching the app's
  terminal look. `xtermThemeFromCss` was exported from `Terminal.tsx` for
  reuse (light/dark parity for free).
- **Added `--width` threading (beyond the original ticket plan).** difft
  spawned without a TTY defaults to 80 columns, cramped in a wide pane. The
  renderer passes its fitted xterm `cols` through `getStructuralDiff(iid,
  path, width)` → `runDifft`, clamped to [80, 400]. Width is part of the
  structural-diff cache key. Follow-up: reflow-on-resize (currently a remount
  on file switch re-runs; live pane-resize does not re-fetch).
- **Transient failures are not cached.** Only definitive outcomes (a real
  diff, or "binary") are memoized by `(iid, path, headShort, width)`. A
  rate-limited/auth-failed fetch or difft hiccup returns uncached so a
  switch-away-and-back retries instead of being stuck until app restart.
- **Binary detection** is a NUL-byte scan on the decoded content
  (`looksBinary`), falling back to the Unified/Split views with a message.
- **Remote (ssh) workspaces**: structural diff returns a "not supported on
  remote workspaces yet" error, mirroring how digest is handled — the blob
  fetch + difft run are local-only for now.
- **Out of scope (deferred):** not wired into `DigestView`'s Changes tab; the
  `difft` binary is not bundled in the Electron build (required on PATH, same
  as `gh`/`glab`); structural output is not persisted into `.reviews/`.

## 2026-07-08 — `/feature`: Telegram idea → ticket → PR

Added a `/feature <description> [@repo]` Telegram command. It drafts a real
ticket from free text (haiku via `cheapCall`), files it, and offers a
`🚀 Start work` inline button that hands the ticket to a background agent. The
bg watcher links the resulting PR back onto the ticket.

**Decisions not in the original sketch:**

- **The ticket body is embedded in the work prompt, not read from disk.**
  `spawnBgTask` branches its worktree off `main`, where a just-created ticket
  file is still untracked and therefore absent. Rather than commit the ticket or
  copy it into the worktree, `featureWorkPrompt` inlines title/body/acceptance —
  matching the existing convention in `runTicketAgent` (`agents.ts`). The agent
  is explicitly told *not* to edit the ticket file; TerMinal links the PR itself
  via `linkTicketPr`, which makes the link deterministic instead of depending on
  the agent remembering.

- **Draft-then-confirm, with the ticket filed up front.** The ticket is written
  before the buttons are shown, so a lost draft (app restart) loses only the
  button, never the request. `☑️ File only` is therefore a no-op ack rather than
  a delete path.

- **Callback keys are integers, not slugs.** Bot API caps `callback_data` at 64
  bytes and slugs can exceed it. `featureDrafts` is a bounded `Map` keyed by a
  counter — the same lifetime tradeoff as the existing `lastRunIds`/`lastHitlIds`.

- **LLM failure falls back to a title-only ticket** rather than dropping the
  request, and says so in the reply.

- **Failed runs hand the ticket back.** The sweep resets a `ticketSlug` task's
  ticket to `open` on failure, so it doesn't sit `in-progress` with nothing
  working it (a HITL item already carries the failure).

**Bug found and fixed en route (pre-existing, not caused by this work):**

Main bundles to ESM, where the `createRequire(import.meta.url)` shim resolves
relative to the *emitted bundle*. Every `require('./sibling')` in `src/main`
therefore throws `MODULE_NOT_FOUND` in the packaged app. Verified against
`out/main/index.js`. Consequences:

- `/bg`, `/bg list`, `/bg cancel`, `/budget` over Telegram were **silently dead**
  in `/Applications/TerMinal.app` — `handle()`'s exception is swallowed by
  `pollTelegramOnce`'s catch, so the user just got no reply.
- `bg-tasks.spawnBgTask`'s budget gate never ran: `require('./budgets')` threw
  into its own `catch { /* fall through and allow */ }`, so the daily cap did
  **not** gate background tasks.

Converted those seven call sites in `telegram.ts` + `bg-tasks.ts` to static
imports. The lazy-require comment ("avoid pulling bg-tasks into telegram-parse
tests") was stale — no test imports `telegram.ts`, and it already statically
imports `./agents` and `./settings`.

**Still broken, deliberately out of scope** (both are `try`/`catch`-guarded
silent degradations in other subsystems, so they fail soft):

- `events.ts:187` — `require('./event-classifier')`: activity events silently
  skip LLM kind-inference and fall back to the heuristic.
- `agents.ts:1351` — `require('./ai-collectors')`: `recordRunnerInvocation` never
  fires, so agent-run token/cost attribution may be under-recorded.

Worth a follow-up ticket; a lint rule banning `require('./` under `src/main`
would prevent regressions.

## 2026-12-02 — ticket 0041: headless Antigravity (agy) runs

- **No approval-bypass flag.** Tested on agy 1.5.22: `agy -p` with stdin closed
  ran file writes, `rm` and `git commit` without prompting, even with
  `permission_mode: request-review` and in an untrusted directory. So the
  commands don't pass `--dangerously-skip-permissions`. If a later agy version
  starts prompting in print mode, the run's existing timeout kills it, so it
  won't hang forever. Revisit if runs start timing out.
- **Schedules use `--output-format text`, agent runs use `stream-json`.** The
  cron log is read raw (as with cursor), while agent runs go through the stream
  decoder.
- **Kept out of the AI-run ledger.** agy's usage is in its JSON result, not in
  the text form the ledger's regexes read, and there's no Gemini price row.
  Recording it as `claude-p` would have mislabelled it. The Runs log still
  shows duration and tokens. A ledger source for agy is a possible follow-up.
- **Fixed a shared issue in passing.** macOS `script -q /dev/null` writes
  `^D\b\b` before the child's first byte when stdin is closed, which made
  the first JSON event of every JSON engine (claude, cursor, pi, agy) print
  raw in the run log. The decoder now retries the parse from the first `{`.
- **Background tasks had a fourth builder.** `bg-tasks.ts` built its own
  command inline, also ending in codex. I moved it, unchanged, into a pure
  `bg-task-command.ts` so it can be tested (it had no tests) and added an agy
  branch with `--output-format text`. The watcher greps the raw log for
  `MR:`/`DONE:`/`FAILED:` lines.
- **Loops left alone.** The loop picker doesn't offer Antigravity, so I didn't
  add an agy branch to `buildTurnCommand`. Pi still isn't handled in
  terminal-cron's `buildCommand` either: that was already the case and is out of
  scope here.

## 2026-12-02 — Test suites broken by the migration sunset (fix/migration-sunset-tests)

The legacy in-repo state read ended on its scheduled date, 2026-10-13
(`src/shared/migration-sunset.ts`). Nothing in production broke, but every test
that seeded state in the repo did: 18 unit tests, and 16 of 23 UX tests. In the
UX case the fixture repo's backlog became invisible, so the repo-orientation
overlay auto-opened and blocked every click.

**Decision, split by what each test is about:**

- **About the legacy read** (listers, id allocation, "predates the sidecar"):
  pinned inside the window, which is the seam's documented intent. Each
  subject reads the clock differently, so each gets its own pin: a fake `date`
  shim for shell, a `Date.now` prefix for the remote `node -e` script, a
  `--preload` for the bundled `terminal-cli`, and a scoped `Date.now` stub for
  the in-process runner. `setMigrationClock` only reaches `src/shared`, and
  the runner's `repo-state-block.js` reads `Date.now` directly.
- **Incidental in-repo seeding** (comment/update behaviour): moved to the
  sidecar, matching production now.

**Side fix:** `remote.test.ts` used to run the remote script with the real
HOME and no `TERMINAL_REPO_STATE_DIR`. It now passes a temporary state dir.

**Follow-up worth considering:** the legacy-read branches are dead in
production now (only the explicit migrate still needs them). Removing them
would retire these pinned tests too, but that is a product decision for the
maintainer, not a test fix.

**Local-only, not a code bug:** in the main checkout, `skills.test.ts` and
`own-repo-hygiene.test.ts` fail because of an ignored, empty
`.claude/skills/` (it holds only a `.DS_Store`). Both pass in a clean
worktree.

## 2026-12-02 — Main CI green again (fix/main-ci)

Main's CI had been red since the shadcn rewrite (#344) on three counts. CI
stopped at the first, so only the format step showed.

- **Format:** 39 renderer files drifted from Prettier. Ran `bun run format`,
  which only changes whitespace and wrapping.
- **Lint:** six unused shadcn imports in `TicketsBrowser.tsx`, removed.
- **Audit (1 critical, 43 high):** all in transitive or build-time packages.
  Extended the existing `overrides` pins to patched versions on the same
  major, and bumped the direct `vite` devDependency 7.3.6 → 7.3.8.
  - **Tradeoff: `tar` 7 → 8.1.0, a major bump through an override.** Most of
    the node-tar advisories are `<8.0.0`, with no 7.x fix. Only build tooling
    uses it (`app-builder-lib`, `node-gyp`), both via `require('tar')`, and
    tar 8 still ships a CommonJS build. Verified with a full `bun run dist`
    (DMG built) and `scripts/ci/smoke-packaged-app.sh`. Drop the override
    once electron-builder depends on tar 8 itself.
- **Not done:** `bun update` within ranges also offered radix/tailwind-merge
  minor bumps. Left them out because they don't clear any advisory.
