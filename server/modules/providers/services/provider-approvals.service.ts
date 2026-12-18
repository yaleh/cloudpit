/**
 * The provider approval readout service.
 *
 * WHY IT EXISTS. The permission bridges keep their live pending maps and
 * settled ledgers private, but an operator staring at a card storm needs one
 * readable answer: per session, how many requests are pending, how many
 * settled, and who settled them. This service is that read surface. It asks
 * each provider's host driver for an approval-digest capability facet and
 * flattens the answers; a provider that mounts no facet contributes nothing
 * (an empty structure), which is what makes "no readings yet" a normal answer
 * rather than an error.
 *
 * NO PROVIDER-NAME BRANCH: the dispatch is a structural capability facet, not
 * `if (provider === 'codebuddy')`. The bridge that owns the state declares
 * `approvalDigests()`; this service reads it through `hostDriver.permissions`.
 * A second provider implementing the same facet is counted with no change here.
 *
 * Consumed by `provider.routes.ts` (`GET /api/providers/:provider/approvals`)
 * and its route test.
 */
import { approvalLedger } from '@/modules/auth/index.js';
import type { ApprovalResult } from '@/modules/auth/index.js';
import type { ApprovalSessionDigest } from '@/modules/providers/shared/base/approval-digest.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import { AppError, readOptionalString } from '@/shared/utils.js';

/**
 * The structural capability a host driver's permission facet may mount.
 *
 * Declared here rather than on `IProviderHostDriver` because the capability is
 * read through an optional property the driver already exposes, and widening
 * the shared host-driver contract for one read surface would oblige every
 * driver to restate it.
 */
export type ApprovalDigestFacet = {
  approvalDigests(): ApprovalSessionDigest[];
};

/** The answer one provider's approval read returns. */
export type ProviderApprovalsReadout = {
  sessions: ApprovalSessionDigest[];
};

/** The provider protocol decision the REST surface forwards. */
export type ProviderApprovalDecision = {
  readonly allow: boolean;
  readonly scope?: 'once' | 'always';
  readonly updatedInput?: unknown;
  readonly message?: string;
};

/** What a REST decision did, before the shared ledger records it. */
export type ProviderApprovalDecisionOutcome = 'applied' | 'idempotent' | 'expired';

/** @returns true when the provider runtime already recorded a decision for `requestId`. */
export function hasDecidedApproval(providerName: string, requestId: string): boolean {
  const provider = readProviderRegistryPort().resolveProvider(providerName);
  return (provider.runtime.permissions?.readApprovalDecision?.(requestId) ?? null) !== null;
}

/**
 * Settles one pending approval through the provider's own permission facet.
 *
 * The runtime keeps the pending registry and the decision ledger, so this
 * service only asks it. A request the runtime already decided is reported
 * `idempotent` (the caller's repeat is a no-op), and a provider that mounts no
 * permission facet is `expired` — the conservative reading that never claims a
 * decision landed somewhere it could not.
 */
export function decideApproval(
  providerName: string,
  requestId: string,
  decision: ProviderApprovalDecision,
  decidedBy: string | null,
): ProviderApprovalDecisionOutcome {
  const provider = readProviderRegistryPort().resolveProvider(providerName);
  const permissions = provider.runtime.permissions;
  if (!permissions || typeof permissions.resolve !== 'function') return 'expired';
  const alreadyDecided = permissions.readApprovalDecision?.(requestId) ?? null;
  if (alreadyDecided !== null) return 'idempotent';
  permissions.resolve(requestId, decision, decidedBy);
  return 'applied';
}

/** What a settled REST decision reports back to the caller. */
export type RestApprovalDecisionPayload = {
  requestId: string;
  decision: 'allow' | 'deny';
  status: ApprovalResult;
};

/**
 * Validates and settles one approval decision over REST (MU-09).
 *
 * Extracted from the route so the route stays a thin transport adapter and the
 * provider module's line budget is untouched. The decision is attributed to the
 * authenticated Principal and recorded in the shared approval ledger inside
 * `approvalLedger.decide`; a Reader is refused with `SHARED_INSTANCE_FORBIDDEN`
 * before the runtime is reached, and a repeated idempotency key returns the
 * first row's status instead of deciding twice.
 */
export async function decideRestApproval(
  providerName: string,
  rawRequestId: unknown,
  body: unknown,
  userId: number | null,
): Promise<RestApprovalDecisionPayload> {
  const requestId = typeof rawRequestId === 'string' ? rawRequestId.trim() : '';
  if (requestId.length === 0) {
    throw new AppError('requestId is required.', { code: 'INVALID_REQUEST_ID', statusCode: 400 });
  }
  const payload = (body ?? null) as Record<string, unknown> | null;
  if (payload === null || typeof payload.allow !== 'boolean') {
    throw new AppError('Request body must carry a boolean "allow".', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }
  const scope: 'once' | 'always' | undefined =
    payload.scope === 'once' || payload.scope === 'always' ? payload.scope : undefined;
  const message = readOptionalString(payload.message);
  const idempotencyKey = readOptionalString(payload.idempotencyKey) ?? requestId;
  const decision: ProviderApprovalDecision = {
    allow: payload.allow,
    ...(scope === undefined ? {} : { scope }),
    ...(payload.answers === undefined ? {} : { updatedInput: payload.answers }),
    ...(message === undefined ? {} : { message }),
  };
  const outcome = await approvalLedger.decide(
    {
      userId,
      authMethod: 'session',
      surface: 'rest',
      target: requestId,
      idempotencyKey,
      decision: payload.allow ? 'allow' : 'deny',
    },
    () => decideApproval(providerName, requestId, decision, userId === null ? null : String(userId)),
    () => (hasDecidedApproval(providerName, requestId) ? 'idempotent' : null),
  );
  if (outcome.status === 'denied') {
    throw new AppError('The caller is not allowed to decide approvals.', {
      code: 'SHARED_INSTANCE_FORBIDDEN',
      statusCode: 403,
      details: { reason: outcome.reason },
    });
  }
  return { requestId, decision: payload.allow ? 'allow' : 'deny', status: outcome.status };
}

/**
 * Reads the approval digests one provider currently holds.
 *
 * `sessionId` narrows the answer to one session; an unknown or quiet session
 * yields `sessions: []` rather than an error, so a polling client can treat
 * "nothing pending" and "nothing ever asked" the same way.
 */
export const providerApprovalsService = {
  readApprovals(
    providerName: string,
    options: { sessionId?: string | null } = {},
  ): ProviderApprovalsReadout {
    const provider = readProviderRegistryPort().resolveProvider(providerName);
    const permissions = (provider.hostDriver as unknown as {
      permissions?: Partial<ApprovalDigestFacet>;
    } | undefined)?.permissions;
    if (!permissions || typeof permissions.approvalDigests !== 'function') {
      return { sessions: [] };
    }
    const sessions = permissions.approvalDigests();
    const sessionId = options.sessionId ?? null;
    return {
      sessions: sessionId === null
        ? sessions
        : sessions.filter((session) => session.sessionId === sessionId),
    };
  },
};
