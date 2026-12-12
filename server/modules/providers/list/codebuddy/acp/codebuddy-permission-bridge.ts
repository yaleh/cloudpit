/**
 * The CodeBuddy ACP permission bridge: maps one `session/request_permission`
 * onto the shared approval protocol Claude, Codex and agy already speak.
 *
 * Measured on CodeBuddy 2.190.0 (`docs/proposals/codebuddy-provider-integration.md`
 * §2.5): the agent offers THREE options — `allow_always`, `allow`, `reject` —
 * and answers with `{outcome:{outcome:'selected',optionId}}`. Copying agy's
 * two-value mapping would silently collapse "always allow" into "allow once"
 * and could never send `reject`, so the three ids are kept distinct here and
 * the reply always echoes the option id the REQUEST carried, never a literal.
 *
 * Two measured boundaries this module owns:
 *
 *   · A reject ends the turn as `stopReason:"cancelled"` +
 *     `_meta["codebuddy.ai/outcome"]:"PERMISSION_DENIED"`, while the NEXT turn
 *     is `cancelled` + `"CANCELLED"` with a COMPLETE body (§2.1/§2.4). The
 *     driver renders the first as a denied tool row and leaves the second
 *     alone — two different user actions must not read identically.
 *   · An image turn first asks for `ViewImage` (§2.1). Auto-allowing that is a
 *     product decision, so it is an explicit option that records an audit
 *     event; when it is off the request follows the ordinary path (a card when
 *     somebody is watching, a refusal when nobody is).
 *
 * The per-session state machine is the shared `approval-broker.ts` owner; this
 * module supplies only CodeBuddy's wire table, the three-option mapping and the
 * ViewImage policy. A request is NEVER left unanswered: unattended requests are
 * rejected synchronously, and a connected client that goes silent times out as
 * a reject, which the agent reads as `PERMISSION_DENIED`, not as a hung turn.
 */
import { createNotificationEvent } from '@/modules/notifications/index.js';
import {
  summarizeApprovalDecisions,
  type ApprovalDecisionChannel,
  type ApprovalSessionDigest,
} from '@/modules/providers/shared/base/approval-digest.js';
import {
  createApprovalBroker,
  type ApprovalBroker,
  type PendingApproval,
} from '@/modules/providers/shared/base/approval-broker.js';
import type { ApprovalRequestsService } from '@/modules/providers/shared/base/approval-requests.service.js';
import { isRecord } from '@/shared/utils.js';
import type { AnyRecord, ProviderRuntimeWriter } from '@/shared/types.js';

const PROVIDER = 'codebuddy' as const;

/** The three option ids the measured 2.190.0 agent offers. */
export const CODEBUDDY_PERMISSION_OPTION = {
  allow: 'allow',
  allow_always: 'allow_always',
  reject: 'reject',
} as const;

export type CodebuddyPermissionAction = keyof typeof CODEBUDDY_PERMISSION_OPTION;

/** The measured tool name an image round asks about first. */
export const CODEBUDDY_VIEW_IMAGE_TOOL = 'ViewImage';

/**
 * Option kinds each action may select, in priority order.
 *
 * `allow` deliberately does NOT accept `allow_always`: selecting it would
 * widen "this once" into a session-level grant the person never asked for.
 */
const ACTION_KINDS: Record<CodebuddyPermissionAction, readonly string[]> = {
  allow: ['allow_once'],
  allow_always: ['allow_always'],
  reject: ['reject_once', 'reject_always'],
};

export type CodebuddyPermissionOption = {
  kind?: string;
  name?: string;
  optionId?: string;
};

/** One `session/request_permission` body, narrowed to what the bridge reads. */
export type CodebuddyPermissionRequest = {
  sessionId?: string;
  options?: CodebuddyPermissionOption[];
  toolCall?: unknown;
  [key: string]: unknown;
};

/* -------------------------------------------------------------------------- */
/* Wire mapping                                                               */
/* -------------------------------------------------------------------------- */

/** The `toolCall` body of one request, or an empty record when it is absent. */
function readToolCall(request: CodebuddyPermissionRequest): AnyRecord {
  return isRecord(request.toolCall) ? request.toolCall : {};
}

/**
 * The tool name one request is about.
 *
 * The measured tool call names its tool under `_meta["codebuddy.ai/toolName"]`;
 * `name`/`title`/`kind` are the honest fallbacks a future build may use.
 */
export function codebuddyPermissionToolName(request: CodebuddyPermissionRequest): string {
  const toolCall = readToolCall(request);
  const meta = isRecord(toolCall._meta) ? toolCall._meta : {};
  for (const key of ['codebuddy.ai/toolName', 'name', 'title', 'kind'] as const) {
    const value = meta[key] ?? toolCall[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return 'codebuddy_tool';
}

/** The tool call id a criterion pairs the permission with the transcript rows. */
export function codebuddyPermissionToolCallId(request: CodebuddyPermissionRequest): string | null {
  const toolCallId = readToolCall(request).toolCallId;
  return typeof toolCallId === 'string' && toolCallId ? toolCallId : null;
}

/** The input shown in the approval card: what the agent would do. */
export function codebuddyPermissionInput(request: CodebuddyPermissionRequest): unknown {
  const toolCall = readToolCall(request);
  return toolCall.rawInput ?? toolCall.args ?? toolCall.input ?? toolCall;
}

/** Whether this request is the measured image-read step of an image turn. */
export function isCodebuddyViewImageRequest(request: CodebuddyPermissionRequest): boolean {
  return codebuddyPermissionToolName(request) === CODEBUDDY_VIEW_IMAGE_TOOL;
}

/**
 * The team member a request belongs to, when it is a teammate's tool call.
 *
 * A teammate's approval request reaches the lead's connection with its
 * `toolCall._meta` naming the member (`codebuddy.ai/isTeamMember`,
 * `memberName`, `agentColor`). The approval card has to say whose tool it is —
 * an unattributed card reads as the lead's own work, and a person answering it
 * would be granting a different agent than the one that asked.
 */
export type CodebuddyPermissionMember = {
  name: string;
  color: string | null;
  isTeamMember: boolean;
};

export function codebuddyPermissionMember(
  request: CodebuddyPermissionRequest,
): CodebuddyPermissionMember | null {
  const toolCall = readToolCall(request);
  const meta = isRecord(toolCall._meta) ? toolCall._meta : {};
  const isTeamMember = meta['codebuddy.ai/isTeamMember'] === true;
  const rawName = meta['codebuddy.ai/memberName'];
  const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : null;
  if (!isTeamMember && !name) {
    return null;
  }
  const rawColor = meta['codebuddy.ai/agentColor'];
  return {
    name: name ?? 'teammate',
    color: typeof rawColor === 'string' && rawColor.trim() ? rawColor.trim() : null,
    isTeamMember,
  };
}

/**
 * The option id one action selects, copied from the request.
 *
 * Options are matched by `kind` first and then by the measured option id, so a
 * build that renames the ids still gets an answer naming ITS ids. No matching
 * option is null, which the caller turns into ACP's `cancelled` outcome —
 * selecting an option the agent never offered would be a fabricated reply.
 */
export function codebuddyPermissionOptionId(
  request: CodebuddyPermissionRequest,
  action: CodebuddyPermissionAction,
): string | null {
  const options = Array.isArray(request.options) ? request.options : [];
  const kinds = ACTION_KINDS[action];
  for (const option of options) {
    if (!isRecord(option)) continue;
    if (
      typeof option.kind === 'string'
      && kinds.includes(option.kind)
      && typeof option.optionId === 'string'
      && option.optionId
    ) {
      return option.optionId;
    }
  }
  for (const option of options) {
    if (!isRecord(option)) continue;
    if (option.optionId === CODEBUDDY_PERMISSION_OPTION[action]) {
      return option.optionId;
    }
  }
  return null;
}

/** The JSON-RPC result for one decision. */
export function buildCodebuddyPermissionResult(
  request: CodebuddyPermissionRequest,
  action: CodebuddyPermissionAction,
): AnyRecord {
  const optionId = codebuddyPermissionOptionId(request, action);
  if (!optionId) {
    return { outcome: { outcome: 'cancelled' } };
  }
  return { outcome: { outcome: 'selected', optionId } };
}

/* -------------------------------------------------------------------------- */
/* Broker                                                                     */
/* -------------------------------------------------------------------------- */

/** One request the client has been asked about and has not answered yet. */
export type PendingCodebuddyPermission = PendingApproval & {
  /** The teammate whose tool asked, when it is not the lead's own. */
  member?: CodebuddyPermissionMember | null;
};

/** How one request was settled. */
export type ResolvedCodebuddyPermission = {
  requestId: string;
  rpcId: number | string | null;
  toolCallId: string | null;
  toolName: string;
  appSessionId: string;
  action: CodebuddyPermissionAction;
  decidedBy: 'client' | 'unattended' | 'timeout' | 'cancelled' | 'view_image_policy';
  decidedAt: number;
  /** The teammate whose tool asked, when it is not the lead's own. */
  member?: CodebuddyPermissionMember | null;
};

/** How many settled requests keep their member attribution readable. */
const MAX_REMEMBERED_MEMBERS = 200;

/** The Browser/approval facts a driver injects; tests own them per rig. */
export type CodebuddyPermissionPolicyOptions = {
  /** Browsers connected right now; 0 means nobody can answer. */
  connectedClientCount?: () => number;
  /** Client wait ceiling; defaults to the shared TOOL_APPROVAL_TIMEOUT_MS. */
  approvalTimeoutMs?: number;
  /** The shared pending registry; injectable for an isolated test owner. */
  approvalRequests?: ApprovalRequestsService;
  /**
   * Allow the measured `ViewImage` step without a card.
   *
   * Default false: the request follows the ordinary permission path (global
   * mode), so enabling this is an explicit product choice and is audited.
   */
  autoAllowViewImage?: boolean;
  /**
   * How many settled requests one session keeps readable for the digest.
   *
   * Defaults to the shared broker's 50. A smaller value is the dependency seam
   * a criterion uses to prove the window is bounded; production never sets it.
   */
  maxRecordedResolutions?: number;
};

export type CodebuddyPermissionBridgeDeps = CodebuddyPermissionPolicyOptions & {
  /** The app session a provider-native ACP session id belongs to. */
  resolveAppSession(providerSessionId: string | undefined, hostId: string): string | null;
  /** The writer the session's turn in flight delivers frames on, or null. */
  writerFor(appSessionId: string): ProviderRuntimeWriter | null;
  /**
   * Delivers the rejected tool's failed result row to the turn that is in
   * flight NOW, and closes that call in the turn's own open-call set.
   *
   * This is the turn-scoped settlement: a session-level "last reject" cannot
   * tell turn 1's denial from turn 2, and the turn outcome is not a reliable
   * trigger (a real reject arrives as `CANCELLED`). An absent callback (or no
   * live writer) means the row cannot be delivered; the turn-end sweep still
   * closes anything left open.
   */
  settleRejectedTool?: (rejected: {
    appSessionId: string;
    requestId: string;
    toolCallId: string | null;
    toolName: string;
    decidedBy: ResolvedCodebuddyPermission['decidedBy'];
  }) => void;
};

/** The resolution function one request's answer is written through. */
export type CodebuddyPermissionResponder = (result: AnyRecord) => void;

export class CodebuddyPermissionBridge {
  private readonly deps: CodebuddyPermissionBridgeDeps;
  private readonly autoAllowViewImage: boolean;
  private readonly broker: ApprovalBroker<CodebuddyPermissionRequest, CodebuddyPermissionAction>;
  /**
   * Member attribution keyed by the tool call the request is about.
   *
   * Held here rather than on the shared approval records: the broker's contract
   * is provider-neutral, and widening it would make every provider's approval
   * record carry a field only CodeBuddy can fill.
   */
  private readonly memberByToolCallId = new Map<string, CodebuddyPermissionMember>();

  constructor(deps: CodebuddyPermissionBridgeDeps) {
    this.deps = deps;
    this.autoAllowViewImage = deps.autoAllowViewImage === true;
    this.broker = createApprovalBroker<CodebuddyPermissionRequest, CodebuddyPermissionAction>(
      {
        provider: PROVIDER,
        toolName: codebuddyPermissionToolName,
        toolCallId: codebuddyPermissionToolCallId,
        input: codebuddyPermissionInput,
        // Every channel that is not a person's "yes" is a reject here: the
        // agent reads a rejected option as the measured PERMISSION_DENIED.
        unattendedAction: 'reject',
        timeoutAction: 'reject',
        cancelledAction: 'reject',
        clientAction: (decision) => {
          const allowed = decision.allow === true && decision.cancelled !== true;
          const always = allowed && (decision.allowAlways === true || decision.scope === 'always');
          return allowed ? (always ? 'allow_always' : 'allow') : 'reject';
        },
        buildResult: (request, settlement) =>
          buildCodebuddyPermissionResult(request, settlement.action),
        decideWithoutAsking: (request, { appSessionId, requestId }) => {
          if (!this.autoAllowViewImage || !appSessionId || !isCodebuddyViewImageRequest(request)) {
            return null;
          }
          // The product chose to let the image step through. The decision and
          // the reason are recorded, so "who allowed that ViewImage" is
          // answerable.
          const toolName = codebuddyPermissionToolName(request);
          const toolCallId = codebuddyPermissionToolCallId(request);
          return {
            action: 'allow',
            decidedBy: 'view_image_policy',
            notification: createNotificationEvent({
              provider: PROVIDER,
              sessionId: appSessionId,
              kind: 'info',
              code: 'permission.view_image_auto_allowed',
              meta: { toolName, toolCallId, reason: 'view_image_auto_allow' },
              severity: 'info',
              requiresUserAction: false,
              dedupeKey: `codebuddy:permission:view_image:${appSessionId}:${requestId}`,
            } as unknown as Parameters<typeof createNotificationEvent>[0]),
          };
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
            dedupeKey: `codebuddy:permission:unattended:${appSessionId}:${requestId}`,
          } as unknown as Parameters<typeof createNotificationEvent>[0]),
        onSettled: ({ resolved }) => {
          // A reject is settled HERE, at the decision, not at the turn's
          // outcome: the row must appear even when the agent reports the turn
          // as plain CANCELLED.
          if (resolved.action !== 'reject') return;
          this.deps.settleRejectedTool?.({
            appSessionId: resolved.appSessionId,
            requestId: resolved.requestId,
            toolCallId: resolved.toolCallId,
            toolName: resolved.toolName,
            decidedBy: resolved.decidedBy as ResolvedCodebuddyPermission['decidedBy'],
          });
        },
      },
      {
        writerFor: (appSessionId) => this.deps.writerFor(appSessionId),
        connectedClientCount: () => (this.deps.connectedClientCount ?? (() => 0))(),
        approvalTimeoutMs: this.deps.approvalTimeoutMs,
        approvalRequests: this.deps.approvalRequests,
        maxRecordedResolutions: this.deps.maxRecordedResolutions,
      },
    );
  }

  /** The member one tool call belongs to, if it was recorded. */
  private memberFor(toolCallId: string | null): CodebuddyPermissionMember | null {
    return toolCallId ? this.memberByToolCallId.get(toolCallId) ?? null : null;
  }

  /** The session's outstanding requests, in arrival order. */
  pendingFor(appSessionId: string): PendingCodebuddyPermission[] {
    return this.broker.pendingFor(appSessionId).map((pending) => ({
      ...pending,
      member: this.memberFor(pending.toolCallId),
    }));
  }

  /** Every session's outstanding requests, in arrival order. */
  allPending(): PendingCodebuddyPermission[] {
    return this.broker.allPending();
  }

  /** The session's settled requests, oldest first. */
  resolvedFor(appSessionId: string): ResolvedCodebuddyPermission[] {
    return (this.broker.resolvedFor(appSessionId) as ResolvedCodebuddyPermission[])
      .map((resolved) => ({ ...resolved, member: this.memberFor(resolved.toolCallId) }));
  }

  /** The newest reject the session recorded, or null — the row a denial names. */
  lastRejectFor(appSessionId: string): ResolvedCodebuddyPermission | null {
    const records = this.resolvedFor(appSessionId);
    for (let index = records.length - 1; index >= 0; index -= 1) {
      if (records[index].action === 'reject') {
        return records[index];
      }
    }
    return null;
  }

  /** The events emitted for the session, in order. */
  notificationsFor(appSessionId: string): AnyRecord[] {
    return this.broker.notificationsFor(appSessionId);
  }

  /**
   * The approval digest for one session: live pending count, settled count and
   * the `decidedBy` distribution over the retained window.
   *
   * A session that has never asked reads all zeros rather than throwing — a
   * read surface must be able to say "nothing yet" without inventing an error.
   * The counts describe the bounded window (`retainedLimit`), never an
   * unbounded per-session total.
   */
  approvalDigestFor(appSessionId: string): ApprovalSessionDigest {
    return summarizeApprovalDecisions({
      sessionId: appSessionId,
      provider: PROVIDER,
      pending: this.broker.pendingCountFor(appSessionId),
      decisions: this.broker.resolvedFor(appSessionId).map(({ decidedBy, decidedAt }) => ({
        decidedBy: decidedBy as ApprovalDecisionChannel,
        decidedAt,
      })),
      retainedLimit: this.broker.retainedLimit,
    });
  }

  /**
   * Every session this bridge has approval activity for, sorted by session id.
   *
   * The union of the live pending map and the retained settled map is the
   * honest answer: a session with no pending request but settled history is
   * still a readable digest, and one that is waiting right now has no settled
   * row yet.
   */
  approvalDigests(): ApprovalSessionDigest[] {
    return this.broker.sessionsWithActivity().map((sessionId) => this.approvalDigestFor(sessionId));
  }

  /**
   * Answers one `session/request_permission`.
   *
   * The shared broker applies the ViewImage policy (when enabled), refuses
   * unattended requests synchronously and parks attended ones on a bounded
   * wait. The answer is written exactly once.
   */
  handlePermissionRequest(
    hostId: string,
    rpcId: number | string,
    request: CodebuddyPermissionRequest,
    respond: CodebuddyPermissionResponder,
  ): void {
    const member = codebuddyPermissionMember(request);
    const toolCallId = codebuddyPermissionToolCallId(request);
    if (member && toolCallId) {
      this.memberByToolCallId.set(toolCallId, member);
      // Bounded like the settled window: attribution is a display fact, and an
      // unbounded map would grow for the life of a long-lived process.
      while (this.memberByToolCallId.size > MAX_REMEMBERED_MEMBERS) {
        const oldest = this.memberByToolCallId.keys().next().value;
        if (oldest === undefined) break;
        this.memberByToolCallId.delete(oldest);
      }
    }
    this.broker.handle({
      appSessionId: this.deps.resolveAppSession(request.sessionId, hostId),
      rpcId,
      rpcKey: `${hostId}:${String(rpcId)}`,
      request,
      respond,
    });
  }

  /** Settles every request the session still has and waits for each answer. */
  async settleSession(appSessionId: string): Promise<void> {
    await this.broker.settleSession(appSessionId);
  }

  /** Settles every session's requests; the process is going away. */
  async settleAll(): Promise<void> {
    await this.broker.settleAll();
  }
}

/** Builds one bridge; the driver owns it for the life of the instance. */
export function createCodebuddyPermissionBridge(
  deps: CodebuddyPermissionBridgeDeps,
): CodebuddyPermissionBridge {
  return new CodebuddyPermissionBridge(deps);
}
