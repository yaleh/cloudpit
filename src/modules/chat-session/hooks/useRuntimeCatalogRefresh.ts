import { useEffect, useRef } from 'react';

import { PROVIDER_DESCRIPTORS } from '@/shared/constants';
import type { LLMProvider } from '@/shared/types';

/**
 * Which providers own a runtime-produced catalog, read from the descriptor
 * table rather than restated at the call site. A provider is added by editing
 * its row, never by adding another `provider === '…'` chain.
 */
export const providerUsesRuntimeModelCatalog = (provider: LLMProvider): boolean =>
  PROVIDER_DESCRIPTORS[provider]?.runtimeModelCatalog === true;

export const providerRefreshesCatalogOnSessionReady = (provider: LLMProvider): boolean =>
  PROVIDER_DESCRIPTORS[provider]?.refreshCatalogOnSessionReady === true;

type RuntimeCatalogRefreshArgs = {
  /** Identity of the open session, or `null` when none is open. */
  sessionKey: string | null;
  provider: LLMProvider;
  refresh: (provider: LLMProvider, options: { reason: string }) => Promise<void>;
};

/**
 * Asks the server once per established session for a provider whose runtime
 * catalog only becomes readable after `session/new`/`session/load` answers.
 *
 * The ref guards both React's double-invoked effects and the refresh's own
 * selection re-read (which changes no dependency below, so it cannot loop);
 * clearing the key when no session is open lets returning to a session
 * establish it again.
 */
export function useRuntimeCatalogRefresh({
  sessionKey,
  provider,
  refresh,
}: RuntimeCatalogRefreshArgs): void {
  const refreshedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!sessionKey) {
      refreshedKeyRef.current = null;
      return;
    }
    if (!providerRefreshesCatalogOnSessionReady(provider)) {
      return;
    }
    if (refreshedKeyRef.current === sessionKey) {
      return;
    }
    refreshedKeyRef.current = sessionKey;
    void refresh(provider, { reason: 'catalog-ready' });
  }, [provider, refresh, sessionKey]);
}
