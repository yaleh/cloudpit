import type { WebSocket } from 'ws';

import { WS_OPEN_STATE } from '@/modules/websocket/services/websocket-state.service.js';
import type { AnyRecord, AuthenticatedWebSocketRequest } from '@/shared/types.js';

/**
 * The gateway's protocol-frame writer leaf: refusals, the accepted-send answer
 * and the frame-field readers both call sites share.
 *
 * Both the transport module and the run dispatcher report refusals through it
 * (the dispatcher reports the admission refusals it decides before the first
 * await), and the dispatcher must not import the transport — that edge would
 * close the `chat-control ⇄ chat-websocket` cycle the contract extraction
 * broke.
 */
export function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WS_OPEN_STATE) {
    ws.send(JSON.stringify(payload));
  }
}

/**
 * The largest client-minted send-correlation id the gateway accepts.
 *
 * The id is opaque to the server — it only has to be echoed back on the frame
 * that accepts or refuses the send — so the only rule is a bound that keeps a
 * client from turning one frame into an arbitrarily large log line or socket
 * write. A value past the bound is dropped, not refused: the send itself is
 * still valid, and a client that stamped an oversized id simply falls back to
 * the pre-correlation behaviour.
 */
export const CLIENT_DELIVERY_ID_MAX_LENGTH = 128;

/**
 * Reads the client's send-correlation id from a `chat.send` / `chat.edit-send`
 * frame.
 *
 * `undefined` when the frame carries no usable id (absent, not a string, blank,
 * or longer than {@link CLIENT_DELIVERY_ID_MAX_LENGTH}) — an old client, which
 * is the supported fallback rather than an error.
 */
export function readClientDeliveryId(data: { deliveryId?: unknown }): string | undefined {
  const raw = data.deliveryId;
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > CLIENT_DELIVERY_ID_MAX_LENGTH) {
    return undefined;
  }
  return trimmed;
}

/**
 * Reports a protocol-level failure to the requesting client.
 *
 * Protocol errors deliberately use their own `kind` (instead of the provider
 * `error` message kind) so the frontend can distinguish "your request was
 * invalid" from "the model run produced an error" without inspecting text.
 *
 * `deliveryId` echoes the client-minted correlation id of the send being
 * refused, so a client can tell "my send was refused" from any other protocol
 * error addressed to the same session. It is omitted (never stated as null) for
 * frames that do not answer a send, keeping the pre-correlation shape.
 */
export function sendProtocolError(
  ws: WebSocket,
  code: string,
  error: string,
  sessionId?: string,
  deliveryId?: string
): void {
  // A refusal is otherwise invisible in the server log: when a client reports a
  // failed send, this line is what separates "the server refused it" (e.g.
  // RUN_IN_PROGRESS) from "the frame never reached the server".
  console.warn('[WS] protocol error', {
    code,
    sessionId: sessionId ?? null,
    deliveryId: deliveryId ?? null,
    error,
  });
  sendJson(ws, {
    kind: 'protocol_error',
    code,
    error,
    sessionId: sessionId ?? null,
    ...(deliveryId ? { deliveryId } : {}),
    timestamp: new Date().toISOString(),
  });
}

/**
 * Extracts the authenticated request user id in the formats currently produced
 * by platform and OSS auth code paths.
 */
export function readRequestUserId(
  request: AuthenticatedWebSocketRequest | undefined
): string | number | null {
  const user = request?.user;
  if (!user) {
    return null;
  }

  if (typeof user.id === 'string' || typeof user.id === 'number') {
    return user.id;
  }

  if (typeof user.userId === 'string' || typeof user.userId === 'number') {
    return user.userId;
  }

  return null;
}

export function readRequiredSessionId(data: AnyRecord): string | null {
  const sessionId = typeof data.sessionId === 'string' ? data.sessionId.trim() : '';
  return sessionId.length > 0 ? sessionId : null;
}

/**
 * The frame that says "the server took this send", and the capability name a
 * client reads off the `chat_subscribed` hello to know the frame exists.
 *
 * One name for both because they are one contract: a hello advertising
 * `sendAck: 'chat.send.accepted'` promises that an accepted send is answered by
 * exactly this frame, correlated by the client's own `deliveryId`. A client that
 * does not see the capability must fall back to the pre-correlation heuristic.
 */
export const CHAT_SEND_ACCEPTED_KIND = 'chat.send.accepted';

/**
 * Writes the accepting frame to the socket that sent the message.
 *
 * It goes to that one socket, never to the session's audience: the frame answers
 * a request, and a second client that happens to be watching the same session
 * made no such request and holds no `deliveryId` to correlate it by. A
 * broadcast here would let an unrelated client settle a send it never made.
 *
 * The frame is written the instant the run is registered (the control service
 * resolves at registration; the edit path calls this from `beforeRun`), so the
 * client's ack deadline means "the server registered this send" rather than
 * "some frame arrived on this session".
 */
export function sendChatSendAccepted(
  ws: WebSocket,
  sessionId: string,
  runId: string | null,
  deliveryId: string,
): void {
  sendJson(ws, {
    kind: CHAT_SEND_ACCEPTED_KIND,
    sessionId,
    runId,
    deliveryId,
    timestamp: new Date().toISOString(),
  });
}
