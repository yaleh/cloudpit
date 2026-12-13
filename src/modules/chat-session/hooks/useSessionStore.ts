/**
 * React binding for the session store.
 *
 * The store (`sessionStore.ts`) owns every slot and command; this hook only
 * subscribes the component to its version. The old in-hook `setTick` useState
 * is gone: a bump is an external-store event, so `useSyncExternalStore` is the
 * whole binding.
 */
import { useCallback, useState, useSyncExternalStore } from 'react';

import {
  applyCommandLifecycleToRows,
  mergeSessionRows,
  residentPendingRow,
  createSessionStore,
  type SessionStore,
} from '@/modules/chat-session/store/sessionStore';

export { applyCommandLifecycleToRows, mergeSessionRows, residentPendingRow };
export type { SessionStore };
export type { SessionSlot, SessionStatus, ScrubWindowPage } from '@/modules/chat-session/store/sessionStore';

export function useSessionStore(): SessionStore {
  const [store] = useState(createSessionStore);
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  useSyncExternalStore(subscribe, store.getVersion, store.getVersion);
  return store;
}
