/**
 * The page's single chat WebSocket: connection, credential selection, the
 * listener registry, and bounded recovery. Recovery reacts to a close and to
 * `online`/`focus`/`visibilitychange`, and finds a half-open socket through the
 * server's announced heartbeat window. A shared-instance session is revalidated
 * before reopening: only a 401 stops recovery. No `chat.send` is ever replayed —
 * a send whose ack was lost is retried by the composer's own action.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { createFreshnessWatchdog } from '@/shared/context/webSocketFreshness';
import { sendUiHello } from '@/shared/context/webSocketHello';
import type { ServerEvent } from '@/shared/types';
import { IS_PLATFORM } from '@/shared/utils';
import { buildChatWebSocketUrl } from '@/shared/websocketCredential';

type ServerEventListener = (event: ServerEvent) => void;

/** What a shared-instance revalidation concluded; only `lapsed` (401) ends the session. */
export type SharedSessionProbeVerdict = 'valid' | 'lapsed' | 'denied' | 'unavailable';

/** The auth state App hands the provider (single-user JWT or shared-instance cookie). */
export type WebSocketAuthPort = {
  isLoading: boolean;
  token: string | null;
  user: unknown;
  cookieAuth?: boolean;
  revalidateSession?: () => Promise<SharedSessionProbeVerdict>;
};

export type WebSocketConnection = {
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  subscribe: (listener: ServerEventListener) => () => void;
  isConnected: boolean;
};

/** How long a closed socket waits for the fallback timer before a recovery try. */
const RECONNECT_DELAY_MS = 3_000;

export function useWebSocketConnection(auth: WebSocketAuthPort): WebSocketConnection {
  const wsRef = useRef<WebSocket | null>(null);
  const unmountedRef = useRef(false);
  const hasConnectedRef = useRef(false);
  const listenersRef = useRef(new Set<ServerEventListener>());
  const [isConnected, setIsConnected] = useState(false);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { isLoading: isAuthLoading, token, user, cookieAuth = false, revalidateSession } = auth;

  // Latest-closure trampolines for the memoized handlers and window listeners.
  const connectRef = useRef<() => void>(() => {});
  const recoverRef = useRef<() => void>(() => {});
  const revalidateRef = useRef(revalidateSession);
  // One recovery at a time: a second signal while revalidation is in flight
  // must not open a second socket.
  const recoveringRef = useRef(false);

  useEffect(() => {
    revalidateRef.current = revalidateSession;
  }, [revalidateSession]);

  // One freshness watchdog; `onExpired` reaches the latest `recover` via ref.
  const freshnessRef = useRef<ReturnType<typeof createFreshnessWatchdog> | null>(null);
  if (freshnessRef.current === null) {
    freshnessRef.current = createFreshnessWatchdog({ onExpired: () => recoverRef.current() });
  }
  const freshness = freshnessRef.current;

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

  const detach = useCallback((socket: WebSocket) => {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
  }, []);

  // Named so it can be stored for recovery without reading `connect` mid-init.
  const connect = useCallback(function connect() {
    if (unmountedRef.current) return;
    if (!IS_PLATFORM && (isAuthLoading || !user)) return;
    try {
      // At most ONE live socket: a recovery signal racing the reconnect timer
      // must not open a second upgrade.
      const existing = wsRef.current;
      if (existing && (existing.readyState === WebSocket.CONNECTING || existing.readyState === WebSocket.OPEN)) {
        return;
      }
      const wsUrl = buildChatWebSocketUrl(token, cookieAuth);
      if (!wsUrl) return console.warn('No authentication token found for WebSocket connection');

      const websocket = new WebSocket(wsUrl);
      wsRef.current = websocket;
      freshness.noteFrame(null);

      websocket.onopen = () => {
        setIsConnected(true);
        clearReconnect();
        freshness.noteFrame(null);
        sendUiHello(websocket);
        if (hasConnectedRef.current) {
          dispatch({ kind: 'websocket_reconnected', timestamp: Date.now() });
        }
        hasConnectedRef.current = true;
      };

      websocket.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data) as ServerEvent;
          // The subscribe hello announces the server's beat window; only a
          // delivered announcement arms the watchdog.
          freshness.noteFrame(typeof data.unreachableAfterMs === 'number' ? data.unreachableAfterMs : null);
          dispatch(data);
        } catch (error) {
          console.error('Error parsing WebSocket message:', error);
        }
      };

      websocket.onclose = () => {
        if (wsRef.current !== websocket) return;
        setIsConnected(false);
        wsRef.current = null;
        freshness.reset();
        // Bounded: at most one pending reconnect timer.
        if (reconnectTimeoutRef.current === null && !unmountedRef.current) {
          reconnectTimeoutRef.current = setTimeout(() => {
            reconnectTimeoutRef.current = null;
            recoverRef.current();
          }, RECONNECT_DELAY_MS);
        }
      };

      websocket.onerror = (error) => {
        console.error('WebSocket error:', error);
      };
    } catch (error) {
      console.error('Error creating WebSocket connection:', error);
    }
  }, [clearReconnect, cookieAuth, dispatch, freshness, isAuthLoading, token, user]);

  connectRef.current = connect;

  /** The one recovery path: never two sockets; a lapsed session stops it. */
  const recover = useCallback(async () => {
    if (unmountedRef.current) return;
    if (!IS_PLATFORM && (isAuthLoading || !user)) return;
    if (recoveringRef.current) return;
    recoveringRef.current = true;
    try {
      const socket = wsRef.current;
      const live = socket !== null
        && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN);
      if (live) {
        // Only a half-open OPEN socket — its heartbeat window elapsed — is torn down.
        if (socket.readyState !== WebSocket.OPEN || freshness.isFresh()) return;
        detach(socket);
        try {
          socket.close();
        } catch {
          // Already gone: nothing to close.
        }
        wsRef.current = null;
        setIsConnected(false);
        freshness.reset();
      }
      if (cookieAuth) {
        const verdict = await revalidateRef.current?.();
        if (verdict === 'lapsed') return;
      }
      connectRef.current();
    } finally {
      recoveringRef.current = false;
    }
  }, [cookieAuth, detach, freshness, isAuthLoading, user]);

  recoverRef.current = recover;

  useEffect(() => {
    // Reset the unmount flag each run: otherwise a re-run (token refresh) would
    // short-circuit connect() at its guard and leave the socket permanently down.
    unmountedRef.current = false;
    if (!IS_PLATFORM && (isAuthLoading || !user)) {
      return undefined;
    }
    connect();

    return () => {
      unmountedRef.current = true;
      clearReconnect();
      freshness.reset();
      const activeSocket = wsRef.current;
      if (activeSocket) {
        // Detach so the intentionally closed old-token socket schedules nothing.
        detach(activeSocket);
        activeSocket.close();
        wsRef.current = null;
      }
    };
  }, [clearReconnect, connect, detach, freshness, isAuthLoading, user]);

  // Shared-instance recovery on the three browser transport signals; `recover`
  // de-duplicates a burst into one attempt.
  useEffect(() => {
    if (!cookieAuth) return undefined;
    const recoverNow = () => {
      clearReconnect();
      recoverRef.current();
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

  return useMemo(() => ({
    ws: wsRef.current,
    sendMessage,
    subscribe,
    isConnected,
  }), [sendMessage, subscribe, isConnected]);
}
