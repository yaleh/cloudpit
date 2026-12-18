import type { WebSocket } from 'ws';

import { sessionTurnSupersessionsDb, sessionsDb } from '@/modules/database/index.js';
import { handlePermissionResponse } from '@/modules/websocket/services/dispatch/chat-permission-response.service.js';
import {
  providerCapabilitiesService,
  readSessionForegroundToolUseId,
  sessionsService,
} from '@/modules/providers/index.js';
import type {
  ActivityTask,
  ControlBackgroundTaskOutcome,
  ControlStopTaskOutcome,
} from '@/modules/providers/index.js';
import { sessionHostManager } from '@/modules/session-hosts/index.js';
import type { SessionHostManager } from '@/modules/session-hosts/index.js';
import {
  activityAnnouncement,
  attachActivityHeartbeat,
} from '@/modules/websocket/services/activity-heartbeat.service.js';
import { activityStore } from '@/modules/websocket/services/activity-protocol.service.js';
import {
  createChatEditPreparationService,
  type ChatEditPreparationService,
} from '@/modules/websocket/services/dispatch/chat-edit-preparation.service.js';
import { createChatControlService } from '@/modules/websocket/services/dispatch/chat-control.service.js';
import {
  assertSessionAccess,
  type ProviderRuntimeGateway,
} from '@/modules/websocket/services/dispatch/chat-control.contract.js';
import { dispatchRun } from '@/modules/websocket/services/dispatch/chat-run-dispatch.service.js';
import { chatRunRegistry } from '@/modules/websocket/services/dispatch/chat-run-registry.service.js';
import {
  defaultGetTask,
  TERMINAL_TASK_STATES,
  waitForTaskSettled,
} from '@/modules/websocket/services/dispatch/chat-task-settlement.js';
import { onSocketTeardown } from '@/modules/websocket/services/socket-teardown.service.js';
import {
  uiClientRegistry,
  type UiClientRegistry,
} from '@/modules/websocket/services/ui/ui-client-registry.service.js';
import {
  uiStateRequestService,
  type UiStateRequestService,
} from '@/modules/websocket/services/ui/ui-state-request.service.js';
import {
  uiNavigationService,
  type UiNavigationService,
} from '@/modules/websocket/services/ui/ui-navigation.service.js';
import { connectedClients, WS_OPEN_STATE } from '@/modules/websocket/services/websocket-state.service.js';
import {
  CHAT_SEND_ACCEPTED_KIND,
  readClientDeliveryId,
  readRequestUserId,
  readRequiredSessionId,
  sendChatSendAccepted,
  sendJson,
  sendProtocolError,
} from '@/modules/websocket/services/websocket-protocol-error.js';
import type {
  AnyRecord,
  AuthenticatedWebSocketRequest,
  LLMProvider,
  RealtimeClientConnection,
} from '@/shared/types.js';
import { parseIncomingJsonObject } from '@/shared/utils.js';

/**
 * The attachment trust boundary moved to its own leaf because the run
 * dispatcher enforces it too (`chat-attachment-filter.service.ts`). Re-exported
 * here so the gateway's existing import face — tests, the websocket barrel —
 * is unchanged.
 */
export {
  filterAttachmentsToUploadStore,
  filterImagesToUploadStore,
} from '@/modules/websocket/services/dispatch/chat-attachment-filter.service.js';

/**
 * The full verdict set one `chat.stop-task` receipt can carry: everything the
 * runtime gateway can answer, plus the two refusals the handler itself decides
 * before the gateway is reached (`forbidden` from the access entry,
 * `unknown-task` from the task table).
 */
type ControlStopTaskResult = ControlStopTaskOutcome | 'forbidden' | 'unknown-task';

/**
 * The full verdict set one `chat.background-task` receipt can carry: everything
 * the runtime gateway can answer, plus the refusal the handler itself decides
 * before the gateway is reached (`forbidden` from the access entry).
 *
 * Deliberately has no `unknown-task`: this verb does not address the task table
 * at all, so there is no table-side refusal — the handler's own
 * `no-foreground-match` (from the Turn Tracker) is the only pre-gate answer, and
 * it is already part of the gateway's union so a driven `false` and a
 * tracker-side mismatch read identically to the caller.
 */
type ControlBackgroundTaskResult = ControlBackgroundTaskOutcome | 'forbidden';

/**
 * The provider runtime port moved to the control contract leaf
 * (`chat-control.contract.ts`) so the control service can name it without
 * importing this transport module. Re-exported here so every existing importer
 * (the barrel, tests, other modules) keeps its path.
 */
export type { ProviderRuntimeGateway };

/**
 * The slice of the shared chat control service the WebSocket gateway uses.
 *
 * The gateway only ever `send`s, `abort`s and `cancelQueued`s; taking just those
 * three from the service's own return type keeps the seam honest (the handler
 * cannot reach a verb it does not advertise) and lets the wiring criterion stand
 * in a counting spy with exactly those three members.
 */
type ChatControlSeam = Pick<
  ReturnType<typeof createChatControlService>,
  'send' | 'abort' | 'cancelQueued'
>;

/**
 * The cockpit hub's surface, as this gateway uses it.
 *
 * DECLARED STRUCTURALLY, NOT IMPORTED. The cockpit module is a leaf (AC-394): it imports only
 * `server/shared/**` and itself, and no `server/modules/**` directory may import it. The
 * composition root (`server/index.ts`) builds the hub and injects it here, so the gateway can
 * route the two frames without gaining a static edge into the cockpit, and the same seam lets
 * a criterion hand in its own hub instance.
 */
export type CockpitHubSeam = {
  hello(connection: RealtimeClientConnection, userId: string | number | null, frame: unknown): boolean;
  handleEvent(
    connection: RealtimeClientConnection,
    userId: string | number | null,
    frame: unknown,
  ): Promise<boolean>;
  disconnect(connection: RealtimeClientConnection): void;
};

/**
 * The shared-instance WebSocket gate's surface, as this gateway uses it.
 *
 * DECLARED STRUCTURALLY, NOT IMPORTED (the same rule the cockpit seam follows): the
 * transport module gains no static edge into `modules/auth`, and a criterion can hand
 * in the shipped `createWsGate()` instance or a spy of its own. The gate itself lives
 * in `modules/auth/shared-instance/ws-gate.ts` and is the ONE place a frame is
 * classified and authorized.
 */
export type SharedInstanceWsGateSeam = {
  bind(
    connection: object,
    headers: { readonly cookie?: string; readonly authorization?: string },
    close?: (code: number, reason: string) => void,
  ): { readonly principal: { readonly userId: string } } | null;
  authorizeFrame(
    connection: object,
    frameType: unknown,
  ): {
    readonly allowed: boolean;
    readonly reason: string;
    readonly frameType: string;
    readonly unclassified: boolean;
  };
  release(connection: object): void;
};

type ChatWebSocketDependencies = {
  /** Central dispatcher for every provider SDK/CLI runtime. */
  runtime: ProviderRuntimeGateway;
  /**
   * The single chat control service the three transport verbs
   * (`chat.send`/`chat.abort`/`chat.cancel-queued`) delegate to.
   *
   * Production supplies the one process-wide instance the composition root
   * builds (`server/index.ts`), so a WebSocket turn and a scheduled send reach
   * the *same* object. This seam is how the wiring criterion
   * (`server/modules/websocket/tests/chat-control-wiring.test.ts`) injects a
   * counting spy and reads "the handler called the control service once" without
   * a second instance anywhere.
   *
   * Optional only for the many existing harnesses that drive the gateway with a
   * bare `{ runtime }`; when it is absent the connection resolves exactly one
   * control service over the same `runtime` (see {@link resolveChatControl}), so
   * those callers keep the behaviour they had. The production path never relies
   * on that default — it passes the instance explicitly.
   */
  control?: ChatControlSeam;
  /**
   * The single access entry every control verb shares (AC-196's
   * `chat.stop-task`, AC-197's `chat.background-task`, and AC-198's reworked
   * `chat.cancel-queued`).
   *
   * Defaults to this module's own {@link assertSessionAccess}. The seam exists
   * so a criterion can hand over a counting spy and observe that all three
   * verbs go through the *same* entry, rather than each handler carrying a check
   * of its own — the asymmetry that let `chat.cancel-queued` ship with no
   * ownership check while its siblings had one.
   */
  assertSessionAccess?: (
    userId: string | number | null,
    session: ReturnType<typeof sessionsDb.getSessionById>,
  ) => boolean;
  /**
   * The capability seam the two resident control verbs share.
   *
   * Defaults to this module's own {@link defaultResidentControlVerbSupported},
   * which reads the shipped matrix plus the session's stored lifecycle mode. The
   * seam exists so a criterion can drive the *unsupported* arm of the control
   * plane directly — the shipped matrix declares `stopTask` true, so without an
   * injectable reader a criterion could not reach the gate at all — and so it
   * can observe that `chat.stop-task` and `chat.background-task` ask the same
   * question rather than each carrying a check of its own.
   */
  residentControlVerbSupported?: (
    provider: LLMProvider,
    sessionId: string,
    verb: 'stopTask' | 'backgroundTasks',
  ) => boolean;
  /** Test seam: replaces the default that discards a client-supplied `options.env`. */
  dropClientEnv?: (options: AnyRecord) => AnyRecord;
  /**
   * Where a subscription reports that a browser is now on a session.
   *
   * A subscription is the one client action that says "someone is watching this
   * session", and the host layer is what has to hear it: a resident process is
   * held across turns, so "who is attached" is a fact its lifetime is reasoned
   * about from. The manager's `attachViewer` is deliberately *not* activity (it
   * never moves `lastActivityAt`; see the manager's own rule), so routing it
   * here changes nothing about when a host closes — what it changes is that the
   * host layer is told at all.
   *
   * Optional, defaulting to the process-wide manager, for the same reason
   * `dropClientEnv` is: the composition root has nothing to say about it, while
   * a criterion that drove a manager of its own can hand that one over and see
   * the call land on it. Narrow on purpose — these are the only verbs the chat
   * gateway has any business calling.
   *
   * `closeHostForEditAndWait` joined it with the resident edit-send rebuild: an
   * edit on a resident session has to end the process holding the conversation
   * before a replacement can be started from the truncation point, and that
   * ordering — plus the driver's own refusal — is only observable through a seam
   * that reports the close landing. It is optional where the viewer half is not,
   * because the two answer different questions: a harness that hands over a host
   * *watcher* has said nothing about closing, and a session whose seam cannot
   * close is not one to crash a run over — the process-wide manager answers for
   * it instead.
   */
  sessionHostManager?: Pick<SessionHostManager, 'attachViewer'> &
    Partial<Pick<SessionHostManager, 'closeHostForEditAndWait'>>;
  /**
   * The task table read seam for the stop-task control verb.
   *
   * Defaults to the process-wide reducer table below. A criterion injects its
   * own reader — built on the same `createClaudeTaskReducer()` — so it can drive
   * a frame sequence into the table and read the very table the handler
   * consulted, rather than a second registry the handler never saw.
   */
  getTask?: (sessionId: string, taskId: string) => { state: ActivityTask['state'] } | null;
  /**
   * How long the handler waits for the task table to show the task settled after
   * a `requested` driver call, and how often it re-reads it.
   *
   * Injectable so the criterion can reach the never-stopped arm in milliseconds.
   * Production's window is short on purpose: the SDK's `task_notification`
   * follows the stop within a round trip when it arrives at all, so a longer
   * wait would only delay the honest `timeout`.
   */
  stopTaskConfirmTimeoutMs?: number;
  stopTaskConfirmPollMs?: number;
  /**
   * Where a connection's `ui.hello` identity is recorded and forgotten.
   *
   * Defaults to the process-wide registry, which is the listing the MCP tools
   * read — one registry per server run, so a device's tabs and the identity the
   * gateway stored for them cannot be two different sets. The seam exists so a
   * criterion can drive registrations and closes against a registry of its own
   * without leaving devices behind for the next case to read.
   */
  uiClients?: UiClientRegistry;
  /**
   * Where a connection's `ui.state_response` is routed: the open request that
   * asked for it.
   *
   * Defaults to the process-wide round trip, which is the one the MCP tools'
   * `ui_visible_context` call goes through — one instance per server run, so an
   * answer and the question it belongs to cannot be held by two different
   * tables. The seam exists so a criterion can hand in its own service and read
   * the frame the gateway actually routed.
   */
  uiStateRequests?: UiStateRequestService;
  /**
   * Where a connection's `ui.navigate_ack` / `ui.navigate_result` frames are
   * routed: the open navigation that wrote the instruction, and the in-memory
   * record the final outcome belongs to.
   *
   * Defaults to the process-wide navigation service, which is the one the MCP
   * tool's `ui_open_session` writes through — one instance per server run, so an
   * instruction and the answer to it cannot be held by two different logs. The
   * seam exists so a criterion can hand in its own service and read the frames
   * the gateway actually routed.
   */
  uiNavigations?: UiNavigationService;
  /** The cockpit hub, mounted by the composition root; absent in harnesses that never drive it. */
  cockpitHub?: CockpitHubSeam;
  /**
   * The shared-instance WebSocket gate (GOAL-067 / MU-05).
   *
   * Present only when the process runs in shared-instance mode. The connection binds
   * its upgrade proof here, which makes two things true that the single-user JWT path
   * does not need: `userId` is the shared `Principal`, and EVERY inbound frame is
   * classified and decided before the switch below can reach a handler. A denied frame
   * is answered with `protocol_error` / `AUTHORIZATION_DENIED` and no business code
   * runs; a revoked principal closes the socket (`4001`) on its next frame.
   *
   * `null` (absent) is the single-user install: the connection behaves exactly as it
   * did before this seam existed.
   */
  sharedInstance?: SharedInstanceWsGateSeam;
  /**
   * The write commit-point re-check (GOAL-067 / MU-10).
   *
   * Installed by {@link handleChatConnection} when the connection is bound to a
   * shared-instance Principal. `dispatchRun` calls it after `beforeRun` (which
   * can await an edit's host close/rewind) and before the provider write, so a
   * revocation inside that window refuses the write instead of letting it land
   * under an authority the caller no longer holds. Absent in single-user mode,
   * where there is no role gate to re-read.
   */
  reauthorizeWrite?: (userId: string | number | null) => { allowed: boolean; reason: string } | null;
};

/**
 * The dependencies with the control service resolved, as the three transport
 * verbs see them. `handleChatConnection` resolves the seam once and passes this
 * down, so a handler never has to re-derive (or re-construct) a control.
 *
 * `editPreparation` rides along for the same reason: the edit-send handler must
 * use the host-close seam this connection was given, not a service built around
 * the process-wide manager.
 */
type ResolvedChatWebSocketDependencies = ChatWebSocketDependencies & {
  control: ChatControlSeam;
  editPreparation: ChatEditPreparationService;
};

const DEFAULT_STOP_TASK_CONFIRM_TIMEOUT_MS = 5_000;
const DEFAULT_STOP_TASK_CONFIRM_POLL_MS = 25;

/**
 * Grants or refuses a control verb access to one session.
 *
 * The single entry the "stop something" verbs share (AC-196's `chat.stop-task`
 * today; AC-197's `chat.background-task` and AC-198's reworked
 * `chat.cancel-queued` next). It is deliberately the only place that decides
 * this: the alternative — each handler re-deriving it — is how one verb ends up
 * without a check while its sibling has one, which is exactly what happened to
 * `chat.cancel-queued`.
 *
 * A session row carries no owner column, so "belongs to this user" cannot be
 * read off the row. The app authenticates at the websocket upgrade, so access is
 * granted to an authenticated request (a user id was read off the upgrade) and
 * refused otherwise; an unauthenticated socket gets `forbidden` and no driver is
 * called. `session` is taken as a parameter so the shape of the check does not
 * change when the row grows an owner: only this function has to move.
 */
/**
 * The shared access entry moved to the control contract leaf
 * (`chat-control.contract.ts`) so the control service can use it without
 * importing this transport module. Re-exported here so every existing importer
 * — the `chat-control-access` criterion reads it from this path — is unchanged.
 */
export { assertSessionAccess };

/**
 * The access entry a control handler must call: the injected seam when one was
 * provided, the process default otherwise.
 *
 * Every control verb resolves it here rather than reaching for the module
 * function directly, so an injected entry sees all of them. That is the seam
 * AC-198's criterion reads to prove the three verbs share one entry rather than
 * each carrying an inline check.
 */
function accessEntry(
  dependencies: ChatWebSocketDependencies,
): (userId: string | number | null, session: ReturnType<typeof sessionsDb.getSessionById>) => boolean {
  return dependencies.assertSessionAccess ?? assertSessionAccess;
}

/**
 * One resident control verb, named as the capability matrix states it.
 *
 * The two members are the matrix's own `residentFeatures` keys, not a second
 * vocabulary: a caller asks for the verb it is about to place, and the answer
 * comes from the field whose name matches — so a verb that gains a capability
 * field is wired by naming it here, not by re-deriving what "supported" means.
 */
type ResidentControlVerb = 'stopTask' | 'backgroundTasks';

/**
 * Whether one session's provider declares the resident control verb, read from
 * the shipped capability matrix.
 *
 * This is the control plane stating the *verb-level* verdict itself, before it
 * addresses any particular task. Two properties make that worth doing here
 * rather than only inside the runtime gateway:
 *
 *  - the refusal stops depending on the addressing store. A provider that cannot
 *    stop a background task cannot stop *any* task, so with the gate off the
 *    honest answer is `unsupported` whatever id was named — not `unknown-task`,
 *    which is what the table check would otherwise produce first;
 *  - the verdict becomes the same rule the dock's disabled state mirrors. The
 *    dock disables a control from `GET /api/providers/capabilities` plus the
 *    session's lifecycle mode; this reads those two facts the same way, so the
 *    control that will not be clicked and the request that will be refused
 *    cannot disagree.
 *
 * A `resident` session is the only one this applies to. The per-run route is a
 * different placement — the runtime's own `stopTask` / `backgroundTask` on the
 * process the turn ran on — and the matrix's `residentFeatures` says nothing
 * about it, so a per-run session answers `supported` and keeps its route
 * unchanged. A declaration is read as absent-is-false, the matrix's own
 * "unmeasured is not a promise" discipline; a lookup that throws (no database,
 * no such session) fails open to `true`, because a probe that could not be taken
 * must not become a new reason to refuse.
 */
function defaultResidentControlVerbSupported(
  provider: LLMProvider,
  sessionId: string,
  verb: ResidentControlVerb,
): boolean {
  try {
    if (sessionsDb.getSessionLifecycleMode(sessionId) !== 'resident') {
      return true;
    }
    const features = providerCapabilitiesService.getProviderCapabilities(provider)?.residentFeatures;
    return verb === 'stopTask' ? features?.stopTask === true : features?.backgroundTasks === true;
  } catch {
    return true;
  }
}

/**
 * The capability entry a control handler must consult: the injected seam when
 * one was provided, the process default otherwise.
 *
 * Resolved through one function for the same reason {@link accessEntry} is: a
 * criterion hands over its own reader and observes that the verbs ask the *same*
 * question, and the two handlers cannot drift into disagreeing about what the
 * matrix said.
 */
function residentControlVerbEntry(
  dependencies: ChatWebSocketDependencies,
): (provider: LLMProvider, sessionId: string, verb: ResidentControlVerb) => boolean {
  return dependencies.residentControlVerbSupported ?? defaultResidentControlVerbSupported;
}

/**
 * The chat control service one connection's three transport verbs delegate to.
 *
 * The injected instance wins — production's single process-wide object, or a
 * criterion's counting spy. Only when a harness supplied none (the many existing
 * gateway harnesses that pass a bare `{ runtime }`) is one built here, over that
 * same runtime, so those callers keep working unchanged. `assertSessionAccess`
 * rides along so a harness that injected its own access entry keeps observing
 * `chat.cancel-queued` through it — the one control verb whose ownership check
 * now lives behind the service.
 */
function resolveChatControl(dependencies: ChatWebSocketDependencies): ChatControlSeam {
  return (
    dependencies.control ??
    createChatControlService({
      runtime: dependencies.runtime,
      assertSessionAccess: dependencies.assertSessionAccess,
      // The commit-point guard must reach `dispatchRun` through the control
      // service, which is where `chat.send`'s dispatch actually happens.
      reauthorizeWrite: dependencies.reauthorizeWrite,
    })
  );
}

/**
 * The edit preparation one connection's `chat.edit-send` uses.
 *
 * The orchestration itself lives in `chat-edit-preparation.service.ts`; this
 * function only points its injected seams at the shipped services — and at the
 * host-close seam this connection was handed, when it can close. Read through
 * the seam rather than the process-wide manager so a criterion that drove a
 * manager of its own observes the close, while every harness that passed a
 * bare `{ runtime }` still reaches production's manager.
 */
function resolveEditPreparation(
  dependencies: ChatWebSocketDependencies,
): ChatEditPreparationService {
  const seam = dependencies.sessionHostManager;
  const closeHostForEditAndWait =
    seam && typeof seam.closeHostForEditAndWait === 'function'
      ? (sessionId: string) => seam.closeHostForEditAndWait!(sessionId)
      : (sessionId: string) => sessionHostManager.closeHostForEditAndWait(sessionId);

  return createChatEditPreparationService({
    resolveEditAnchor: (sessionId, anchorId) => sessionsService.resolveEditAnchor(sessionId, anchorId),
    providerRewindsForEdit: (sessionId) => sessionsService.providerRewindsForEdit(sessionId),
    isResidentSession: (sessionId) => sessionsDb.getSessionLifecycleMode(sessionId) === 'resident',
    rewindSessionForEdit: (sessionId, keepThroughId, replacementText) =>
      sessionsService.rewindSessionForEdit(sessionId, keepThroughId, replacementText),
    closeHostForEditAndWait,
  });
}


/**
 * Handles `chat.send`: parses the frame, hands the turn to the shared control
 * service and translates the result to the one frame a refusal produces.
 *
 * The session row, provider availability and run registration all live behind
 * `control.send`; this handler neither reads them nor touches the provider
 * runtime. The requesting socket rides along as the run's connection so the
 * stream reaches the same client it always did.
 */
async function handleChatSend(
  ws: WebSocket,
  userId: string | number | null,
  data: AnyRecord,
  dependencies: ResolvedChatWebSocketDependencies
): Promise<void> {
  const deliveryId = readClientDeliveryId(data);
  const sessionId = readRequiredSessionId(data);
  if (!sessionId) {
    sendProtocolError(ws, 'SESSION_ID_REQUIRED', 'chat.send requires a sessionId.', undefined, deliveryId);
    return;
  }

  // `onRefuse` is called on this very tick — every `send` refusal is decided
  // before `control.send` yields — so a refusal lands on the socket the instant
  // the frame was handled, exactly as the old inline handler's synchronous
  // `dispatchRun` did. A transport that reads the refusal synchronously (the
  // resident busy-input criterion) depends on that tick. `refusedSync` stops the
  // async tail below from writing the same frame a second time.
  let refusedSync = false;
  const result = await dependencies.control.send(
    { userId, via: 'websocket' },
    {
      sessionId,
      content: typeof data.content === 'string' ? data.content : '',
      options: (data.options ?? {}) as AnyRecord,
      connection: ws,
      onRefuse: (refusal) => {
        refusedSync = true;
        sendProtocolError(ws, refusal.code, refusal.message, sessionId, deliveryId);
      },
    },
  );

  if (!result.ok) {
    if (!refusedSync) {
      sendProtocolError(ws, result.code, result.message, sessionId, deliveryId);
    }
    return;
  }

  // The server took this send. Answer the requesting socket with the one frame
  // that says so, correlated by the client's own id; `runId` is the turn this
  // send belongs to (null only for a resident send whose compat window has
  // closed). A client that stated no id gets no frame — it predates the
  // correlation and falls back to its own heuristic.
  if (deliveryId) {
    sendChatSendAccepted(ws, sessionId, result.runId, deliveryId);
  }

  // The handler's own promise is the frame barrier the per-run parity harness
  // awaits: `send` deliberately resolves at registration — the run keeps going
  // after it — so without this the harness would read the socket's frames before
  // the terminal `complete` arrived. This mirrors the old inline `chat.send`,
  // which awaited the whole `dispatchRun`. No frame is written here; the run's
  // own stream is.
  await result.completion;
}

type ResolvedSendTarget = {
  sessionId: string;
  session: NonNullable<ReturnType<typeof sessionsDb.getSessionById>>;
  provider: LLMProvider;
};

/**
 * Shared front half of `chat.send` and `chat.edit-send`: the session row and
 * provider come from the database, never from the client.
 */
function resolveSendTarget(
  ws: WebSocket,
  data: AnyRecord,
  dependencies: ChatWebSocketDependencies,
  frameName: string,
  deliveryId?: string,
): ResolvedSendTarget | null {
  const sessionId = readRequiredSessionId(data);
  if (!sessionId) {
    sendProtocolError(ws, 'SESSION_ID_REQUIRED', `${frameName} requires a sessionId.`, undefined, deliveryId);
    return null;
  }

  const session = sessionsDb.getSessionById(sessionId);
  if (!session) {
    sendProtocolError(
      ws,
      'SESSION_NOT_FOUND',
      `Session "${sessionId}" was not found. Create it via POST /api/providers/sessions first.`,
      sessionId,
      deliveryId,
    );
    return null;
  }

  const provider = session.provider as LLMProvider;
  if (!dependencies.runtime.hasRuntime(provider)) {
    sendProtocolError(ws, 'UNSUPPORTED_PROVIDER', `Provider "${provider}" is not available.`, sessionId, deliveryId);
    return null;
  }

  return { sessionId, session, provider };
}

/**
 * The run dispatcher moved to its own leaf (`chat-run-dispatch.service.ts`) so
 * the transport-agnostic control service can import it without importing this
 * module back. Re-exported here so every existing importer is unchanged.
 */
export { dispatchRun };

/**
 * Handles `chat.edit-send`: replaces an already-sent message and everything
 * after it with a new turn.
 *
 * Nothing is deleted from the transcript file: the abandoned attempt stays
 * there and is no longer part of the live conversation (Claude Code's rewind
 * and Codex's fork-with-cut-point produce the same shape). The shared
 * preparation lives in `chat-edit-preparation.service.ts`; this handler only
 * dispatches. A replacement run that finishes records the explicit intent,
 * which is the only thing the read side projects superseded rows from.
 */
async function handleChatEditSend(
  ws: WebSocket,
  userId: string | number | null,
  data: AnyRecord,
  dependencies: ResolvedChatWebSocketDependencies
): Promise<void> {
  const deliveryId = readClientDeliveryId(data);
  const resolved = resolveSendTarget(ws, data, dependencies, 'chat.edit-send', deliveryId);
  if (!resolved) {
    return;
  }

  const { sessionId, session, provider } = resolved;
  const anchorId = typeof data.anchorId === 'string' ? data.anchorId.trim() : '';
  if (!anchorId) {
    sendProtocolError(ws, 'ANCHOR_REQUIRED', 'chat.edit-send requires the anchorId of the message being replaced.', sessionId, deliveryId);
    return;
  }
  // Read-only: the lookup and recovery shape decide the plan before any touch.
  const preparation = dependencies.editPreparation;
  const replacementText = typeof data.content === 'string' ? data.content : '';
  const outcome = await preparation.prepare({ sessionId, provider, anchorId, replacementText });
  if (outcome.kind === 'unsupported-provider') {
    sendProtocolError(
      ws,
      'EDIT_NOT_SUPPORTED',
      `Provider "${provider}" cannot replace an already-sent message.`,
      sessionId,
      deliveryId,
    );
    return;
  }
  if (outcome.kind === 'anchor-not-found') {
    sendProtocolError(ws, 'ANCHOR_NOT_FOUND', 'That message is no longer in the transcript.', sessionId, deliveryId);
    return;
  }
  if (outcome.kind === 'lookup-failed') {
    sendProtocolError(ws, 'ANCHOR_LOOKUP_FAILED', `Could not read the transcript: ${outcome.message}`, sessionId, deliveryId);
    return;
  }

  const { plan } = outcome;
  let replacementRun: { status: string; writer: { hasEmittedErrorFrame: boolean } } | undefined;
  const { started, error: runError } = await dispatchRun(
    ws,
    userId,
    sessionId,
    session,
    data,
    dependencies,
    // Empty for a provider that replaces its own binding: that provider's
    // runtime resumes from whatever transcript the session now points at, and a
    // Claude resume anchor it never reads would be a second, wrong statement of
    // where to continue.
    preparation.runtimeOptions(plan),
    async (run) => {
      replacementRun = run;
      // The replacement run is registered: this send is accepted. Answered
      // before the rewind work below, which can take a while, so the client's ack
      // deadline measures registration rather than how long the old host takes
      // to close. The frame goes out once — `beforeRun` is called once per
      // admitted run.
      if (deliveryId) {
        sendChatSendAccepted(ws, sessionId, run.runId, deliveryId);
      }
      // Admitted. Announce the truncation first (a second tab watching this
      // session has to drop the superseded turns too), then let the preparation
      // close the resident host and replace the provider binding in order.
      const applied = await preparation.apply(plan, {
        onTruncate: () => {
          run.writer.send({
            kind: 'history_truncated',
            provider: plan.provider,
            sessionId: plan.sessionId,
            anchorId: plan.anchorId,
          });
        },
      });

      if (applied.kind === 'failed') {
        // Ends the run before the provider is asked to continue a conversation
        // whose old context was not retired. `dispatchRun`'s catch settles it and
        // the run reports below.
        const what =
          applied.stage === 'close'
            ? 'The process holding the old conversation did not close'
            : 'The conversation could not be rewound';
        throw new Error(`${what}: ${applied.message}`);
      }
    },
  );
  // One report for the whole edit preparation. It covers the old host that would
  // not close, the provider binding that would not be replaced, and the process
  // that would not come back up — each means the same thing to the person who
  // pressed edit: the conversation was not restarted, so the old turn is still
  // there. Reported only for a run that was actually admitted, so a busy refusal
  // keeps its own `RUN_IN_PROGRESS` and is not relabelled.
  if (started && runError && plan.mutatesBeforeRun) {
    sendProtocolError(ws, 'EDIT_REWIND_FAILED', `Could not restart the conversation: ${runError}`, sessionId, deliveryId);
  } else if (started && !runError && replacementRun?.status === 'completed'
      && !replacementRun.writer.hasEmittedErrorFrame) {
    // Explicit intent, recorded only after the replacement finished; nothing else writes it.
    sessionTurnSupersessionsDb.record({ sessionId, supersededUserRowId: plan.anchorId });
  }
}

/**
 * Handles `chat.abort`: cancels the run for one app session through the shared
 * control service and emits the terminal `complete` on its behalf (runtimes skip
 * their own complete for aborted runs, and the registry drops any duplicate).
 *
 * The "is a run live" verdict stays here, as it always has, and is taken before
 * the control service is asked to stop anything — a session with no running run
 * answers `NO_ACTIVE_RUN` without a driver call. When a run *is* live the stop
 * itself (access, provider resolution, the provider's own abort, and the
 * terminal `complete` on the run's behalf) is the control service's; this
 * handler only parses the frame and translates a refusal.
 */
async function handleChatAbort(
  ws: WebSocket,
  userId: string | number | null,
  data: AnyRecord,
  dependencies: ResolvedChatWebSocketDependencies
): Promise<void> {
  const sessionId = readRequiredSessionId(data);
  if (!sessionId) {
    sendProtocolError(ws, 'SESSION_ID_REQUIRED', 'chat.abort requires a sessionId.');
    return;
  }

  const run = chatRunRegistry.getRun(sessionId);
  if (!run || run.status !== 'running') {
    sendProtocolError(ws, 'NO_ACTIVE_RUN', `Session "${sessionId}" has no active run.`, sessionId);
    return;
  }

  const result = await dependencies.control.abort({ userId, via: 'websocket' }, { sessionId });
  if (!result.ok) {
    sendProtocolError(ws, result.code, result.message, sessionId);
  }
}

/**
 * Handles `chat.cancel-queued`: withdraws a message that a busy send queued in
 * the provider's own process, before that process has started running it.
 *
 * The withdrawal is not the same request as `chat.abort`: aborting stops the
 * turn that is running, while this one takes back a turn that has not started
 * and leaves the running one alone. The address is the message, not the session
 * — a session can have several messages queued, and only the sender knows which
 * one it is taking back — and the id is the one the host stamped the frame with
 * when it wrote it.
 *
 * The verdict is reported as it is, including `already-started`: a message the
 * process has begun running cannot be withdrawn any more, and saying so is the
 * honest answer. `unknown` means the seam could not carry the question at all
 * (no live resident host, or a gateway with no withdrawal verb), which is
 * deliberately not the same answer as "it was already running".
 *
 * The shape matches its two control siblings (`chat.stop-task`,
 * `chat.background-task`): the three fields are required and the request must
 * belong to the session — but the session lookup, provider resolution and the
 * shared access entry now all live behind `control.cancelQueued`, so this
 * handler only parses the frame and formats the receipt. A forbidden request
 * answers with the same receipt kind (the frontend drops this kind as a control
 * frame; changing it would make the client append it as an ordinary message)
 * carrying `result: 'forbidden'` and places no withdrawal. `requestId` was added
 * here so a caller can correlate the receipt with the request it sent, which is
 * what lets the ownership refusal be told apart from an unrelated frame.
 */
async function handleChatCancelQueued(
  ws: WebSocket,
  userId: string | number | null,
  data: AnyRecord,
  dependencies: ResolvedChatWebSocketDependencies
): Promise<void> {
  const sessionId = readRequiredSessionId(data);
  if (!sessionId) {
    sendProtocolError(ws, 'SESSION_ID_REQUIRED', 'chat.cancel-queued requires a sessionId.');
    return;
  }

  const messageUuid = typeof data.messageUuid === 'string' ? data.messageUuid.trim() : '';
  if (!messageUuid) {
    sendProtocolError(
      ws,
      'MESSAGE_UUID_REQUIRED',
      'chat.cancel-queued requires the messageUuid of the queued message.',
      sessionId
    );
    return;
  }

  const requestId = typeof data.requestId === 'string' ? data.requestId.trim() : '';
  if (!requestId) {
    sendProtocolError(ws, 'REQUEST_ID_REQUIRED', 'chat.cancel-queued requires a requestId.', sessionId);
    return;
  }

  const result = await dependencies.control.cancelQueued(
    { userId, via: 'websocket' },
    { sessionId, messageUuid },
  );

  sendJson(ws, {
    kind: 'queued_input_cancel_result',
    sessionId,
    messageUuid,
    requestId,
    result,
    timestamp: new Date().toISOString(),
  });
}

/**
 * Handles `chat.stop-task`: stops one named background task of a session, with
 * the request placed through the provider's own process and the confirmation
 * taken from the task table's own event.
 *
 * The shape is deliberately "validate, place, wait, report", and every refusal
 * happens **before** the driver is touched:
 *
 *  1. the three fields (`sessionId`, `taskId`, `requestId`) are required;
 *  2. the session must exist;
 *  3. the request must belong to the session (`assertSessionAccess`);
 *  4. the session's provider must declare the verb at all — a resident session
 *     whose matrix says `stopTask: false` is `unsupported` here, before the task
 *     is even looked up, because that provider cannot stop *any* task;
 *  5. the task must be in the table and not already terminal;
 *  6. only then is the runtime asked, and the capability matrix decides whether
 *     the provider can carry it at all.
 *
 * The receipt never carries a task state and never writes one. `requested` means
 * the request was placed *and* the table confirmed the task left `running`
 * inside the bound; `timeout` means it was placed but no such confirmation
 * arrived, with the table left untouched; `forbidden` and `unknown-task` are the
 * two refusals the task table and the access entry produce, and `unsupported`
 * covers both "this provider declares no such verb" (step 4) and "the driver
 * would not place it" (step 6) — the caller can tell them apart by the
 * capability it read, which is the same read the dock's disabled state goes by.
 * The `task_notification(stopped)` frame is what actually moves the table — this
 * handler reads it, it does not stand in for it.
 */
async function handleChatStopTask(
  ws: WebSocket,
  userId: string | number | null,
  data: AnyRecord,
  dependencies: ChatWebSocketDependencies
): Promise<void> {
  const sessionId = readRequiredSessionId(data);
  if (!sessionId) {
    sendProtocolError(ws, 'SESSION_ID_REQUIRED', 'chat.stop-task requires a sessionId.');
    return;
  }

  const taskId = typeof data.taskId === 'string' ? data.taskId.trim() : '';
  if (!taskId) {
    sendProtocolError(ws, 'TASK_ID_REQUIRED', 'chat.stop-task requires a taskId.', sessionId);
    return;
  }

  const requestId = typeof data.requestId === 'string' ? data.requestId.trim() : '';
  if (!requestId) {
    sendProtocolError(ws, 'REQUEST_ID_REQUIRED', 'chat.stop-task requires a requestId.', sessionId);
    return;
  }

  const session = sessionsDb.getSessionById(sessionId);
  if (!session) {
    sendProtocolError(ws, 'SESSION_NOT_FOUND', `Session "${sessionId}" was not found.`, sessionId);
    return;
  }

  const reply = (result: ControlStopTaskResult): void => {
    sendJson(ws, {
      kind: 'control_result',
      sessionId,
      requestId,
      result,
      timestamp: new Date().toISOString(),
    });
  };

  // Ownership is checked before the task table and long before any driver call,
  // so a forbidden request can neither learn what tasks exist nor place a stop.
  // Resolved through the shared entry (and therefore through the injected seam)
  // so all three control verbs are observed on the one check.
  if (!accessEntry(dependencies)(userId, session)) {
    reply('forbidden');
    return;
  }

  // The verb-level verdict, taken before the task is addressed: a provider that
  // declares no resident stop cannot stop a task it holds either, so the refusal
  // is `unsupported` for any id rather than `unknown-task` for this one.
  const provider = session.provider as LLMProvider;
  if (!residentControlVerbEntry(dependencies)(provider, sessionId, 'stopTask')) {
    reply('unsupported');
    return;
  }

  const getTask = dependencies.getTask ?? defaultGetTask;
  const task = getTask(sessionId, taskId);
  if (!task || TERMINAL_TASK_STATES.has(task.state)) {
    reply('unknown-task');
    return;
  }

  const outcome =
    (await dependencies.runtime.controlStopTask?.(provider, sessionId, taskId)) ?? 'unsupported';
  if (outcome !== 'requested') {
    reply(outcome);
    return;
  }

  const settled = await waitForTaskSettled(
    getTask,
    sessionId,
    taskId,
    dependencies.stopTaskConfirmTimeoutMs ?? DEFAULT_STOP_TASK_CONFIRM_TIMEOUT_MS,
    dependencies.stopTaskConfirmPollMs ?? DEFAULT_STOP_TASK_CONFIRM_POLL_MS,
  );
  reply(settled ? 'requested' : 'timeout');
}

/**
 * The per-socket activity-protocol subscriptions, so a socket that subscribes to
 * the same session twice is left with one feed and a dead socket leaves none.
 *
 * Mirrors the heartbeat's own bookkeeping: the subscription is keyed by the
 * session on the socket that opened it, and its unsubscribe is dropped on the
 * socket's close/error.
 */
const activityFeedsBySocket = new WeakMap<WebSocket, Map<string, () => void>>();

/**
 * Subscribes one socket to the activity protocol's frames for one session.
 *
 * The store hands the joiner its current snapshot the instant it subscribes
 * (`activity.snapshot`, whole — every field, tasks and schedules included) and
 * a whole-snapshot `activity.upsert` on every `recordChange` after that. That is
 * what lets the client draw the background panel from a snapshot on first load
 * and then watch it change without a reload or a poll — the two readings AC-194
 * turns on. A session already fed on this socket is left alone so a re-sent
 * `activity.subscribe` does not double the frame rate.
 *
 * Reached only through {@link handleActivitySubscribe}, never through
 * `chat.subscribe`: the run's frame sequence is a frozen contract, and the
 * `activity.snapshot` this hands a joiner is a frame that contract does not
 * carry (see the comment in `handleChatSubscribe`).
 */
export function attachActivityFeed(ws: WebSocket, sessionId: string): void {
  const bySession = activityFeedsBySocket.get(ws) ?? new Map<string, () => void>();
  activityFeedsBySocket.set(ws, bySession);
  if (bySession.has(sessionId)) {
    return;
  }

  const sendFrame = (frame: unknown): void => {
    if (ws.readyState !== WS_OPEN_STATE) {
      return;
    }
    try {
      sendJson(ws, frame);
    } catch {
      // A socket that throws on send is one the close/error path would have
      // handled anyway; the feed is dropped with it.
    }
  };

  const unsubscribe = activityStore.subscribe(sessionId, sendFrame);

  const stopFeed = (): void => {
    unsubscribe();
    bySession.delete(sessionId);
    if (bySession.size === 0) {
      activityFeedsBySocket.delete(ws);
    }
    // Drop only this session's feed from the socket's shared close/error pair.
    detachTeardown();
  };

  const detachTeardown = onSocketTeardown(ws, stopFeed);
  bySession.set(sessionId, stopFeed);
}

/**
 * Handles `activity.subscribe`: starts feeding this socket the activity
 * protocol's frames for one session.
 *
 * It is deliberately its own verb rather than a side effect of `chat.subscribe`.
 * A `chat.subscribe` reply is the run's frame sequence, and that sequence is a
 * frozen contract: the per-run frame-parity criterion
 * (`session-host-per-run-parity.test.ts`, AC-155) compares it against a baseline
 * recorded on the tree that predates the session-host layer and flags any added
 * frame as a regression. Attaching the feed there injected an `activity.snapshot`
 * frame into that stream and red the criterion; splitting the verb keeps the run
 * stream byte-stable for a client (or a criterion) that never asks for activity,
 * and makes the subscription an explicit opt-in for a client that wants the
 * task/schedule panel. The reply is the store's own contract: a whole
 * `activity.snapshot` for the joiner first, then a whole-snapshot
 * `activity.upsert` per change.
 */
function handleActivitySubscribe(ws: WebSocket, data: AnyRecord): void {
  const sessionId = readRequiredSessionId(data);
  if (!sessionId) {
    sendProtocolError(ws, 'INVALID_SESSION_ID', 'activity.subscribe requires a sessionId');
    return;
  }
  attachActivityFeed(ws, sessionId);
}

/**
 * Handles `chat.background-task`: promotes one running *foreground* tool of a
 * session to a background task, with the request placed through the provider's
 * own process.
 *
 * The address is the Turn Tracker, not the task table. A foreground tool is not
 * a task until the CLI backgrounds it, so at the moment the request arrives the
 * table has no row for it — the id names a `tool_use` the tracker still holds as
 * pending. The handler therefore refuses every request whose `toolUseId` is not
 * the tracker's currently pending foreground tool, and never reads the task table
 * at all.
 *
 * The shape is "validate, address, place, report", and every refusal happens
 * **before** the driver is touched:
 *
 *  1. the three fields (`sessionId`, `toolUseId`, `requestId`) are required — the
 *     no-toolUseId "background everything" form is refused here, so the driver is
 *     only ever reached with a string id;
 *  2. the session must exist;
 *  3. the request must belong to the session (`assertSessionAccess`);
 *  4. the session's provider must declare the verb at all — a resident session
 *     whose matrix says `backgroundTasks: false` is `unsupported` here, before
 *     the tracker is consulted, for the same reason its stop sibling is;
 *  5. the requested `toolUseId` must equal the Turn Tracker's pending foreground
 *     tool (`readSessionForegroundToolUseId`) — anything else is
 *     `no-foreground-match`, with the driver un-called and no state moved;
 *  6. only then is the runtime asked, and the capability matrix decides whether
 *     the provider can carry it at all.
 *
 * The receipt never carries or writes a task state. `requested` means the request
 * was accepted and placed; whether the task then appears is the reducer's, driven
 * by the frames the CLI emits — this handler writes nothing and the tracker is
 * only ever read.
 */
async function handleChatBackgroundTask(
  ws: WebSocket,
  userId: string | number | null,
  data: AnyRecord,
  dependencies: ChatWebSocketDependencies
): Promise<void> {
  const sessionId = readRequiredSessionId(data);
  if (!sessionId) {
    sendProtocolError(ws, 'SESSION_ID_REQUIRED', 'chat.background-task requires a sessionId.');
    return;
  }

  const toolUseId = typeof data.toolUseId === 'string' ? data.toolUseId.trim() : '';
  if (!toolUseId) {
    sendProtocolError(
      ws,
      'TOOL_USE_ID_REQUIRED',
      'chat.background-task requires the toolUseId of the foreground tool.',
      sessionId
    );
    return;
  }

  const requestId = typeof data.requestId === 'string' ? data.requestId.trim() : '';
  if (!requestId) {
    sendProtocolError(ws, 'REQUEST_ID_REQUIRED', 'chat.background-task requires a requestId.', sessionId);
    return;
  }

  const session = sessionsDb.getSessionById(sessionId);
  if (!session) {
    sendProtocolError(ws, 'SESSION_NOT_FOUND', `Session "${sessionId}" was not found.`, sessionId);
    return;
  }

  const reply = (result: ControlBackgroundTaskResult): void => {
    sendJson(ws, {
      kind: 'control_result',
      sessionId,
      requestId,
      result,
      timestamp: new Date().toISOString(),
    });
  };

  // Ownership is checked before the tracker and long before any driver call, so
  // a forbidden request can neither learn what foreground tools exist nor place a
  // background request. Resolved through the shared entry (and therefore through
  // the injected seam) so all three control verbs are observed on the one check.
  if (!accessEntry(dependencies)(userId, session)) {
    reply('forbidden');
    return;
  }

  // The addressing store is the Turn Tracker, never the task table: a foreground
  // tool has no task row yet, and a request that does not name the tracker's
  // pending tool is refused with no driver call and no state moved.
  const provider = session.provider as LLMProvider;
  if (!residentControlVerbEntry(dependencies)(provider, sessionId, 'backgroundTasks')) {
    reply('unsupported');
    return;
  }

  const pendingToolUseId = readSessionForegroundToolUseId(sessionId);
  if (pendingToolUseId !== toolUseId) {
    reply('no-foreground-match');
    return;
  }

  const outcome =
    (await dependencies.runtime.controlBackgroundTask?.(provider, sessionId, toolUseId)) ?? 'unsupported';
  reply(outcome);
}

/**
 * Handles `chat.subscribe`: for each requested session, reports whether a run
 * is processing, re-attaches the live stream to this socket, replays missed
 * events (seq > lastSeq), and includes pending permission requests.
 *
 * This single message replaces the old `check-session-status`,
 * `get-pending-permissions`, and Claude-only writer reconnect flows.
 */
function handleChatSubscribe(
  ws: WebSocket,
  data: AnyRecord,
  dependencies: ChatWebSocketDependencies
): void {
  const targets = Array.isArray(data.sessions) ? data.sessions : [];

  for (const target of targets) {
    if (!target || typeof target !== 'object') {
      continue;
    }

    const sessionId = typeof (target as AnyRecord).sessionId === 'string'
      ? ((target as AnyRecord).sessionId as string).trim()
      : '';
    if (!sessionId) {
      continue;
    }

    const lastSeqRaw = (target as AnyRecord).lastSeq;
    const lastSeq = typeof lastSeqRaw === 'number' && Number.isFinite(lastSeqRaw)
      ? Math.max(0, Math.floor(lastSeqRaw))
      : 0;

    // The run the client's `lastSeq` was recorded against, if it tracks run
    // ids. Omitted by clients that predate them (and by any client that has
    // seen no run yet), which keeps the plain `seq > lastSeq` replay rule.
    const runIdRaw = (target as AnyRecord).runId;
    const requestedRunId = typeof runIdRaw === 'string' && runIdRaw.length > 0 ? runIdRaw : undefined;

    // A browser is now on this session. Reported before anything else in the
    // loop because it is about the session rather than about the run: a session
    // with no run in flight has no host change to trigger, and one that does is
    // still a session somebody is watching.
    (dependencies.sessionHostManager ?? sessionHostManager).attachViewer(sessionId);

    const run = chatRunRegistry.getRun(sessionId);
    const isProcessing = chatRunRegistry.isProcessing(sessionId);

    // The socket is attached to the run's live audience further down, after the
    // replay window has been snapshotted — see "SNAPSHOT BEFORE ATTACHING"
    // below. Attaching here would let the live path and the replay path deliver
    // the same in-flight frame.

    // Pending approvals are tracked under the app session id inside the
    // Claude runtime, so they can be looked up directly.
    const pendingPermissions = dependencies.runtime.getPendingApprovalsForSession(sessionId);

    // The ack names the run the server is currently on, so the client can
    // reset a cursor that was recorded against an earlier run. Omitted when no
    // run is in flight — there is no run identity to report.
    // The hello also carries the activity contract: which process this is
    // (`bootId`), the session's current activity revision, and the two timings
    // the heartbeat below will use. A client that compares `bootId` across
    // reconnects can tell a restart from a hiccup, and it can degrade to
    // "unreachable" when no frame arrives inside the announced threshold —
    // neither is possible from the invisible protocol-level ping.
    const ack: AnyRecord = {
      kind: 'chat_subscribed',
      sessionId,
      isProcessing,
      lastSeq: run?.lastSeq ?? 0,
      pendingPermissions,
      // The send-acknowledgement capability: a client that reads this knows an
      // accepted send is answered by exactly one correlated `chat.send.accepted`
      // frame. A hello without it is an older server, whose client must fall
      // back to the pre-correlation "any frame for this session" heuristic.
      sendAck: CHAT_SEND_ACCEPTED_KIND,
      ...activityAnnouncement(sessionId),
      timestamp: new Date().toISOString(),
    };
    if (run) {
      ack.runId = run.runId;
    }
    sendJson(ws, ack);

    // A browser is now watching this session, so the server starts proving it
    // is still alive on the beat it just announced. Each beat carries the run
    // registry's own in-flight bit (the same one the hello above reports), so a
    // running turn whose provider sends no phase-carrying frames cannot be read
    // as ended just because the phase tracker has no phase for it.
    attachActivityHeartbeat(ws, sessionId, () => chatRunRegistry.isProcessing(sessionId));

    // The activity feed is deliberately NOT attached here: a `chat.subscribe`
    // reply is the run's frame sequence, and attaching the feed would inject an
    // `activity.snapshot` frame into it. That sequence is a frozen contract (the
    // per-run frame-parity criterion compares it against a pre-wrapper baseline
    // and forbids any added frame), so the activity feed has its own opt-in —
    // `activity.subscribe` — handled below.

    // Replay only for RUNNING runs, strictly after the ack. Completed runs
    // are fully persisted to the provider transcript and served over REST —
    // replaying them (e.g. after a page reload where the client's lastSeq is
    // 0) would duplicate messages the history fetch already returned.
    //
    // SNAPSHOT BEFORE ATTACHING — this is what makes delivery idempotent. The
    // replay window is read here, after the ack has gone out and before the
    // socket joins the run's live audience. A frame produced while the client
    // is attaching is therefore already the last entry of the buffered window
    // and is delivered by replay. Attaching first would forward that same frame
    // live *and* replay it (one logical frame, delivered twice) and would hand
    // it to the client ahead of the earlier replayed frames, breaking order.
    // Attaching after the snapshot means an overlap frame is replayed exactly
    // once, in seq order, while every later frame arrives live exactly once.
    const replayedEvents = isProcessing
      ? chatRunRegistry.replayEvents(sessionId, lastSeq, requestedRunId)
      : [];

    // Future live events for this run should land on the socket that asked —
    // this is what makes mid-stream page refreshes work for all providers.
    //
    // REGISTERED EVEN WHEN NO RUN IS IN FLIGHT. `attachConnection` records the
    // socket against the SESSION whether or not a run is current (and returns
    // whether one was), so a page opened while the session is idle is already
    // watching when the session's next run opens. Without this, an idle subscribe
    // registered nothing, and a voice `session_send` — which opens its run with
    // `connection: null` — carried no audience, so the queued sentence's
    // `command_lifecycle` rows were written to nobody and the withdraw row never
    // resolved (2026-10-14). The `chat_subscribed` ack above still reports the
    // run's own bit, so this does not claim a run exists when none does.
    chatRunRegistry.attachConnection(sessionId, ws);

    for (const event of replayedEvents) {
      sendJson(ws, event);
    }
  }
}

/**
 * Handles `ui.hello`: records which browser and tab this connection belongs to.
 *
 * The identity is per connection and lives no longer than it does — the close
 * handler below forgets it — so a reconnect simply announces itself again. The
 * frame is validated inside the registry (both ids must be bounded non-empty
 * strings); an unusable one is dropped with **no** reply and no other effect on
 * the connection, because a client whose announcement the server could not read
 * still has a perfectly good socket, and refusing its frames would turn a
 * display-detail mismatch into a broken session.
 */
function handleUiHello(
  ws: WebSocket,
  data: AnyRecord,
  registry: UiClientRegistry,
): void {
  registry.register(ws, data);
}

/**
 * Handles `ui.state_response`: a tab answering "what are you showing".
 *
 * The frame is a reply to a broadcast the server made itself, so it is routed by
 * `requestId` to the one call still waiting for it — the round trip's service
 * owns that table. A frame nothing is waiting for (a duplicate, a stale answer,
 * a `requestId` this process never minted) is dropped in silence: it is not a
 * client error, and replying with a protocol error would let a harmless late
 * frame from a slow browser produce noise on a connection that is otherwise
 * fine.
 */
function handleUiStateResponse(
  ws: WebSocket,
  data: AnyRecord,
  service: UiStateRequestService,
): void {
  service.handleResponse(ws, data);
}

/**
 * Handles `ui.navigate_ack`: a tab saying it received a `ui.navigate`.
 *
 * A delivery ack, routed by `navigationId` to the call still waiting for it. A
 * malformed, unknown or late frame is dropped in silence for the same reason a
 * stray `ui.state_response` is: the server asked for it, and a harmless leftover
 * from a slow browser is not a client error.
 */
function handleUiNavigateAck(
  ws: WebSocket,
  data: AnyRecord,
  service: UiNavigationService,
): void {
  service.handleAck(ws, data);
}

/**
 * Handles `ui.navigate_result`: a tab reporting what the user finally decided
 * about a navigation.
 *
 * Routed by `navigationId` to the RECORD — which may be long since returned to
 * the MCP caller — not to a pending call, because the user decides on their own
 * schedule. An `applied` result is what writes the "last opened" pointer; an
 * unknown or pruned id is dropped.
 */
function handleUiNavigateResult(
  ws: WebSocket,
  data: AnyRecord,
  service: UiNavigationService,
): void {
  service.handleResult(ws, data);
}

/**
 * Handles authenticated chat websocket messages used by the main chat panel.
 *
 * Inbound protocol (client to server):
 * - `chat.send`                { sessionId, content, options? }
 * - `chat.abort`               { sessionId }
 * - `chat.cancel-queued`       { sessionId, messageUuid, requestId }
 * - `chat.stop-task`           { sessionId, taskId, requestId }
 * - `chat.background-task`     { sessionId, toolUseId, requestId }
 * - `chat.subscribe`           { sessions: [{ sessionId, lastSeq? }] }
 * - `ui.hello`                 { deviceId, tabId, deviceName }
 * - `ui.state_response`        { requestId, deviceId, tabId, deviceName, …report }
 * - `cockpit.hello`            { role: 'display' | 'input', deviceId, deviceName? }
 * - `cockpit.event`            { event }
 * - `chat.permission-response` { requestId, allow, scope?, updatedInput?, message?, rememberEntry? }
 *
 * Outbound protocol (server to client): every frame is `kind`-based — either
 * a provider `NormalizedMessage` (with `seq`) or a gateway event
 * (`chat_subscribed`, `activity.heartbeat`, `session_upserted`,
 * `loading_progress`, `queued_input_cancel_result`, `control_result`,
 * `protocol_error`).
 */
export function handleChatConnection(
  ws: WebSocket,
  request: AuthenticatedWebSocketRequest,
  dependencies: ChatWebSocketDependencies
): void {
  // Shared-instance mode: bind the upgrade proof to THIS connection before anything
  // else. The upgrade already refused a dead identity; this second resolution closes
  // the race where the account was disabled between the upgrade and this callback, and
  // it registers the closer an explicit revocation uses. `userId` then comes from the
  // Principal — the one identity the shared-instance roles are defined over.
  const sharedInstance = dependencies.sharedInstance;
  let principalUserId: string | null = null;
  if (sharedInstance) {
    const bound = sharedInstance.bind(
      ws,
      { cookie: request.headers.cookie, authorization: request.headers.authorization },
      (code, reason) => ws.close(code, reason),
    );
    if (bound === null) {
      console.log('[WARN] Chat WebSocket refused: no live shared-instance principal');
      ws.close(4401, 'unauthenticated');
      return;
    }
    principalUserId = bound.principal.userId;
  }

  console.log('[INFO] Chat WebSocket connected');
  connectedClients.add(ws);

  const userId = principalUserId ?? readRequestUserId(request);

  // One control service for this connection's three transport verbs: the
  // injected instance (production's single process-wide object, or a criterion's
  // spy), or — for a harness that drove the gateway with a bare `{ runtime }` —
  // one resolved over that same runtime. Resolved here, once, so no handler
  // builds one and the connection cannot hold two.
  const resolvedDependencies: ResolvedChatWebSocketDependencies = {
    ...dependencies,
    control: resolveChatControl(dependencies),
    editPreparation: resolveEditPreparation(dependencies),
  };

  // The write commit-point re-check re-reads the LIVE principal through the same
  // gate every inbound frame used. A revocation between the frame's arrival and
  // the provider write therefore refuses the write; the dispatch reports it as a
  // failed run and no provider is entered. Single-user mode has no gate, so the
  // seam stays absent and the path is unchanged.
  if (sharedInstance) {
    resolvedDependencies.reauthorizeWrite = () => {
      const verdict = sharedInstance.authorizeFrame(ws, 'chat.send');
      return { allowed: verdict.allowed, reason: verdict.reason };
    };
  }

  // The registry this connection's identity goes into and is removed from. Both
  // ends use the same resolved instance so a socket cannot be announced to one
  // listing and forgotten from another.
  const uiClients = dependencies.uiClients ?? uiClientRegistry;

  // The round trip this connection's `ui.state_response` frames are routed into.
  // Resolved the same way — the injected service or the process-wide one — so a
  // browser's answer and the request that asked for it can never be held by two
  // different tables.
  const uiStateRequests = dependencies.uiStateRequests ?? uiStateRequestService;

  // The navigation log this connection's `ui.navigate_ack` / `ui.navigate_result`
  // frames are routed into. Resolved the same way — the injected service or the
  // process-wide one — so an instruction's delivery and its final outcome can
  // never be held by two different logs.
  const uiNavigations = dependencies.uiNavigations ?? uiNavigationService;

  // The cockpit hub this connection announces itself to and drives. Absent in every harness
  // that never exercises the cockpit; those simply drop the two frames (their connections are
  // otherwise untouched, exactly like a malformed `ui.hello`).
  const cockpitHub = dependencies.cockpitHub;

  ws.on('message', async (rawMessage) => {
    try {
      const parsed = parseIncomingJsonObject(rawMessage);
      if (!parsed) {
        throw new Error('Invalid websocket payload');
      }

      const data = parsed as AnyRecord;
      const messageType = typeof data.type === 'string' ? data.type : '';

      // ONE server-side authorization point for every inbound frame. It runs BEFORE the
      // switch, so a denied frame cannot reach a handler, a driver or the control
      // service — and an unclassified type is denied by the same default-deny table
      // rather than falling through to a `default:` arm after handlers were considered.
      if (sharedInstance) {
        const verdict = sharedInstance.authorizeFrame(ws, messageType);
        if (!verdict.allowed) {
          if (verdict.reason === 'principal-revoked' || verdict.reason === 'connection-unbound') {
            // The identity this socket was opened with no longer resolves: stop the
            // stream too, rather than only refusing this one frame.
            ws.close(4001, 'revoked');
            return;
          }
          const label = verdict.unclassified ? 'Unclassified message type' : 'Access denied';
          sendProtocolError(
            ws,
            'AUTHORIZATION_DENIED',
            `${label} "${verdict.frameType}" (${verdict.reason}).`,
          );
          return;
        }
      }

      switch (messageType) {
        case 'chat.edit-send':
          await handleChatEditSend(ws, userId, data, resolvedDependencies);
          return;
        case 'chat.send':
          await handleChatSend(ws, userId, data, resolvedDependencies);
          return;
        case 'chat.abort':
          await handleChatAbort(ws, userId, data, resolvedDependencies);
          return;
        case 'chat.cancel-queued':
          await handleChatCancelQueued(ws, userId, data, resolvedDependencies);
          return;
        case 'chat.stop-task':
          await handleChatStopTask(ws, userId, data, resolvedDependencies);
          return;
        case 'chat.background-task':
          await handleChatBackgroundTask(ws, userId, data, resolvedDependencies);
          return;
        case 'chat.subscribe':
          handleChatSubscribe(ws, data, resolvedDependencies);
          return;
        case 'activity.subscribe':
          handleActivitySubscribe(ws, data);
          return;
        case 'ui.hello':
          handleUiHello(ws, data, uiClients);
          return;
        case 'ui.state_response':
          handleUiStateResponse(ws, data, uiStateRequests);
          return;
        case 'ui.navigate_ack':
          handleUiNavigateAck(ws, data, uiNavigations);
          return;
        case 'ui.navigate_result':
          handleUiNavigateResult(ws, data, uiNavigations);
          return;
        case 'cockpit.hello':
          cockpitHub?.hello(ws, userId, data);
          return;
        case 'cockpit.event':
          await cockpitHub?.handleEvent(ws, userId, data);
          return;
        case 'chat.permission-response':
          await handlePermissionResponse(ws, data, userId, resolvedDependencies);
          return;
        default:
          sendProtocolError(ws, 'UNKNOWN_MESSAGE_TYPE', `Unknown message type "${messageType}".`);
          return;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[ERROR] Chat WebSocket error:', message);
      sendProtocolError(ws, 'INTERNAL_ERROR', message);
    }
  });

  ws.on('close', () => {
    console.log('[INFO] Chat client disconnected');
    connectedClients.delete(ws);
    // The bound principal and its revocation closer leave with the socket.
    sharedInstance?.release(ws);
    // Identity is a fact about a live connection, so it leaves with the socket.
    // A browser that reconnects announces itself again on the new one.
    uiClients.unregister(ws);
    // The cockpit participant leaves with its socket; the user's state stays until restart.
    cockpitHub?.disconnect(ws);
  });
}
