import crypto from 'crypto';

import {
  approvalRequests,
  TOOL_APPROVAL_TIMEOUT_MS,
  type ClientToolDecisionInput,
} from '@/modules/providers/shared/base/approval-requests.service.js';
import { createNormalizedMessage } from '@/shared/utils.js';
import type { AnyRecord, ProviderRuntimeWriter } from '@/shared/types.js';

import { turnTracker } from './activity.js';

export { TOOL_APPROVAL_TIMEOUT_MS };

/*
 * The approval names AC-168 pinned still resolve from this module, and each is
 * the shared service's own function object rather than a copy: the pending
 * registry and both ledgers moved to `approval-requests.service.ts` when Codex
 * became the second provider that asks a client (AC-438). `claude-host-driver`
 * and the MCP tests import these names and behave exactly as before.
 */
export const resolveToolApproval = approvalRequests.resolveToolApproval;
export const getPendingApprovalsForSession = approvalRequests.getPendingApprovalsForSession;
export const classifyMissingApproval = approvalRequests.classifyMissingApproval;
export const readApprovalDecision = approvalRequests.readApprovalDecision;

/**
 * The tools whose whole purpose is to ask the person something.
 *
 * Exported because the resident host has to make the same call about the same
 * two names: it is the reading of "this tool call needs a human", and the
 * resident interception has to agree with the per-run one about which tools
 * those are — a second copy would be a second answer.
 */
export const TOOLS_REQUIRING_INTERACTION = new Set(['AskUserQuestion', 'ExitPlanMode']);

/** How one approval request behaves: who must answer it, and against what clock. */
export type ApprovalPolicy = {
  /** True for a request only a person can answer (`AskUserQuestion`/`ExitPlanMode`). */
  interactive: boolean;
  /**
   * The auto-deny deadline in milliseconds, or `null` when there is none: an
   * interactive request is handed `timeoutMs: 0` (wait forever) by
   * `waitForToolApproval`, so it has no deadline to report.
   */
  autoTimeoutMs: number | null;
};

/**
 * The policy a request for `toolName` runs under.
 *
 * The one place the two facts `approvals_list` entries and
 * `session_get`'s `pendingInteraction` both have to state are derived, so the
 * two surfaces cannot disagree: `interactive` is the
 * {@link TOOLS_REQUIRING_INTERACTION} membership decision the wait itself makes,
 * and `autoTimeoutMs` is the real {@link TOOL_APPROVAL_TIMEOUT_MS} the wait
 * would otherwise run against — never a hard-coded echo.
 *
 * Consumed by `mcp-approvals.ts`.
 */
export function describeApprovalPolicy(toolName: string | null | undefined): ApprovalPolicy {
  const interactive = TOOLS_REQUIRING_INTERACTION.has(toolName ?? '');
  return { interactive, autoTimeoutMs: interactive ? null : TOOL_APPROVAL_TIMEOUT_MS };
}

export function createRequestId(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return crypto.randomBytes(16).toString('hex');
}

/**
 * Asks the attached client to decide one human-facing request.
 *
 * The protocol lives in `approval-requests.service.ts` now; this wrapper only
 * states Claude's two provider-specific facts, so every existing caller keeps
 * its frame shape and its Turn Tracker feed: the frame's provider id is
 * `claude`, and the tracker's `awaitingPermission` phase is observed through
 * the shared service's phase hook. No session id means no phase to key — the
 * frame still travels with `sessionId: null`.
 */
export function requestClientToolDecision(
  input: Omit<ClientToolDecisionInput, 'provider' | 'onPermissionPhase'>,
): Promise<AnyRecord | null> {
  return approvalRequests.requestClientToolDecision({
    ...input,
    provider: 'claude',
    onPermissionPhase: (sessionId, event) => {
      turnTracker.observePermission(sessionId, event);
    },
  });
}

/**
 * Announces one human-facing permission request on a run's writer and feeds the
 * Turn Tracker in the same breath.
 *
 * Built here, and exported, because this module owns the two things the debug
 * agent may not name: the wire frame (`permission_request`, constructed through
 * `createNormalizedMessage`) and the module-level `turnTracker` the activity
 * dock reads its phase from. The debug agent's own sources must contain no wire
 * name at all (ADR-003 decision 7, pinned by `debug-agent-vocabulary-guard`), so
 * `provider.registry.ts` injects this function as the debug agent's announcer
 * and the debug scenario's `permission-request` step calls through it.
 *
 * Frame and tracker travel together here — unlike {@link requestClientToolDecision},
 * where they are deliberately split because the tracker must leave
 * `awaitingPermission` on a timeout or an abort even when no frame goes out. A
 * debug prompt has no such second source: the frame IS the prompt and the tracker
 * feed IS its phase, so one call states both, and a prompt a client can see but
 * the overview cannot is impossible by construction.
 */
export function announceNormalizedPermission(input: {
  sessionId: string | null;
  requestId: string;
  toolName: string;
  input: unknown;
  ws: ProviderRuntimeWriter;
}): void {
  input.ws.send(createNormalizedMessage({
    kind: 'permission_request',
    requestId: input.requestId,
    toolName: input.toolName,
    input: input.input,
    sessionId: input.sessionId || null,
    provider: 'claude',
  }));
  if (input.sessionId) {
    turnTracker.observePermission(input.sessionId, { kind: 'permission_request', requestId: input.requestId });
  }
}

/**
 * Retracts a permission request announced by {@link announceNormalizedPermission}
 * — the frame that clears the client's prompt, plus the tracker feed that leaves
 * `awaitingPermission`.
 *
 * The counterpart of the function above, built here for the same reason: both
 * halves are this module's vocabulary and this module's tracker, so the debug
 * agent reaches them through the injected announcer rather than spelling either.
 */
export function announceNormalizedPermissionResolved(input: {
  sessionId: string | null;
  requestId: string;
  ws: ProviderRuntimeWriter;
}): void {
  input.ws.send(createNormalizedMessage({
    kind: 'permission_resolved',
    requestId: input.requestId,
    sessionId: input.sessionId || null,
    provider: 'claude',
  }));
  if (input.sessionId) {
    turnTracker.observePermission(input.sessionId, { kind: 'permission_resolved', requestId: input.requestId });
  }
}

// Match stored permission entries against a tool + input combo.
// This only supports exact tool names and the Bash(command:*) shorthand
// used by the UI; it intentionally does not implement full glob semantics,
// introduced to stay consistent with the UI's "Allow rule" format.
export function matchesToolPermission(entry: string | null | undefined, toolName: string | null | undefined, input: unknown): boolean {
  if (!entry || !toolName) {
    return false;
  }

  if (entry === toolName) {
    return true;
  }

  const bashMatch = entry.match(/^Bash\((.+):\*\)$/);
  if (toolName === 'Bash' && bashMatch) {
    const allowedPrefix = bashMatch[1];
    let command = '';

    if (typeof input === 'string') {
      command = input.trim();
    } else if (input && typeof input === 'object' && typeof (input as AnyRecord).command === 'string') {
      command = (input as AnyRecord).command.trim();
    }

    if (!command) {
      return false;
    }

    return command.startsWith(allowedPrefix);
  }

  return false;
}
