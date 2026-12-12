import crypto from 'node:crypto';

import { createNotificationEvent, notifyUserIfEnabled } from '@/modules/notifications/index.js';
import {
  approvalRequests as sharedApprovalRequests,
  TOOL_APPROVAL_TIMEOUT_MS,
  type ApprovalRequestsService,
} from '@/modules/providers/shared/base/approval-requests.service.js';
import { isRecord } from '@/shared/utils.js';
import type { AnyRecord, ProviderRuntimeWriter } from '@/shared/types.js';

import {
  buildDshPermissionCancelledResult,
  buildDshPermissionResult,
  dshPermissionInput,
  dshPermissionOptionId,
  dshPermissionOptionIds,
  dshPermissionToolCallId,
  dshPermissionToolName,
  type DshAcpPermissionRequest,
  type DshPermissionAction,
} from './permission-bridge.js';

/**
 * The DSH ACP permission bridge: routes one `session/request_permission` onto
 * the existing shared approval protocol (the same pending registry, websocket
 * frames and notification channels Cloudpit already uses for Claude, Codex,
 * agy and CodeBuddy).
 *
 * The bridge never invents a decision:
 *
 *   · an attended request arms a bounded wait and answers with the option id
 *     the REQUEST offered (allow-once / reject-once, verbatim);
 *   · an unattended request (no app session, no turn writer, no connected
 *     browser) is refused synchronously as `reject`, with an audit notification;
 *   · a connected-but-silent client resolves as a `timeout` refusal, and a
 *     turn/session close resolves as `cancel`.
 *
 * Those four outcomes are recorded apart (`outcome` + `decidedBy`) so a person's
 * explicit reject is never reported as a cancellation, and a timeout is never
 * reported as a rejection. The process is untouched by a refusal: the next
 * prompt runs on the same child.
 *
 * The payload recorded for the card is redacted in `permission-bridge.ts`
 * before it reaches this module, so neither the frames nor the notifications
 * nor the resolution records can carry a credential.
 */

const PROVIDER = 'dsh' as const;

/** How a request was actually settled, independent of the ACP reply shape. */
export type DshPermissionOutcome = 'allow' | 'reject' | 'cancel' | 'timeout' | 'unattended';

/** Which path settled it; `client` is the only one a person drove. */
export type DshPermissionDecidedBy = 'client' | 'unattended' | 'timeout' | 'cancelled';

/** One request the client has been asked about and has not answered yet. */
export type PendingDshPermission = {
  requestId: string;
  rpcId: number | string;
  toolCallId: string | null;
  toolName: string;
  appSessionId: string;
  /** The option ids the agent offered, verbatim and in wire order. */
  optionIds: string[];
  startedAt: number;
};

/** How one request was settled. */
export type ResolvedDshPermission = {
  requestId: string;
  rpcId: number | string;
  toolCallId: string | null;
  toolName: string;
  appSessionId: string;
  /** The once-action answered (reject is also the reply for timeout/unattended). */
  action: DshPermissionAction;
  outcome: DshPermissionOutcome;
  decidedBy: DshPermissionDecidedBy;
  optionIds: string[];
  /** The option id echoed to the agent, or null when the answer was `cancelled`. */
  selectedOptionId: string | null;
  decidedAt: number;
};

export type DshPermissionBridgeDeps = {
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
  /**
   * Called after every settlement with the record and the writer the request
   * arrived under, so the driver can publish a provider event that distinguishes
   * allow/reject/cancel/timeout without this module knowing the event vocabulary.
   */
  onResolved?(event: {
    appSessionId: string;
    record: ResolvedDshPermission;
    writer: ProviderRuntimeWriter | null;
  }): void;
};

/** The resolution function one request's answer is written through. */
export type DshPermissionResponder = (result: AnyRecord) => void;

/** How many resolutions one session keeps readable. */
const MAX_RECORDED_RESOLUTIONS = 50;

export class DshPermissionBridge {
  private readonly deps: DshPermissionBridgeDeps;
  private readonly approvalRequests: ApprovalRequestsService;
  private readonly approvalTimeoutMs: number;
  /** Outstanding requests, keyed by app session. */
  private readonly pendingBySession = new Map<string, Map<string, PendingDshPermission>>();
  /** Settled requests, per session, newest last. */
  private readonly resolvedBySession = new Map<string, ResolvedDshPermission[]>();
  /** `action_required` events emitted per session, in order. */
  private readonly notifications = new Map<string, AnyRecord[]>();
  /** In-flight request ids, keyed by `<hostId>:<rpcId>` so a duplicate frame is not a second card. */
  private readonly rpcKeys = new Set<string>();
  /** The wait each pending request is parked on, so a close can settle it. */
  private readonly settles = new Map<string, { requestId: string; done: Promise<void> }>();

  constructor(deps: DshPermissionBridgeDeps) {
    this.deps = deps;
    this.approvalRequests = deps.approvalRequests ?? sharedApprovalRequests;
    this.approvalTimeoutMs = deps.approvalTimeoutMs ?? TOOL_APPROVAL_TIMEOUT_MS;
  }

  /** The session's outstanding requests, in arrival order. */
  pendingFor(appSessionId: string): PendingDshPermission[] {
    return [...(this.pendingBySession.get(appSessionId)?.values() ?? [])];
  }

  /** Every session's outstanding requests, in arrival order. */
  allPending(): PendingDshPermission[] {
    return [...this.pendingBySession.values()].flatMap((session) => [...session.values()]);
  }

  /** The session's settled requests, oldest first. */
  resolvedFor(appSessionId: string): ResolvedDshPermission[] {
    return [...(this.resolvedBySession.get(appSessionId) ?? [])];
  }

  /** The newest settlement of one outcome, or null. */
  lastResolvedFor(appSessionId: string, outcome?: DshPermissionOutcome): ResolvedDshPermission | null {
    const records = this.resolvedBySession.get(appSessionId) ?? [];
    for (let index = records.length - 1; index >= 0; index -= 1) {
      if (outcome === undefined || records[index].outcome === outcome) {
        return records[index];
      }
    }
    return null;
  }

  /** The `action_required` events emitted for the session, in order. */
  notificationsFor(appSessionId: string): AnyRecord[] {
    return [...(this.notifications.get(appSessionId) ?? [])];
  }

  /**
   * Answers one `session/request_permission`.
   *
   * Attended requests arm a shared-approval wait; unattended requests are
   * refused synchronously. The answer is written exactly once.
   */
  handlePermissionRequest(
    hostId: string,
    rpcId: number | string,
    request: DshAcpPermissionRequest,
    respond: DshPermissionResponder,
  ): void {
    const rpcKey = `${hostId}:${String(rpcId)}`;
    if (this.rpcKeys.has(rpcKey)) {
      // A repeated frame for the same JSON-RPC id is the same question, not a
      // second approval card. The first answer settles it.
      return;
    }
    this.rpcKeys.add(rpcKey);

    const appSessionId = this.deps.resolveAppSession(request.sessionId, hostId);
    const toolName = dshPermissionToolName(request);
    const toolCallId = dshPermissionToolCallId(request);
    const optionIds = dshPermissionOptionIds(request);
    const requestId = crypto.randomUUID();
    const writer = appSessionId ? this.deps.writerFor(appSessionId) : null;

    if (!appSessionId || !writer || this.deps.connectedClientCount() <= 0) {
      const sessionId = appSessionId ?? null;
      const record = this.recordResolved({
        requestId,
        rpcId,
        toolCallId,
        toolName,
        appSessionId: sessionId,
        action: 'reject',
        outcome: 'unattended',
        decidedBy: 'unattended',
        request,
      });
      if (sessionId) {
        this.recordNotification(sessionId, createNotificationEvent({
          provider: PROVIDER,
          sessionId,
          kind: 'action_required',
          code: 'permission.unattended_refused',
          meta: { toolName, toolCallId, reason: 'unattended' },
          severity: 'warning',
          requiresUserAction: true,
          dedupeKey: `dsh:permission:unattended:${sessionId}:${requestId}`,
        } as unknown as Parameters<typeof createNotificationEvent>[0]));
      }
      this.rpcKeys.delete(rpcKey);
      this.answer(respond, request, 'reject');
      this.deliverResolved(sessionId, record, writer);
      return;
    }

    const pending: PendingDshPermission = {
      requestId,
      rpcId,
      toolCallId,
      toolName,
      appSessionId,
      optionIds,
      startedAt: Date.now(),
    };
    const sessionPending = this.pendingBySession.get(appSessionId)
      ?? new Map<string, PendingDshPermission>();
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
   * Settles every request the session still has as a cancellation and waits for
   * each answer to be written, so "drained" is observable rather than a race.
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
    request: DshAcpPermissionRequest;
    respond: DshPermissionResponder;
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

    const permissionOptions = (Array.isArray(request.options) ? request.options : [])
      .filter((option): option is Record<string, unknown> => isRecord(option))
      .map((option) => ({
        optionId: typeof option.optionId === 'string' ? option.optionId : null,
        name: typeof option.name === 'string' ? option.name : null,
        kind: typeof option.kind === 'string' ? option.kind : null,
      }));

    let decision: AnyRecord | null = null;
    try {
      decision = await this.approvalRequests.requestClientToolDecision({
        provider: PROVIDER,
        toolName,
        // The card and the audit trail carry the redacted tool input plus the
        // exact options the agent offered; nothing else from the request.
        input: {
          toolCallId,
          toolName,
          toolInput: dshPermissionInput(request),
          permissionOptions,
        },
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

    const cancelled = decision?.cancelled === true;
    const timedOut = decision === null;
    const allowed = decision?.allow === true && !cancelled;
    const outcome: DshPermissionOutcome = timedOut
      ? 'timeout'
      : cancelled
        ? 'cancel'
        : allowed
          ? 'allow'
          : 'reject';
    const action: DshPermissionAction = allowed ? 'allow' : 'reject';
    const decidedBy: DshPermissionDecidedBy = timedOut
      ? 'timeout'
      : cancelled
        ? 'cancelled'
        : 'client';

    const record = this.recordResolved({
      requestId,
      rpcId,
      toolCallId,
      toolName,
      appSessionId,
      action,
      outcome,
      decidedBy,
      request,
    });
    this.answer(respond, request, allowed ? 'allow' : 'reject', cancelled);
    this.deliverResolved(appSessionId, record, writer);
  }

  /** Writes the JSON-RPC answer; a frame that cannot be written is not retried. */
  private answer(
    respond: DshPermissionResponder,
    request: DshAcpPermissionRequest,
    action: DshPermissionAction,
    cancelled = false,
  ): void {
    try {
      respond(cancelled ? buildDshPermissionCancelledResult() : buildDshPermissionResult(request, action));
    } catch {
      // The connection closed between the decision and the write. The turn's
      // close path is the terminal answer; retrying on a dead socket is noise.
    }
  }

  /** Records one settlement so "no pending" and "was resolved" are both readable. */
  private recordResolved(input: {
    requestId: string;
    rpcId: number | string;
    toolCallId: string | null;
    toolName: string;
    appSessionId: string | null;
    action: DshPermissionAction;
    outcome: DshPermissionOutcome;
    decidedBy: DshPermissionDecidedBy;
    request: DshAcpPermissionRequest;
  }): ResolvedDshPermission | null {
    const { appSessionId } = input;
    if (!appSessionId) {
      return null;
    }
    const record: ResolvedDshPermission = {
      requestId: input.requestId,
      rpcId: input.rpcId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      appSessionId,
      action: input.action,
      outcome: input.outcome,
      decidedBy: input.decidedBy,
      optionIds: dshPermissionOptionIds(input.request),
      selectedOptionId: input.outcome === 'cancel'
        ? null
        : dshPermissionOptionId(input.request, input.action),
      decidedAt: Date.now(),
    };
    const records = this.resolvedBySession.get(appSessionId) ?? [];
    records.push(record);
    while (records.length > MAX_RECORDED_RESOLUTIONS) {
      records.shift();
    }
    this.resolvedBySession.set(appSessionId, records);
    return record;
  }

  /** Publishes one settlement to the driver's provider-event writer, when there is one. */
  private deliverResolved(
    appSessionId: string | null,
    record: ResolvedDshPermission | null,
    writer: ProviderRuntimeWriter | null,
  ): void {
    if (!appSessionId || !record) return;
    try {
      this.deps.onResolved?.({ appSessionId, record, writer });
    } catch {
      // Publishing an event must never break the answer path.
    }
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

/** Builds one bridge; the driver owns it for the life of the instance. */
export function createDshPermissionBridge(deps: DshPermissionBridgeDeps): DshPermissionBridge {
  return new DshPermissionBridge(deps);
}
