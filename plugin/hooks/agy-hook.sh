#!/usr/bin/env bash
# Antigravity (agy) adapter for the tm lifecycle hooks. Wired by agy-hooks.json,
# which TerMinal installs as ~/.gemini/config/plugins/tm/hooks.json.
#
# agy speaks a different hook protocol from Claude Code: camelCase input
# (toolCall.args.CommandLine, conversationId) and every decision as JSON on
# stdout, never an exit code. Rather than teach each Claude hook a second
# dialect, this translates agy's input into the Claude shape, runs the SAME
# script Claude runs (so the rules can never drift apart), and translates the
# answer back. The Claude scripts stay untouched.
#
#   agy-hook.sh pre-tool-use   → block-main-merge.sh
#   agy-hook.sh stop-notify    → terminal-cli completion-hitl Antigravity
#   agy-hook.sh remote-check   → remote-check.sh
#
# agy runs hooks synchronously and fails OPEN on a non-zero exit, a timeout or
# invalid output, so every path here exits 0.
set -u

HOOKS="$(cd "$(dirname "$0")" && pwd)"
input=$(cat)

case "${1:-}" in
  pre-tool-use)
    # agy fails OPEN, so anything that stops us reading the command would
    # silently switch the guard off. Without jq, fail CLOSED, but only for the
    # commands this guard exists for.
    if ! command -v jq >/dev/null 2>&1; then
      if printf '%s' "$input" | grep -qE 'git[[:space:]]+push|(gh[[:space:]]+pr|glab[[:space:]]+mr)[[:space:]]+merge'; then
        echo '{"decision":"deny","reason":"tm branch guard: jq is not on PATH, so this push/merge could not be checked against the main/master rules. Install jq (brew install jq)."}'
      fi
      exit 0
    fi
    # CommandLine, or, if agy ever renames that field, every string argument of
    # the call, so a rename can't wave a push through unchecked.
    cmd=$(printf '%s' "$input" |
      jq -r '.toolCall.args.CommandLine // ([.toolCall.args // {} | .. | strings] | join("\n"))' 2>/dev/null)
    cwd=$(printf '%s' "$input" | jq -r '.cwd // ""' 2>/dev/null)
    [ -n "$cmd" ] || exit 0
    reason=$(jq -nc --arg c "$cmd" --arg d "$cwd" \
      '{tool_name: "Bash", tool_input: {command: $c}, cwd: $d}' |
      "$HOOKS/block-main-merge.sh" 2>&1 >/dev/null)
    if [ $? -eq 2 ]; then
      jq -nc --arg r "$reason" '{decision: "deny", reason: $r}'
    fi
    # Not blocked → print NOTHING. agy's "allow" means auto-approve, which would
    # skip the user's own permission prompts; no decision leaves agy's normal
    # permission flow exactly as it was.
    exit 0
    ;;

  stop-notify)
    # A turn the user cancelled is not a completion worth an Inbox item.
    reason=$(printf '%s' "$input" | jq -r '.terminationReason // ""' 2>/dev/null)
    cwd=$(printf '%s' "$input" | jq -r '.cwd // ""' 2>/dev/null)
    case "$cwd" in */.claude-mem/* | */.claude-mem) reason=USER_CANCELED ;; esac
    if [ "$reason" != "USER_CANCELED" ] && [ -x "$HOME/.config/TerMinal/bin/terminal-cli" ]; then
      # completion-hitl already reads agy's conversationId / transcriptPath.
      printf '%s' "$input" |
        "$HOME/.config/TerMinal/bin/terminal-cli" completion-hitl Antigravity >/dev/null 2>&1 || true
    fi
    echo '{"decision":"stop"}'
    exit 0
    ;;

  remote-check)
    cwd=$(printf '%s' "$input" | jq -r '.cwd // ""' 2>/dev/null)
    # Remote registers a session under GT_TERMINAL_SESSION_ID first (see
    # src/cli/remote.ts), so match on that when agy runs in a TerMinal pty;
    # agy's own conversationId is the fallback key.
    sid="${GT_TERMINAL_SESSION_ID:-$(printf '%s' "$input" | jq -r '.conversationId // .session_id // ""' 2>/dev/null)}"
    # agy runs hooks from the plugin dir, not the project: hand remote-check the
    # agent's cwd the way Claude's CLAUDE_PROJECT_DIR would.
    out=$(jq -nc --arg s "$sid" --arg d "$cwd" '{session_id: $s, cwd: $d}' |
      CLAUDE_PROJECT_DIR="${cwd:-$PWD}" "$HOOKS/remote-check.sh" 2>/dev/null)
    if [ -n "$out" ] && [ "$(printf '%s' "$out" | jq -r '.decision // ""' 2>/dev/null)" = "block" ]; then
      # Claude's "block the stop" is agy's "continue".
      printf '%s' "$out" | jq -c '{decision: "continue", reason: .reason}'
    else
      echo '{"decision":"stop"}'
    fi
    exit 0
    ;;
esac

exit 0
