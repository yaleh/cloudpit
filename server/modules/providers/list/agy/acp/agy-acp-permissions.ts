import crypto from 'node:crypto';

import { createNotificationEvent, notifyUserIfEnabled } from '@/modules/notifications/index.js';
import {
  approvalRequests as sharedApprovalRequests,
  TOOL_APPROVAL_TIMEOUT_MS,
  type ApprovalRequestsService,
} from '@/modules/providers/shared/base/approval-requests.service.js';
import { isRecord } from '@/shared/utils.js';
import type { AnyRecord, ProviderRuntimeWriter } from '@/shared/types.js';

import type { AgyAcpPermissionRequest } from './agy-acp-client.js';

/**
 * The agy ACP permission bridge: maps one `session/request_permission` onto the
 * shared approval-request protocol the other resident providers already speak.
 *
 * Measured on agy 1.5.25 (`docs/proposals/agy-provider-integration.md` §2.5):
 * the agent asks with a `toolCall` and exactly two `options` — `allow`
 * (`allow_once`) and `deny` (`reject_once`) — and the client answers with
 * `{outcome:{outcome:'selected',optionId}}`. This module owns that wire mapping
 * plus the per-session state that makes the answer deliverable: the pending
 * requests, the last writer a turn used, and the resolutions a criterion can
 * read back.
 *
 * The client protocol itself (a `permission_request` frame, an `action_required`
 * notification, a bounded wait, then `permission_resolved`) is the shared
 * `approval-requests.service.ts`. A request is NEVER left unanswered:
 * unattended requests are denied synchronously, and an answer the client never
 * gives is a timeout — which is a deny, not a hang.
 */

const PROVIDER = 'agy' as const;

/** The two option ids the measured 1.5.25 agent offers. */
export const AGY_PERMISSION_OPTION = {
  allow: 'allow',
  deny: 'deny',
} as const;

export type AgyPermissionAction = keyof typeof AGY_PERMISSION_OPTION;

/* -------------------------------------------------------------------------- */
/* Wire mapping                                                               */
/* -------------------------------------------------------------------------- */

/** The `toolCall` body of one request, or an empty record when it is absent. */
function readToolCall(request: AgyAcpPermissionRequest): AnyRecord {
  return isRecord(request.toolCall) ? request.toolCall : {};
}

/**
 * The `permission_request` frame's `toolName` for one request.
 *
 * The measured tool call names its tool (`run_command`); `title` and `kind` are
 * the honest fallbacks the frame carries when a future build omits `name`.
 */
export function agyPermissionToolName(request: AgyAcpPermissionRequest): string {
  const toolCall = readToolCall(request);
  for (const key of ['name', 'title', 'kind'] as const) {
    const value = toolCall[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return 'agy_tool';
}

/** The input shown in the approval card: what the agent would actually run. */
export function agyPermissionInput(request: AgyAcpPermissionRequest): unknown {
  const toolCall = readToolCall(request);
  return toolCall.rawInput ?? toolCall.args ?? toolCall;
}

/** The tool call id a criterion pairs the permission with the transcript rows. */
export function agyPermissionToolCallId(request: AgyAcpPermissionRequest): string | null {
  const toolCallId = readToolCall(request).toolCallId;
  return typeof toolCallId === 'string' && toolCallId ? toolCallId : null;
}

/**
 * The option id one decision selects.
 *
 * Options are matched by `kind` first (`allow_once`/`reject_once` are the
 * measured kinds) and then by the measured option id. With no matching option
 * the answer is null, which the caller turns into ACP's `cancelled` outcome —
 * selecting an option the agent never offered would be a fabricated reply.
 */
export function agyPermissionOptionId(
  request: AgyAcpPermissionRequest,
  action: AgyPermissionAction,
): string | null {
  const options = Array.isArray(request.options) ? request.options : [];
  const kinds = action === 'allow'
    ? new Set(['allow_once', 'allow_always'])
    : new Set(['reject_once', 'reject_always']);

  for (const option of options) {
    if (!isRecord(option)) continue;
    if (typeof option.kind === 'string' && kinds.has(option.kind)) {
      const optionId = typeof option.optionId === 'string' ? option.optionId : null;
      if (optionId) return optionId;
    }
  }
  for (const option of options) {
    if (!isRecord(option)) continue;
    if (option.optionId === AGY_PERMISSION_OPTION[action]) {
      return AGY_PERMISSION_OPTION[action];
    }
  }
  return null;
}

/**
 * The JSON-RPC result for one decision.
 *
 * ACP's permission outcome is `{outcome:'selected', optionId}` or
 * `{outcome:'cancelled'}`. The measured 1.5.25 agent offers both options for
 * every request, so the selected arm is the one production takes; `cancelled`
 * is the honest answer when the agent offered nothing this bridge knows how to
 * select.
 */
export function buildAgyPermissionResult(
  request: AgyAcpPermissionRequest,
  action: AgyPermissionAction,
): AnyRecord {
  const optionId = agyPermissionOptionId(request, action);
  if (!optionId) {
    return { outcome: { outcome: 'cancelled' } };
  }
  return { outcome: { outcome: 'selected', optionId } };
}

/* -------------------------------------------------------------------------- */
/* Broker                                                                     */
/* -------------------------------------------------------------------------- */

/** One request the client has been asked about and has not answered yet. */
export type PendingAgyPermission = {
  requestId: string;
  rpcId: number | string;
  toolCallId: string | null;
  toolName: string;
  appSessionId: string;
  startedAt: number;
};

/** How one request was settled. */
export type ResolvedAgyPermission = {
  requestId: string;
  rpcId: number | string;
  toolCallId: string | null;
  toolName: string;
  appSessionId: string;
  action: AgyPermissionAction;
  decidedBy: 'client' | 'unattended' | 'timeout' | 'cancelled';
  decidedAt: number;
};

export type AgyPermissionBrokerDeps = {
  /** The app session a provider-native ACP session id belongs to. */
  resolveAppSession(providerSessionId: string | undefined, hostId: string): string | null;
  /** The writer the session's turn in flight delivers frames on, or null. */
  writerFor(appSessionId: string): ProviderRuntimeWriter | null;
  /** Browsers connected right now; 0 means nobody can answer. */
  connectedClientCount(): number;
  /** Client wait ceiling; defaults to the shared TOOL_APPROVAL_TIMEOUT_MS. */
  approvalTimeoutMs?: number;
  /** The shared pending registry; injectable for an isolated test owner. */
  approvalRequests?: ApprovalRequestsService;
};

/** The resolution function one request's answer is written through. */
export type AgyPermissionResponder = (result: AnyRecord) => void;

/** How many resolutions one session keeps readable. */
const MAX_RECORDED_RESOLUTIONS = 50;

export class AgyPermissionBroker {
  private readonly deps: AgyPermissionBrokerDeps;
  private readonly approvalRequests: ApprovalRequestsService;
  private readonly approvalTimeoutMs: number;
  /** Outstanding requests, keyed by app session. */
  private readonly pendingBySession = new Map<string, Map<string, PendingAgyPermission>>();
  /** Settled requests, per session, newest last. */
  private readonly resolvedBySession = new Map<string, ResolvedAgyPermission[]>();
  /** `action_required` events emitted per session, in order. */
  private readonly notifications = new Map<string, AnyRecord[]>();
  /** In-flight request ids, keyed by `<hostId>:<rpcId>` so a duplicate frame is not a second card. */
  private readonly rpcKeys = new Set<string>();
  /** The wait each pending request is parked on, so a close can settle it. */
  private readonly settles = new Map<string, { requestId: string; done: Promise<void> }>();

  constructor(deps: AgyPermissionBrokerDeps) {
    this.deps = deps;
    this.approvalRequests = deps.approvalRequests ?? sharedApprovalRequests;
    this.approvalTimeoutMs = deps.approvalTimeoutMs ?? TOOL_APPROVAL_TIMEOUT_MS;
  }

  /** The session's outstanding requests, in arrival order. */
  pendingFor(appSessionId: string): PendingAgyPermission[] {
    return [...(this.pendingBySession.get(appSessionId)?.values() ?? [])];
  }

  /** Every session's outstanding requests, in arrival order. */
  allPending(): PendingAgyPermission[] {
    return [...this.pendingBySession.values()].flatMap((session) => [...session.values()]);
  }

  /** The session's settled requests, oldest first. */
  resolvedFor(appSessionId: string): ResolvedAgyPermission[] {
    return [...(this.resolvedBySession.get(appSessionId) ?? [])];
  }

  /** The `action_required` events emitted for the session, in order. */
  notificationsFor(appSessionId: string): AnyRecord[] {
    return [...(this.notifications.get(appSessionId) ?? [])];
  }

  /**
   * Answers one `session/request_permission`.
   *
   * Attended requests arm a shared-approval wait and answer when the client
   * decides; unattended requests (no writer, or no connected browser) are
   * denied synchronously with a notification, so the agent never parks on a
   * card nobody can see. The answer is written exactly once.
   */
  handlePermissionRequest(
    hostId: string,
    rpcId: number | string,
    request: AgyAcpPermissionRequest,
    respond: AgyPermissionResponder,
  ): void {
    const rpcKey = `${hostId}:${String(rpcId)}`;
    if (this.rpcKeys.has(rpcKey)) {
      // A repeated frame for the same JSON-RPC id is the same question, not a
      // second approval card. The first answer settles it.
      return;
    }
    this.rpcKeys.add(rpcKey);

    const appSessionId = this.deps.resolveAppSession(request.sessionId, hostId);
    const toolName = agyPermissionToolName(request);
    const toolCallId = agyPermissionToolCallId(request);
    const requestId = crypto.randomUUID();
    const writer = appSessionId ? this.deps.writerFor(appSessionId) : null;

    if (!appSessionId || !writer || this.deps.connectedClientCount() <= 0) {
      const sessionId = appSessionId ?? null;
      this.recordResolved(requestId, rpcId, toolCallId, toolName, sessionId, 'deny', 'unattended');
      if (sessionId) {
        this.recordNotification(sessionId, createNotificationEvent({
          provider: PROVIDER,
          sessionId,
          kind: 'action_required',
          code: 'permission.unattended_refused',
          meta: { toolName, toolCallId, reason: 'unattended' },
          severity: 'warning',
          requiresUserAction: true,
          dedupeKey: `agy:permission:unattended:${sessionId}:${requestId}`,
        } as unknown as Parameters<typeof createNotificationEvent>[0]));
      }
      this.rpcKeys.delete(rpcKey);
      this.answer(respond, request, 'deny');
      return;
    }

    const pending: PendingAgyPermission = {
      requestId,
      rpcId,
      toolCallId,
      toolName,
      appSessionId,
      startedAt: Date.now(),
    };
    const sessionPending = this.pendingBySession.get(appSessionId)
      ?? new Map<string, PendingAgyPermission>();
    this.pendingBySession.set(appSessionId, sessionPending);
    sessionPending.set(requestId, pending);

    const wait = this.awaitDecision({
      request,
      respond,
      appSessionId,
      requestId,
      rpcId,
      toolCallId,
      toolName,
      writer,
    });
    this.settles.set(requestId, { requestId, done: wait });
    void wait.finally(() => {
      this.settles.delete(requestId);
      this.rpcKeys.delete(rpcKey);
      sessionPending.delete(requestId);
      if (sessionPending.size === 0) {
        this.pendingBySession.delete(appSessionId);
      }
    });
  }

  /**
   * Settles every request the session still has with the cancel/deny shape and
   * waits for each answer to be written.
   *
   * `requestClientToolDecision` resolves on this settle and the frame is written
   * in its continuation, so awaiting the recorded waits is what makes "drained"
   * observable instead of a race with a microtask.
   */
  async settleSession(appSessionId: string): Promise<void> {
    const pending = this.pendingBySession.get(appSessionId);
    if (!pending || pending.size === 0) {
      return;
    }
    const records = [...pending.values()];
    for (const record of records) {
      this.approvalRequests.resolveToolApproval(record.requestId, { cancelled: true });
    }
    const waits = records
      .map((record) => this.settles.get(record.requestId)?.done)
      .filter((done): done is Promise<void> => Boolean(done));
    await Promise.allSettled(waits);
    this.pendingBySession.delete(appSessionId);
  }

  /** Settles every session's requests; the process is going away. */
  async settleAll(): Promise<void> {
    await Promise.allSettled(
      [...this.pendingBySession.keys()].map((sessionId) => this.settleSession(sessionId)),
    );
  }

  /** Asks the client and maps its answer back onto the protocol. */
  private async awaitDecision(input: {
    request: AgyAcpPermissionRequest;
    respond: AgyPermissionResponder;
    appSessionId: string;
    requestId: string;
    rpcId: number | string;
    toolCallId: string | null;
    toolName: string;
    writer: ProviderRuntimeWriter;
  }): Promise<void> {
    const {
      request,
      respond,
      appSessionId,
      requestId,
      rpcId,
      toolCallId,
      toolName,
      writer,
    } = input;

    let decision: AnyRecord | null = null;
    try {
      decision = await this.approvalRequests.requestClientToolDecision({
        provider: PROVIDER,
        toolName,
        input: agyPermissionInput(request),
        // Every permission request is a human decision; the explicit deadline is
        // what keeps "connected but silent" bounded rather than unbounded.
        requiresInteraction: true,
        requestId,
        ws: writer,
        emitNotification: (event) => this.recordNotification(appSessionId, event),
        sessionId: appSessionId,
        sessionSummary: null,
        timeoutMs: this.approvalTimeoutMs,
      });
    } catch {
      // A write that failed (the browser went away mid-answer) is a refusal, not
      // a hang.
      decision = null;
    }

    const allowed = decision?.allow === true && decision?.cancelled !== true;
    const action: AgyPermissionAction = allowed ? 'allow' : 'deny';
    const decidedBy = decision === null
      ? 'timeout'
      : decision.cancelled === true
        ? 'cancelled'
        : 'client';
    this.recordResolved(
      requestId,
      rpcId,
      toolCallId,
      toolName,
      appSessionId,
      action,
      decidedBy,
    );
    this.answer(respond, request, action);
  }

  /** Writes the JSON-RPC answer; a frame that cannot be written is not retried. */
  private answer(
    respond: AgyPermissionResponder,
    request: AgyAcpPermissionRequest,
    action: AgyPermissionAction,
  ): void {
    try {
      respond(buildAgyPermissionResult(request, action));
    } catch {
      // The connection closed between the decision and the write. The turn's
      // close path is the terminal answer; retrying on a dead socket is noise.
    }
  }

  /** Records one settlement so "no pending" and "was resolved" are both readable. */
  private recordResolved(
    requestId: string,
    rpcId: number | string,
    toolCallId: string | null,
    toolName: string,
    appSessionId: string | null,
    action: AgyPermissionAction,
    decidedBy: ResolvedAgyPermission['decidedBy'],
  ): void {
    if (!appSessionId) {
      return;
    }
    const record: ResolvedAgyPermission = {
      requestId,
      rpcId,
      toolCallId,
      toolName,
      appSessionId,
      action,
      decidedBy,
      decidedAt: Date.now(),
    };
    const records = this.resolvedBySession.get(appSessionId) ?? [];
    records.push(record);
    while (records.length > MAX_RECORDED_RESOLUTIONS) {
      records.shift();
    }
    this.resolvedBySession.set(appSessionId, records);
  }

  /** Records one notification and hands it to the user-notification channels. */
  private recordNotification(appSessionId: string, event: AnyRecord): void {
    const recorded = this.notifications.get(appSessionId) ?? [];
    recorded.push(event);
    this.notifications.set(appSessionId, recorded);
    const writer = this.deps.writerFor(appSessionId);
    notifyUserIfEnabled({ userId: writer?.userId ?? null, event });
  }
}

/** Builds one broker; the driver owns it for the life of the instance. */
export function createAgyPermissionBroker(deps: AgyPermissionBrokerDeps): AgyPermissionBroker {
  return new AgyPermissionBroker(deps);
}
