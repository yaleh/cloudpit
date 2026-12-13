/**
 * The agy ACP permission bridge: maps one `session/request_permission` onto the
 * shared approval-request protocol the other resident providers already speak.
 *
 * Measured on agy 1.5.25 (`docs/proposals/agy-provider-integration.md` §2.5):
 * the agent asks with a `toolCall` and exactly two `options` — `allow`
 * (`allow_once`) and `deny` (`reject_once`) — and the client answers with
 * `{outcome:{outcome:'selected',optionId}}`. This module owns that wire mapping
 * plus the strategy agy injects into the shared approval broker, which holds
 * the per-session pending/resolved/notification state and the no-hang guarantee.
 *
 * The client protocol itself (a `permission_request` frame, an `action_required`
 * notification, a bounded wait, then `permission_resolved`) is the shared
 * `approval-requests.service.ts`. A request is NEVER left unanswered:
 * unattended requests are denied synchronously, and an answer the client never
 * gives is a timeout — which is a deny, not a hang.
 */
import { createNotificationEvent } from '@/modules/notifications/index.js';
import {
  createApprovalBroker,
  type ApprovalBroker,
  type PendingApproval,
} from '@/modules/providers/shared/base/approval-broker.js';
import type { ApprovalRequestsService } from '@/modules/providers/shared/base/approval-requests.service.js';
import { readPermissionToolName } from '@/modules/providers/shared/permission-tool-names.js';
import { isRecord } from '@/shared/utils.js';
import type { AnyRecord, ProviderRuntimeWriter } from '@/shared/types.js';

import type { AgyAcpPermissionRequest } from './agy-acp-client.js';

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
 * the honest fallbacks the frame carries when a future build omits `name`. The
 * name → title → kind reading is shared (`shared/permission-tool-names.ts`);
 * agy's only difference is the placeholder used when nothing is named.
 */
export function agyPermissionToolName(request: AgyAcpPermissionRequest): string {
  return readPermissionToolName(request, 'agy_tool');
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
export type PendingAgyPermission = PendingApproval;

/** How one request was settled. */
export type ResolvedAgyPermission = {
  requestId: string;
  rpcId: number | string | null;
  toolCallId: string | null;
  toolName: string;
  appSessionId: string;
  action: AgyPermissionAction;
  decidedBy:
    | 'client'
    | 'unattended'
    | 'timeout'
    | 'cancelled'
    /**
     * The session's effective permission mode is `bypassPermissions`, so the
     * broker answered without asking (see the strategy's comment on what this
     * does and does NOT mean).
     */
    | 'bypass_mode'
    /** The session holds a `scope:'always'` grant from a previous decision. */
    | 'session_grant';
  decidedAt: number;
};

export type AgyPermissionBrokerDeps = {
  /** The app session a provider-native ACP session id belongs to. */
  resolveAppSession(providerSessionId: string | undefined, hostId: string): string | null;
  /** The writer the session's turn in flight delivers frames on, or null. */
  writerFor(appSessionId: string): ProviderRuntimeWriter | null;
  /** Browsers connected right now; 0 means nobody can answer. */
  connectedClientCount(): number;
  /**
   * The effective app permission mode of one resident session, or null when the
   * session has not run a turn yet.
   *
   * The driver owns the resident session map; the broker only needs the one
   * fact that decides whether a request can be answered without asking.
   */
  sessionPermissionMode?(appSessionId: string): string | null;
  /** Client wait ceiling; defaults to the shared TOOL_APPROVAL_TIMEOUT_MS. */
  approvalTimeoutMs?: number;
  /** The shared pending registry; injectable for an isolated test owner. */
  approvalRequests?: ApprovalRequestsService;
};

/** The resolution function one request's answer is written through. */
export type AgyPermissionResponder = (result: AnyRecord) => void;

export class AgyPermissionBroker {
  private readonly deps: AgyPermissionBrokerDeps;
  private readonly broker: ApprovalBroker<AgyAcpPermissionRequest, AgyPermissionAction>;
  /**
   * App sessions that answered a card with `scope:'always'`.
   *
   * A session grant, not a provider-wide policy: it dies with the session (or
   * its host), is never written to the DB, and another session starts without
   * one. The set is in-memory by design — a restart is a new process and a new
   * conversation, so a grant surviving it would be a permission nobody granted
   * in that process.
   */
  private readonly sessionGrants = new Set<string>();

  constructor(deps: AgyPermissionBrokerDeps) {
    this.deps = deps;
    this.broker = createApprovalBroker<AgyAcpPermissionRequest, AgyPermissionAction>(
      {
        provider: PROVIDER,
        toolName: agyPermissionToolName,
        toolCallId: agyPermissionToolCallId,
        input: agyPermissionInput,
        // The measured agent has no "always" option: every non-allow outcome is
        // a deny, and the client's own deny maps to the same action.
        unattendedAction: 'deny',
        timeoutAction: 'deny',
        cancelledAction: 'deny',
        clientAction: (decision) => (decision.allow === true ? 'allow' : 'deny'),
        buildResult: (request, settlement) => buildAgyPermissionResult(request, settlement.action),
        /**
         * The session-level auto-allow.
         *
         * Two states answer without drawing a card:
         *   · the session's effective app mode is `bypassPermissions` — the
         *     resident default, chosen because nobody is guaranteed to watch a
         *     resident process (the same posture Claude/Codex state);
         *   · the person already answered a card in this session with
         *     `scope:'always'`.
         *
         * This runs BEFORE the unattended check, so a bypass/granted session
         * keeps working with no browser attached. It is deliberately NOT the
         * same as agy's own `always-proceed` launch policy: the agent still
         * sends `session/request_permission` for every call, and this layer
         * answers it. That means an escalation the agent decided to ask about
         * (its own Ask rule) is auto-allowed too; agy's own deny rules have
         * already run before the request is sent, so a hard deny never reaches
         * this seam.
         */
        decideWithoutAsking: (request, { appSessionId, requestId }) => {
          if (!appSessionId) {
            return null;
          }
          const mode = this.deps.sessionPermissionMode?.(appSessionId) ?? null;
          const bypass = mode === 'bypassPermissions';
          // A grant is only meaningful for a session whose mode the dispatcher
          // has actually resolved. No resolved mode means no turn has run, so a
          // grant cannot exist yet; treating that as "ask" keeps this path
          // fail-closed instead of inferring a state from nothing.
          const granted = mode !== null && this.sessionGrants.has(appSessionId);
          if (!bypass && !granted) {
            return null;
          }
          const toolName = agyPermissionToolName(request);
          const toolCallId = agyPermissionToolCallId(request);
          const decidedBy = bypass ? 'bypass_mode' : 'session_grant';
          return {
            action: 'allow',
            decidedBy,
            notification: createNotificationEvent({
              provider: PROVIDER,
              sessionId: appSessionId,
              kind: 'info',
              code: bypass ? 'permission.bypass_auto_allowed' : 'permission.session_grant_allowed',
              meta: { toolName, toolCallId, reason: decidedBy },
              severity: 'info',
              requiresUserAction: false,
              dedupeKey: `agy:permission:${decidedBy}:${appSessionId}:${requestId}`,
            } as unknown as Parameters<typeof createNotificationEvent>[0]),
          };
        },
        // A client's `{allow:true, scope:'always'}` grants this app session the
        // right to answer its later requests without a card. The decision rides
        // the shared registry verbatim (see `handlePermissionResponse`), so no
        // extra client field is introduced.
        onSettled: ({ resolved, decision }) => {
          if (!decision || decision.cancelled === true) return;
          if (resolved.action !== 'allow' || resolved.decidedBy !== 'client') return;
          if (decision.scope === 'always') {
            this.sessionGrants.add(resolved.appSessionId);
          }
        },
        unattendedNotification: ({ requestId, appSessionId, toolName, toolCallId }) =>
          createNotificationEvent({
            provider: PROVIDER,
            sessionId: appSessionId,
            kind: 'action_required',
            code: 'permission.unattended_refused',
            meta: { toolName, toolCallId, reason: 'unattended' },
            severity: 'warning',
            requiresUserAction: true,
            dedupeKey: `agy:permission:unattended:${appSessionId}:${requestId}`,
          } as unknown as Parameters<typeof createNotificationEvent>[0]),
      },
      {
        writerFor: (appSessionId) => this.deps.writerFor(appSessionId),
        connectedClientCount: () => this.deps.connectedClientCount(),
        approvalTimeoutMs: this.deps.approvalTimeoutMs,
        approvalRequests: this.deps.approvalRequests,
      },
    );
  }

  /** The session's outstanding requests, in arrival order. */
  pendingFor(appSessionId: string): PendingAgyPermission[] {
    return this.broker.pendingFor(appSessionId);
  }

  /** Every session's outstanding requests, in arrival order. */
  allPending(): PendingAgyPermission[] {
    return this.broker.allPending();
  }

  /** The session's settled requests, oldest first. */
  resolvedFor(appSessionId: string): ResolvedAgyPermission[] {
    return this.broker.resolvedFor(appSessionId) as ResolvedAgyPermission[];
  }

  /** The `action_required` events emitted for the session, in order. */
  notificationsFor(appSessionId: string): AnyRecord[] {
    return this.broker.notificationsFor(appSessionId);
  }

  /** Whether this app session holds a `scope:'always'` grant right now. */
  hasSessionGrant(appSessionId: string): boolean {
    return this.sessionGrants.has(appSessionId);
  }

  /**
   * Drops one session's grant.
   *
   * Called when the session unbinds, its host closes, or its process exits: a
   * grant is a fact about this process's conversation, so it must not outlive
   * either. `settleSession` deliberately does NOT clear it — a turn ending is
   * not the session ending, and the whole point of the grant is the next turn.
   */
  clearSessionGrant(appSessionId: string): void {
    this.sessionGrants.delete(appSessionId);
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
    this.broker.handle({
      appSessionId: this.deps.resolveAppSession(request.sessionId, hostId),
      rpcId,
      rpcKey: `${hostId}:${String(rpcId)}`,
      request,
      respond,
    });
  }

  /**
   * Settles every request the session still has with the cancel/deny shape and
   * waits for each answer to be written.
   *
   * `ended` also drops the session's `scope:'always'` grant: the driver sets it
   * when the binding or host is going away, so a grant never outlives the
   * conversation it was given on. A plain turn-end settle leaves it in place —
   * the next turn in the same session is exactly what the grant is for.
   *
   * `requestClientToolDecision` resolves on this settle and the frame is written
   * in its continuation, so awaiting the recorded waits is what makes "drained"
   * observable instead of a race with a microtask.
   */
  async settleSession(appSessionId: string, ended = false): Promise<void> {
    await this.broker.settleSession(appSessionId);
    if (ended) {
      this.sessionGrants.delete(appSessionId);
    }
  }

  /** Settles every session's requests; the process is going away. */
  async settleAll(): Promise<void> {
    await this.broker.settleAll();
  }
}

/** Builds one broker; the driver owns it for the life of the instance. */
export function createAgyPermissionBroker(deps: AgyPermissionBrokerDeps): AgyPermissionBroker {
  return new AgyPermissionBroker(deps);
}
