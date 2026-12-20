import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { IS_PLATFORM } from '@/shared/utils';
import { buildChatWebSocketUrl } from '@/shared/websocketCredential';
import { invalidateSessionHosts, setSessionHostsConnection } from '@/shared/hooks/useSessionHosts';
import { readDeviceName } from '@/shared/settings/userSettings';
import { getDeviceId, getTabId } from '@/shared/utils/deviceIdentity';
import type { ServerEvent, UiHelloFrame } from '@/shared/types';


type ServerEventListener = (event: ServerEvent) => void;

/**
 * The verdict a shared-instance session revalidation returns, declared
 * STRUCTURALLY here (not imported from `modules/auth`): the shared layer must not
 * take a dependency on a feature module, even a type one. The values are the
 * same four `classifySharedInstanceProbe` produces; only `lapsed` ends recovery.
 */
export type SharedSessionProbeVerdict = 'valid' | 'lapsed' | 'denied' | 'unavailable';

/**
 * The auth state this provider needs, supplied by the application assembly point
 * (`App`) rather than read here.
 *
 * The shared layer must not import a feature module, and the auth session is
 * owned by `modules/auth`. Passing it in keeps the dependency pointing the right
 * way: the app knows both layers and wires them together.
 */
export type WebSocketAuthPort = {
  /** True while a stored session is still being recovered after a reload. */
  isLoading: boolean;
  /** Bearer credential used verbatim in the socket URL; null before sign-in. */
  token: string | null;
  /** The signed-in user, or null. Only its presence is read here. */
  user: unknown;
  /**
   * True when this page's server is a shared instance and the tab holds its
   * cookie session (AuthContext's `sharedInstance`). The upgrade is then
   * authenticated by the HttpOnly `cp_shared_session` cookie the browser
   * attaches to the same-origin handshake — there is no legacy JWT to put in
   * the query. Optional so a harness that only knows the JWT port keeps the
   * single-user behaviour.
   */
  cookieAuth?: boolean;
  /**
   * Shared-instance only: re-reads the live cookie session before a closed or
   * half-open socket is reopened. `lapsed` (the server's 401) means the session
   * is gone and recovery must stop; `denied`/`unavailable` are not evidence of
   * a lapse and recovery continues. Absent in the single-user install.
   */
  revalidateSession?: () => Promise<SharedSessionProbeVerdict>;
};

type WebSocketContextType = {
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  /**
   * Subscribes to every websocket frame. Returns an unsubscribe function.
   *
   * This is the primary consumption API: events are dispatched synchronously
   * to every listener, so rapid back-to-back frames cannot be coalesced or
   * dropped. Frames are deliberately not copied into React state; each
   * listener updates only the state owned by the feature that handles it.
   */
  subscribe: (listener: ServerEventListener) => () => void;
  isConnected: boolean;
};

const WebSocketContext = createContext<WebSocketContextType | null>(null);

export const useWebSocket = () => {
  const context = useContext(WebSocketContext);
  if (!context) {
    throw new Error('useWebSocket must be used within a WebSocketProvider');
  }
  return context;
};

/**
 * The connection when one exists, or `null` outside a provider.
 *
 * Used by the cockpit (`/cockpit`), which may be rendered standalone in a unit test with no
 * socket: its "send to the target session" path needs the connection, but its stage, focus and
 * intent parsing do not, and a throw here would make the whole page unrenderable for a caller
 * that only reads quay.
 */
export const useWebSocketOptional = (): WebSocketContextType | null =>
  useContext(WebSocketContext);

/**
 * Announces this browser to the server on the socket it just opened.
 *
 * Sent from `onopen` and nowhere else, so it fires exactly once per connection —
 * including every reconnect, because the identity lives only as long as the
 * server's connection does. A guard on `readyState` keeps an already-closing
 * socket from throwing mid-handshake.
 */
const sendUiHello = (socket: WebSocket) => {
  if (socket.readyState !== WebSocket.OPEN) {
    return;
  }
  const frame: UiHelloFrame = {
    type: 'ui.hello',
    deviceId: getDeviceId(),
    tabId: getTabId(),
    deviceName: readDeviceName(),
  };
  socket.send(JSON.stringify(frame));
};

/**
 * The socket URL is selected beside this provider (`shared/websocketCredential`)
 * because the shell and voice builders must make the same cookie-vs-JWT choice;
 * see that leaf for the credential rules.
 */

/** How long a closed socket waits for the fallback timer before a recovery try. */
const RECONNECT_DELAY_MS = 3_000;

const useWebSocketProviderState = (auth: WebSocketAuthPort): WebSocketContextType => {
  const wsRef = useRef<WebSocket | null>(null);
  const unmountedRef = useRef(false); // Track if component is unmounted
  const hasConnectedRef = useRef(false); // Track if we've ever connected (to detect reconnects)
  /**
   * Listener registry for the subscribe API. A ref (not state) because the
   * set must be readable synchronously inside `onmessage` and never trigger
   * re-renders of the provider tree.
   */
  const listenersRef = useRef(new Set<ServerEventListener>());
  const [isConnected, setIsConnected] = useState(false);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const { isLoading: isAuthLoading, token, user, cookieAuth = false, revalidateSession } = auth;

  /**
   * Freshness of the established socket, read from the server's own heartbeat
   * announcement. `lastFrameAt` moves on every delivered frame; `staleAfter` is
   * the window the server said it beats within (`unreachableAfterMs`). A
   * half-open transport never fires `onclose`, so this is the only proof a
   * socket has gone quiet. `staleAfter === null` means no announcement has
   * arrived yet and no judgement is possible.
   */
  const lastFrameAtRef = useRef(0);
  const staleAfterRef = useRef<number | null>(null);
  const staleTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Latest-closure trampolines for the memoized socket handlers and the window
  // listeners: `recover`/`connect` read current `user`/`token` without making
  // every helper depend on them (which would re-run the connect effect).
  const connectRef = useRef<() => void>(() => {});
  const recoverRef = useRef<(reason: string) => void>(() => {});
  const revalidateRef = useRef(revalidateSession);
  // Coalesces bursts of recovery signals (online + focus + visible in one tick):
  // `recover` awaits the session revalidation before it reconnects, and without
  // this a second signal in that window would open a second socket.
  const recoveringRef = useRef(false);

  useEffect(() => {
    revalidateRef.current = revalidateSession;
  }, [revalidateSession]);

  const dispatch = useCallback((event: ServerEvent) => {
    for (const listener of listenersRef.current) {
      try {
        listener(event);
      } catch (error) {
        console.error('WebSocket listener error:', error);
      }
    }
  }, []);

  const clearReconnect = useCallback(() => {
    if (reconnectTimeoutRef.current !== null) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
  }, []);

  const clearStale = useCallback(() => {
    if (staleTimeoutRef.current !== null) {
      clearTimeout(staleTimeoutRef.current);
      staleTimeoutRef.current = null;
    }
  }, []);

  /** True while the last announced heartbeat window has not elapsed. */
  const isFresh = useCallback(() => {
    const staleAfter = staleAfterRef.current;
    if (staleAfter === null) return true;
    return Date.now() - lastFrameAtRef.current < staleAfter;
  }, []);

  /**
   * Arm the ONE freshness watchdog. Every delivered frame re-arms it; if no
   * frame arrives inside the window the server announced, the socket is
   * half-open and exactly one recovery runs.
   */
  const armFreshnessRef = useRef<() => void>(() => {});
  const armFreshness = useCallback(() => {
    clearStale();
    const staleAfter = staleAfterRef.current;
    if (staleAfter === null || unmountedRef.current) return;
    const remaining = Math.max(0, staleAfter - (Date.now() - lastFrameAtRef.current));
    staleTimeoutRef.current = setTimeout(() => {
      staleTimeoutRef.current = null;
      if (unmountedRef.current) return;
      if (Date.now() - lastFrameAtRef.current >= staleAfter) {
        recoverRef.current('heartbeat-stale');
      } else {
        // Re-arm through the ref so the callback does not capture itself while
        // its declaration is still initializing.
        armFreshnessRef.current();
      }
    }, remaining);
  }, [clearStale]);
  armFreshnessRef.current = armFreshness;

  const detach = useCallback((socket: WebSocket) => {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
  }, []);

  // Named function expression so it can be stored for the recovery path without
  // reading the `connect` binding while it is still initializing.
  const connect = useCallback(function connect() {
    if (unmountedRef.current) return; // Prevent connection if unmounted
    if (!IS_PLATFORM && (isAuthLoading || !user)) return;
    try {
      // At most ONE live socket: a recovery signal racing the reconnect timer
      // must not open a second upgrade.
      const existing = wsRef.current;
      if (existing && (existing.readyState === WebSocket.CONNECTING || existing.readyState === WebSocket.OPEN)) {
        return;
      }
      // Construct WebSocket URL
      const wsUrl = buildChatWebSocketUrl(token, cookieAuth);

      if (!wsUrl) return console.warn('No authentication token found for WebSocket connection');

      const websocket = new WebSocket(wsUrl);
      // Store connecting sockets too, so a token refresh can close them before
      // their handshake completes with stale credentials.
      wsRef.current = websocket;
      lastFrameAtRef.current = Date.now();

      websocket.onopen = () => {
        setIsConnected(true);
        clearReconnect();
        lastFrameAtRef.current = Date.now();
        // Announce this browser's identity before anything else can be asked of
        // this connection: the server holds it in memory per connection, so the
        // announcement and the connection have the same lifetime.
        sendUiHello(websocket);
        if (hasConnectedRef.current) {
          // This is a reconnect — signal so components can catch up on missed messages
          dispatch({ kind: 'websocket_reconnected', timestamp: Date.now() });
        }
        hasConnectedRef.current = true;
      };

      websocket.onmessage = (event) => {
        lastFrameAtRef.current = Date.now();
        try {
          const data = JSON.parse(event.data) as ServerEvent;
          // The subscribe hello announces the server's beat window; only a
          // delivered announcement arms the freshness watchdog.
          const announced = typeof data.unreachableAfterMs === 'number' ? data.unreachableAfterMs : null;
          if (announced !== null && announced > 0) {
            staleAfterRef.current = announced;
            armFreshness();
          }
          dispatch(data);
        } catch (error) {
          console.error('Error parsing WebSocket message:', error);
        }
      };

      websocket.onclose = () => {
        if (wsRef.current !== websocket) {
          return;
        }
        setIsConnected(false);
        wsRef.current = null;
        clearStale();
        // Bounded: at most one pending reconnect timer.
        if (reconnectTimeoutRef.current === null && !unmountedRef.current) {
          reconnectTimeoutRef.current = setTimeout(() => {
            reconnectTimeoutRef.current = null;
            recoverRef.current('closed');
          }, RECONNECT_DELAY_MS);
        }
      };

      websocket.onerror = (error) => {
        console.error('WebSocket error:', error);
      };

    } catch (error) {
      console.error('Error creating WebSocket connection:', error);
    }
  }, [armFreshness, clearReconnect, clearStale, cookieAuth, dispatch, isAuthLoading, token, user]); // reconnect with current authentication state

  connectRef.current = connect;

  /**
   * The single recovery path. It never tears down a healthy open socket, never
   * opens a second one, and for a shared-instance session it asks the server
   * whether the cookie is still accepted BEFORE reconnecting: a 401 (`lapsed`)
   * stops recovery so the auth provider can show the login state, while a 403
   * denial or a 5xx/transport failure keeps the session and lets recovery
   * continue.
   */
  const recover = useCallback(async (_reason: string) => {
    if (unmountedRef.current) return;
    if (!IS_PLATFORM && (isAuthLoading || !user)) return;
    // One recovery at a time; a burst of signals is a single attempt.
    if (recoveringRef.current) return;
    recoveringRef.current = true;
    try {
      const socket = wsRef.current;
      const live = socket !== null
        && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN);
      if (live) {
        // A healthily open socket (or one still handshaking) needs no recovery.
        // Only a half-open OPEN socket — its announced heartbeat window elapsed —
        // is torn down here.
        if (socket.readyState !== WebSocket.OPEN || isFresh()) return;
        detach(socket);
        try {
          socket.close();
        } catch {
          // Already gone: nothing to close.
        }
        wsRef.current = null;
        setIsConnected(false);
        clearStale();
      }

      if (cookieAuth) {
        const verdict = await revalidateRef.current?.();
        if (verdict === 'lapsed') return;
      }

      connectRef.current();
    } finally {
      recoveringRef.current = false;
    }
  }, [clearStale, cookieAuth, detach, isAuthLoading, isFresh, user]);

  recoverRef.current = recover;

  // Declared after `connect` so the effect body does not reference it before
  // initialization.
  useEffect(() => {
    // The cleanup below sets unmountedRef = true. Without this reset, every
    // re-run of the effect (e.g. on token refresh) would short-circuit connect()
    // at its unmounted guard and leave the socket permanently disconnected.
    unmountedRef.current = false;
    if (!IS_PLATFORM && (isAuthLoading || !user)) {
      return undefined;
    }
    connect();

    return () => {
      unmountedRef.current = true;
      clearReconnect();
      clearStale();
      const activeSocket = wsRef.current;
      if (activeSocket) {
        // Prevent the intentionally closed, old-token socket from scheduling
        // a reconnect after the refreshed-token effect has already started.
        activeSocket.onopen = null;
        activeSocket.onmessage = null;
        activeSocket.onclose = null;
        activeSocket.onerror = null;
        activeSocket.close();
        wsRef.current = null;
      }
    };
  }, [clearReconnect, clearStale, connect, isAuthLoading, user]); // reconnect after authentication or token refresh

  // Shared-instance recovery on the three transport signals a browser gives:
  // coming back online, regaining focus, and the tab becoming visible. Each is
  // a hint that a socket may have gone half-open while throttled/backgrounded;
  // `recover` de-duplicates them into at most one socket and one timer.
  useEffect(() => {
    if (!cookieAuth) return undefined;
    const recoverNow = () => {
      clearReconnect();
      recoverRef.current('signal');
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') recoverNow();
    };
    window.addEventListener('online', recoverNow);
    window.addEventListener('focus', recoverNow);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', recoverNow);
      window.removeEventListener('focus', recoverNow);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [clearReconnect, cookieAuth]);

  const sendMessage = useCallback((message: unknown) => {
    const socket = wsRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    } else {
      console.warn('WebSocket not connected');
    }
  }, []);

  const subscribe = useCallback((listener: ServerEventListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  // The session-hosts store's bridge to this socket. The server announces that
  // the host listing changed with a `hosts_changed` frame; the store answers by
  // re-reading `GET /api/session-hosts`, so the pushed signal and the REST read
  // can never disagree about the shape of a host. The frame carries a revision
  // and the store drops one it has already applied, which is what makes a
  // re-delivered frame free.
  //
  // The synthetic reconnect event is the same instruction without a revision:
  // every frame sent while the socket was down was never delivered, so the store
  // re-reads at once rather than waiting out the (long) connected fallback
  // interval. The bridge is mounted here rather than inside the store because
  // the store must not import this provider — that would close a cycle — while
  // this provider is already the page's single socket consumer.
  useEffect(() => subscribe((event) => {
    if (event.kind === 'hosts_changed') {
      invalidateSessionHosts(typeof event.rev === 'number' ? event.rev : undefined);
      return;
    }
    if (event.kind === 'websocket_reconnected') {
      invalidateSessionHosts();
    }
  }), [subscribe]);

  // The store's fallback interval depends on whether the socket is up: long when
  // it is (the frames are the signal), short when it is not (nothing else would
  // report a change). The cleanup puts the store back to "disconnected" when the
  // provider goes away, so a later mount does not inherit a long interval it has
  // no socket to justify.
  useEffect(() => {
    setSessionHostsConnection(isConnected);
    return () => {
      if (isConnected) {
        setSessionHostsConnection(false);
      }
    };
  }, [isConnected]);

  const value: WebSocketContextType = useMemo(() =>
  ({
    ws: wsRef.current,
    sendMessage,
    subscribe,
    isConnected
  }), [sendMessage, subscribe, isConnected]);

  return value;
};

/**
 * Mounted once by App; owns the single chat websocket that the chat, project-workspace
 * and task-master modules subscribe to.
 *
 * `auth` is injected by App (which sits inside `AuthProvider`) so this shared
 * provider never imports the auth feature: the dependency points feature → shared,
 * never shared → feature.
 */
export const WebSocketProvider = (
  { children, auth }: { children?: React.ReactNode; auth: WebSocketAuthPort },
) => {
  const webSocketData = useWebSocketProviderState(auth);

  return (
    <WebSocketContext.Provider value={webSocketData}>
      {children}
    </WebSocketContext.Provider>
  );
};

export default WebSocketContext;
