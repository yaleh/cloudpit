import type {
  IProviderShell,
  ProviderShellLaunchOptions,
} from '@/shared/interfaces.js';

/**
 * Antigravity's terminal launch contract.
 *
 * The launch is ALWAYS the bare `agy` (the interactive TUI), or the caller's
 * own command. It never carries `--conversation "<id>"`: agy is resident-only,
 * so the resident ACP process owns the conversation and a second `agy` resuming
 * the same id would compete with it. A resident agy session's Shell tab is
 * closed by the descriptor (`residentUiPolicy.shell: 'closed'`), and this method's
 * answer is the safe one even if a Shell were opened another way.
 */
export class AgyShellProvider implements IProviderShell {
  readonly displayName = 'Antigravity';

  launchCommand({ resumeSessionId, initialCommand }: ProviderShellLaunchOptions): string {
    // A resumed session answers the bare CLI: the resident ACP process owns the
    // conversation, so neither `--conversation` nor a caller command may take
    // its place in the terminal.
    if (resumeSessionId) {
      return 'agy';
    }
    return initialCommand || 'agy';
  }
}
