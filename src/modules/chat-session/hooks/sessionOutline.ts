/**
 * The input outline's model: server turn index + client hot tail + explicit readiness.
 *
 * The outline drawer used to be a one-shot snapshot: the first read — often taken before
 * the provider transcript existed — was cached forever, an empty answer was
 * indistinguishable from "not indexed yet", and the client fallback only recognised
 * Claude's `transcriptAnchorId`, so a fresh input in an agy/codex/cursor session never
 * appeared until a page reload. This module is the single place that decides:
 *
 *   - READINESS — `ready` from the server distinguishes "no provider transcript bound yet"
 *     (`not-indexed`, which is never cached as terminal and is re-read on the next ensure)
 *     from "indexed and legitimately empty" (`ready`, cached for `OUTLINE_REFRESH_TTL_MS`);
 *   - IDENTITY — the same criterion the server uses (`kind === 'text' && role === 'user' &&
 *     !origin`) and the same address rule (`transcriptAnchorId ?? id`) as
 *     `session_read mode=around`; a client row is only a fallback for a tail the server has
 *     not indexed, and a server turn always wins at an overlapping address;
 *   - LIFECYCLE — a TTL plus a single in-flight read, so opening the drawer refreshes
 *     without stampeding; a failed refresh keeps the previous turns on screen.
 *
 * Imported by `useSessionStore` (which owns the per-session state) and by the projection in
 * `useInputOutline`. The pure functions here are the criteria's subject — the drawer and the
 * store are thin callers.
 */

import type { NormalizedMessage, SessionTurnOutline } from '@/shared/types';
import { api } from '@/shared/api';
import { isLiveRowId } from '@/modules/chat-transcript';

/** The longest preview one turn carries; the server cuts at the same length. */
export const OUTLINE_PREVIEW_MAX_CHARS = 80;

/**
 * How long a successful read may be reused before the next open reads again. Long enough
 * that opening, closing and reopening the drawer does not hammer the server, short enough
 * that an input sent while the session is open shows up on the next open.
 */
export const OUTLINE_REFRESH_TTL_MS = 60_000;

/** The request timeout the rest of the session store uses for history reads. */
const SESSION_HISTORY_REQUEST_TIMEOUT_MS = 30_000;

/**
 * The five states the drawer distinguishes. `not-indexed` is the third state the old
 * one-shot model could not express: the server answered, but it has no provider transcript
 * to index yet, so the answer is not authoritative and must not be cached as a terminal
 * empty result.
 */
export type SessionOutlineStatus = 'idle' | 'loading' | 'ready' | 'not-indexed' | 'error';

/** One entry the drawer lists: a server turn, or a queued input the server has not indexed. */
export type InputOutlineEntry = {
  /** The address the entry jumps to: a server anchor, or a local row id when `pending`. */
  id: string;
  timestamp: string;
  /** The first ~80 characters of the input's text, whitespace flattened. */
  preview: string;
  /**
   * A queued input the server has not indexed yet (a live `command_lifecycle` row). Its
   * `id` names a row this client holds, never a server address, so it must be jumped to
   * locally — handing it to `around` would ask the server for an id it cannot resolve.
   */
  pending?: boolean;
};

/** The mutable per-session outline state the store keeps on its session slot. */
export type OutlineState = {
  status: SessionOutlineStatus;
  /** The last successful server answer; kept across a failed refresh. */
  outline: SessionTurnOutline | null;
  /** When `outline` was read, in `now()` milliseconds; `0` means never. */
  fetchedAt: number;
  /** The last refresh's failure message, while `status === 'error'`. */
  error: string | null;
  /** The read currently in flight, for single-flight. */
  inFlight: Promise<SessionTurnOutline | null> | null;
};

export type EnsureOutlineOptions = {
  /** Skip the TTL check and read now (the drawer's retry affordance). */
  force?: boolean;
  /** Override the freshness window; defaults to {@link OUTLINE_REFRESH_TTL_MS}. */
  maxAgeMs?: number;
};

/** The network read, injectable so the state machine is testable without a store. */
export type OutlineReadRequest = (sessionId: string) => Promise<SessionTurnOutline>;

/** A fresh, unread state. */
export function createOutlineState(): OutlineState {
  return { status: 'idle', outline: null, fetchedAt: 0, error: null, inFlight: null };
}

/**
 * Reads one session's outline from the server.
 *
 * `ready` is read with an absence-tolerant default: a server that predates the flag only
 * answered for bound sessions, so a missing field means "indexed". Only an explicit
 * `false` is "not indexed yet".
 */
export async function requestSessionOutline(sessionId: string): Promise<SessionTurnOutline> {
  const response = await api.providers.sessionOutline(sessionId, {
    signal: AbortSignal.timeout(SESSION_HISTORY_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const body = await response.json();
  const data = body?.data ?? body;
  const turns = Array.isArray(data?.turns) ? data.turns : [];

  return {
    ready: data?.ready !== false,
    total: typeof data?.total === 'number' ? data.total : turns.length,
    turns,
  };
}

/** A `ready` read inside its freshness window is the only thing that may be skipped. */
function isFresh(state: OutlineState, now: number, maxAgeMs: number): boolean {
  return state.status === 'ready' && state.outline !== null && now - state.fetchedAt <= maxAgeMs;
}

/**
 * Ensures the session outline is read, honouring the TTL and a single in-flight request.
 *
 * `not-indexed` is deliberately NOT fresh: the next call reads again, because the provider
 * transcript appearing is exactly the event this state is waiting for. A failure keeps the
 * last good `outline` so the drawer never trades a readable list for an empty one.
 */
export async function ensureSessionOutline(args: {
  state: OutlineState;
  sessionId: string;
  read: OutlineReadRequest;
  now: () => number;
  maxAgeMs?: number;
  force?: boolean;
  onChange?: () => void;
}): Promise<SessionTurnOutline | null> {
  const { state, sessionId, read, now, force, onChange } = args;
  const maxAgeMs = args.maxAgeMs ?? OUTLINE_REFRESH_TTL_MS;

  if (state.inFlight) return state.inFlight;
  if (!force && isFresh(state, now(), maxAgeMs)) return state.outline;

  const request = (async () => {
    state.status = 'loading';
    onChange?.();
    try {
      const outline = await read(sessionId);
      state.outline = outline;
      state.status = outline.ready === false ? 'not-indexed' : 'ready';
      state.fetchedAt = now();
      state.error = null;
      return outline;
    } catch (error) {
      state.status = 'error';
      state.error = error instanceof Error ? error.message : String(error);
      return state.outline;
    } finally {
      state.inFlight = null;
      onChange?.();
    }
  })();

  state.inFlight = request;
  return request;
}

/**
 * The client half of the server's preview rule, expression-for-expression: every run of
 * whitespace becomes one space, then the result is trimmed and cut to the cap. A missing or
 * empty body is the empty string.
 */
export function previewOf(content: string | undefined): string {
  return (content ?? '').replace(/\s+/g, ' ').trim().slice(0, OUTLINE_PREVIEW_MAX_CHARS);
}

/**
 * The server's user-turn criterion, on the client's copy of the same normalized rows: a
 * typed prompt is `text`, `user`, and carries no `origin`. A Monitor event or a peer
 * message is also `text`/`user`; only `origin` tells them apart from something a person
 * typed.
 */
export function isOutlineUserTurn(
  message: Pick<NormalizedMessage, 'kind' | 'role' | 'origin'>,
): boolean {
  return message.kind === 'text' && message.role === 'user' && !message.origin;
}

/** The address rule `around` resolves against, for a store row. */
export function outlineAddressOf(
  message: Pick<NormalizedMessage, 'transcriptAnchorId' | 'id'>,
): string {
  return message.transcriptAnchorId ?? message.id;
}

/** A queued input the server has not indexed yet — the resident `command_lifecycle` row. */
export function isResidentPendingOutlineRow(
  message: Pick<NormalizedMessage, 'kind' | 'role'>,
): boolean {
  return message.kind === 'command_lifecycle' && message.role === 'user';
}

/**
 * Merges the server's indexed turns with the client's hot tail.
 *
 * Server turns come first and win every address they name. The client only appends rows the
 * server has not indexed: a typed user row (never a `live:` row, whose id names nothing on
 * the server) addressed by `transcriptAnchorId ?? id`, or a resident queued input as a
 * `pending` entry. This is the same set of rows the outline is drawn from on both sides of
 * the wire, so a row server and client both know is listed once.
 */
export function projectInputOutline(args: {
  outline: SessionTurnOutline | null;
  messages: readonly NormalizedMessage[];
}): InputOutlineEntry[] {
  const entries: InputOutlineEntry[] = [];
  const seen = new Set<string>();

  for (const turn of args.outline?.turns ?? []) {
    if (seen.has(turn.id)) continue;
    seen.add(turn.id);
    entries.push({ id: turn.id, timestamp: turn.timestamp, preview: turn.preview });
  }

  for (const message of args.messages) {
    if (isResidentPendingOutlineRow(message)) {
      if (!message.id || seen.has(message.id)) continue;
      seen.add(message.id);
      entries.push({
        id: message.id,
        timestamp: message.timestamp,
        preview: previewOf(message.content),
        pending: true,
      });
      continue;
    }

    if (!isOutlineUserTurn(message) || isLiveRowId(message.id)) continue;
    const id = outlineAddressOf(message);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    entries.push({ id, timestamp: message.timestamp, preview: previewOf(message.content) });
  }

  return entries;
}

/** Where an entry's jump goes: the server (`around`) or a row this client already holds. */
export type OutlineJumpTarget =
  | { kind: 'server'; anchorId: string }
  | { kind: 'local'; anchorId: string };

/**
 * Routes an entry's jump. A pending entry's id is a live row id, so it may only be jumped
 * to locally; a confirmed entry carries the same address `around` resolves.
 */
export function selectOutlineJump(
  entry: Pick<InputOutlineEntry, 'id' | 'pending'>,
): OutlineJumpTarget {
  return entry.pending
    ? { kind: 'local', anchorId: entry.id }
    : { kind: 'server', anchorId: entry.id };
}
