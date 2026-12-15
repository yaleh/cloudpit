import {
  createClaudeTaskReducer,
  earnsTaskTerminalRow,
  type ActivityTask,
  type BackgroundTaskSummary,
  type ClaudeTaskTransition,
} from '@/modules/providers/services/claude-activity/claude-activity-task-reducer.service.js';
import {
  createClaudeScheduleTracker,
  type ActivitySchedule,
  type SessionCronEntry,
} from '@/modules/providers/services/claude-activity/claude-activity-schedules.service.js';
import {
  createClaudeTurnTracker,
  type TurnState,
} from '@/modules/providers/services/claude-activity/claude-turn-phase.service.js';
import { createNormalizedMessage } from '@/shared/utils.js';
import type { AnyRecord, NormalizedMessage, ProviderRuntimeWriter } from '@/shared/types.js';

import {
  BLOCK_KEYED_KINDS,
  isSubagentPromptEcho,
  trackStreamBlock,
} from './stream-blocks.js';

/**
 * The session turn tracker this module feeds from the forwarder below.
 *
 * Module-level and singleton on purpose: the phase belongs to the *server*, not
 * to one run, because the frames that read it back (`activity-heartbeat.service`)
 * are sent on a timer that outlives any single run's writer. State is still keyed
 * per session inside the tracker, so two sessions cannot read each other's phase.
 *
 * It is keyed by the **app session id** — the stable id a browser subscribes with
 * and the activity heartbeat transports under (`activity-heartbeat.service.ts` →
 * `readSessionTurn`). The forwarder feeds it under that same id (`turnSessionId`),
 * which is what lets a read find the phase of a turn that is genuinely running
 * instead of missing on every frame and reporting `idle`. See
 * `forwardNormalizedFrames` for why the routing id and the tracked id are not the
 * same value on the real run loop.
 *
 * It lives here rather than in a service of its own because this file already
 * owns the one seam both the real run loop and the debug agent's rows cross
 * (`forwardNormalizedFrames`), and the tracker is that seam's reading — see
 * `claude-turn-phase.service.ts` for the reduction itself.
 */
export const turnTracker = createClaudeTurnTracker();

/**
 * The two per-session read models the activity dock's background half is built
 * from: the Task table (AC-191) and the Schedule table (AC-192).
 *
 * Module-level and singleton for the same reason `turnTracker` is: they are the
 * *server's* account of what a session is holding, and the frames that read them
 * back (the activity protocol's snapshot and upserts) outlive any single run.
 * Both are fed at the one seam every run — real and debug — already crosses
 * (`forwardNormalizedFrames` below), so a scenario's rows and a real SDK frame
 * take the identical path into them. State is keyed per session inside each
 * reducer, so two sessions cannot read each other's tables.
 */
const taskReducer = createClaudeTaskReducer();
const scheduleTracker = createClaudeScheduleTracker();

/**
 * The revision tick the activity protocol is told about when a task or a
 * schedule actually changes.
 *
 * Injected rather than imported because the protocol's store lives in the
 * websocket module, which imports this one (its heartbeat reads `readSessionTurn`)
 * — importing it back would close a cycle. `server/index.ts`, which holds both,
 * installs the tick at boot: `(sessionId) => activityStore.recordChange(sessionId)`.
 * Until something is installed a change is simply not announced, which is what a
 * headless criterion that drives the forwarder directly wants.
 */
const activityChangeState: { notifier: ((sessionId: string) => void) | null } = { notifier: null };

/** Installs the process-wide activity-change tick, or clears it with `null`. */
export function setActivityChangeNotifier(notifier: ((sessionId: string) => void) | null): void {
  activityChangeState.notifier = notifier;
}

/**
 * The same tick, for a producer that holds its own reading rather than one here.
 *
 * The resident host driver keeps the delivery ledger — the per-host account of
 * every send and every turn the CLI ran for it — and projects it for the activity
 * channel itself (the delivery state channel, SPEC §7.1). It builds that
 * projection inside its own module, across the file edge this one owns, so it
 * cannot reach the installed tick directly; the tick is a module-private binding
 * precisely so there is one announcement path, and this is `setActivityChangeNotifier`
 * called from the driver's side rather than a second notifier grown beside it.
 *
 * Exported rather than folded into `setActivityChangeNotifier` because the two
 * verbs are different: a composition root *installs* the tick, a producer *fires*
 * it. Untyped in the same way the task/schedule path is — until something is
 * installed, a change is simply not announced, which is what a headless criterion
 * that drives a driver directly wants.
 */
export function notifyActivityChange(sessionId: string): void {
  activityChangeState.notifier?.(sessionId);
}

/** The Task table for one session, as the Task Reducer holds it. */
export function readSessionTasks(sessionId: string): ActivityTask[] {
  return taskReducer.getTasks(sessionId);
}

/** The Schedule table for one session, as the Schedule Tracker holds it. */
export function readSessionSchedules(sessionId: string): ActivitySchedule[] {
  return scheduleTracker.getSchedules(sessionId);
}

/**
 * Reconciles both tables against a `Stop` hook firing's snapshot.
 *
 * The hook's two lists are each authoritative only when present: an absent key is
 * the CLI saying nothing about that kind, not saying it holds none (the same rule
 * the host driver's `reconcileHeldWork` applies to its lease ledger). A caller
 * passes the raw hook input and this decides; `undefined` is a no-op for that
 * kind.
 */
export function reconcileSessionHeldWork(
  sessionId: string,
  input: { backgroundTasks?: unknown; sessionCrons?: unknown },
): void {
  if (!sessionId) {
    return;
  }
  if (Array.isArray(input.backgroundTasks)) {
    taskReducer.reconcileStopHook(sessionId, input.backgroundTasks as BackgroundTaskSummary[]);
  }
  if (Array.isArray(input.sessionCrons)) {
    scheduleTracker.reconcileStopHook(sessionId, input.sessionCrons as SessionCronEntry[]);
  }
  activityChangeState.notifier?.(sessionId);
}

/** A stable signature of a table, for "did this frame change anything" without a clock. */
function activitySignature(tasks: ActivityTask[], schedules: ActivitySchedule[]): string {
  return JSON.stringify([tasks, schedules]);
}

/**
 * The phase a session's turn is in, as the last frame through the forwarder left it.
 *
 * A session the forwarder has never seen reads `idle`, which is the honest answer:
 * nothing has told this process the session is doing anything.
 */
export function readSessionTurn(sessionId: string): TurnState {
  return turnTracker.getTurn(sessionId);
}

/**
 * The `tool_use.id` of a session's currently pending foreground tool, or `null`.
 *
 * Companion to {@link readSessionTurn} over the same module-level tracker, and
 * the addressing seam AC-197's `chat.background-task` reads: the control handler
 * accepts a background request only when the requested `toolUseId` equals this,
 * which is what makes the request address a *running foreground tool* rather
 * than a row in the task table (a foreground tool is not a task until the CLI
 * backgrounds it). Consumed by the websocket module's chat handler and by AC-197's
 * criterion (`server/modules/websocket/tests/chat-background-task.test.ts`).
 */
export function readSessionForegroundToolUseId(sessionId: string): string | null {
  return turnTracker.getPendingToolUseId(sessionId);
}

/**
 * The one-line result a terminal transition shows when no frame supplied a summary.
 *
 * Each label carries the terminal state's own word, so a row built from this
 * fallback says what happened without the client having to add it — and the
 * client's own "does this summary already name a status" rule
 * (`MessageComponent.tsx`) therefore leaves it alone rather than prefixing it a
 * second time.
 */
function defaultTerminalSummary(transition: ClaudeTaskTransition): string {
  const label = transition.description.trim() || transition.taskId;
  switch (transition.to) {
    case 'completed':
      return `Background task completed: ${label}`;
    case 'failed':
      return `Background task failed: ${label}`;
    case 'stopped':
      return `Background task stopped: ${label}`;
    case 'ended':
      return `Background task ended: ${label}`;
    default:
      return `Background task update: ${label}`;
  }
}

/**
 * Turns one terminal transition into the normalized `task_notification` frame the
 * transcript renders.
 *
 * The `id` is derived from the task id and its terminal state, so the same
 * transition always yields the same frame id — the server sends it exactly once
 * (the reducer reports a crossing once), and a replay carries the same id rather
 * than minting a new row. `taskId` is stamped so the row stays joinable to the
 * dock's task table.
 */
function buildTaskTerminalFrame(transition: ClaudeTaskTransition, sessionId: string | null): NormalizedMessage {
  const frame = createNormalizedMessage({
    id: `task-terminal:${transition.taskId}:${transition.to}`,
    kind: 'task_notification',
    provider: 'claude',
    sessionId,
    status: transition.to,
    summary: transition.summary ?? defaultTerminalSummary(transition),
    taskId: transition.taskId,
  });
  // Prefer the frame-supplied end time so the transcript row orders where the task
  // really ended; fall back to the writer's own stamp when no frame carried one.
  if (transition.endedAt !== undefined) {
    frame.timestamp = new Date(transition.endedAt).toISOString();
  }
  return frame;
}

/**
 * Hands every normalized frame of one SDK message to the run writer, in order.
 *
 * This is the seam the partial-stream path rests on: the normalizer decides what
 * an SDK frame becomes and the writer decides where it goes, and nothing else
 * connects the two. The loop lives here — with the normalizer and the writer both
 * passed in — so a test can drive it with a fake writer and prove the frames
 * really leave. `stream_delta` is the frame that matters most: it carries the
 * in-place transcript growth the client renders, and a dropped `writer.send`
 * forward would leave the normalizer's own tests green.
 *
 * `parentToolUseId` is copied from the SDK wrapper onto frames that lack one so
 * subagent traffic stays grouped under the tool card that spawned it, and the
 * subagent's own prompt echo is dropped rather than stacked as a second user
 * bubble (see {@link isSubagentPromptEcho}).
 *
 * Frames of the block this event belongs to are stamped with that block's
 * `blockKey` (see {@link trackStreamBlock}) — the streaming fragments, the
 * closing `stream_end`, and the settled record alike. The writer's tracker is
 * the authority on a *live* block; a history row derives the same key
 * statelessly from its own `apiBlockIndex` in the provider normalizer, so the
 * two sides agree without the normalizer ever reading this tracker.
 *
 * The turn tracker is fed under `turnSessionId` — the *stable app session id* —
 * and not under `sessionId`. Those are two different id spaces: `sessionId` is
 * whatever id the normalizer and the run writer address the run by (on the real
 * run loop that is the provider-native id the SDK reports), while the activity
 * frames read the phase back under the **app session id** the browser
 * subscribes with (`activity-heartbeat.service.ts` → `readSessionTurn`). Feeding
 * the tracker the provider id while reading it with the app id meant every read
 * missed and reported `idle` for a turn that was genuinely running, which is why
 * the dock stayed on the fallback `Working…` label and never timed. Keying the
 * tracker by the app id is the one id space both ends already share; a caller
 * that only has a provider-native id (a legacy/direct API caller with no app
 * session) falls back to it, and the reader has no app id to read it with then
 * either.
 *
 * A task that this frame moved from a non-terminal state into a terminal one adds
 * one more frame after the normalized ones: a `task_notification` line (see
 * {@link buildTaskTerminalFrame}), built from the transition the Task Reducer
 * reports. It travels this same writer, so it is sequenced and buffered for
 * `chat.subscribe` replay like any other frame and a reconnecting client sees the
 * line — which is the point of emitting it here rather than from a client-side
 * "the task table changed" guess. Only a **background** task's crossing earns the
 * line, and only for a kind the CLI does not already mirror into its own
 * `<task-notification>` row; see {@link earnsTaskTerminalRow}.
 *
 * @param {Object} params
 * @param {Object} params.transformedMessage - SDK message, after transformMessage
 * @param {string|null} params.sessionId - Id the frames are routed/normalized under
 * @param {string|null} [params.turnSessionId] - Stable app session id the turn phase is keyed by; defaults to `sessionId`
 * @param {Function} params.normalizeMessage - Provider normalizer, `(raw, sessionId) => NormalizedMessage[]`
 * @param {Object} params.writer - Run writer (the socket connection); only its `send(message)` is used
 */
export function forwardNormalizedFrames({ transformedMessage, sessionId, turnSessionId, normalizeMessage, writer, runsTaskTerminalRow = earnsTaskTerminalRow }: {
  transformedMessage: AnyRecord;
  sessionId: string | null;
  turnSessionId?: string | null;
  normalizeMessage: (raw: unknown, sessionId: string | null) => AnyRecord[];
  writer: ProviderRuntimeWriter;
  /**
   * The criterion deciding whether a terminal transition is worth a transcript
   * line; defaults to the shipped one ({@link earnsTaskTerminalRow}). Injected for
   * the same reason `normalizeMessage` and `writer` are: the criterion's false
   * form replaces it with a constant, and the case that must red is then a
   * reading of the real forwarding loop rather than of a re-implementation.
   */
  runsTaskTerminalRow?: (transition: ClaudeTaskTransition) => boolean;
}): void {
  // Fold the raw frame into the session's turn phase before it is normalized.
  // This is the one seam both the real run loop and the debug agent's rows pass
  // through, and it is the only place that sees the signals the normalizer drops
  // on purpose (`system/thinking_tokens` normalizes to nothing). The phase it
  // records is read back by the activity frames (`activity-heartbeat.service.ts`),
  // which is how a browser learns what a running turn is *actually* doing.
  const trackedSessionId = turnSessionId ?? sessionId;
  // The terminal transitions this one frame produced; sent as transcript frames
  // below, after the frame's own normalized output, so the "task stopped" line
  // lands behind whatever the triggering frame drew.
  let taskTransitions: ClaudeTaskTransition[] = [];
  if (trackedSessionId) {
    turnTracker.observe(trackedSessionId, transformedMessage);

    // The two background read models are fed here too, at the same seam, under
    // the same id. They are deliberately not folded into the turn tracker: a
    // task outlives the turn that started it, and the dock reads it between
    // turns. A frame that actually moved either table ticks the activity
    // protocol, which is what pushes a whole-snapshot upsert to the browser
    // without a reload.
    const before = activitySignature(
      taskReducer.getTasks(trackedSessionId),
      scheduleTracker.getSchedules(trackedSessionId),
    );
    taskTransitions = taskReducer.observe(trackedSessionId, transformedMessage);
    scheduleTracker.observe(trackedSessionId, transformedMessage);
    const after = activitySignature(
      taskReducer.getTasks(trackedSessionId),
      scheduleTracker.getSchedules(trackedSessionId),
    );
    if (before !== after) {
      activityChangeState.notifier?.(trackedSessionId);
    }
  }

  const blockKey = trackStreamBlock({
    writer,
    sessionId,
    parentToolUseId: transformedMessage?.parentToolUseId,
    rawMessage: transformedMessage,
  });

  const normalized = normalizeMessage(transformedMessage, sessionId);
  for (const msg of normalized) {
    // Preserve parentToolUseId from SDK wrapper for subagent tool grouping
    if (transformedMessage.parentToolUseId && !msg.parentToolUseId) {
      msg.parentToolUseId = transformedMessage.parentToolUseId;
    }
    if (isSubagentPromptEcho(msg)) {
      continue;
    }
    if (blockKey && BLOCK_KEYED_KINDS.includes(msg.kind)) {
      msg.blockKey = blockKey;
    }
    writer.send(msg);
  }

  // A **background** task that just crossed into a terminal state leaves one
  // transcript line, produced here from the reducer's own transition rather than
  // by any client-side "the task table changed" guess — so it lands in the same
  // `chat.subscribe` seq stream as every other frame and survives a
  // reload/reconnect replay. A foreground command's end earns no line: its result
  // is already on its own tool card, and the extra row would both duplicate it and
  // cut the surrounding work segment in half. Kinds the CLI already notifies about
  // are skipped too, so a subagent or Monitor never gets a second line beside the
  // CLI's own row. The decision is {@link earnsTaskTerminalRow}'s.
  for (const transition of taskTransitions) {
    if (!runsTaskTerminalRow(transition)) {
      continue;
    }
    writer.send(buildTaskTerminalFrame(transition, sessionId));
  }
}
