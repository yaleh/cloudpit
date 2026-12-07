import type {
  IProviderShell,
  ProviderShellLaunchOptions,
} from '@/shared/interfaces.js';

/**
 * Antigravity's terminal launch contract.
 *
 * A new session launches the bare `agy` (the interactive TUI); the Shell tab
 * may open with a caller-supplied command exactly as OpenCode does. A resumed
 * session must name the conversation with `--conversation "<id>"` (agy's own
 * `--resume`/`-r` alias), because the id — not a prompt — selects the thread.
 */
export class AgyShellProvider implements IProviderShell {
  readonly displayName = 'Antigravity';

  launchCommand({ resumeSessionId, initialCommand }: ProviderShellLaunchOptions): string {
    if (resumeSessionId) {
      return `agy --conversation "${resumeSessionId}"`;
    }
    return initialCommand || 'agy';
  }
}
