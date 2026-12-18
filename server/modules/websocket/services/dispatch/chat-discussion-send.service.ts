/**
 * Discussion lane — the send path's dispatch half.
 *
 * A discussion is addressed by an APPLICATION session id the sessions table
 * does not hold, so `chat.send` cannot resolve it the ordinary way. This module
 * is the narrow adapter between that identity and the shared run dispatcher:
 * authorization is the SOURCE conversation's; `startOrResume` rebuilds the
 * launch (and its read-only policy) on every call; the provider resumes the
 * FORK while the run and every frame stay keyed by the app id.
 *
 * The executor's tool gate lives here too: `toolsSettings` is what the provider
 * runtime consumes, and {@link discussionToolVerdict} states the same decision
 * as a value the turn loop can call BEFORE a tool runs, with the stable
 * `DISCUSSION_TOOL_DENIED` code.
 */
import { sessionsDb } from '@/modules/database/index.js';
import { readSessionUserTurnPort } from '@/shared/ports/session-user-turn.port.js';
import type {
  DiscussionSessionResolver,
  DiscussionSessionTarget,
  DiscussionTurnLaunch,
} from '@/shared/ports/discussion-session.port.js';
import type { AnyRecord, ChatRunSource, LLMProvider, RealtimeClientConnection } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import { dispatchRun, type ChatRunDispatchDependencies } from './chat-run-dispatch.service.js';
import { chatRunRegistry } from './chat-run-registry.service.js';

/** The stable code a refused discussion tool request answers with. */
export const DISCUSSION_TOOL_DENIED = 'DISCUSSION_TOOL_DENIED' as const;

/** The server-owned verdict for one tool a discussion turn asks to run. */
export type DiscussionToolVerdict =
  | { behavior: 'allow' }
  | { behavior: 'deny'; code: typeof DISCUSSION_TOOL_DENIED; message: string };

/**
 * Closed-world, fail-closed: only the launch's own allowlist may run, and a
 * launch that lost its read-only marker denies everything.
 */
export function discussionToolVerdict(
  launch: {
    discussionReadOnly?: boolean;
    toolsSettings?: { allowedTools?: readonly string[]; disallowedTools?: readonly string[] };
  },
  toolName: string,
): DiscussionToolVerdict {
  if (launch.discussionReadOnly !== true) {
    return { behavior: 'deny', code: DISCUSSION_TOOL_DENIED, message: 'The discussion launch has no read-only policy; every tool request is refused.' };
  }
  if ((launch.toolsSettings?.disallowedTools ?? []).includes(toolName)) {
    return { behavior: 'deny', code: DISCUSSION_TOOL_DENIED, message: `Tool "${toolName}" is disallowed in a read-only discussion.` };
  }
  if (!(launch.toolsSettings?.allowedTools ?? []).includes(toolName)) {
    return { behavior: 'deny', code: DISCUSSION_TOOL_DENIED, message: `Tool "${toolName}" is outside the discussion's read-only allowlist.` };
  }
  return { behavior: 'allow' };
}

/** The refusals this path can state — a subset of the control service's vocabulary. */
export type DiscussionRefusalCode =
  | 'SESSION_NOT_FOUND'
  | 'FORBIDDEN'
  | 'UNSUPPORTED_PROVIDER'
  | 'RUN_IN_PROGRESS'
  | 'SESSION_PROVIDER_MISMATCH'
  | 'SESSION_PROVIDER_UNKNOWN';

/**
 * The result, deliberately structured like `send`'s own value so the control
 * service can return it without translating anything.
 */
export type DiscussionDispatchResult =
  | {
      ok: true;
      deliveryId: string | null;
      runId: string;
      queued: false;
      queuedMessageUuid: null;
      completion: Promise<{ started: boolean; error: string | null }>;
    }
  | { ok: false; code: DiscussionRefusalCode; message: string };

export type DiscussionSendRequest = {
  userId: string | number | null;
  content: string;
  options?: AnyRecord;
  connection?: RealtimeClientConnection | null;
  interruptActiveRun?: boolean;
  onRefuse?: (refusal: { code: string; message: string }) => void;
  /** The run's recorded origin (`user`, `mcp`, `scheduled`, `voice`). */
  source: ChatRunSource;
  runtime: ChatRunDispatchDependencies['runtime'];
  /** The shared access entry, bound to the caller's identity by the control service. */
  access: (userId: string | number | null, session: ReturnType<typeof sessionsDb.getSessionById>) => boolean;
  resolver: DiscussionSessionResolver;
  target: DiscussionSessionTarget;
  recordContextEvent?: (event: {
    kind: 'utterance';
    session: string;
    data: { text: string; source: 'typing' | 'voice' };
  }) => void;
  /** Set only when a PERSON spoke the text (`websocket`/`voice` front ends). */
  utteranceSource?: 'typing' | 'voice';
};

/** States one refusal on the caller's synchronous channel and returns it. */
function refuse(
  request: DiscussionSendRequest,
  code: DiscussionRefusalCode,
  message: string,
): DiscussionDispatchResult {
  const refusal = { ok: false as const, code, message };
  request.onRefuse?.(refusal);
  return refusal;
}

/**
 * Authorizes, re-policies and dispatches one discussion turn.
 *
 * `request.resolver` is the lane the app id was resolved through; `target` is
 * that resolution, already done by the control service so an id that is neither
 * a session nor a discussion still answers `SESSION_NOT_FOUND`.
 */
export async function dispatchDiscussionSend(request: DiscussionSendRequest): Promise<DiscussionDispatchResult> {
  const { target } = request;
  const hasIdentity = request.userId !== null && request.userId !== undefined
    && `${request.userId}`.trim().length > 0;
  // Authorization is the SOURCE conversation's: a discussion may not be used to
  // reach a session the caller could not send to, and an unauthenticated caller
  // learns nothing about either id.
  const source = sessionsDb.getSessionById(target.sourceSessionId);
  if (!source) {
    return refuse(
      request,
      hasIdentity ? 'SESSION_NOT_FOUND' : 'FORBIDDEN',
      hasIdentity
        ? `Session "${target.sessionId}" was not found.`
        : `Caller is not allowed to send to session "${target.sessionId}".`,
    );
  }
  if (!request.access(request.userId, source)) {
    return refuse(request, 'FORBIDDEN', `Caller is not allowed to send to session "${target.sessionId}".`);
  }

  const provider = target.provider as LLMProvider;
  if (!request.runtime.hasRuntime(provider)) {
    return refuse(request, 'UNSUPPORTED_PROVIDER', `Provider "${provider}" is not available.`);
  }
  if (request.interruptActiveRun) {
    const activeRun = chatRunRegistry.getRun(target.sessionId);
    if (activeRun && activeRun.status === 'running') {
      const aborted = await request.runtime.abort(activeRun.provider, target.sessionId);
      chatRunRegistry.completeRun(target.sessionId, { exitCode: aborted ? 0 : 1, aborted: true });
    }
  }

  // A FRESH launch every turn: the policy is rebuilt from the record here.
  const launch: DiscussionTurnLaunch = (await request.resolver.startOrResume(target.discussionId)).launch;
  if (
    launch.discussionReadOnly !== true
    || typeof launch.providerSessionId !== 'string'
    || launch.providerSessionId === ''
  ) {
    // A record that lost its policy is a wiring defect, not a user error: fail
    // closed BEFORE a run is registered rather than dispatch a writable turn.
    throw new AppError('The discussion record produced no read-only launch; the turn was refused.', {
      code: 'DISCUSSION_READ_ONLY_UNENFORCED',
      statusCode: 409,
    });
  }

  const data: AnyRecord = {
    sessionId: target.sessionId,
    content: request.content,
    options: {
      ...(request.options ?? {}),
      ...(typeof launch.model === 'string' ? { model: launch.model } : {}),
      ...(typeof launch.effort === 'string' ? { effort: launch.effort } : {}),
      modelProviderId: launch.modelProviderId ?? null,
      cwd: launch.cwd ?? launch.projectPath,
      projectPath: launch.projectPath,
      providerSessionId: launch.providerSessionId,
      // Stated LAST so a caller-supplied preference cannot replace them.
      permissionMode: launch.permissionMode,
      toolsSettings: launch.toolsSettings,
      discussionReadOnly: true,
      discussionToolGate: (toolName: string) => discussionToolVerdict(launch, toolName),
    },
  };

  let resolveRunId!: (runId: string) => void;
  const runIdPromise = new Promise<string>((resolve) => {
    resolveRunId = resolve;
  });
  const dispatchVerdict: { refusal: { code: string; message: string } | null } = { refusal: null };
  const completion = dispatchRun(
    null,
    request.userId,
    target.sessionId,
    { provider: target.provider, provider_session_id: launch.providerSessionId, project_path: target.projectPath },
    data,
    { runtime: request.runtime },
    {},
    (run) => resolveRunId(run.runId),
    request.connection ?? null,
    (refusal) => {
      dispatchVerdict.refusal = refusal;
      request.onRefuse?.(refusal);
    },
    request.source,
    launch.providerSessionId,
  ).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[ChatControl] Discussion run "${provider}" failed`, { error: message });
    return { started: true, error: message };
  });

  const outcome = await Promise.race([
    runIdPromise.then((runId) => ({ registered: true as const, runId })),
    completion.then((result) => ({ registered: false as const, result })),
  ]);
  if (!outcome.registered) {
    const refused = dispatchVerdict.refusal;
    if (
      refused !== null
      && (refused.code === 'RUN_IN_PROGRESS'
        || refused.code === 'SESSION_PROVIDER_MISMATCH'
        || refused.code === 'SESSION_PROVIDER_UNKNOWN')
    ) {
      return { ok: false, code: refused.code, message: refused.message };
    }
    return { ok: false, code: 'RUN_IN_PROGRESS', message: `Session "${target.sessionId}" already has a run in progress.` };
  }

  try {
    if (request.utteranceSource !== undefined) {
      request.recordContextEvent?.({
        kind: 'utterance',
        session: target.sessionId,
        data: { text: request.content, source: request.utteranceSource },
      });
    }
    readSessionUserTurnPort()?.onUserTurn({ appSessionId: target.sessionId });
  } catch {
    // Observation is never part of the send's contract.
  }

  return {
    ok: true,
    deliveryId: chatRunRegistry.readRun(outcome.runId)?.deliveryIds.at(-1) ?? null,
    runId: outcome.runId,
    queued: false,
    queuedMessageUuid: null,
    completion,
  };
}
