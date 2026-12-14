import type { WebSocket } from 'ws';

import { WS_OPEN_STATE } from '@/modules/websocket/services/websocket-state.service.js';

/**
 * The gateway's protocol-error writer, in its own leaf.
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
