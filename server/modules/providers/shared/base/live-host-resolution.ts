import type { ProcessHost } from '@/shared/types.js';

/** The one field this resolution reads off a driver's per-session row. */
export type LiveHostSessionRow = { hostId: string };

/** The manager face a resident host driver needs to find a host it did not open itself. */
export type LiveHostSnapshotPort = { snapshot(): ProcessHost[] };

export type LiveHostResolutionInput = {
  appSessionId: string;
  /** The host record the manager handed to `startHost`, when this driver opened one. */
  own: ProcessHost | null;
  /** Hosts this driver closed are never live, while its other hosts stay usable. */
  closedHostIds: ReadonlySet<string>;
  /** The driver's session rows: a driver handed a host directly records the binding here only. */
  sessions: ReadonlyMap<string, LiveHostSessionRow>;
  /** Fallback for a host this driver did not open itself; null when the driver has no manager. */
  hostPort: LiveHostSnapshotPort | null;
};

/**
 * The live host serving `appSessionId`, as one resident host driver can see it.
 *
 * A session is served by the host it was bound to: the own host when it carries
 * the binding (either in `bindings`, mirrored by the manager, or on the driver's
 * own session row), otherwise the first non-closed snapshot host that binds it.
 * Hosts this driver closed are skipped; a closed snapshot host is never returned.
 *
 * Shared by the resident host drivers so the own-host/hostPort resolution exists
 * once, with the provider-specific plumbing passed in.
 */
export function resolveLiveHostFor(input: LiveHostResolutionInput): ProcessHost | null {
  const { appSessionId, own } = input;
  const ownServes = own !== null
    && (own.bindings.has(appSessionId) || input.sessions.get(appSessionId)?.hostId === own.hostId);
  if (own && !input.closedHostIds.has(own.hostId) && own.state !== 'closed' && ownServes) {
    return own;
  }
  for (const host of input.hostPort?.snapshot() ?? []) {
    if (host.state !== 'closed' && host.bindings.has(appSessionId)) {
      return host;
    }
  }
  return null;
}
