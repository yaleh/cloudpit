/**
 * The outbox half of the chat session owner: the optimistic user turn and its
 * delivery bookkeeping.
 *
 * A user row is minted before the server has taken it, so it lives outside the
 * store projection until delivery: a pending message before there is a session,
 * an undelivered row withheld from the transcript, and a failed-turn annotation
 * for a turn whose provider answer never came. Composed by
 * `chatSessionController.ts` on the same shared hook runtime.
 *
 * Command -> write path:
 *   addMessage -> pendingUserMessage (no session) or the store (with a session)
 *   markUserTurnUndelivered/restoreUserTurn -> undeliveredUserIds
 *   markUserTurnFailed/clearUserTurnFailure -> failedUserTurns
 *   pending flush effect -> sessionStore.appendRealtime + pendingUserMessage
 */
import { readSelectedProvider } from '@/shared/settings/selectedProvider';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import type { ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import type { ChatMessage, LLMProvider, NormalizedMessage } from '@/shared/types';

export type ChatSessionOutboxArgs = {
  hooks: ReactFreeHooks;
  sessionStore: SessionStore;
  activeSessionId: string | null;
  isActive: boolean;
};

export type ChatSessionOutbox = {
  pendingUserMessage: ChatMessage | null;
  undeliveredUserIds: readonly string[];
  failedUserTurns: Record<string, { code?: string; message?: string }>;
  addMessage: (msg: ChatMessage) => string | null;
  markUserTurnUndelivered: (id: string) => void;
  markUserTurnFailed: (id: string, failure?: { code?: string; message?: string }) => void;
  clearUserTurnFailure: (id: string) => void;
  restoreUserTurn: (id: string) => void;
  setPendingUserMessage: (
    action: ChatMessage | null | ((previous: ChatMessage | null) => ChatMessage | null),
  ) => void;
};

export function createChatSessionOutbox(args: ChatSessionOutboxArgs): ChatSessionOutbox {
  const { hooks, sessionStore, activeSessionId, isActive } = args;

  const [pendingUserMessage, setPendingUserMessage] = hooks.useState<ChatMessage | null>(null);
  const flushedPendingUserMessageRef = hooks.useRef<ChatMessage | null>(null);

  /**
   * Optimistic user rows whose send was never delivered, by store row id.
   *
   * A row the composer added at send time but the server never took is not part
   * of the conversation: it stays in the store — so a retry can re-show it
   * rather than mint a duplicate — but it is left out of the transcript until
   * then. The id is the one `addMessage` handed back, which is the same row the
   * retry puts back with {@link restoreUserTurn}.
   */
  const [undeliveredUserIds, setUndeliveredUserIds] = hooks.useState<readonly string[]>([]);

  const markUserTurnUndelivered = hooks.useCallback((id: string) => {
    setUndeliveredUserIds((previous) => (previous.includes(id) ? previous : [...previous, id]));
  }, []);

  /**
   * Optimistic user rows whose turn ended before the provider answered, by row
   * id, with the failure the server published.
   *
   * Unlike an undelivered send — which is not a turn the conversation has and is
   * withheld — this row IS the message the person sent; what failed is the
   * provider's answer. It stays on screen marked failed, so the failure is
   * visible before a reload and a reload does not make it read as a successful
   * send.
   */
  const [failedUserTurns, setFailedUserTurns] = hooks.useState<
    Record<string, { code?: string; message?: string }>
  >({});

  const markUserTurnFailed = hooks.useCallback((id: string, failure: { code?: string; message?: string } = {}) => {
    setFailedUserTurns((previous) => {
      const current = previous[id];
      if (current && current.code === failure.code && current.message === failure.message) {
        return previous;
      }
      return { ...previous, [id]: failure };
    });
  }, []);

  const clearUserTurnFailure = hooks.useCallback((id: string) => {
    setFailedUserTurns((previous) => {
      if (!(id in previous)) {
        return previous;
      }
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }, []);

  const restoreUserTurn = hooks.useCallback((id: string) => {
    setUndeliveredUserIds((previous) => (previous.includes(id) ? previous.filter((rowId) => rowId !== id) : previous));
    // A retry re-shows the row as an ordinary optimistic send; the failure it
    // is being retried for is no longer its state.
    clearUserTurnFailure(id);
  }, [clearUserTurnFailure]);

  // Hidden Chat tabs keep collecting realtime rows without re-rendering the
  // CSS-hidden tree. Activation itself renders once and reads the latest cache.
  const activeSessionForStore = isActive ? activeSessionId : null;
  const prevActiveForStoreRef = hooks.useRef<string | null>(null);
  if (activeSessionForStore !== prevActiveForStoreRef.current) {
    prevActiveForStoreRef.current = activeSessionForStore;
    sessionStore.setActiveSession(activeSessionForStore);
  }

  hooks.useEffect(() => {
    if (!pendingUserMessage) {
      flushedPendingUserMessageRef.current = null;
      return;
    }

    if (!activeSessionId) {
      return;
    }

    if (flushedPendingUserMessageRef.current === pendingUserMessage) {
      return;
    }

    const prov = readSelectedProvider();
    const normalized = chatMessageToNormalized(pendingUserMessage, activeSessionId, prov);
    if (normalized) {
      sessionStore.appendRealtime(activeSessionId, normalized);
    }

    flushedPendingUserMessageRef.current = pendingUserMessage;
    setPendingUserMessage(null);
  }, [activeSessionId, pendingUserMessage, sessionStore]);

  const addMessage = hooks.useCallback((msg: ChatMessage): string | null => {
    if (!activeSessionId) {
      // No session yet — show as pending until the backend creates one. An
      // unaddressed row has no store id to hand back, so a send that added it
      // cannot take it back; the composer falls back to leaving it in place.
      setPendingUserMessage(msg);
      return null;
    }
    const prov = readSelectedProvider();
    const normalized = chatMessageToNormalized(msg, activeSessionId, prov);
    if (normalized) {
      sessionStore.appendRealtime(activeSessionId, normalized);
      return normalized.id;
    }
    return null;
  }, [activeSessionId, sessionStore]);

  return {
    pendingUserMessage,
    undeliveredUserIds,
    failedUserTurns,
    addMessage,
    markUserTurnUndelivered,
    markUserTurnFailed,
    clearUserTurnFailure,
    restoreUserTurn,
    setPendingUserMessage,
  };
}

/* ------------------------------------------------------------------ */
/*  Helper: Convert a ChatMessage to a NormalizedMessage for the store */
/* ------------------------------------------------------------------ */

function chatMessageToNormalized(
  msg: ChatMessage,
  sessionId: string,
  provider: LLMProvider,
): NormalizedMessage | null {
  const id = `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const ts = msg.timestamp instanceof Date
    ? msg.timestamp.toISOString()
    : typeof msg.timestamp === 'number'
      ? new Date(msg.timestamp).toISOString()
      : String(msg.timestamp);
  const base = { id, sessionId, timestamp: ts, provider };

  if (msg.isToolUse) {
    return {
      ...base,
      kind: 'tool_use',
      toolName: msg.toolName,
      toolInput: msg.toolInput,
      toolId: msg.toolId || id,
    } as NormalizedMessage;
  }
  if (msg.isThinking) {
    return { ...base, kind: 'thinking', content: msg.content || '' } as NormalizedMessage;
  }
  if ((msg as any).isTaskNotification) {
    return {
      ...base,
      kind: 'task_notification',
      status: (msg as any).taskStatus || 'completed',
      summary: msg.content || '',
    } as NormalizedMessage;
  }
  if (msg.type === 'error') {
    return { ...base, kind: 'error', content: msg.content || '' } as NormalizedMessage;
  }
  return {
    ...base,
    kind: 'text',
    role: msg.type === 'user' ? 'user' : 'assistant',
    content: msg.content || '',
    // Keep attachment references on the local echo so the user bubble shows
    // its files immediately, before the server-backed copy replaces it.
    images: Array.isArray(msg.images) && msg.images.length > 0 ? msg.images : undefined,
    files: Array.isArray(msg.files) && msg.files.length > 0 ? msg.files : undefined,
    // Survives the truncation that follows an edit, which clears every other
    // live row.
    replacesAnchorId: msg.replacesAnchorId,
  } as NormalizedMessage;
}
