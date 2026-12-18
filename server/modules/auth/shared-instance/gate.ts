/**
 * The single shared-instance authorization gate (GOAL-067 / MU-02).
 *
 * Every transport adapter — REST middleware, the WebSocket dispatcher, the MCP tool
 * router, proxy/file/terminal/port-forward handlers and the implicit-launch opener —
 * calls `authorize()` and acts on the returned decision. No adapter re-derives a role
 * judgment: the vocabulary and the role matrix live in `contract.ts`, and this file is
 * the only executable reading of them.
 *
 * FAIL-CLOSED SHAPE. Both arguments are `unknown` so an untyped adapter cannot smuggle a
 * shape past validation. Every unrecognized value — a missing principal field, an unknown
 * role, an operation absent from the catalog, a class/capability/surface the contract does
 * not declare, an `anonymous` identity — returns `allowed: false`. No branch treats
 * missing data as permission.
 *
 * AUDIT. Each decision carries the actor (`userId`, `authMethod`, `tokenId`), the target
 * (`operation`, `entryId`, `surface`) and the resolved class/capability. The gate never
 * reads a cookie, header or token VALUE; binding those to a Principal is MU-03's job.
 */

import {
  ROLE_CAPABILITIES,
  classifyOperationClass,
  isAuthMethod,
  isCapability,
  isRole,
  isSurface,
  resolveOperation,
} from './contract.js';
import type {
  AuthMethod,
  AuthorizationDecision,
  Capability,
  DecisionAudit,
  DecisionReason,
  OperationClass,
  Role,
  Surface,
} from './contract.js';

/**
 * What an adapter is asking for. `operationClass`, `capability` and `surface` are the
 * adapter's declarations; when supplied they are validated against the catalog and a
 * mismatch is denied, so an entry cannot relabel a write as a read.
 */
export type AuthorizationRequest = {
  readonly operation: string;
  readonly operationClass?: string;
  readonly capability?: string;
  readonly surface?: string;
  readonly entryId?: string;
};

type ReadPrincipal = {
  readonly userId: string | null;
  readonly role: Role | null;
  readonly authMethod: AuthMethod | null;
  readonly tokenId: string | null;
  readonly reason: DecisionReason | null;
};

type ReadRequest = {
  readonly operation: string | null;
  readonly operationClass: unknown;
  readonly capability: unknown;
  readonly surface: unknown;
  readonly entryId: string | null;
};

type DecisionContext = {
  readonly operation: string;
  readonly operationClass: OperationClass | null;
  readonly capability: Capability | null;
  readonly role: Role | null;
  readonly audit: DecisionAudit;
};

/** @returns the principal fields a decision may carry, plus the first validation failure. */
function readPrincipal(value: unknown): ReadPrincipal {
  const empty = { userId: null, role: null, authMethod: null, tokenId: null } as const;
  if (typeof value !== 'object' || value === null) return { ...empty, reason: 'unknown-principal' };
  const record = value as Record<string, unknown>;
  const userId = typeof record.userId === 'string' && record.userId.length > 0 ? record.userId : null;
  const role = isRole(record.role) ? record.role : null;
  const authMethod = isAuthMethod(record.authMethod) ? record.authMethod : null;
  const tokenId = typeof record.tokenId === 'string' && record.tokenId.length > 0 ? record.tokenId : null;
  const fields = { userId, role, authMethod, tokenId };
  if (userId === null) return { ...fields, reason: 'unknown-principal' };
  if (role === null) return { ...fields, reason: 'unknown-role' };
  if (authMethod === null) return { ...fields, reason: 'unknown-auth-method' };
  if (authMethod === 'anonymous') return { ...fields, reason: 'anonymous-principal' };
  return { ...fields, reason: null };
}

/** @returns the request fields, or nulls where the caller supplied nothing usable. */
function readRequest(value: unknown): ReadRequest {
  const empty = { operation: null, operationClass: undefined, capability: undefined, surface: undefined, entryId: null };
  if (typeof value !== 'object' || value === null) return empty;
  const record = value as Record<string, unknown>;
  return {
    operation: typeof record.operation === 'string' && record.operation.length > 0 ? record.operation : null,
    operationClass: record.operationClass,
    capability: record.capability,
    surface: record.surface,
    entryId: typeof record.entryId === 'string' && record.entryId.length > 0 ? record.entryId : null,
  };
}

function makeDecision(allowed: boolean, reason: DecisionReason, context: DecisionContext): AuthorizationDecision {
  return { allowed, reason, ...context };
}

function deny(reason: DecisionReason, context: DecisionContext): AuthorizationDecision {
  return makeDecision(false, reason, context);
}

/** @returns the resolved surface, `undefined` for "not supplied", or `null` when invalid. */
function readSurface(value: unknown): Surface | undefined | null {
  if (value === undefined) return undefined;
  return isSurface(value) ? value : null;
}

/**
 * Decides one request for one actor. This is the ONLY gate API; adapters must not
 * implement a second check, and a missing/unknown operation is denied.
 */
export function authorize(principalValue: unknown, requestValue: unknown): AuthorizationDecision {
  const request = readRequest(requestValue);
  const actor = readPrincipal(principalValue);
  const requestedSurface = readSurface(request.surface);
  const operation = request.operation ?? '';
  const declaredClass = request.operationClass === undefined ? null : classifyOperationClass(request.operationClass);
  const requestedCapability = isCapability(request.capability) ? request.capability : null;
  const audit: DecisionAudit = {
    userId: actor.userId,
    authMethod: actor.authMethod,
    tokenId: actor.tokenId,
    surface: requestedSurface ?? null,
    entryId: request.entryId,
  };

  const definition = resolveOperation(operation);
  if (definition === null) {
    return deny('unknown-operation', {
      operation,
      operationClass: declaredClass,
      capability: requestedCapability,
      role: actor.role,
      audit,
    });
  }

  const surface = requestedSurface === undefined ? definition.surface : requestedSurface;
  const resolvedAudit: DecisionAudit = { ...audit, surface };
  const base = {
    operation,
    operationClass: definition.operationClass,
    capability: definition.capability,
  };
  if (surface === null) return deny('unknown-surface', { ...base, role: actor.role, audit: resolvedAudit });
  if (surface !== definition.surface) return deny('surface-mismatch', { ...base, role: actor.role, audit: resolvedAudit });
  if (actor.reason !== null) return deny(actor.reason, { ...base, role: actor.role, audit: resolvedAudit });

  const role = actor.role;
  if (role === null) return deny('unknown-role', { ...base, role: null, audit: resolvedAudit });

  if (request.operationClass !== undefined) {
    if (declaredClass === null) {
      return deny('unknown-operation-class', { ...base, operationClass: null, role, audit: resolvedAudit });
    }
    if (declaredClass !== definition.operationClass) {
      return deny('operation-class-mismatch', { ...base, operationClass: declaredClass, role, audit: resolvedAudit });
    }
  }

  if (request.capability !== undefined) {
    if (!isCapability(request.capability)) {
      return deny('unknown-capability', { ...base, capability: null, role, audit: resolvedAudit });
    }
    if (request.capability !== definition.capability) {
      return deny('capability-mismatch', { ...base, capability: request.capability, role, audit: resolvedAudit });
    }
  }

  if (role === 'reader' && !definition.readerWhitelisted) {
    return deny('reader-not-whitelisted', { ...base, role, audit: resolvedAudit });
  }
  if (!ROLE_CAPABILITIES[role].includes(definition.capability)) {
    return deny('capability-not-granted', { ...base, role, audit: resolvedAudit });
  }
  return makeDecision(true, 'allowed', { ...base, role, audit: resolvedAudit });
}

/** Convenience for call sites that only branch on the boolean. */
export function isAuthorized(principalValue: unknown, requestValue: unknown): boolean {
  return authorize(principalValue, requestValue).allowed;
}
