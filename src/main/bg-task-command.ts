// The engine command for one background task. Pure (no electron, no settings)
// so each engine's spelling is testable; bg-tasks.ts passes enginePath in.
// The tail is codex: an engine without its own branch here runs codex.
import { normalizeEngineModel, type EngineId } from '../shared/engines'

export type BgCommand = { bin: string; args: string[] }

export function bgTaskCommand(
  engine: EngineId,
  worktree: string,
  prompt: string,
  rawModel: string | undefined,
  binFor: (engine: EngineId) => string,
): BgCommand {
  const model = normalizeEngineModel(engine, rawModel) || undefined
  return engine === 'claude'
    ? {
        bin: binFor('claude'),
        args: [
          '-p',
          prompt,
          '--add-dir',
          worktree,
          '--permission-mode',
          'auto',
          ...(model ? ['--model', model] : []),
        ],
      }
    : engine === 'cursor'
      ? {
          bin: binFor('cursor'),
          args: [
            '-p',
            '--force',
            '--trust',
            '--output-format',
            'text',
            '--workspace',
            worktree,
            ...(model ? ['--model', model] : []),
            prompt,
          ],
        }
      : engine === 'hermes'
        ? {
            bin: binFor('hermes'),
            args: ['-z', prompt, ...(model ? ['-m', model] : []), '--yolo', '--accept-hooks'],
          }
        : engine === 'antigravity'
          ? {
              // agy print mode on the spawn cwd (the worktree). Plain text:
              // the watcher greps the raw log for MR:/DONE:/FAILED: lines.
              // agy -p runs tools without prompting (verified on 1.5.22).
              bin: binFor('antigravity'),
              args: ['-p', prompt, '--output-format', 'text', ...(model ? ['--model', model] : [])],
            }
          : engine === 'openrouter' || engine === 'openai-compat'
            ? {
                // or-agent = Codex driven by an OpenRouter model (default
                // harness); openai-compat retargets it via OPENAI_BASE_URL in
                // the child env below.
                bin: binFor(engine),
                args: ['--dir', worktree, ...(model ? ['--model', model] : []), prompt],
              }
            : {
                bin: binFor('codex'),
                args: [
                  'exec',
                  '-s',
                  'danger-full-access',
                  '-C',
                  worktree,
                  ...(model ? ['--model', model] : []),
                  prompt,
                ],
              }
}
