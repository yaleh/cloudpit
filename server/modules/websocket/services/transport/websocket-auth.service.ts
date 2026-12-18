import type { VerifyClientCallbackSync } from 'ws';

import type { AuthenticatedWebSocketRequest } from '@/shared/types.js';

/**
 * The Principal fields the upgrade branch reads, declared structurally so this
 * transport module gains no static edge into `modules/auth`.
 */
type SharedInstancePrincipal = {
  readonly userId: string;
  readonly role: string;
  readonly authMethod: string;
};

type WebSocketAuthDependencies = {
  isPlatform: boolean;
  authenticateWebSocket: (token: string | null) => {
    id?: string | number;
    userId?: string | number;
    username?: string;
    [key: string]: unknown;
  } | null;
  /**
   * Shared-instance upgrade authorizer (GOAL-067 / MU-05).
   *
   * When present it REPLACES the JWT path: the cookie/bearer proof is resolved to a
   * `Principal` before the upgrade, and a missing, expired, disabled or revoked
   * identity is refused here — so a dead session never reaches a connection handler.
   * Absent in the single-user install, which keeps exactly the JWT behaviour above.
   *
   * The composition root that turns shared-instance mode on supplies it, built from
   * the same session/token services the HTTP middleware uses
   * (`createWebSocketAuthorizer`).
   */
  authorizeSharedInstance?: (headers: { cookie?: string; authorization?: string }) => SharedInstancePrincipal | null;
};

/**
 * Authenticates websocket upgrade requests before the `connection` handler runs.
 */
export function verifyWebSocketClient(
  info: Parameters<VerifyClientCallbackSync<AuthenticatedWebSocketRequest>>[0],
  dependencies: WebSocketAuthDependencies
): boolean {
  const request = info.req as AuthenticatedWebSocketRequest;
  const upgradeUrl = new URL(request.url ?? '/', 'http://localhost');
  const loggedUrl = new URL(upgradeUrl);
  if (loggedUrl.searchParams.has('token')) {
    loggedUrl.searchParams.set('token', 'REDACTED');
  }

  console.log('WebSocket connection attempt to:', `${loggedUrl.pathname}${loggedUrl.search}`);

  // Shared-instance mode: the Principal is the one identity every handler reads, and
  // the upgrade is refused when no live account backs the cookie/bearer proof. The
  // resolver re-reads the account, so this is also where a disabled/revoked identity
  // fails a NEW upgrade. `user` is filled with the legacy shape so downstream paths
  // (chat/shell/voice) keep one authenticated-request contract; no token value is
  // ever logged.
  if (dependencies.authorizeSharedInstance) {
    const principal = dependencies.authorizeSharedInstance({
      cookie: request.headers.cookie,
      authorization: request.headers.authorization,
    });
    if (principal === null) {
      console.log('[WARN] Shared-instance WebSocket authentication failed');
      return false;
    }

    request.user = {
      id: principal.userId,
      userId: principal.userId,
      role: principal.role,
      authMethod: principal.authMethod,
    };
    console.log('[OK] Shared-instance WebSocket authenticated:', principal.userId, principal.role);
    return true;
  }

  // Platform mode: use the first DB user and skip token checks.
  if (dependencies.isPlatform) {
    const user = dependencies.authenticateWebSocket(null);
    if (!user) {
      console.log('[WARN] Platform mode: No user found in database');
      return false;
    }

    request.user = user;
    console.log('[OK] Platform mode WebSocket authenticated for user:', user.username);
    return true;
  }

  // OSS mode: read JWT from query string first, then Authorization header.
  const token =
    upgradeUrl.searchParams.get('token') ??
    request.headers.authorization?.split(' ')[1] ??
    null;

  const user = dependencies.authenticateWebSocket(token);
  if (!user) {
    console.log('[WARN] WebSocket authentication failed');
    return false;
  }

  request.user = user;
  console.log('[OK] WebSocket authenticated for user:', user.username);
  return true;
}
