/**
 * The shared-instance WebSocket authorization gate (GOAL-067 / MU-05).
 *
 * The socket is the second half of the shared-instance attack surface: a Reader may
 * watch the read-only streams (project/session/transcript/live output/metadata), any
 * write frame is refused before a business handler sees it, and a revoked identity
 * loses the connection it already holds. This file is the ONE place those three rules
 * are read, for the same reason `gate.ts` is the one authorization API: an adapter that
 * re-derives "is this a read?" grows a second role matrix.
 *
 * Three pieces:
 *
 *  · `WS_FRAME_OPERATIONS` — the explicit frame → contract-operation table. A frame type
 *    absent from it is UNCLASSIFIED and therefore denied (`unknown-operation`), which is
 *    the default-deny ratchet MU-02 froze applied to the wire.
 *  · `bind()` — resolves the upgrade's cookie/bearer proof to a `Principal` and holds the
 *    proof for the connection, so every later frame re-reads the LIVE account (status,
 *    session version, role) instead of trusting a handshake snapshot. That is what makes
 *    a disable/revoke/downgrade take effect on the next frame.
 *  · `authorizeFrame()` — classifies one inbound frame, asks `gate.ts`'s `authorize()`,
 *    records the decision (including the unclassified ones) and answers whether the
 *    dispatcher may hand the frame to a handler.
 *
 * NO SECOND ROLE JUDGMENT: the table names a CONTRACT OPERATION, never a role or a
 * decision; the reason, capability and allow/deny bit all come from `authorize()`.
 * The raw cookie/token is kept only to re-resolve the principal and is never logged.
 */

import type { AuthorizationDecision, Principal } from './contract.js';
import { authorize } from './gate.js';

/** The two identity proofs a WebSocket upgrade can carry. */
export type WsUpgradeHeaders = {
  readonly cookie?: string;
  readonly authorization?: string;
};

/**
 * The explicit frame classification. Every inbound message type the chat gateway
 * dispatches is named here with the contract operation it consumes, so a new frame
 * type stays refused until it is classified. Read frames map to the Reader's
 * read-only operations; `ui.hello`/`cockpit.hello` are tab registration frames whose
 * only effect is the caller's own identity, so they ride the same realtime-read
 * capability their output needs. The four `accounts.*` entries are the user-management
 * frames the Owner alone may send; the chat gateway has no handler for them yet, so
 * they are gated now and stay unroutable until one is added.
 */
export const WS_FRAME_OPERATIONS = {
  'chat.send': 'messages.send',
  'chat.edit-send': 'messages.edit',
  'chat.abort': 'messages.stop',
  'chat.cancel-queued': 'messages.stop',
  'chat.stop-task': 'messages.stop',
  'chat.background-task': 'messages.stop',
  'chat.permission-response': 'messages.stop',
  'cockpit.event': 'messages.send',
  'accounts.create': 'accounts.create',
  'accounts.update-role': 'accounts.update-role',
  'accounts.disable': 'accounts.disable',
  'accounts.revoke': 'accounts.revoke',
  'chat.subscribe': 'realtime.output.read',
  'activity.subscribe': 'realtime.output.read',
  'ui.hello': 'realtime.output.read',
  'cockpit.hello': 'realtime.output.read',
  'ui.state_response': 'metadata.read',
  'ui.navigate_ack': 'metadata.read',
  'ui.navigate_result': 'metadata.read',
} as const satisfies Readonly<Record<string, string>>;

/** The audit record every frame decision leaves; secret-free by construction. */
export type WsGateRecord = {
  readonly frameType: string;
  readonly operation: string | null;
  readonly entryId: string;
  readonly allowed: boolean;
  readonly reason: string;
  readonly unclassified: boolean;
  readonly userId: string | null;
  readonly role: string | null;
  readonly authMethod: string | null;
  readonly decidedAt: number;
};

/** One frame's verdict: the portable record plus the full gate decision (null when revoked). */
export type WsFrameAuthorization = WsGateRecord & {
  readonly decision: AuthorizationDecision | null;
};

/** What a bound connection carries: the principal as it stood at the last resolution. */
export type WsBoundConnection = { readonly principal: Principal };

export type WsGateOptions = {
  /** The upgrade proof → Principal resolver (`createWebSocketAuthorizer` in production). */
  resolvePrincipal: (headers: WsUpgradeHeaders) => Principal | null;
  /**
   * Registers a live-connection closer so an explicit revocation closes the socket
   * (MU-03's `accountService.registerConnection`). Returns its unsubscriber.
   */
  registerConnection?: (userId: string, close: () => void) => () => void;
  /** Test seam: the decision table, defaulting to the shipped `authorize()`. */
  authorize?: (principal: unknown, request: unknown) => AuthorizationDecision;
  /** Where every decision is mirrored (a metric/audit sink); the gate keeps its own bounded log. */
  record?: (record: WsGateRecord) => void;
  now?: () => number;
  /** The bounded decision log size; oldest records fall off first. */
  maxRecords?: number;
};

export type WsGate = {
  /** Resolves and holds the upgrade proof; `null` means the upgrade must be refused. */
  bind(
    connection: object,
    headers: WsUpgradeHeaders,
    close?: (code: number, reason: string) => void,
  ): WsBoundConnection | null;
  /** The LIVE principal for a connection, or `null` when it was revoked/disabled. */
  current(connection: object): WsBoundConnection | null;
  /** Classifies and decides one inbound frame; a denial must not reach a handler. */
  authorizeFrame(connection: object, frameType: unknown): WsFrameAuthorization;
  /** Forgets a connection (socket closed) and unregisters its revocation closer. */
  release(connection: object): void;
  /** @returns the contract operation for a frame type, or `null` when unclassified. */
  classify(frameType: unknown): string | null;
  /** The bounded decision log, oldest first. */
  records(): readonly WsGateRecord[];
};

const DEFAULT_MAX_RECORDS = 256;

type BoundState = {
  readonly headers: WsUpgradeHeaders;
  principal: Principal;
  readonly unsubscribe: (() => void) | null;
};

/** @returns the contract operation for a frame type, or `null` when unclassified. */
export function classifyWsFrame(frameType: unknown): string | null {
  if (typeof frameType !== 'string' || frameType.length === 0) return null;
  const operation = (WS_FRAME_OPERATIONS as Readonly<Record<string, string>>)[frameType];
  return operation ?? null;
}

/**
 * Builds a gate over one principal resolver. State is per instance — connections and
 * the decision log never leave the gate a caller built — so two criteria (or a server
 * and a harness) cannot read each other's verdicts.
 */
export function createWsGate(options: WsGateOptions): WsGate {
  const decide = options.authorize ?? authorize;
  const now = options.now ?? Date.now;
  const maxRecords = options.maxRecords ?? DEFAULT_MAX_RECORDS;
  const connections = new Map<object, BoundState>();
  const log: WsGateRecord[] = [];

  function remember(record: WsGateRecord): void {
    log.push(record);
    if (log.length > maxRecords) log.splice(0, log.length - maxRecords);
    options.record?.(record);
  }

  function release(connection: object): void {
    const state = connections.get(connection);
    if (state === undefined) return;
    connections.delete(connection);
    state.unsubscribe?.();
  }

  function current(connection: object): WsBoundConnection | null {
    const state = connections.get(connection);
    if (state === undefined) return null;
    const fresh = options.resolvePrincipal(state.headers);
    if (fresh === null) {
      release(connection);
      return null;
    }
    // A downgrade is observed here: the next frame is decided against the role the
    // account holds NOW, not the one it held when the socket opened.
    state.principal = fresh;
    return { principal: fresh };
  }

  function bind(
    connection: object,
    headers: WsUpgradeHeaders,
    close?: (code: number, reason: string) => void,
  ): WsBoundConnection | null {
    const principal = options.resolvePrincipal(headers);
    if (principal === null) return null;
    const register = options.registerConnection;
    const unsubscribe = register !== undefined && close !== undefined
      ? register(principal.userId, () => close(4001, 'revoked'))
      : null;
    connections.set(connection, {
      headers: { cookie: headers.cookie, authorization: headers.authorization },
      principal,
      unsubscribe,
    });
    return { principal };
  }

  function authorizeFrame(connection: object, frameTypeValue: unknown): WsFrameAuthorization {
    const frameType = typeof frameTypeValue === 'string' ? frameTypeValue : '';
    const operation = classifyWsFrame(frameType);
    const entryId = `ws-message:${frameType}`;
    const known = connections.has(connection);
    const bound = known ? current(connection) : null;

    if (bound === null) {
      const record: WsGateRecord = {
        frameType,
        operation,
        entryId,
        allowed: false,
        reason: known ? 'principal-revoked' : 'connection-unbound',
        unclassified: operation === null,
        userId: null,
        role: null,
        authMethod: null,
        decidedAt: now(),
      };
      remember(record);
      return { ...record, decision: null };
    }

    // An unclassified frame is asked about under a namespaced name that the catalog
    // cannot contain, so the answer is the contract's own `unknown-operation` deny
    // rather than a second default-deny branch in this file.
    const decision = decide(bound.principal, {
      operation: operation ?? `ws-frame:${frameType}`,
      entryId,
    });
    const record: WsGateRecord = {
      frameType,
      operation,
      entryId,
      allowed: decision.allowed,
      reason: decision.reason,
      unclassified: operation === null,
      userId: bound.principal.userId,
      role: bound.principal.role,
      authMethod: bound.principal.authMethod,
      decidedAt: now(),
    };
    remember(record);
    return { ...record, decision };
  }

  return {
    bind,
    current,
    authorizeFrame,
    release,
    classify: classifyWsFrame,
    records: () => [...log],
  };
}
