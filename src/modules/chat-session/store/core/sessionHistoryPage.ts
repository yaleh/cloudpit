import { api } from '@/shared/api';
import type { NormalizedMessage } from '@/shared/types';

import type { SessionMessagesRequestOptions } from '@/modules/chat-session/utils/session/history/sessionMessagePagination';
import type { TurnInterruptedReading } from '@/modules/chat-session/utils/session/history/turnInterruptedRows';
import type { TranscriptSourceAvailabilityLike } from '@/modules/chat-session/store/core/sessionSourceAccess';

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
  /**
   * Which source the page came from and whether it was actually available.
   * Absent on servers that predate the contract; the pane then treats the page
   * as legacy (never a successful empty).
   */
  sourceAvailability?: TranscriptSourceAvailabilityLike | null;
};

const SESSION_HISTORY_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Why an older-page read did not produce a page.
 *
 * `http` carries the status; `network` is a transport failure; `timeout` is the
 * request's own 30 s ceiling; `abort` is the request being superseded (a session
 * switch or newer viewport owner took over). Only `network`, a 5xx and a 429 are
 * transient — those are the arms the bounded automatic retry covers.
 */
export type SessionHistoryFailureKind = 'http' | 'network' | 'timeout' | 'abort';

export type SessionHistoryFailure = {
  kind: SessionHistoryFailureKind;
  status: number | null;
  /** A second attempt may succeed without the reader doing anything. */
  retryable: boolean;
  /** The read was superseded; callers must not draw an error for it. */
  aborted: boolean;
};

/** The refusal an HTTP status the endpoint did not accept throws. */
export class SessionHistoryRequestError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'SessionHistoryRequestError';
    this.status = status;
  }
}

const statusOf = (error: unknown): number | null => {
  if (error && typeof error === 'object' && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number' && Number.isFinite(status)) return status;
  }
  // `requestSessionWindow` (and older test doubles) still throw `HTTP <status>`.
  const match = error instanceof Error ? /HTTP (\d{3})/.exec(error.message) : null;
  return match ? Number(match[1]) : null;
};

/**
 * Sorts a failed read into the four arms the controls treat differently.
 *
 * A 400/401/403/404 is the server's answer, not a transient one; the 30 s
 * timeout and a superseding abort are likewise not retried. Everything else —
 * a transport failure, a 5xx, a 429 — is transient and gets one bounded retry.
 */
export function classifySessionHistoryError(error: unknown): SessionHistoryFailure {
  const name = error && typeof error === 'object' && 'name' in error
    ? (error as { name?: unknown }).name
    : undefined;
  if (name === 'AbortError') {
    return { kind: 'abort', status: null, retryable: false, aborted: true };
  }
  if (name === 'TimeoutError') {
    return { kind: 'timeout', status: null, retryable: false, aborted: false };
  }
  const status = statusOf(error);
  if (status !== null) {
    return {
      kind: 'http',
      status,
      retryable: status === 429 || (status >= 500 && status <= 599),
      aborted: false,
    };
  }
  return { kind: 'network', status: null, retryable: true, aborted: false };
}

/** Base delay before the one automatic retry; jittered so peers do not sync. */
const RETRY_BASE_DELAY_MS = 500;

const wait = (ms: number): Promise<void> =>
  ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

export type OlderPageReadOptions = {
  /** Overrides the ~500 ms±jitter pause; tests pass `0`. */
  retryDelayMs?: number;
  /** Called before each attempt with its 1-based number (1, then 2). */
  onAttempt?: (attempt: number) => void;
};

export type OlderPageReadResult<T> =
  | { value: T; failure: null }
  | { failure: SessionHistoryFailure };

/**
 * Runs one older-page read with at most one automatic retry.
 *
 * Exactly the transient arms are retried (2 attempts total, ~500 ms ± jitter).
 * A 4xx, the request timeout and an abort return their classified failure on the
 * first attempt, and `Load all` never enters this helper at all.
 */
export async function readOlderPageWithRetry<T>(
  read: () => Promise<T>,
  options: OlderPageReadOptions = {},
): Promise<OlderPageReadResult<T>> {
  try {
    options.onAttempt?.(1);
    return { value: await read(), failure: null };
  } catch (error) {
    const first = classifySessionHistoryError(error);
    if (!first.retryable) return { failure: first };
    const base = options.retryDelayMs ?? RETRY_BASE_DELAY_MS;
    await wait(base > 0 ? base + Math.floor(Math.random() * (base / 2)) : 0);
    try {
      options.onAttempt?.(2);
      return { value: await read(), failure: null };
    } catch (secondError) {
      return { failure: classifySessionHistoryError(secondError) };
    }
  }
}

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
  if (!response.ok) throw new SessionHistoryRequestError(`HTTP ${response.status}`, response.status);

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
    // The browser keeps the server's source reading on the page so the pane can
    // tell a genuinely empty transcript from a missing/unreadable source.
    ...(data && typeof data === 'object' && 'sourceAvailability' in data
      ? { sourceAvailability: data.sourceAvailability ?? null }
      : {}),
  };
}
