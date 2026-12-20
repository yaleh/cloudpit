/**
 * The REST transport adapter for the shared-instance gate (GOAL-067 / MU-04).
 *
 * One Express middleware, mounted at `/api` ahead of every protected router, does
 * the whole server-side decision:
 *
 *   1. classify the request from `rest-inventory.ts` (mount + method + path);
 *      no matching row means UNCLASSIFIED and is refused 403;
 *   2. for a `public` identity surface, hand over untouched (that transport proves
 *      identity itself);
 *   3. otherwise resolve the Principal from the session cookie OR the bearer token,
 *      enforce the CSRF header on unsafe methods, and call the ONE gate in
 *      `gate.ts`; a deny or an `allowed: false` decision is refused 403.
 *
 * The refusals are uniform and carry no path, reason or secret: a caller learns
 * only that it was refused. Nothing reaches a handler before the decision, so a
 * denied write has no side effect. Single-user installs never mount this module
 * (`mode.ts` gates the composition), so their REST behavior is unchanged.
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { authorize } from './gate.js';
import type { AuthorizationDecision } from './contract.js';
import { matchRestRoute } from './rest-inventory.js';

/**
 * How many times one `(operation, reason, role)` key may be logged per process. A refused
 * write is often retried in a loop by a hidden panel; the first few lines prove the denial,
 * and the counter keeps counting silently after that instead of flooding the log.
 */
const DENY_LOG_REPEAT_LIMIT = 3;

/** The identity half of shared-instance mode; the production pair lives in `auth.middleware.ts`. */
export type SharedInstanceAuthGuards = {
  readonly authenticate: RequestHandler;
  readonly requireCsrf: RequestHandler;
};

/** The unclassified / denied answer. Stable codes only — never the request path. */
function refuse(response: Response, code: 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED' | 'SHARED_INSTANCE_FORBIDDEN'): void {
  response.status(403).json({ success: false, error: { code, message: 'Forbidden' } });
}

/** @returns the pathname of the original request (mount included, query dropped). */
function pathnameOf(request: Request): string {
  return (request.originalUrl ?? request.url ?? '/').split('?')[0];
}

/** Builds the one REST authorization middleware. */
export function createRestGate(input: { auth: SharedInstanceAuthGuards }): RequestHandler {
  const { auth } = input;
  // Per-middleware (not module-level) so the architecture ratchet's mutable-state
  // reading stays zero and a second composition gets its own counter.
  let unclassifiedCount = 0;
  const denialCounts = new Map<string, number>();

  /** Emits ONE structured line naming method + path and no secret, then refuses 403. */
  function refuseUnclassified(request: Request, response: Response, pathname: string): void {
    unclassifiedCount += 1;
    console.warn(
      '[shared-instance] route-unclassified',
      JSON.stringify({ method: request.method, path: pathname, count: unclassifiedCount }),
    );
    refuse(response, 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
  }

  /**
   * Names a capability/role denial without the path, cookie, header or token. The key is the
   * decision itself; the repeat counter is bounded so a retry loop cannot flood the log while
   * still leaving an operator able to see that the same refusal keeps happening.
   */
  function logDenial(decision: AuthorizationDecision): void {
    const role = decision.role ?? 'unknown';
    const key = `${decision.operation}|${decision.reason}|${role}`;
    const count = (denialCounts.get(key) ?? 0) + 1;
    denialCounts.set(key, count);
    if (count > DENY_LOG_REPEAT_LIMIT) return;
    console.warn(
      '[shared-instance] route-denied',
      JSON.stringify({
        operation: decision.operation,
        reason: decision.reason,
        role,
        authMethod: decision.audit.authMethod,
        count,
      }),
    );
  }

  return (request: Request, response: Response, next: NextFunction): void => {
    const pathname = pathnameOf(request);
    const rule = matchRestRoute(request.method, pathname);
    if (rule === null) {
      refuseUnclassified(request, response, pathname);
      return;
    }
    if (rule.guard === 'public') {
      next();
      return;
    }
    if (rule.operation === null) {
      refuseUnclassified(request, response, pathname);
      return;
    }

    auth.authenticate(request, response, (authError?: unknown) => {
      if (authError !== undefined) {
        next(authError);
        return;
      }
      auth.requireCsrf(request, response, (csrfError?: unknown) => {
        if (csrfError !== undefined) {
          next(csrfError);
          return;
        }
        const principal = (request as Request & { sharedInstancePrincipal?: unknown }).sharedInstancePrincipal;
        const decision = authorize(principal, {
          operation: rule.operation,
          operationClass: rule.operationClass,
          surface: rule.surface,
          entryId: `rest:${rule.mount}`,
        });
        if (!decision.allowed) {
          logDenial(decision);
          refuse(response, 'SHARED_INSTANCE_FORBIDDEN');
          return;
        }
        next();
      });
    });
  };
}
