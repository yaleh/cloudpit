/**
 * The provider-neutral approval broker: one owner of the per-session approval
 * state machine three resident providers used to copy.
 *
 * The client protocol itself (a `permission_request` frame, an
 * `action_required` notification, a bounded wait, then `permission_resolved`)
 * is `./approval-requests.service.js`. This module owns what sat on top of it
 * in each provider: the request flow plus the two guarantees callers depend on
 * — a duplicate frame is not a second card, and no request is left unanswered
 * (nobody connected is refused at once; a connected-but-silent client times out
 * as a refusal). The mutable maps themselves are `./approval-broker-state.js`.
 *
 * Differences between protocols are a strategy object
 * (`./approval-broker.contract.js`), injected by the provider adapter; this
 * file contains no provider id. Consumed by the CodeBuddy, agy and Codex
 * adapters and their tests.
 */
import crypto from 'node:crypto';

import { notifyUserIfEnabled } from '@/modules/notifications/index.js';
import type { AnyRecord } from '@/shared/types.js';

import {
  approvalRequests as sharedApprovalRequests,
  TOOL_APPROVAL_TIMEOUT_MS,
} from './approval-requests.service.js';
import {
  createApprovalBrokerState,
  type ApprovalBrokerState,
} from './approval-broker-state.js';
import type {
  ApprovalBrokerDeps,
  ApprovalHandleInput,
  ApprovalSettlement,
  ApprovalStrategy,
  PendingApproval,
  ResolvedApproval,
} from './approval-broker.contract.js';

export type {
  ApprovalBrokerDeps,
  ApprovalHandleInput,
  ApprovalPolicyAnswer,
  ApprovalSettlement,
  ApprovalStrategy,
  PendingApproval,
  ResolvedApproval,
} from './approval-broker.contract.js';

/** How many settled requests one session keeps readable by default. */
const MAX_RECORDED_RESOLUTIONS = 50;

/** The commands one broker instance exposes; state is reachable only through these. */
export type ApprovalBroker<Request, Action extends string> = {
  /** The fixed capacity of the settled window the reads describe. */
  readonly retainedLimit: number;
  /** The session's outstanding requests, in arrival order. */
  pendingFor(appSessionId: string): PendingApproval[];
  /** Every session's outstanding requests, in arrival order. */
  allPending(): PendingApproval[];
  /** The session's live pending count, without copying the records. */
  pendingCountFor(appSessionId: string): number;
  /** The session's settled requests, oldest first. */
  resolvedFor(appSessionId: string): ResolvedApproval<Action>[];
  /** Every session with pending or settled activity, sorted. */
  sessionsWithActivity(): string[];
  /** The events recorded for the session, in order. */
  notificationsFor(appSessionId: string): AnyRecord[];
  /** Answers one request: policy, unattended refusal, or a bounded client wait. */
  handle(input: ApprovalHandleInput<Request>): void;
  /** Settles every request the session still has and waits for each answer. */
  settleSession(appSessionId: string): Promise<void>;
  /** Settles every session's requests; the process is going away. */
  settleAll(): Promise<void>;
};

/** The one owner; constructed through {@link createApprovalBroker}. */
class ApprovalBrokerOwner<Request, Action extends string>
implements ApprovalBroker<Request, Action> {
  private readonly strategy: ApprovalStrategy<Request, Action>;
  private readonly deps: ApprovalBrokerDeps;
  private readonly state: ApprovalBrokerState<Action>;
  readonly retainedLimit: number;

  constructor(strategy: ApprovalStrategy<Request, Action>, deps: ApprovalBrokerDeps) {
    this.strategy = strategy;
    this.deps = deps;
    const retained = deps.maxRecordedResolutions ?? MAX_RECORDED_RESOLUTIONS;
    if (!Number.isInteger(retained) || retained < 1) {
      throw new RangeError(`maxRecordedResolutions must be a positive integer, got ${retained}`);
    }
    this.state = createApprovalBrokerState<Action>(retained);
    this.retainedLimit = retained;
  }

  private get approvalRequests() {
    return this.deps.approvalRequests ?? sharedApprovalRequests;
  }

  private get approvalTimeoutMs(): number {
    return this.deps.approvalTimeoutMs ?? TOOL_APPROVAL_TIMEOUT_MS;
  }

  pendingFor(appSessionId: string): PendingApproval[] {
    return this.state.pendingFor(appSessionId);
  }

  allPending(): PendingApproval[] {
    return this.state.allPending();
  }

  pendingCountFor(appSessionId: string): number {
    return this.state.pendingCountFor(appSessionId);
  }

  resolvedFor(appSessionId: string): ResolvedApproval<Action>[] {
    return this.state.resolvedFor(appSessionId);
  }

  sessionsWithActivity(): string[] {
    return this.state.sessionsWithActivity();
  }

  notificationsFor(appSessionId: string): AnyRecord[] {
    return this.state.notificationsFor(appSessionId);
  }

  handle({ appSessionId, rpcId = null, rpcKey = null, request, respond }: ApprovalHandleInput<Request>): void {
    if (!this.state.claimRpcKey(rpcKey)) {
      // A repeated frame for the same JSON-RPC id is the same question, not a
      // second approval card. The first answer settles it.
      return;
    }
    const requestId = crypto.randomUUID();
    const toolName = this.strategy.toolName(request);
    const toolCallId = this.strategy.toolCallId(request);
    const writer = appSessionId ? this.deps.writerFor(appSessionId) : null;
    const identity = { requestId, rpcId, toolCallId, toolName };

    const policy = this.strategy.decideWithoutAsking?.(request, { appSessionId, writer, requestId }) ?? null;
    if (policy) {
      this.recordResolved(appSessionId, identity, request, policy.action, policy.decidedBy, null);
      if (appSessionId && policy.notification) {
        this.recordNotification(appSessionId, policy.notification);
      }
      this.finish(respond, rpcKey, request, policy.action, policy.decidedBy, null);
      return;
    }

    if (!appSessionId || !writer || this.deps.connectedClientCount() <= 0) {
      this.recordResolved(appSessionId, identity, request, this.strategy.unattendedAction, 'unattended', null);
      if (appSessionId) {
        const event = this.strategy.unattendedNotification?.({
          request, requestId, appSessionId, toolName, toolCallId,
        }) ?? null;
        if (event) this.recordNotification(appSessionId, event);
      }
      this.finish(respond, rpcKey, request, this.strategy.unattendedAction, 'unattended', null);
      return;
    }

    // Attended: park one wait. The answer is written exactly once, after the
    // client decides, the wait times out, or a close settles it.
    const pending: PendingApproval = {
      ...identity,
      appSessionId,
      ...(this.strategy.label ? { label: this.strategy.label(request) } : {}),
      startedAt: Date.now(),
    };
    this.state.park(pending);
    this.strategy.onArmed?.({ request, pending });

    const wait = this.awaitDecision({
      request, respond, appSessionId, requestId, rpcId, toolCallId, toolName, writer,
    });
    this.state.rememberWait(requestId, wait);
    void wait.finally(() => {
      this.state.forgetWait(requestId);
      this.state.releaseRpcKey(rpcKey);
      this.state.unpark(pending);
    });
  }

  async settleSession(appSessionId: string): Promise<void> {
    const records = this.state.pendingFor(appSessionId);
    if (records.length === 0) {
      return;
    }
    for (const record of records) {
      this.approvalRequests.resolveToolApproval(record.requestId, { cancelled: true });
    }
    const waits = records
      .map((record) => this.state.waitFor(record.requestId))
      .filter((done): done is Promise<void> => Boolean(done));
    await Promise.allSettled(waits);
    this.state.clearPendingSession(appSessionId);
  }

  async settleAll(): Promise<void> {
    await Promise.allSettled(
      this.state.pendingSessionIds().map((sessionId) => this.settleSession(sessionId)),
    );
  }

  /** Asks the client and maps its answer back onto the provider protocol. */
  private async awaitDecision(input: {
    request: Request;
    respond: (result: AnyRecord) => void;
    appSessionId: string;
    requestId: string;
    rpcId: number | string | null;
    toolCallId: string | null;
    toolName: string;
    writer: NonNullable<ReturnType<ApprovalBrokerDeps['writerFor']>>;
  }): Promise<void> {
    let decision: AnyRecord | null = null;
    try {
      decision = await this.approvalRequests.requestClientToolDecision({
        provider: this.strategy.provider,
        toolName: input.toolName,
        input: this.strategy.input(input.request),
        // Every permission request is a human decision; the explicit deadline is
        // what keeps "connected but silent" bounded rather than unbounded.
        requiresInteraction: true,
        requestId: input.requestId,
        ws: input.writer,
        emitNotification: (event) => this.recordNotification(input.appSessionId, event),
        sessionId: input.appSessionId,
        sessionSummary: null,
        timeoutMs: this.approvalTimeoutMs,
      });
    } catch {
      // A write that failed (the browser went away mid-answer) is a refusal,
      // not a hang.
      decision = null;
    }
    const { action, decidedBy } = this.classify(decision);
    const identity = {
      requestId: input.requestId,
      rpcId: input.rpcId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
    };
    const resolved = this.recordResolved(
      input.appSessionId, identity, input.request, action, decidedBy, decision,
    );
    if (resolved) {
      this.strategy.onParkedSettled?.({ request: input.request, resolved });
    }
    this.finish(input.respond, null, input.request, action, decidedBy, decision);
  }

  /**
   * The settlement channel for one finished wait.
   *
   * A null decision IS the timeout and an explicit `cancelled` flag IS the
   * abort — both are refusals with their own channel, so a provider can never
   * read "connected but silent" as a person's decision.
   */
  private classify(decision: AnyRecord | null): { action: Action; decidedBy: string } {
    if (decision === null) {
      return { action: this.strategy.timeoutAction, decidedBy: 'timeout' };
    }
    if (decision.cancelled === true) {
      return { action: this.strategy.cancelledAction, decidedBy: 'cancelled' };
    }
    return { action: this.strategy.clientAction(decision), decidedBy: 'client' };
  }

  /** Writes the JSON-RPC answer; a frame that cannot be written is not retried. */
  private finish(
    respond: (result: AnyRecord) => void,
    rpcKey: string | null,
    request: Request,
    action: Action,
    decidedBy: string,
    decision: AnyRecord | null,
  ): void {
    this.state.releaseRpcKey(rpcKey);
    const settlement: ApprovalSettlement<Action> = { action, decidedBy, decision };
    try {
      respond(this.strategy.buildResult(request, settlement));
    } catch {
      // The connection closed between the decision and the write. The turn's
      // close path is the terminal answer; retrying on a dead socket is noise.
    }
  }

  /** Records one settlement so "no pending" and "was resolved" are both readable. */
  private recordResolved(
    appSessionId: string | null,
    identity: { requestId: string; rpcId: number | string | null; toolCallId: string | null; toolName: string },
    request: Request,
    action: Action,
    decidedBy: string,
    decision: AnyRecord | null,
  ): ResolvedApproval<Action> | null {
    if (!appSessionId) {
      return null;
    }
    const record: ResolvedApproval<Action> = {
      ...identity,
      appSessionId,
      action,
      decidedBy,
      decidedAt: Date.now(),
    };
    this.state.recordResolved(record);
    this.strategy.onSettled?.({ request, resolved: record, decision });
    return record;
  }

  /** Records one notification and hands it to the user-notification channels. */
  private recordNotification(appSessionId: string, event: AnyRecord): void {
    this.state.recordNotification(appSessionId, event);
    const writer = this.deps.writerFor(appSessionId);
    notifyUserIfEnabled({ userId: writer?.userId ?? null, event });
  }
}

/** Builds one broker; the provider adapter owns it for the life of the instance. */
export function createApprovalBroker<Request, Action extends string>(
  strategy: ApprovalStrategy<Request, Action>,
  deps: ApprovalBrokerDeps,
): ApprovalBroker<Request, Action> {
  return new ApprovalBrokerOwner(strategy, deps);
}
