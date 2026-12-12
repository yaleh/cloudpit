import crypto from 'node:crypto';

import { createNotificationEvent, notifyUserIfEnabled } from '@/modules/notifications/index.js';
import {
  summarizeApprovalDecisions,
  type ApprovalSessionDigest,
} from '@/modules/providers/shared/base/approval-digest.js';
import {
  approvalRequests as sharedApprovalRequests,
  TOOL_APPROVAL_TIMEOUT_MS,
  type ApprovalRequestsService,
} from '@/modules/providers/shared/base/approval-requests.service.js';
import { isRecord } from '@/shared/utils.js';
import type { AnyRecord, ProviderRuntimeWriter } from '@/shared/types.js';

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
 * A request is NEVER left unanswered: unattended requests are rejected
 * synchronously, and a connected client that goes silent times out as a reject,
 * which the agent reads as `PERMISSION_DENIED`, not as a hung turn.
 */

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
export type PendingCodebuddyPermission = {
  requestId: string;
  rpcId: number | string;
  toolCallId: string | null;
  toolName: string;
  appSessionId: string;
  startedAt: number;
};

/** How one request was settled. */
export type ResolvedCodebuddyPermission = {
  requestId: string;
  rpcId: number | string;
  toolCallId: string | null;
  toolName: string;
  appSessionId: string;
  action: CodebuddyPermissionAction;
  decidedBy: 'client' | 'unattended' | 'timeout' | 'cancelled' | 'view_image_policy';
  decidedAt: number;
};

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
   * Defaults to {@link MAX_RECORDED_RESOLUTIONS}. A smaller value is the
   * dependency seam a criterion uses to prove the window is bounded; the
   * production wiring never sets it.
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

/** How many resolutions one session keeps readable. */
const MAX_RECORDED_RESOLUTIONS = 50;

export class CodebuddyPermissionBridge {
  private readonly deps: CodebuddyPermissionBridgeDeps;
  private readonly approvalRequests: ApprovalRequestsService;
  private readonly approvalTimeoutMs: number;
  private readonly autoAllowViewImage: boolean;
  private readonly maxRecordedResolutions: number;
  /** Browsers connected right now; an unwired driver concludes nobody is. */
  private readonly connectedClientCount: () => number;
  /** Outstanding requests, keyed by app session. */
  private readonly pendingBySession = new Map<string, Map<string, PendingCodebuddyPermission>>();
  /** Settled requests, per session, newest last. */
  private readonly resolvedBySession = new Map<string, ResolvedCodebuddyPermission[]>();
  /** Events emitted for the session, in order. */
  private readonly notifications = new Map<string, AnyRecord[]>();
  /** In-flight request ids, keyed by `<hostId>:<rpcId>` so a duplicate frame is not a second card. */
  private readonly rpcKeys = new Set<string>();
  /** The wait each pending request is parked on, so a close can settle it. */
  private readonly settles = new Map<string, { requestId: string; done: Promise<void> }>();

  constructor(deps: CodebuddyPermissionBridgeDeps) {
    this.deps = deps;
    this.approvalRequests = deps.approvalRequests ?? sharedApprovalRequests;
    this.approvalTimeoutMs = deps.approvalTimeoutMs ?? TOOL_APPROVAL_TIMEOUT_MS;
    this.autoAllowViewImage = deps.autoAllowViewImage === true;
    const maxRecorded = deps.maxRecordedResolutions ?? MAX_RECORDED_RESOLUTIONS;
    if (!Number.isInteger(maxRecorded) || maxRecorded < 1) {
      throw new RangeError(`maxRecordedResolutions must be a positive integer, got ${maxRecorded}`);
    }
    this.maxRecordedResolutions = maxRecorded;
    this.connectedClientCount = deps.connectedClientCount ?? (() => 0);
  }

  /** The session's outstanding requests, in arrival order. */
  pendingFor(appSessionId: string): PendingCodebuddyPermission[] {
    return [...(this.pendingBySession.get(appSessionId)?.values() ?? [])];
  }

  /** Every session's outstanding requests, in arrival order. */
  allPending(): PendingCodebuddyPermission[] {
    return [...this.pendingBySession.values()].flatMap((session) => [...session.values()]);
  }

  /** The session's settled requests, oldest first. */
  resolvedFor(appSessionId: string): ResolvedCodebuddyPermission[] {
    return [...(this.resolvedBySession.get(appSessionId) ?? [])];
  }

  /** The newest reject the session recorded, or null — the row a denial names. */
  lastRejectFor(appSessionId: string): ResolvedCodebuddyPermission | null {
    const records = this.resolvedBySession.get(appSessionId) ?? [];
    for (let index = records.length - 1; index >= 0; index -= 1) {
      if (records[index].action === 'reject') {
        return records[index];
      }
    }
    return null;
  }

  /** The events emitted for the session, in order. */
  notificationsFor(appSessionId: string): AnyRecord[] {
    return [...(this.notifications.get(appSessionId) ?? [])];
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
      pending: this.pendingBySession.get(appSessionId)?.size ?? 0,
      decisions: this.resolvedBySession.get(appSessionId) ?? [],
      retainedLimit: this.maxRecordedResolutions,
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
    const sessionIds = new Set([
      ...this.pendingBySession.keys(),
      ...this.resolvedBySession.keys(),
    ]);
    return [...sessionIds].sort().map((sessionId) => this.approvalDigestFor(sessionId));
  }

  /**
   * Answers one `session/request_permission`.
   *
   * The ViewImage policy (when enabled and an app session owns the request) is
   * decided here and audited; unattended requests (no writer, or no connected
   * browser) are rejected synchronously; attended requests arm a shared
   * approval wait. The answer is written exactly once.
   */
  handlePermissionRequest(
    hostId: string,
    rpcId: number | string,
    request: CodebuddyPermissionRequest,
    respond: CodebuddyPermissionResponder,
  ): void {
    const rpcKey = `${hostId}:${String(rpcId)}`;
    if (this.rpcKeys.has(rpcKey)) {
      // A repeated frame for the same JSON-RPC id is the same question, not a
      // second approval card. The first answer settles it.
      return;
    }
    this.rpcKeys.add(rpcKey);

    const appSessionId = this.deps.resolveAppSession(request.sessionId, hostId);
    const toolName = codebuddyPermissionToolName(request);
    const toolCallId = codebuddyPermissionToolCallId(request);
    const requestId = crypto.randomUUID();
    const writer = appSessionId ? this.deps.writerFor(appSessionId) : null;

    if (this.autoAllowViewImage && appSessionId && isCodebuddyViewImageRequest(request)) {
      // The product chose to let the image step through. The decision and the
      // reason are recorded, so "who allowed that ViewImage" is answerable.
      this.recordResolved(requestId, rpcId, toolCallId, toolName, appSessionId, 'allow', 'view_image_policy');
      this.recordNotification(appSessionId, createNotificationEvent({
        provider: PROVIDER,
        sessionId: appSessionId,
        kind: 'info',
        code: 'permission.view_image_auto_allowed',
        meta: { toolName, toolCallId, reason: 'view_image_auto_allow' },
        severity: 'info',
        requiresUserAction: false,
        dedupeKey: `codebuddy:permission:view_image:${appSessionId}:${requestId}`,
      } as unknown as Parameters<typeof createNotificationEvent>[0]));
      this.rpcKeys.delete(rpcKey);
      this.answer(respond, request, 'allow');
      return;
    }

    if (!appSessionId || !writer || this.connectedClientCount() <= 0) {
      const sessionId = appSessionId ?? null;
      this.recordResolved(requestId, rpcId, toolCallId, toolName, sessionId, 'reject', 'unattended');
      if (sessionId) {
        this.recordNotification(sessionId, createNotificationEvent({
          provider: PROVIDER,
          sessionId,
          kind: 'action_required',
          code: 'permission.unattended_refused',
          meta: { toolName, toolCallId, reason: 'unattended' },
          severity: 'warning',
          requiresUserAction: true,
          dedupeKey: `codebuddy:permission:unattended:${sessionId}:${requestId}`,
        } as unknown as Parameters<typeof createNotificationEvent>[0]));
      }
      this.rpcKeys.delete(rpcKey);
      this.answer(respond, request, 'reject');
      return;
    }

    const pending: PendingCodebuddyPermission = {
      requestId,
      rpcId,
      toolCallId,
      toolName,
      appSessionId,
      startedAt: Date.now(),
    };
    const sessionPending = this.pendingBySession.get(appSessionId)
      ?? new Map<string, PendingCodebuddyPermission>();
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
   * Settles every request the session still has with the cancel shape and
   * waits for each answer to be written.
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
    request: CodebuddyPermissionRequest;
    respond: CodebuddyPermissionResponder;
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
        input: codebuddyPermissionInput(request),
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
      // A write that failed (the browser went away mid-answer) is a refusal,
      // not a hang.
      decision = null;
    }

    const allowed = decision?.allow === true && decision?.cancelled !== true;
    const always = allowed
      && (decision?.allowAlways === true || decision?.scope === 'always');
    const action: CodebuddyPermissionAction = allowed
      ? (always ? 'allow_always' : 'allow')
      : 'reject';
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
    respond: CodebuddyPermissionResponder,
    request: CodebuddyPermissionRequest,
    action: CodebuddyPermissionAction,
  ): void {
    try {
      respond(buildCodebuddyPermissionResult(request, action));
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
    action: CodebuddyPermissionAction,
    decidedBy: ResolvedCodebuddyPermission['decidedBy'],
  ): void {
    if (!appSessionId) {
      return;
    }
    const record: ResolvedCodebuddyPermission = {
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
    while (records.length > this.maxRecordedResolutions) {
      records.shift();
    }
    this.resolvedBySession.set(appSessionId, records);
    // A reject is settled HERE, at the decision, not at the turn's outcome: the
    // row must appear even when the agent reports the turn as plain CANCELLED.
    if (action === 'reject') {
      this.deps.settleRejectedTool?.({
        appSessionId,
        requestId,
        toolCallId,
        toolName,
        decidedBy,
      });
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
export function createCodebuddyPermissionBridge(
  deps: CodebuddyPermissionBridgeDeps,
): CodebuddyPermissionBridge {
  return new CodebuddyPermissionBridge(deps);
}
