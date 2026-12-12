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
import type { ApprovalSessionDigest } from '@/modules/providers/shared/base/approval-digest.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';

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
