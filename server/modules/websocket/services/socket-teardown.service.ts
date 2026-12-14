import type { WebSocket } from 'ws';

/**
 * One socket's teardown bookkeeping: every stop function a subscriber has
 * registered on that socket, and the single listener pair that runs them all.
 *
 * The registry is deliberately socket-scoped, not session-scoped. Comparing a
 * socket's `close`/`error` listener counts before and after a subscription
 * spike is what a leak looks like, so the invariant kept here is "at most one
 * `close` and one `error` listener per socket, however many sessions it joins".
 * A `close`/`error` handler then drains the whole set instead of each session
 * keeping its own pair — the `MaxListenersExceededWarning` at 11 subscriptions
 * was that per-session pair.
 */
type SocketTeardown = {
  readonly stops: Set<() => void>;
  readonly handler: () => void;
};

/**
 * The slot a socket's teardown record lives in.
 *
 * The record is a symbol-keyed property of the socket rather than an entry in a
 * module-level `WeakMap`: the lifetime is the same (the socket is the only
 * owner, so the record dies with it), but this leaf holds no module-level
 * mutable state, which is what the architecture ratchet measures. Keeping the
 * state on the object it describes also means the registry needs no global
 * bookkeeping of its own.
 */
const SOCKET_TEARDOWN = Symbol('websocket.socket-teardown');

type SocketWithTeardown = WebSocket & { [SOCKET_TEARDOWN]?: SocketTeardown };

/**
 * Removes the socket's shared listener pair.
 *
 * Both events are removed unconditionally: a record is only ever installed with
 * both, so tearing one down without the other would leave a handler that can
 * never fire (or, worse, fire for a record that no longer exists).
 */
function removeListeners(socket: SocketWithTeardown, teardown: SocketTeardown): void {
  socket.off('close', teardown.handler);
  socket.off('error', teardown.handler);
}

/**
 * Runs every registered stop once, then drops the socket's record.
 *
 * The record is removed before the stops run, so a stop that calls its own
 * deregister function (the common case: the heartbeat's `stopBeat`) sees no
 * record and becomes a no-op instead of recursing or racing the drain. A
 * snapshot of the set is taken first so a stop that registers another stop
 * during the drain cannot mutate the iteration it is part of.
 */
function drainTeardown(socket: SocketWithTeardown): void {
  const teardown = socket[SOCKET_TEARDOWN];
  if (teardown === undefined) {
    return;
  }
  removeListeners(socket, teardown);
  delete socket[SOCKET_TEARDOWN];
  const stops = [...teardown.stops];
  teardown.stops.clear();
  for (const stop of stops) {
    stop();
  }
}

/**
 * Registers one stop function against a socket's single teardown pair, and
 * returns the function that unregisters it again.
 *
 * The first registration installs exactly one `close` and one `error` listener;
 * every later registration on the same socket only adds to the set. A `close`
 * or `error` event runs every registered stop exactly once and removes the
 * listeners, so a socket that subscribes to N sessions still shows one listener
 * per event — the leak this leaf exists to close.
 *
 * Unregistering one stop leaves the socket's pair installed for the others; the
 * pair is removed only when the last stop is gone, at which point the socket
 * carries no teardown record at all. The returned function is idempotent: a
 * stop called both explicitly and by the socket's `close` cannot drain its
 * neighbours twice.
 */
export function onSocketTeardown(ws: WebSocket, stop: () => void): () => void {
  const socket = ws as SocketWithTeardown;
  let teardown = socket[SOCKET_TEARDOWN];
  if (teardown === undefined) {
    const entry: SocketTeardown = {
      stops: new Set<() => void>(),
      handler: () => { drainTeardown(socket); },
    };
    socket[SOCKET_TEARDOWN] = entry;
    ws.on('close', entry.handler);
    ws.on('error', entry.handler);
    teardown = entry;
  }
  teardown.stops.add(stop);

  let registered = true;
  return () => {
    if (!registered) {
      return;
    }
    registered = false;
    const current = socket[SOCKET_TEARDOWN];
    // A record that was already drained (or replaced) is not this
    // registration's to remove: the stop is gone with its socket.
    if (current === undefined || current !== teardown) {
      return;
    }
    current.stops.delete(stop);
    if (current.stops.size === 0) {
      removeListeners(socket, current);
      delete socket[SOCKET_TEARDOWN];
    }
  };
}
