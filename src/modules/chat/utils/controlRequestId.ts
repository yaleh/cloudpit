/**
 * A request id for a control frame.
 *
 * `crypto.randomUUID` is only exposed in secure contexts, and this app can be
 * opened over plain HTTP on a LAN address, so the fallback keeps the withdrawal
 * path working there rather than throwing before the frame is sent.
 */
export function newControlRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}
