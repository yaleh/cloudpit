/**
 * The shared-instance authorization adapter for the non-REST/WS entry surfaces
 * (GOAL-067 / MU-06): the file tree, remote-access/proxy, browser-use, terminal,
 * port-forward and implicit-launch entries.
 *
 * Every one of these entries reaches the SAME decision table as REST and MCP
 * (`./contract.js` / `./gate.js`). This module supplies two things only:
 *
 *   1. the request → `Principal` resolution. MU-04's shared-instance auth
 *      middleware attaches `req.sharedInstancePrincipal`; before that (or for a
 *      legacy authenticated request) the legacy `req.user` id is resolved LIVE
 *      against the account row, so a disabled account or a downgraded role takes
 *      effect on the next request; and
 *   2. the entry → operation classification each route module supplies, mapped
 *      through the contract. An entry with no classification is `unknown-operation`
 *      and is denied for EVERY role — the default-deny rule, not a fallback allow.
 *
 * A denial is written before the route handler runs, so a refused write creates no
 * file, no tunnel and no process. Each decision is reported to the injected audit
 * sink with the actor, role, capability, target and result.
 *
 * SINGLE-USER: when shared-instance mode is off the gate calls `next()` without
 * resolving a role, so the shipped behaviour of every one of these surfaces is
 * unchanged.
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { userDb } from '@/modules/database/index.js';

import { authorize } from './gate.js';
import { isAuthMethod, isRole, resolveOperation } from './contract.js';
import type { Principal, Role, Surface } from './contract.js';
import { isSharedInstanceEnabled } from './mode.js';

/** The role split a classified entry declares. */
export type EntryOperationClass = 'read' | 'write';

/** What a route module says about one request. `null` means "unclassified". */
export type EntryClassification = {
  readonly operation: string;
  readonly operationClass?: EntryOperationClass;
  readonly target?: string;
} | null;

export type EntryClassifier = (request: Request) => EntryClassification;

/** The audit row every surface decision produces. */
export type EntryAuditRecord = {
  readonly surface: 'file' | 'proxy' | 'terminal' | 'port-forward' | 'implicit-launch' | null;
  readonly target: string;
  readonly actor: { readonly userId: string | null; readonly tokenId: string | null };
  readonly role: Role | null;
  readonly capability: string | null;
  readonly operation: string | null;
  readonly operationClass: EntryOperationClass | null;
  readonly result: 'allow' | 'deny';
  readonly reason: string;
};

export type SurfaceGateOptions = {
  /** Read per request so a criterion can flip the switch inside one process. */
  readonly enabled: () => boolean;
  /** The caller's identity for this request; `null` is denied (401). */
  readonly resolvePrincipal: (request: unknown) => Principal | null;
  /** Receives every decision; omitted means the caller keeps no record. */
  readonly audit?: (record: EntryAuditRecord) => void;
};

const UNAUTHENTICATED_BODY = {
  success: false,
  error: { code: 'SHARED_INSTANCE_UNAUTHENTICATED', message: 'Authentication required' },
} as const;

const FORBIDDEN_BODY = {
  success: false,
  error: { code: 'SHARED_INSTANCE_FORBIDDEN', message: 'Forbidden' },
} as const;

/** The structural principal MU-03's middleware attaches; validated before it is trusted. */
function readAttachedPrincipal(value: unknown): Principal | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const userId = typeof record.userId === 'string' && record.userId.length > 0 ? record.userId : null;
  const role = isRole(record.role) ? record.role : null;
  const authMethod = isAuthMethod(record.authMethod) ? record.authMethod : null;
  if (userId === null || role === null || authMethod === null) return null;
  return {
    userId,
    role,
    authMethod,
    ...(typeof record.tokenId === 'string' && record.tokenId.length > 0 ? { tokenId: record.tokenId } : {}),
  };
}

/** The legacy JWT/ websocket user id, whichever field the caller populated. */
function readLegacyUserId(request: unknown): string | null {
  if (typeof request !== 'object' || request === null) return null;
  const user = (request as Record<string, unknown>).user;
  if (typeof user !== 'object' || user === null) return null;
  const record = user as Record<string, unknown>;
  const raw = record.userId ?? record.id;
  if (typeof raw === 'string' && raw.length > 0) return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return null;
}

/**
 * The production resolver: the shared-instance principal when MU-04 attached one,
 * otherwise the legacy authenticated user resolved against its LIVE account row.
 * A missing/disabled account is `null` — fail closed, never "assume writer".
 */
export function resolveSharedInstancePrincipal(request: unknown): Principal | null {
  const attached = readAttachedPrincipal((request as Record<string, unknown> | null)?.sharedInstancePrincipal);
  if (attached !== null) return attached;

  const userId = readLegacyUserId(request);
  if (userId === null) return null;
  const numericId = Number(userId);
  if (!Number.isInteger(numericId)) return null;
  const account = userDb.findAccountById(numericId);
  if (account === undefined || account.status !== 'active') return null;
  return { userId, role: account.role, authMethod: 'session' };
}

function readTarget(request: Request, supplied: string | undefined): string {
  if (supplied !== undefined) return supplied;
  const method = typeof request.method === 'string' ? request.method : '';
  const path = typeof request.originalUrl === 'string' ? request.originalUrl : request.url;
  return `${method} ${typeof path === 'string' ? path : ''}`.trim();
}

/**
 * Builds one middleware over an entry classifier. Consumers: the file-tree,
 * remote-access and browser-use routers, and the criteria that drive the
 * terminal / port-forward / implicit-launch operations through the same seam.
 */
export function createSurfaceGate(classifier: EntryClassifier, options: SurfaceGateOptions): RequestHandler {
  return (request: Request, response: Response, next: NextFunction): void => {
    if (!options.enabled()) {
      next();
      return;
    }

    const classification = classifier(request);
    const operation = classification?.operation ?? '';
    const operationClass = classification?.operationClass ?? null;
    const target = readTarget(request, classification?.target);
    const principal = options.resolvePrincipal(request);

    if (principal === null) {
      options.audit?.({
        surface: null,
        target,
        actor: { userId: null, tokenId: null },
        role: null,
        capability: null,
        operation: operation === '' ? null : operation,
        operationClass,
        result: 'deny',
        reason: 'unknown-principal',
      });
      response.status(401).json(UNAUTHENTICATED_BODY);
      return;
    }

    const decision = authorize(principal, {
      operation,
      ...(operationClass === null ? {} : { operationClass }),
    });
    const surface: Surface | null = resolveOperation(decision.operation)?.surface ?? null;
    options.audit?.({
      surface:
        surface === 'file' || surface === 'proxy' || surface === 'terminal' || surface === 'port-forward' || surface === 'implicit-launch'
          ? surface
          : null,
      target,
      actor: { userId: principal.userId, tokenId: principal.tokenId ?? null },
      role: principal.role,
      capability: decision.capability,
      operation: decision.operation === '' ? null : decision.operation,
      operationClass,
      result: decision.allowed ? 'allow' : 'deny',
      reason: decision.reason,
    });

    if (!decision.allowed) {
      response.status(403).json(FORBIDDEN_BODY);
      return;
    }
    next();
  };
}

/**
 * The route modules' one-liner: shared-instance mode read from the environment, the
 * live principal resolver above, and a compact structured audit line. In single-user
 * mode the middleware is a pass-through, so mounting it is behaviour-free.
 */
export function createSharedInstanceSurfaceGate(classifier: EntryClassifier): RequestHandler {
  return createSurfaceGate(classifier, {
    enabled: isSharedInstanceEnabled,
    resolvePrincipal: resolveSharedInstancePrincipal,
    audit: (record) => console.info(`[shared-instance] entry ${JSON.stringify(record)}`),
  });
}

/**
 * Classifies a file-tree request from its HTTP method: safe methods browse
 * (`files.read`), everything else writes (`files.write`). This is the ONE place the
 * file surface's read/write split is stated.
 */
export function classifyFileTreeRequest(request: Request): EntryClassification {
  const method = typeof request.method === 'string' ? request.method.toUpperCase() : '';
  const safe = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  return { operation: safe ? 'files.read' : 'files.write', operationClass: safe ? 'read' : 'write' };
}
