import { api } from '@/shared/api';
import type { NormalizedMessage } from '@/shared/types';

import type { SessionMessagesRequestOptions } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import type { TurnInterruptedReading } from '@/modules/chat-session/utils/session/history/turnInterruptedRows';

/**
 * One page of a session's persisted history, as the client reads it.
 *
 * Beside the store rather than inside it because the request shape and the
 * store's state are different concerns; the store owns the slots, this owns the
 * wire.
 */
export type SessionHistoryPage = {
  messages: NormalizedMessage[];
  /**
   * Absolute subscript of `messages[0]` in the full normalized history. The
   * server returns it so a page carries its own origin instead of leaving the
   * client to reconstruct one from `total` and an offset that may not describe
   * the page it just received.
   */
  startIndex: number;
  total: number;
  hasMore: boolean;
  tokenUsage?: unknown;
  /** Present when the read computed it; absent on servers that predate it. */
  turnInterrupted?: TurnInterruptedReading | null;
};

const SESSION_HISTORY_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Reads one tail page (or older page) of a session's history.
 *
 * Provider and project metadata are resolved server-side from `sessionId`; the
 * endpoint answers the standard `{ success, data }` envelope.
 */
export async function requestSessionHistoryPage(
  sessionId: string,
  options: SessionMessagesRequestOptions,
): Promise<SessionHistoryPage> {
  const response = await api.providers.sessionMessages(sessionId, options, {
    signal: AbortSignal.timeout(SESSION_HISTORY_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const body = await response.json();
  const data = body?.data ?? body;
  const messages: NormalizedMessage[] = Array.isArray(data.messages) ? data.messages : [];

  return {
    messages,
    // Older servers (and test doubles) do not send an origin; a page that ends
    // at the tail starts `total - length` rows back.
    startIndex: typeof data.startIndex === 'number'
      ? data.startIndex
      : Math.max(0, (typeof data.total === 'number' ? data.total : messages.length) - messages.length),
    total: typeof data.total === 'number' ? data.total : messages.length,
    hasMore: Boolean(data.hasMore),
    ...(
      data && typeof data === 'object' && 'tokenUsage' in data
        ? { tokenUsage: data.tokenUsage }
        : {}
    ),
    ...(data && typeof data === 'object' && 'turnInterrupted' in data
      ? { turnInterrupted: data.turnInterrupted ?? null }
      : {}),
  };
}
