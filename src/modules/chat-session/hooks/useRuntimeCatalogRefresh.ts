import { useCallback, useEffect, useMemo } from 'react';

import type { LLMProvider } from '@/shared/types';
import {
  createRuntimeCatalogRefreshController,
  type RuntimeCatalogRefreshReason,
} from '@/modules/chat-session/utils/session/freshness/runtimeCatalogRefreshController';

export type RuntimeCatalogRefreshBinding = {
  /** Bounded re-read for the given event reason. */
  request: (provider: LLMProvider, reason: RuntimeCatalogRefreshReason) => boolean;
  /** User-facing provider switch; the controller decides whether it changed. */
  switchProvider: (provider: LLMProvider) => boolean;
};

type RuntimeCatalogRefreshArgs = {
  /** Identity of the open session, or `null` when none is open. */
  sessionKey: string | null;
  /** Provider of the open session; owns catalog-ready and focus re-reads. */
  sessionProvider: LLMProvider;
  /** The composer's active provider; a switch re-reads even with no session. */
  activeProvider: LLMProvider;
  /** The raw catalog read, as the provider-state hook owns it. */
  refresh: (provider: LLMProvider, options: { reason: string }) => Promise<void>;
  /** Re-reads the open session's active model after a focus event. */
  reloadSelection: () => void;
};

/**
 * React binding for the runtime-catalog controller. Every decision — which
 * providers are eligible, one read in flight, the burst throttle, one
 * catalog-ready read per session — belongs to the controller; effects here only
 * hand changed inputs to it and dispose it on unmount.
 */
export function useRuntimeCatalogRefresh({
  sessionKey,
  sessionProvider,
  activeProvider,
  refresh,
  reloadSelection,
}: RuntimeCatalogRefreshArgs): RuntimeCatalogRefreshBinding {
  const controller = useMemo(() => createRuntimeCatalogRefreshController({
    refresh: (provider, reason) => refresh(provider, { reason }),
  }), [refresh]);

  useEffect(() => () => controller.dispose(), [controller]);

  // A session's establishment is when a runtime catalog becomes readable: the
  // provider records its list only when session/new or session/load answers.
  useEffect(() => {
    if (!sessionKey) {
      controller.resetSession();
      return;
    }
    controller.request(sessionProvider, 'catalog-ready', sessionKey);
  }, [controller, sessionKey, sessionProvider]);

  // Adopting a session's provider is observation, not a user switch: it arms
  // the guard so the next real provider change can be recognised.
  useEffect(() => {
    controller.observeProvider(activeProvider);
  }, [controller, activeProvider]);

  // Focus stays as the bounded fallback: another tab or client may have
  // repaired a stale row while this one was hidden. The controller collapses
  // the focus/visibilitychange pair (and any burst) into one catalog read.
  useEffect(() => {
    const reread = (): void => {
      reloadSelection();
      controller.request(sessionProvider, 'focus');
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') {
        reread();
      }
    };
    window.addEventListener('focus', reread);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', reread);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [controller, reloadSelection, sessionProvider]);

  const request = useCallback(
    (provider: LLMProvider, reason: RuntimeCatalogRefreshReason) => controller.request(provider, reason),
    [controller],
  );
  const switchProvider = useCallback(
    (provider: LLMProvider) => controller.providerChanged(provider),
    [controller],
  );
  return useMemo(() => ({ request, switchProvider }), [request, switchProvider]);
}
