import { useCallback, useMemo } from 'react';

import {
  OUTLINE_REFRESH_TTL_MS,
  projectInputOutline,
  type InputOutlineEntry,
  type SessionOutlineStatus,
  type SessionStore,
} from '@/modules/chat-session';

export type { InputOutlineEntry };

/** One entry in the input outline drawer: a user input the reader can jump to. */
export type InputOutlineResult = {
  entries: InputOutlineEntry[];
  /** The drawer's readiness: `ready` is the only state whose empty list is authoritative. */
  status: SessionOutlineStatus;
  /** TTL-gated refresh; the drawer calls it on closed→open. */
  refresh: () => void;
  /** Forced refresh; the drawer's retry affordance. */
  retry: () => void;
};

type UseInputOutlineArgs = {
  isActive: boolean;
  sessionId: string | null;
  sessionStore: SessionStore;
};

/**
 * Lists a session's user inputs for the outline drawer.
 *
 * The server outline indexes the whole conversation, including inputs this client has
 * never loaded. An input this client holds but the server has not indexed yet (a typed
 * row in a hot tail, or a resident queued command) is appended after it by
 * {@link projectInputOutline} — from the store's normalized rows, so every provider's
 * shape is read by the same criterion and address rule the server uses. The store owns
 * readiness and the TTL/single-flight lifecycle; this hook only exposes them to the
 * drawer and reads the current projection.
 *
 * There is deliberately no read on mount: a session that navigates before its provider
 * transcript exists would read too early, and the drawer's closed→open is the moment the
 * person is actually asking for the list.
 */
export function useInputOutline({
  isActive,
  sessionId,
  sessionStore,
}: UseInputOutlineArgs): InputOutlineResult {
  const refresh = useCallback(() => {
    if (!isActive || !sessionId) return;
    void sessionStore.ensureOutline?.(sessionId, { maxAgeMs: OUTLINE_REFRESH_TTL_MS });
  }, [isActive, sessionId, sessionStore]);

  const retry = useCallback(() => {
    if (!isActive || !sessionId) return;
    void sessionStore.ensureOutline?.(sessionId, { force: true });
  }, [isActive, sessionId, sessionStore]);

  const outline = sessionId ? sessionStore.getOutlineState?.(sessionId)?.outline ?? null : null;
  const status: SessionOutlineStatus = sessionId
    ? sessionStore.getOutlineState?.(sessionId)?.status ?? 'idle'
    : 'idle';
  const messages = sessionId ? sessionStore.getMessages?.(sessionId) ?? [] : [];

  const entries = useMemo<InputOutlineEntry[]>(
    () => projectInputOutline({ outline, messages }),
    [outline, messages],
  );

  return { entries, status, refresh, retry };
}
