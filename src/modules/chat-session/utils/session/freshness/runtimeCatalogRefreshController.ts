/**
 * Gating for the runtime-produced provider model catalogs. The catalog only
 * becomes readable after an ACP `session/new`/`session/load` answer, so the
 * client re-reads it on several events; without one owner those events queue
 * duplicate reads (a focus burst used to be one request per event).
 *
 * The rules live here, outside React: descriptor-table eligibility, one read in
 * flight per provider, a per-provider throttle, and one catalog-ready read per
 * established session. The hook is only the binding that hands changed inputs
 * to these commands.
 *
 * Consumers: `useRuntimeCatalogRefresh` and its criterion.
 */
import { PROVIDER_DESCRIPTORS } from '@/shared/constants';
import type { Clock, LLMProvider } from '@/shared/types';
import { defaultClock } from '@/shared/utils';

/** Every event that may re-read a runtime catalog; also the request's log-only reason. */
export type RuntimeCatalogRefreshReason =
  | 'catalog-ready'
  | 'provider-switch'
  | 'picker-open'
  | 'focus'
  | 'user-refresh';

/** Minimum spacing between event-driven re-reads of one provider's catalog. */
export const RUNTIME_CATALOG_REFRESH_THROTTLE_MS = 5_000;

export type RuntimeCatalogRefreshDeps = {
  /** The one API read; the reason is handed to it verbatim. */
  refresh: (provider: LLMProvider, reason: RuntimeCatalogRefreshReason) => Promise<void>;
  clock?: Clock;
  throttleMs?: number;
};

export type RuntimeCatalogRefreshController = {
  /** Requests a bounded re-read; returns whether a request was actually issued. */
  request: (
    provider: LLMProvider,
    reason: RuntimeCatalogRefreshReason,
    sessionKey?: string | null,
  ) => boolean;
  /** Arms the switch guard from the observed provider; issues no read. */
  observeProvider: (provider: LLMProvider) => void;
  /** Records a user-facing provider switch; only a CHANGE issues a read. */
  providerChanged: (provider: LLMProvider) => boolean;
  /** Forgets one-shot session guards; a closed session can be established again. */
  resetSession: () => void;
  /** Drops every guard and refuses later requests. */
  dispose: () => void;
};

export function createRuntimeCatalogRefreshController(
  deps: RuntimeCatalogRefreshDeps,
): RuntimeCatalogRefreshController {
  const clock = deps.clock ?? defaultClock;
  const throttleMs = deps.throttleMs ?? RUNTIME_CATALOG_REFRESH_THROTTLE_MS;
  const inFlight = new Set<LLMProvider>();
  const lastRequestAt = new Map<LLMProvider, number>();
  const readySessionKeys = new Set<string>();
  let lastProvider: LLMProvider | null = null;
  let disposed = false;

  // Eligibility is the descriptor table's answer, never a provider-id branch.
  const eligible = (provider: LLMProvider): boolean =>
    PROVIDER_DESCRIPTORS[provider]?.runtimeModelCatalog === true;

  const request = (
    provider: LLMProvider,
    reason: RuntimeCatalogRefreshReason,
    sessionKey: string | null = null,
  ): boolean => {
    if (disposed || !eligible(provider) || inFlight.has(provider)) {
      return false;
    }
    if (reason === 'catalog-ready') {
      if (sessionKey === null || PROVIDER_DESCRIPTORS[provider]?.refreshCatalogOnSessionReady !== true) {
        return false;
      }
      const key = `${provider}\u0000${sessionKey}`;
      if (readySessionKeys.has(key)) {
        return false;
      }
      readySessionKeys.add(key);
    } else if (reason !== 'user-refresh') {
      // A manual click must always be responsive; the in-flight guard still
      // bounds it. Event-driven bursts collapse into one read per provider.
      const now = clock.now();
      const last = lastRequestAt.get(provider);
      if (last !== undefined && now - last < throttleMs) {
        return false;
      }
      lastRequestAt.set(provider, now);
    }
    inFlight.add(provider);
    Promise.resolve()
      .then(() => deps.refresh(provider, reason))
      .catch(() => undefined)
      .finally(() => inFlight.delete(provider));
    return true;
  };

  return {
    request,
    observeProvider: (provider) => { lastProvider = provider; },
    providerChanged: (provider) => {
      const changed = lastProvider !== null && lastProvider !== provider;
      lastProvider = provider;
      return changed ? request(provider, 'provider-switch') : false;
    },
    resetSession: () => readySessionKeys.clear(),
    dispose: () => {
      disposed = true;
      inFlight.clear();
      lastRequestAt.clear();
      readySessionKeys.clear();
    },
  };
}
