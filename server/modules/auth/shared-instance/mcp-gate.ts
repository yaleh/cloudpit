/**
 * The shared-instance authorization adapter for the MCP tool surface (GOAL-067 / MU-06).
 *
 * The MCP gateway already classifies its tools: every registration carries the one
 * `readOnlyHint` split the audit wrapper and the write-notification seam read. This module
 * turns that existing classification into a ROLE decision through the ONE contract table
 * (`./contract.js` / `./gate.js`) rather than a second role matrix:
 *
 *   - a READ tool is `mcp.tool.read` (Reader-whitelisted, surface `mcp`);
 *   - a WRITE tool is `mcp.tool.write` (Writer/Owner only);
 *   - a tool with no classification is `mcp.tool.unclassified`, which the contract does
 *     not declare, so `authorize()` denies it for EVERY role — the default-deny rule.
 *
 * The role is resolved from the token's `userId` on EVERY call, never cached: an account
 * disabled, deleted or downgraded loses its MCP authority on the very next tool call.
 * The identity itself is the token's (`userId` + `tokenId`); a principal without both is
 * unbound and denied.
 *
 * AUDIT. Every decision is reported to the injected sink with the actor (`userId`,
 * `tokenId`), the role, the capability, the target (tool name) and the result, before the
 * caller acts on the verdict. The sink is injected so the composition root chooses where
 * the record goes and a criterion can read it without a logger.
 *
 * SINGLE-USER. When shared-instance mode is off the authorizer answers `allowed` without
 * touching the account store, so the shipped single-user MCP surface is unchanged.
 */

import { authorize } from './gate.js';
import type { AuthorizationDecision, Role } from './contract.js';

/** The role split the MCP gateway already declares for every tool. */
export type McpToolOperationClass = 'read' | 'write';

/** The refusal code a Reader (or any denied caller) receives for an MCP tool call. */
export const SHARED_INSTANCE_MCP_FORBIDDEN = 'SHARED_INSTANCE_FORBIDDEN';

/** The operation names this adapter asks the contract about. */
export const MCP_READ_OPERATION = 'mcp.tool.read';
export const MCP_WRITE_OPERATION = 'mcp.tool.write';
export const MCP_UNCLASSIFIED_OPERATION = 'mcp.tool.unclassified';

/** One decision, shaped for the gateway's throw-before-handler seam. */
export type McpToolVerdict = {
  readonly allowed: boolean;
  readonly code: string | null;
  readonly reason: string;
  readonly operation: string | null;
  readonly role: Role | null;
  readonly capability: string | null;
  readonly operationClass: McpToolOperationClass | null;
};

/** The audit row every MCP entry decision produces. */
export type McpEntryAuditRecord = {
  readonly surface: 'mcp';
  readonly target: string;
  readonly actor: { readonly userId: string | null; readonly tokenId: string | null };
  readonly role: Role | null;
  readonly capability: string | null;
  readonly operation: string | null;
  readonly operationClass: McpToolOperationClass | null;
  readonly result: 'allow' | 'deny';
  readonly reason: string;
};

export type McpToolAuthorizerOptions = {
  /** Read per call so a criterion can flip the switch inside one process. */
  readonly enabled: () => boolean;
  /** The LIVE account role for a token owner; `null` means revoked/unknown. */
  readonly resolveRole: (userId: string) => Role | null | undefined;
  /** Receives every decision; omitted means the caller keeps no record. */
  readonly audit?: (record: McpEntryAuditRecord) => void;
};

/** The seam the MCP transport calls before a tool body runs. */
export type McpToolAuthorizer = (
  principal: unknown,
  tool: unknown,
  operationClass: McpToolOperationClass | null,
) => McpToolVerdict;

/**
 * Maps the gateway's existing annotation split to the adapter's class. An absent or
 * non-boolean hint is `null` — unclassified, which the gate denies rather than guesses.
 */
export function classifyMcpToolOperation(readOnlyHint: unknown): McpToolOperationClass | null {
  if (readOnlyHint === true) return 'read';
  if (readOnlyHint === false) return 'write';
  return null;
}

function readTokenPrincipal(value: unknown): { userId: string; tokenId: string } | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const rawUserId = record.userId;
  const rawTokenId = record.tokenId;
  const userId =
    typeof rawUserId === 'string' && rawUserId.length > 0
      ? rawUserId
      : typeof rawUserId === 'number' && Number.isFinite(rawUserId)
        ? String(rawUserId)
        : null;
  const tokenId =
    typeof rawTokenId === 'string' && rawTokenId.length > 0
      ? rawTokenId
      : typeof rawTokenId === 'number' && Number.isFinite(rawTokenId)
        ? String(rawTokenId)
        : null;
  if (userId === null || tokenId === null) return null;
  return { userId, tokenId };
}

function operationFor(operationClass: McpToolOperationClass | null): string {
  if (operationClass === 'read') return MCP_READ_OPERATION;
  if (operationClass === 'write') return MCP_WRITE_OPERATION;
  return MCP_UNCLASSIFIED_OPERATION;
}

/**
 * Builds the authorizer the MCP transport calls once per tool invocation.
 *
 * The decision always comes from `authorize()`; this function only resolves the live role,
 * names the operation, and reports the result. An unknown/unbound principal, a missing
 * role (disabled or deleted account) and an unclassified tool are all denials — including
 * for the Owner — because none of them is a classified operation for a known actor.
 */
export function createMcpToolAuthorizer(options: McpToolAuthorizerOptions): McpToolAuthorizer {
  return (principalValue, toolValue, operationClass): McpToolVerdict => {
    const tool = typeof toolValue === 'string' && toolValue.length > 0 ? toolValue : '';
    if (!options.enabled()) {
      return { allowed: true, code: null, reason: 'shared-instance-disabled', operation: null, role: null, capability: null, operationClass };
    }

    const token = readTokenPrincipal(principalValue);
    const audit = (role: Role | null, decision: AuthorizationDecision | null, reason: string, allowed: boolean): void => {
      options.audit?.({
        surface: 'mcp',
        target: tool,
        actor: { userId: token?.userId ?? null, tokenId: token?.tokenId ?? null },
        role,
        capability: decision?.capability ?? null,
        operation: decision?.operation ?? operationFor(operationClass),
        operationClass,
        result: allowed ? 'allow' : 'deny',
        reason,
      });
    };

    if (token === null) {
      audit(null, null, 'unknown-principal', false);
      return {
        allowed: false,
        code: SHARED_INSTANCE_MCP_FORBIDDEN,
        reason: 'unknown-principal',
        operation: operationFor(operationClass),
        role: null,
        capability: null,
        operationClass,
      };
    }

    let role: Role | null;
    try {
      role = options.resolveRole(token.userId) ?? null;
    } catch {
      role = null;
    }
    if (role === null) {
      audit(null, null, 'unknown-role', false);
      return {
        allowed: false,
        code: SHARED_INSTANCE_MCP_FORBIDDEN,
        reason: 'unknown-role',
        operation: operationFor(operationClass),
        role: null,
        capability: null,
        operationClass,
      };
    }

    const decision = authorize(
      { userId: token.userId, role, authMethod: 'token', tokenId: token.tokenId },
      { operation: operationFor(operationClass), ...(operationClass === null ? {} : { operationClass }), surface: 'mcp' },
    );
    audit(role, decision, decision.reason, decision.allowed);
    return {
      allowed: decision.allowed,
      code: decision.allowed ? null : SHARED_INSTANCE_MCP_FORBIDDEN,
      reason: decision.reason,
      operation: decision.operation,
      role,
      capability: decision.capability,
      operationClass: decision.operationClass === 'read' || decision.operationClass === 'write' ? decision.operationClass : operationClass,
    };
  };
}
