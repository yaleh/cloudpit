/**
 * The `approval_answer` ledger wrapper (MU-09).
 *
 * Extracted from `mcp-approvals.ts` so the gateway tool module's line budget is
 * unchanged. The decision is attributed to the MCP Principal and recorded in
 * the shared-instance approval ledger before the control service applies it. The
 * request id is the idempotency key — one decision per request — so a repeat
 * finds the first row and applies nothing. A Reader is refused by the ONE gate
 * before the control service is reached.
 *
 * The control service's refusal vocabulary is preserved verbatim: an expired /
 * never-issued request becomes `APPROVAL_NOT_FOUND` with `details.reason`, and
 * a lost race becomes `ALREADY_DECIDED` with the winner's `decidedBy` /
 * `decidedAt`.
 */

import { approvalLedger } from '@/modules/auth/index.js';
import type {
  ApprovalAnswerPayload,
  McpAnswerApprovalResult,
  McpApprovalAnswerInput,
  McpApprovalsDeps,
  McpControlCaller,
} from '@/shared/mcp-contract/index.js';

import { MCP_ERROR_CODES, McpToolError } from '../shared/mcp-error-envelope.js';
import type { McpPrincipal } from '../shared/mcp-gateway.auth.js';

export async function buildApprovalAnswer(
  input: McpApprovalAnswerInput,
  ctx: { principal: McpPrincipal },
  deps: McpApprovalsDeps,
): Promise<ApprovalAnswerPayload> {
  const caller: McpControlCaller = { userId: ctx.principal.userId, via: 'mcp' };
  // A holder, not a `let`: TypeScript does not narrow a captured binding
  // assigned inside the async apply, but a property read after the await is
  // widened back to the union.
  const control: { result: McpAnswerApprovalResult | null } = { result: null };
  const outcome = await approvalLedger.decide(
    {
      userId: ctx.principal.userId,
      authMethod: 'token',
      tokenId: ctx.principal.tokenId === undefined ? null : String(ctx.principal.tokenId),
      surface: 'mcp',
      target: input.requestId,
      idempotencyKey: input.requestId,
      decision: input.allow ? 'allow' : 'deny',
    },
    async () => {
      control.result = await deps.control.answerApproval(caller, {
        requestId: input.requestId,
        allow: input.allow,
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...(input.answers === undefined ? {} : { answers: input.answers }),
        ...(input.message === undefined ? {} : { message: input.message }),
      });
      const result = control.result;
      if (result.ok) return 'applied';
      if (result.code === 'ALREADY_DECIDED') return 'idempotent';
      if (result.code === 'APPROVAL_EXPIRED_OR_NOT_FOUND') return 'expired';
      return 'denied';
    },
  );

  const controlResult = control.result;
  if (controlResult === null) {
    // The gate refused before the control service ran.
    if (outcome.status === 'denied') {
      throw new McpToolError(MCP_ERROR_CODES.FORBIDDEN, 'The caller is not allowed to decide tool approvals.');
    }
    // A repeated idempotency key: the first submission already decided the
    // request, so this is the idempotent success result.
    return { ok: true, requestId: input.requestId, decision: input.allow ? 'allow' : 'deny' };
  }

  if (controlResult.ok) {
    return { ok: true, requestId: controlResult.requestId, decision: input.allow ? 'allow' : 'deny' };
  }

  if (controlResult.code === 'APPROVAL_EXPIRED_OR_NOT_FOUND') {
    // AC-287: a reference that points at no live request is an ERROR, not an
    // `ok:false` success. The control plane's `reason` rides as
    // `details.reason`, so the caller can tell a request that timed out
    // (`expired`) from one this process never minted (`never_issued`).
    throw new McpToolError(MCP_ERROR_CODES.APPROVAL_NOT_FOUND, controlResult.message, false, {
      reason: controlResult.reason,
    });
  }

  if (controlResult.code === 'ALREADY_DECIDED') {
    // The request WAS live and another caller settled it first. This is NOT
    // `APPROVAL_NOT_FOUND`: the id existed and was answered. `decidedBy` /
    // `decidedAt` ride as details so the loser can report who beat it.
    throw new McpToolError('ALREADY_DECIDED', controlResult.message, false, {
      decidedBy: controlResult.decidedBy,
      decidedAt: controlResult.decidedAt,
    });
  }

  throw new McpToolError(MCP_ERROR_CODES.FORBIDDEN, controlResult.message);
}
