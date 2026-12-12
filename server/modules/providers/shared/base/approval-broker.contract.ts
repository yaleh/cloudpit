/**
 * The provider-neutral approval-broker contract: the strategy object a provider
 * supplies and the records the broker owner exposes.
 *
 * WHY IT EXISTS. Three resident providers each rewrote the same per-session
 * state machine — pending map, bounded settled ledger, notification log,
 * in-flight JSON-RPC keys, settle waits — and differed only in their wire
 * tables and a little product policy. The state machine lives once in
 * {@link ./approval-broker.js}; this file states only the data shapes and the
 * injection seam, so a provider adapter carries its protocol vocabulary without
 * the owner learning any provider id. Consumed by that owner, the three
 * provider adapters and the shared criterion.
 */
import type { AnyRecord, LLMProvider, ProviderRuntimeWriter } from '@/shared/types.js';

import type { ApprovalRequestsService } from './approval-requests.service.js';

/** One request the client has been asked about and has not answered yet. */
export type PendingApproval = {
  requestId: string;
  rpcId: number | string | null;
  toolCallId: string | null;
  toolName: string;
  appSessionId: string;
  /** The provider protocol's own request label (an app-server method), when it has one. */
  label?: string;
  startedAt: number;
};

/** How one request was settled; the action is the provider's own vocabulary. */
export type ResolvedApproval<Action extends string> = {
  requestId: string;
  rpcId: number | string | null;
  toolCallId: string | null;
  toolName: string;
  appSessionId: string;
  action: Action;
  /**
   * The settlement channel. The owner states `client`/`timeout`/`cancelled`/
   * `unattended` itself; a strategy may contribute its own channel through
   * {@link ApprovalStrategy.decideWithoutAsking}.
   */
  decidedBy: string;
  decidedAt: number;
};

/** What one settlement answers the agent with. */
export type ApprovalSettlement<Action extends string> = {
  action: Action;
  decidedBy: string;
  /** The client's own decision object, `{cancelled:true}` on abort, or null on timeout. */
  decision: AnyRecord | null;
};

/** An answer the strategy gives without asking anyone, plus the audit event it records. */
export type ApprovalPolicyAnswer<Action extends string> = {
  action: Action;
  decidedBy: string;
  notification?: AnyRecord | null;
};

/**
 * The provider-specific half of one approval broker.
 *
 * The owner implements the state machine (dedupe, pending, bounded ledger,
 * notifications, unattended refusal, bounded wait, settle-drain). A strategy
 * supplies only what differs: tool-name/input extraction, the wire result, the
 * action each decision maps to, and optional policy/parked hooks. No method may
 * branch on a provider id — the adapter that owns the strategy already knows
 * which provider it is.
 */
export type ApprovalStrategy<Request, Action extends string> = {
  /** The provider id the client frame is tagged with. */
  provider: LLMProvider;
  /** The tool label the permission frame and notification carry. */
  toolName(request: Request): string;
  toolCallId(request: Request): string | null;
  /** What the agent would do, shown in the approval card. */
  input(request: Request): unknown;
  /** An extra local label for the pending record (defaults to none). */
  label?(request: Request): string;
  /** The action nobody is connected to answer gets. */
  unattendedAction: Action;
  /** The action a timeout gets; a timeout is always a refusal, never a hang. */
  timeoutAction: Action;
  /** The action an aborted wait gets. */
  cancelledAction: Action;
  /** The action a client's own decision maps to. */
  clientAction(decision: AnyRecord): Action;
  /** The JSON-RPC result the provider's wire protocol expects. */
  buildResult(request: Request, settlement: ApprovalSettlement<Action>): AnyRecord;
  /**
   * An answer the broker can give without waking anyone (a product policy).
   * Returning null leaves the request on the ordinary attended/unattended path.
   */
  decideWithoutAsking?(
    request: Request,
    context: { appSessionId: string | null; writer: ProviderRuntimeWriter | null; requestId: string },
  ): ApprovalPolicyAnswer<Action> | null;
  /** The notification an unattended refusal records, when the provider wants one. */
  unattendedNotification?(args: {
    request: Request;
    requestId: string;
    appSessionId: string;
    toolName: string;
    toolCallId: string | null;
  }): AnyRecord | null;
  /** An extra local fact recorded when a request parks (e.g. a blocked-session row). */
  onArmed?(args: { request: Request; pending: PendingApproval }): void;
  /** An extra local fact recorded on EVERY settlement (including unattended/policy). */
  onSettled?(args: { request: Request; resolved: ResolvedApproval<Action>; decision: AnyRecord | null }): void;
  /** An extra local fact recorded when a PARKED request settles (its arm is withdrawn). */
  onParkedSettled?(args: { request: Request; resolved: ResolvedApproval<Action> }): void;
};

/** The driver-side facts the broker owner cannot know itself. */
export type ApprovalBrokerDeps = {
  /** The writer the session's turn in flight delivers frames on, or null. */
  writerFor(appSessionId: string): ProviderRuntimeWriter | null;
  /** Browsers connected right now; 0 means nobody can answer. */
  connectedClientCount(): number;
  /** Client wait ceiling; defaults to the shared `TOOL_APPROVAL_TIMEOUT_MS`. */
  approvalTimeoutMs?: number;
  /** The shared pending registry; injectable for an isolated test owner. */
  approvalRequests?: ApprovalRequestsService;
  /** Settled records one session keeps readable; defaults to 50. */
  maxRecordedResolutions?: number;
};

/** One request handed to the owner, already routed by its provider adapter. */
export type ApprovalHandleInput<Request> = {
  /** The app session the provider-native request belongs to, or null when nobody owns it. */
  appSessionId: string | null;
  /** The JSON-RPC id this request answers, kept on the record. */
  rpcId?: number | string | null;
  /** A dedupe key for the provider's frame id; a repeat is the same question, not a second card. */
  rpcKey?: string | null;
  request: Request;
  respond(result: AnyRecord): void;
};
