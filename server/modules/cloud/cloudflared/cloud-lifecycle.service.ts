/**
 * Connector instance lifecycle (M2-4).
 *
 * The control plane answers every heartbeat with `active`, `suspended` or
 * `revoked`; this service is the one place that turns that answer into local
 * cloudflared and credential behaviour:
 *
 *   - `active`    start cloudflared when it is not requested yet (resumes after
 *                 a suspension), and keep the stored credentials usable.
 *   - `suspended` stop cloudflared, but DO NOT touch the credential store — the
 *                 instance can be resumed without a new Device Flow.
 *   - `revoked`   stop cloudflared and never start it again; stored credentials
 *                 remain on disk but `readCredentials()` refuses to hand them
 *                 out, so no other component can use them.
 *
 * Cloudflared is represented by a two-method port so M2-2's manager satisfies it
 * without this leaf importing the manager (or its process machinery). Repeated
 * identical statuses are idempotent: one stop, one start, one transition.
 */
import type { StoredConnectorCredentials } from '../contract/cloud-credentials.store.js';

export type CloudLifecycleStatus = 'active' | 'suspended' | 'revoked';

/** The part of a cloudflared manager the lifecycle drives; M2-2's manager fits. */
export type CloudTunnel = {
  start(): void;
  stop(): Promise<void>;
};

export type CloudLifecycleLogEvent =
  | { type: 'transition'; at: string; from: CloudLifecycleStatus | null; to: CloudLifecycleStatus }
  | { type: 'tunnel'; at: string; action: 'start' | 'stop' }
  | { type: 'credentials-ignored'; at: string };

export type CloudLifecycleSnapshot = {
  status: CloudLifecycleStatus;
  /** The last status applied; `null` before the first heartbeat answer. */
  applied: CloudLifecycleStatus | null;
  tunnelRequested: boolean;
  transitions: number;
  lastTransitionAt: string | null;
};

export type CloudLifecycle = {
  /** Apply one heartbeat status; safe to call with the same value repeatedly. */
  applyStatus(status: CloudLifecycleStatus): Promise<CloudLifecycleSnapshot>;
  getSnapshot(): CloudLifecycleSnapshot;
  /** False once revoked: the credentials may exist but must not be used. */
  retainsCredentials(): boolean;
  /** Reads the store, except after revocation where it returns null. */
  readCredentials(): Promise<StoredConnectorCredentials | null>;
};

export type CloudLifecycleOptions = {
  tunnel: CloudTunnel;
  /** Only `load` is required; the lifecycle never saves or clears credentials. */
  credentials: { load(): Promise<StoredConnectorCredentials | null> };
  logger?: (event: CloudLifecycleLogEvent) => void;
  now?: () => Date;
};

export function createCloudLifecycle(options: CloudLifecycleOptions): CloudLifecycle {
  const now = options.now ?? (() => new Date());

  let status: CloudLifecycleStatus = 'suspended';
  let applied: CloudLifecycleStatus | null = null;
  let tunnelRequested = false;
  let transitions = 0;
  let lastTransitionAt: string | null = null;

  function snapshot(): CloudLifecycleSnapshot {
    return { status, applied, tunnelRequested, transitions, lastTransitionAt };
  }

  function transition(to: CloudLifecycleStatus): void {
    if (applied === to) return;
    const at = now().toISOString();
    options.logger?.({ type: 'transition', at, from: applied, to });
    applied = to;
    status = to;
    transitions += 1;
    lastTransitionAt = at;
  }

  return {
    async applyStatus(next: CloudLifecycleStatus): Promise<CloudLifecycleSnapshot> {
      if (next === 'revoked') {
        if (applied === 'revoked') return snapshot();
        if (tunnelRequested || applied === null) {
          options.logger?.({ type: 'tunnel', at: now().toISOString(), action: 'stop' });
          await options.tunnel.stop();
          tunnelRequested = false;
        }
        transition('revoked');
        return snapshot();
      }

      // A revoked instance never becomes active or suspended again; credentials
      // are permanently unusable until a fresh Device Flow replaces them.
      if (applied === 'revoked') return snapshot();

      if (next === 'active') {
        if (!tunnelRequested) {
          options.logger?.({ type: 'tunnel', at: now().toISOString(), action: 'start' });
          options.tunnel.start();
          tunnelRequested = true;
        }
        transition('active');
        return snapshot();
      }

      // suspended
      if (applied !== 'suspended') {
        if (applied === null || tunnelRequested) {
          options.logger?.({ type: 'tunnel', at: now().toISOString(), action: 'stop' });
          await options.tunnel.stop();
          tunnelRequested = false;
        }
        transition('suspended');
      }
      return snapshot();
    },

    getSnapshot(): CloudLifecycleSnapshot {
      return snapshot();
    },

    retainsCredentials(): boolean {
      return applied !== 'revoked';
    },

    async readCredentials(): Promise<StoredConnectorCredentials | null> {
      if (applied === 'revoked') {
        options.logger?.({ type: 'credentials-ignored', at: now().toISOString() });
        return null;
      }
      return options.credentials.load();
    },
  };
}
