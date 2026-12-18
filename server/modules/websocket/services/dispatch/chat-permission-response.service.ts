/**
 * The `chat.permission-response` handler (MU-09).
 *
 * Extracted from `chat-websocket.service.ts` so the gateway's line budget is
 * unchanged. The decision is attributed to the connection's Principal and
 * recorded in the shared-instance approval ledger BEFORE the provider runtime
 * applies it:
 *
 *   · a Reader is refused by the ONE gate (`SHARED_INSTANCE_FORBIDDEN` frame)
 *     and the runtime is never reached;
 *   · a repeated idempotency key (defaulting to the request id) is a no-op;
 *   · a request another caller already settled is recorded `idempotent` rather
 *     than resolved a second time.
 *
 * In single-user mode the ledger is disabled and the forward is exactly what it
 * always was.
 */

import type { WebSocket } from 'ws';

import { approvalLedger } from '@/modules/auth/index.js';
import { sendProtocolError } from '@/modules/websocket/services/websocket-protocol-error.js';
import type { AnyRecord, ProviderPermissionDecision } from '@/shared/types.js';

/** The runtime verbs the handler reads; the gateway's own runtime satisfies this. */
export type PermissionResponseRuntime = {
  readApprovalDecision?(requestId: string): unknown;
  resolveToolApproval(requestId: string, decision: ProviderPermissionDecision): void;
};

export type PermissionResponseDependencies = {
  runtime: PermissionResponseRuntime;
};

/**
 * Handles `chat.permission-response`: forwards a tool-approval decision to the
 * pending approval resolver (provider-neutral; a valid `scope:'always'` rides
 * through verbatim for providers that grant one).
 */
export async function handlePermissionResponse(
  ws: WebSocket,
  data: AnyRecord,
  userId: string | number | null,
  dependencies: PermissionResponseDependencies,
): Promise<void> {
  if (typeof data.requestId !== 'string' || data.requestId.length === 0) {
    return;
  }
  const requestId = data.requestId;
  const idempotencyKey = typeof data.idempotencyKey === 'string' && data.idempotencyKey.length > 0
    ? data.idempotencyKey
    : requestId;
  const outcome = await approvalLedger.decide(
    {
      userId,
      authMethod: 'session',
      surface: 'ws',
      target: requestId,
      idempotencyKey,
      decision: data.allow ? 'allow' : 'deny',
    },
    () => {
      dependencies.runtime.resolveToolApproval(requestId, {
        allow: Boolean(data.allow),
        updatedInput: data.updatedInput,
        message: typeof data.message === 'string' ? data.message : undefined,
        rememberEntry: data.rememberEntry,
        scope: data.scope === 'once' || data.scope === 'always' ? data.scope : undefined,
      });
      return 'applied';
    },
    // A request another caller already settled leaves only the runtime's decision
    // ledger as a trace; recording it as idempotent is honest, and no second
    // resolve is attempted.
    () => ((dependencies.runtime.readApprovalDecision?.(requestId) ?? null) !== null ? 'idempotent' : null),
  );
  if (outcome.status === 'denied') {
    sendProtocolError(ws, 'FORBIDDEN', 'The caller is not allowed to decide tool approvals.');
  }
}
