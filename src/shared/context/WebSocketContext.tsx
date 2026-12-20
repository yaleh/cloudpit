import { createContext, useContext, useEffect } from 'react';

import { invalidateSessionHosts, setSessionHostsConnection } from '@/shared/hooks/useSessionHosts';
import { useWebSocketConnection } from '@/shared/context/webSocketConnection';
import type { WebSocketAuthPort, WebSocketConnection } from '@/shared/context/webSocketConnection';
import type { ServerEvent } from '@/shared/types';

// The port and verdict vocabulary live beside the transport hook; re-exported
// here because every consumer already imports the provider from this module.
export type { SharedSessionProbeVerdict, WebSocketAuthPort } from '@/shared/context/webSocketConnection';

type WebSocketContextType = WebSocketConnection;

const WebSocketContext = createContext<WebSocketContextType | null>(null);

/** The page's one socket; throws outside a provider (a caller that needs it must be mounted). */
export const useWebSocket = () => {
  const context = useContext(WebSocketContext);
  if (!context) {
    throw new Error('useWebSocket must be used within a WebSocketProvider');
  }
  return context;
};

/**
 * The connection when one exists, or `null` outside a provider. Used by the
 * cockpit (`/cockpit`), which may be rendered standalone in a unit test with no
 * socket: its send path needs the connection, but its stage/focus parsing does
 * not, and a throw here would make the page unrenderable for a caller reading quay.
 */
export const useWebSocketOptional = (): WebSocketContextType | null =>
  useContext(WebSocketContext);

/**
 * Mounted once by App; owns the single chat websocket that the chat, project-workspace
 * and task-master modules subscribe to.
 *
 * `auth` is injected by App (which sits inside `AuthProvider`) so this shared
 * provider never imports the auth feature: the dependency points feature → shared,
 * never shared → feature. The transport lifecycle (credential selection, reconnect,
 * half-open recovery, session revalidation) lives in `webSocketConnection`; this file
 * is the context and the session-hosts bridge over it.
 */
export const WebSocketProvider = (
  { children, auth }: { children?: React.ReactNode; auth: WebSocketAuthPort },
) => {
  const connection = useWebSocketConnection(auth);
  const { isConnected, subscribe } = connection;

  // The session-hosts store's bridge to this socket. The server announces that
  // the host listing changed with a `hosts_changed` frame; the store answers by
  // re-reading `GET /api/session-hosts`, so the pushed signal and the REST read
  // can never disagree about the shape of a host. The frame carries a revision
  // and the store drops one it has already applied, which is what makes a
  // re-delivered frame free. The synthetic reconnect event is the same instruction
  // without a revision: every frame sent while the socket was down was never
  // delivered, so the store re-reads at once rather than waiting out the interval.
  useEffect(() => subscribe((event: ServerEvent) => {
    if (event.kind === 'hosts_changed') {
      invalidateSessionHosts(typeof event.rev === 'number' ? event.rev : undefined);
      return;
    }
    if (event.kind === 'websocket_reconnected') {
      invalidateSessionHosts();
    }
  }), [subscribe]);

  // The store's fallback interval depends on whether the socket is up: long when
  // it is (the frames are the signal), short when it is not. The cleanup puts the
  // store back to "disconnected" when the provider goes away, so a later mount
  // does not inherit a long interval it has no socket to justify.
  useEffect(() => {
    setSessionHostsConnection(isConnected);
    return () => {
      if (isConnected) {
        setSessionHostsConnection(false);
      }
    };
  }, [isConnected]);

  return (
    <WebSocketContext.Provider value={connection}>
      {children}
    </WebSocketContext.Provider>
  );
};

export default WebSocketContext;
