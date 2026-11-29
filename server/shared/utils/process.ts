import spawn from 'cross-spawn';

// ---------------------------
//----------------- PROVIDER CLI AVAILABILITY PROBES ------------

/**
 * Whether a provider CLI is installed and runnable on this host.
 *
 * Runs `<command> --version` with stdio ignored and a 5s timeout, and answers
 * `true` only when the process actually ran and exited 0. Cross-spawn's `.sync`
 * reports a missing executable as `{ error: ENOENT, status: null }` instead of
 * throwing, so the result fields are the reading — a `try/catch` around the call
 * would answer `true` for every unresolvable command.
 *
 * Consumers: the Codex (`codex-auth.provider.ts`, `'codex'`) and Cursor
 * (`cursor-auth.provider.ts`, `'cursor-agent'`) auth providers. They carried
 * byte-identical private copies of this probe before this shared leaf; the
 * OpenCode and Claude providers keep their own probes because they add
 * provider-specific policy on top (OpenCode reads the same exit/error fields;
 * Claude resolves `CLAUDE_CLI_PATH` before probing).
 */
export function checkCliInstalled(command: string): boolean {
  const result = spawn.sync(command, ['--version'], { stdio: 'ignore', timeout: 5000 });
  return !result.error && result.status === 0;
}
