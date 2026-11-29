/**
 * The observation routes' shared authentication seam.
 *
 * Both HTTP faces of the module — the wall routes (`observation.routes.ts`) and the view-event
 * log (`view-events.routes.ts`) — read the caller off `req.user` and answer 401 themselves when
 * it is absent. The identity spelling (the `AuthenticatedRequest` cast plus the trim/null
 * handling) lives here exactly once, so the two files cannot drift apart on what "the caller" is.
 *
 * This file imports only the express types, never the auth module: the observation module stays
 * a leaf, and the authentication path stays testable without booting the auth feature.
 *
 * Consumers: `server/modules/observation/observation.routes.ts` and
 * `server/modules/observation/view-events.routes.ts`.
 */
import type { Request } from 'express';

/** An express request carrying the auth middleware's `req.user`; the id is a string or a number. */
export type AuthenticatedRequest = Request & { user?: { id?: number | string } };

/** The authenticated user's key, or null when the request carries no user. */
export function userKey(req: Request): string | null {
  const id = (req as AuthenticatedRequest).user?.id;
  if (id === undefined || id === null) return null;
  const key = `${id}`.trim();
  return key === '' ? null : key;
}
