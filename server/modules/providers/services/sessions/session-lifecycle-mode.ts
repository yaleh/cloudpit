/**
 * Lifecycle-mode resolution — the one place that answers "does this provider
 * implement this mode?".
 *
 * Split out of `sessions.service.ts` so the grandfathered oversize pin on that
 * file can keep falling: the service delegates here instead of carrying the
 * capability read and the tagged refusal inline. Two callers share it — session
 * creation (`createAppSession`) and the dedicated lifecycle switch — and both
 * must refuse with the SAME documented `LIFECYCLE_MODE_NOT_SUPPORTED` (409)
 * rather than a missing-row `TypeError`.
 *
 * The read goes through `resolveLifecycleModes`, never a direct
 * `PROVIDER_CAPABILITIES[...]` dereference: a session row's provider can be a
 * runtime-registered id (the debug agent) that has no static union row. The
 * resolver reads the union matrix first and the runtime declarations second, so
 * such a provider is refused on its OWN declaration — or with the documented
 * 409 when it declared nothing — which is the honest answer the union type
 * alone cannot give.
 */
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import type { HostMode, LLMProvider } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * Refuses a lifecycle mode the provider does not declare.
 *
 * Throws the documented 409 — never a `TypeError` — so a runtime-registered
 * provider (the debug agent) or an unknown id answers a readable code.
 */
export function assertLifecycleModeDeclared(provider: string, mode: HostMode): void {
  const declared = providerCapabilitiesService.resolveLifecycleModes(provider);
  if (!declared.includes(mode)) {
    throw new AppError(
      `Provider "${provider}" does not implement "${mode}" lifecycle mode.`,
      { code: 'LIFECYCLE_MODE_NOT_SUPPORTED', statusCode: 409 },
    );
  }
}

/**
 * Resolves the lifecycle mode a new session is created with.
 *
 * An explicit selection always wins, but only if the provider's capability
 * matrix really lists it: a mode the provider does not implement (including a
 * typo that reached here as a string) is refused with the same tagged error the
 * dedicated lifecycle switch uses, rather than stored and discovered later by
 * the dispatcher. An omitted selection reads the provider's declared default
 * through the capability service — the ONE place that declaration lives — so no
 * creation entry point carries its own provider-id branch.
 *
 * Consumed by `sessionsService.createAppSession`, and therefore by the HTTP
 * session gateway, the MCP `session_create` adapter and Cockpit alike.
 */
export function resolveCreateLifecycleMode(
  provider: LLMProvider,
  requested: HostMode | undefined,
): HostMode {
  if (requested !== undefined) {
    assertLifecycleModeDeclared(provider, requested);
    return requested;
  }

  const declared = providerCapabilitiesService.resolveLifecycleModes(provider);
  // A declared default is only honoured when the provider also lists the mode:
  // the matrix promises both, and a mismatch is a defect in the declaration, not
  // a reason to create a session in a mode its driver cannot serve.
  const providerDefault = providerCapabilitiesService.resolveDefaultLifecycleMode(provider);
  if (declared.includes(providerDefault)) {
    return providerDefault;
  }
  return 'per-run';
}
