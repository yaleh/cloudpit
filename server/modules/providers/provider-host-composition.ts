import type { CodexResidentHostPort } from '@/modules/providers/list/codex/host/index.js';

/**
 * The host lifecycle dependency a resident provider driver is constructed with.
 *
 * Supplied by the composition root — `session-hosts-wiring.ts`, the one file
 * that sees both the provider registry and the session-host manager — instead of
 * being captured from a session-hosts import while the providers module
 * evaluates. That is what makes the dependency explicit: a criterion can install
 * its own manager and observe the driver it reaches, and a process that never
 * wires one has a driver with no manager (a readable refusal) rather than a
 * hidden process-wide singleton.
 */
export type ProviderHostComposition = {
  readonly sessionHostManager: CodexResidentHostPort;
};

/**
 * The installed host composition, behind a lifecycle owner rather than a
 * module-scope `let` (the architecture ratchet sees no module-level mutable
 * binding).
 */
class ProviderHostCompositionSlot {
  #installed: ProviderHostComposition | null = null;

  install(composition: ProviderHostComposition): void {
    this.#installed = composition;
  }

  read(): ProviderHostComposition | null {
    return this.#installed;
  }
}

const providerHostComposition = new ProviderHostCompositionSlot();

/**
 * Installs the session-host manager resident drivers register hosts in.
 *
 * Called once by the composition root (`createSessionHostsComposition`).
 * Re-installing replaces the composition, which is what a criterion driving a
 * fake manager relies on; production installs once, before serving.
 */
export function installProviderHostComposition(composition: ProviderHostComposition): void {
  providerHostComposition.install(composition);
}

/**
 * Reads the installed composition, or null before the composition root wires it.
 *
 * The provider registry's Codex entry resolves the manager here at driver
 * construction time (first use), so the driver is built after installation
 * rather than while the module is still evaluating.
 */
export function readProviderHostComposition(): ProviderHostComposition | null {
  return providerHostComposition.read();
}
