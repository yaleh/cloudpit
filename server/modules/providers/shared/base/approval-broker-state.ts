/**
 * The approval broker's state store: the mutable per-session maps the broker
 * flow reads and writes, behind one lifecycle owner.
 *
 * The flow (`./approval-broker.js`) decides WHEN something is pending, settled
 * or announced; this store owns WHERE that lives and how much is retained. It
 * is a pure in-memory store — no clock, no wire, no notification delivery — so
 * a criterion can read it directly and the flow can be reasoned about without
 * the maps in view. Consumed by that flow only.
 */
import type { AnyRecord } from '@/shared/types.js';

import type { PendingApproval, ResolvedApproval } from './approval-broker.contract.js';

/** The commands the flow and its adapters use; everything else stays private. */
export type ApprovalBrokerState<Action extends string> = {
  readonly retainedLimit: number;
  claimRpcKey(rpcKey: string | null): boolean;
  releaseRpcKey(rpcKey: string | null): void;
  park(pending: PendingApproval): void;
  unpark(pending: PendingApproval): void;
  rememberWait(requestId: string, done: Promise<void>): void;
  waitFor(requestId: string): Promise<void> | undefined;
  forgetWait(requestId: string): void;
  pendingFor(appSessionId: string): PendingApproval[];
  allPending(): PendingApproval[];
  pendingCountFor(appSessionId: string): number;
  pendingSessionIds(): string[];
  resolvedFor(appSessionId: string): ResolvedApproval<Action>[];
  sessionsWithActivity(): string[];
  notificationsFor(appSessionId: string): AnyRecord[];
  recordResolved(record: ResolvedApproval<Action>): void;
  recordNotification(appSessionId: string, event: AnyRecord): void;
  clearPendingSession(appSessionId: string): void;
};

/** The one owner of those maps; constructed by the broker factory. */
class ApprovalBrokerStateOwner<Action extends string> implements ApprovalBrokerState<Action> {
  private readonly pendingBySession = new Map<string, Map<string, PendingApproval>>();
  private readonly resolvedBySession = new Map<string, ResolvedApproval<Action>[]>();
  private readonly notifications = new Map<string, AnyRecord[]>();
  /** In-flight dedupe keys; a repeated frame is not a second card. */
  private readonly rpcKeys = new Set<string>();
  /** The wait each pending request is parked on, so a close can settle it. */
  private readonly settles = new Map<string, { requestId: string; done: Promise<void> }>();
  readonly retainedLimit: number;

  constructor(retainedLimit: number) {
    this.retainedLimit = retainedLimit;
  }

  /** Reserves a dedupe key; false means this frame is the same question again. */
  claimRpcKey(rpcKey: string | null): boolean {
    if (rpcKey === null) return true;
    if (this.rpcKeys.has(rpcKey)) return false;
    this.rpcKeys.add(rpcKey);
    return true;
  }

  releaseRpcKey(rpcKey: string | null): void {
    if (rpcKey !== null) this.rpcKeys.delete(rpcKey);
  }

  park(pending: PendingApproval): void {
    const sessionPending = this.pendingBySession.get(pending.appSessionId)
      ?? new Map<string, PendingApproval>();
    this.pendingBySession.set(pending.appSessionId, sessionPending);
    sessionPending.set(pending.requestId, pending);
  }

  unpark(pending: PendingApproval): void {
    const sessionPending = this.pendingBySession.get(pending.appSessionId);
    if (!sessionPending) return;
    sessionPending.delete(pending.requestId);
    if (sessionPending.size === 0) this.pendingBySession.delete(pending.appSessionId);
  }

  rememberWait(requestId: string, done: Promise<void>): void {
    this.settles.set(requestId, { requestId, done });
  }

  waitFor(requestId: string): Promise<void> | undefined {
    return this.settles.get(requestId)?.done;
  }

  forgetWait(requestId: string): void {
    this.settles.delete(requestId);
  }

  pendingFor(appSessionId: string): PendingApproval[] {
    return [...(this.pendingBySession.get(appSessionId)?.values() ?? [])];
  }

  allPending(): PendingApproval[] {
    return [...this.pendingBySession.values()].flatMap((session) => [...session.values()]);
  }

  pendingCountFor(appSessionId: string): number {
    return this.pendingBySession.get(appSessionId)?.size ?? 0;
  }

  pendingSessionIds(): string[] {
    return [...this.pendingBySession.keys()];
  }

  resolvedFor(appSessionId: string): ResolvedApproval<Action>[] {
    return [...(this.resolvedBySession.get(appSessionId) ?? [])];
  }

  sessionsWithActivity(): string[] {
    return [...new Set([...this.pendingBySession.keys(), ...this.resolvedBySession.keys()])].sort();
  }

  notificationsFor(appSessionId: string): AnyRecord[] {
    return [...(this.notifications.get(appSessionId) ?? [])];
  }

  recordResolved(record: ResolvedApproval<Action>): void {
    const records = this.resolvedBySession.get(record.appSessionId) ?? [];
    records.push(record);
    while (records.length > this.retainedLimit) {
      records.shift();
    }
    this.resolvedBySession.set(record.appSessionId, records);
  }

  recordNotification(appSessionId: string, event: AnyRecord): void {
    const recorded = this.notifications.get(appSessionId) ?? [];
    recorded.push(event);
    this.notifications.set(appSessionId, recorded);
  }

  clearPendingSession(appSessionId: string): void {
    this.pendingBySession.delete(appSessionId);
  }
}

/** Builds one state store with a bounded settled window. */
export function createApprovalBrokerState<Action extends string>(
  retainedLimit: number,
): ApprovalBrokerState<Action> {
  return new ApprovalBrokerStateOwner<Action>(retainedLimit);
}
