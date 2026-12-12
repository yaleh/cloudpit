import { query, type Query } from '@anthropic-ai/claude-agent-sdk';

import type { ProviderRuntimeWriter } from '@/shared/types.js';

export type ClaudeQuery = Query;

/**
 * The run writer this module is handed, viewed with the socket-swap verb the
 * reconnect path uses.
 *
 * The shared {@link ProviderRuntimeWriter} is the exit contract the run loop
 * needs; a client that reconnects mid-run hands over a writer that also carries
 * `updateWebSocket`, and the optional member keeps this a widening of that
 * contract rather than a second one.
 */
export type ClaudeRunWriter = ProviderRuntimeWriter & {
  updateWebSocket?(rawWs: unknown): void;
};

/** One live SDK run, as the process map holds it. */
export type ActiveClaudeSession = {
  instance: ClaudeQuery;
  startTime: number;
  status: 'active' | 'aborted';
  writer: ClaudeRunWriter | null;
  /** Closes the held stdin stream so the CLI can exit; absent until it exists. */
  releaseInput?: (() => void) | null;
};

/**
 * The process-wide mutable state of the Claude runtime: which runs are live
 * and which session ids were aborted.
 *
 * Tool approvals are no longer here: the pending registry and its ledgers moved
 * to the shared `approval-requests.service.ts` when Codex became the second
 * provider to ask a client (AC-438). The names below still resolve to that one
 * shared owner.
 *
 * All three containers were module-level bindings; they live here as private
 * fields so the class is their only owner and every read/write goes through a
 * named method, while the add/delete/lookup semantics stay identical. One
 * instance is created at module scope ({@link runtimeState}) because the server
 * is a single process whose Claude runtime is shared by every provider caller;
 * tests that need a clean slate import the module fresh.
 */
class ClaudeRuntimeState {
  /** Live runs by app session id; the only handle for interrupting them. */
  private readonly activeSessions = new Map<string, ActiveClaudeSession>();

  /**
   * Session ids whose current run the abort handler already terminated: it
   * already sent the terminal `complete` (aborted: true), so the run loop must
   * not emit a second one when its generator winds down. Entries are consumed
   * (read-and-clear) by the run that ends.
   */
  private readonly abortedSessionIds = new Set<string>();

  getActiveSession(sessionId: string): ActiveClaudeSession | undefined {
    return this.activeSessions.get(sessionId);
  }

  setActiveSession(sessionId: string, session: ActiveClaudeSession): void {
    this.activeSessions.set(sessionId, session);
  }

  deleteActiveSession(sessionId: string): void {
    this.activeSessions.delete(sessionId);
  }

  listActiveSessionIds(): string[] {
    return Array.from(this.activeSessions.keys());
  }

  markSessionAborted(sessionId: string): void {
    this.abortedSessionIds.add(sessionId);
  }

  isSessionAborted(sessionId: string): boolean {
    return this.abortedSessionIds.has(sessionId);
  }

  /**
   * Reads and clears the aborted flag in one step: the run loop that consumes
   * it is the run that ends, so the id must not outlive that reading.
   */
  consumeSessionAborted(sessionId: string): boolean {
    return this.abortedSessionIds.delete(sessionId);
  }

  /** Clears a flag whose abort attempt failed and whose run keeps going. */
  clearSessionAborted(sessionId: string): void {
    this.abortedSessionIds.delete(sessionId);
  }
}

/** The single Claude runtime state instance every function in this module uses. */
export const runtimeState = new ClaudeRuntimeState();

/**
 * The SDK query factory every run creates its process through.
 *
 * Held in a module-level binding rather than calling the SDK's `query` directly,
 * so the providers module's tests can substitute a counting double and observe
 * whether a query was created at all — the reading the per-run occupancy gate
 * turns on, where "refused before any process exists" is only meaningful if a
 * refused run really created none. Production never assigns it; it stays the
 * SDK's own `query`.
 *
 * Consumed by `queryClaudeSDK` (both the first attempt and the hooks-retry) and
 * by `claude-per-run-occupied-session.test.ts`.
 */
export const claudeQueryFactory: { current: typeof query } = { current: query };
// Query instances interrupted because a newer run took over their session id
// (see addSession). Their run loops must stay silent on wind-down: the map
// entry, the abort flag, and all client-facing events belong to the new run.
const superseded = { weak: new WeakSet<object>() };

/**
 * Adds a session to the active sessions map
 * @param {string} sessionId - Session identifier
 * @param {Object} queryInstance - SDK query instance
 * @param {Object} writer - WebSocket writer for reconnect support
 * @param {Function} releaseInput - Closes the held stdin stream so the CLI can exit
 */
export function addSession(
  sessionId: string | null,
  queryInstance: ClaudeQuery,
  writer: ClaudeRunWriter | null = null,
  releaseInput: (() => void) | null = null,
): void {
  const existing = runtimeState.getActiveSession(sessionId as string);
  // A different live instance under the same key means an earlier run was
  // superseded without being stopped (e.g. an abort that raced run setup and
  // found nothing to interrupt). Overwriting it here would strand its
  // generator forever — this map entry is the only handle for interrupting
  // it. Stop it directly rather than via abortClaudeSDKSession, whose
  // session-keyed abortedSessionIds flag would be consumed by the new run
  // and suppress its terminal `complete`.
  const superseding = Boolean(
    existing && existing.status === 'active' && existing.instance && existing.instance !== queryInstance
  );
  if (superseding) {
    markSupersededInstance(existing!.instance);
    Promise.resolve()
      .then(() => existing!.instance.interrupt())
      .catch((error) => {
        console.error(`Error interrupting superseded run for session ${sessionId}:`, error?.message || error);
      });
    existing!.releaseInput?.();
  }
  const carried = superseding ? null : existing;
  runtimeState.setActiveSession(sessionId as string, {
    instance: queryInstance,
    startTime: carried?.startTime || Date.now(),
    status: 'active',
    writer,
    // Re-registered mid-run once the provider session id lands; keep the closer.
    releaseInput: releaseInput || carried?.releaseInput || null
  });
}

/**
 * Removes a session from the active sessions map
 * @param {string} sessionId - Session identifier
 */
export function removeSession(sessionId: string): void {
  runtimeState.deleteActiveSession(sessionId);
}

/**
 * Gets a session from the active sessions map
 * @param {string} sessionId - Session identifier
 * @returns {Object|undefined} Session data or undefined
 */
export function getSession(sessionId: string): ActiveClaudeSession | undefined {
  return runtimeState.getActiveSession(sessionId);
}

/**
 * Gets all active session IDs
 * @returns {Array<string>} Array of active session IDs
 */
export function getAllSessions(): string[] {
  return runtimeState.listActiveSessionIds();
}
/** Records an instance a newer run superseded, so its wind-down stays silent. */
export function markSupersededInstance(instance: object): void {
  superseded.weak.add(instance);
}

/** True for an instance a newer run superseded. */
export function isSupersededInstance(instance: object): boolean {
  return superseded.weak.has(instance);
}
