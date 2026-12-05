/** Session processing state and the background-work (tasks / schedules / delivery) readings. */
import type { CommandLifecycleState } from '@/shared/types/chatMessages';
import type { ServerEvent } from '@/shared/types/uiFrames';

//----------------- SESSION PROCESSING STATE ------------

/** What a session that is currently producing a response is doing, as shown by the activity indicator. */
export type SessionActivity = {
  /** Provider-supplied status line; null renders the default activity label. */
  statusText: string | null;
  canInterrupt: boolean;
  /**
   * When this request was first marked as processing (client clock). Drives
   * the elapsed-time display and the stale `chat_subscribed` idle-ack guard.
   */
  startedAt: number;
  /**
   * The phase the server's activity snapshot last reported for this session's
   * turn, or absent when no snapshot has named one yet.
   *
   * The value is a passthrough of the server's own reduction — the same one the
   * chat activity dock draws — never a phase the client derives. Sidebar rows
   * render it so a running session says what it is doing without being opened.
   */
  phase?: ActivityPhase;
  /** The pending tool's name while `phase` is `tool`; null or absent otherwise. */
  toolName?: string | null;
};

/** Every session currently producing a response, keyed by session id. Read it to tell whether a session is busy. */
export type SessionActivityMap = ReadonlyMap<string, SessionActivity>;

/** Marks a session as producing a response; call it as soon as a send is dispatched so the UI reacts immediately. */
export type MarkSessionProcessing = (
  sessionId?: string | null,
  activity?: { statusText?: string | null; canInterrupt?: boolean },
) => void;

/** Marks a session as finished; `ifStartedBefore` lets a late acknowledgement clear only a stale run. */
export type MarkSessionIdle = (
  sessionId?: string | null,
  opts?: { ifStartedBefore?: number },
) => void;

/** Replaces the whole processing map with the server's view, used by the periodic running-sessions poll. */
export type SyncProcessingSessions = (
  sessions: readonly SessionActivitySnapshot[],
) => void;

/** Reports whether one session is currently producing a response. */
export type IsSessionProcessing = (sessionId?: string | null) => boolean;

/** One running session as reported by the server, before it is folded into the client-side activity map. */
export type SessionActivitySnapshot = {
  sessionId: string;
  statusText?: string | null;
  canInterrupt?: boolean;
  startedAt?: number;
};

/**
 * The liveness channel the activity dock reads: the app socket's frames plus
 * its own connection flag.
 *
 * Deliberately transport-shaped rather than a socket: production supplies the
 * `WebSocketContext` value, while a unit test can hand the dock an in-memory
 * source and drive every migration without a real network. `isConnected` is the
 * socket's own reading, not proof of a server — only a frame is.
 */
export type ActivityConnection = {
  subscribe: (listener: (event: ServerEvent) => void) => () => void;
  isConnected: boolean;
};

/**
 * Which surface the activity dock is showing, as published on
 * `[data-activity-dock]`'s `data-activity-state`.
 *
 * `hidden` means the dock is not drawn at all; `in-turn` means fresh evidence of
 * a running turn; `unreachable` means the client has a turn to talk about but no
 * fresh evidence the server is still there; `send-failed` means a send was never
 * taken — the socket was gone or no answer came inside the deadline — so there
 * is deliberately no turn to speak about, only the failure to report.
 */
export type ActivityDockState = 'hidden' | 'in-turn' | 'unreachable' | 'send-failed' | 'background';

/**
 * What a running turn is doing, as the server's own frame reduction reports it.
 *
 * Each member names the *signal* that produced it — a thinking-token estimate, an
 * in-flight text delta, an outstanding tool call — so the dock can say what is
 * happening from evidence rather than from a local clock. It mirrors the
 * server-side `TurnPhase` one for one; the client never derives a phase of its
 * own. `idle` is the absence of a turn.
 */
export type ActivityPhase =
  | 'idle'
  | 'thinking'
  | 'writing'
  | 'tool'
  | 'awaitingPermission'
  | 'compacting';

//----------------- BACKGROUND WORK (TASKS / SCHEDULES) ------------

/** The kind of work a background task represents, mirroring the server's `TaskKind`. */
export type ActivityTaskKind = 'subagent' | 'shell' | 'monitor' | 'workflow' | 'other';

/**
 * A background task's lifecycle state, mirroring the server's `TaskState`.
 *
 * `stopped` is not `failed`: it is a task ended by a stop, and `ended` is one the
 * Stop hook stopped naming with no stated cause. Both are terminal.
 */
export type ActivityTaskState = 'running' | 'blocked' | 'completed' | 'failed' | 'stopped' | 'ended';

/**
 * One row of a session's task table, as the activity snapshot carries it.
 *
 * The shape is the server's `ActivityTask` (AC-191) transported verbatim; the
 * client renders it and never derives a state of its own. Optional fields are
 * absent (not `undefined`-valued) when the frames never supplied them.
 */
export type ActivityTaskView = {
  taskId: string;
  kind: ActivityTaskKind;
  state: ActivityTaskState;
  /** The `tool_use` block that launched this task, for joining a transcript card. */
  toolUseId?: string;
  parentTaskId?: string;
  isBackgrounded: boolean;
  workflowName?: string;
  /** The latest progress description — a workflow's current step label. */
  stepLabel?: string;
  description: string;
  summary?: string;
  endReason?: 'unknown';
  origin: 'sdk-event' | 'stop-hook-snapshot';
  startedAt?: number;
  endedAt?: number;
};

/** One row of a session's schedule table, as the activity snapshot carries it. */
export type ActivityScheduleView = {
  scheduleId: string;
  kind: 'cron' | 'wakeup';
  /** The cron expression (authoritative) or the CLI's human description (provisional). */
  spec: string;
  recurring: boolean;
  prompt?: string;
  /** The next fire instant, minute-granular epoch ms; absent when unevaluable. */
  nextFireAt?: number;
  expiresAt?: number;
  source: 'tool-call' | 'stop-hook';
  toolUseId?: string;
};

/**
 * Who asked for a delivery, as the activity snapshot states it.
 *
 * The same vocabulary the run records use, carried verbatim: a client draws a
 * row from this, it does not classify one.
 *
 * `voice` is the Live Voice relay's own origin, and it is the one member a
 * client treats differently: a spoken sentence is not a command the person can
 * edit or withdraw, so its delivery must not be drawn as a pending command row
 * (see `deliveryRowsFromSnapshot` in `useSessionStore`). It is kept in the same
 * union — rather than a boolean beside it — because the snapshot documents ONE
 * origin vocabulary, and a second field would let the two disagree.
 */
export type ActivityDeliverySource = 'user' | 'scheduled' | 'unattended' | 'mcp' | 'voice';

/** The CLI queue tier a delivery's write was made under, or `null` for a write with no queue to be behind. */
export type ActivityDeliveryPriority = 'now' | 'next' | 'later';

/**
 * One accepted delivery, as a session's activity snapshot carries it (SPEC §7.1).
 *
 * This is the status projection of one accepted send — what a client needs to
 * draw a pending row and settle it without replaying a run stream and without
 * being attached to the run that happened to write the frames. It mirrors the
 * server's `DeliveryEntry` field for field, and it is deliberately not the
 * driver's ledger record: that is the process's own account (frames written,
 * leases held, rungs owed) and lives across the module edge.
 *
 * `deliveryId` is the row's identity and nothing else is: a client that keyed
 * its rows by the run or the turn the delivery belongs to would draw one row for
 * every command a turn carried, and would lose the one-to-one between a
 * withdrawal and the row it takes back. Two field-presence rules are load
 * bearing, and both are stated as values rather than as absent keys so an
 * entry's shape never depends on its state: `reason` is `null` unless the
 * delivery was cancelled, and `text` is `null` once the delivery reaches a
 * terminal (the words of a finished message are the transcript's).
 */
export type DeliveryView = {
  /** The delivery's identity: the host's own `commandUuid`, echoed back by the CLI. */
  deliveryId: string;
  state: CommandLifecycleState;
  source: ActivityDeliverySource;
  priority: ActivityDeliveryPriority | null;
  /** When the send was accepted, by the host's clock at the write. */
  enqueuedAt: number;
  /** When the CLI said it started running this command, or `null`. */
  startedAt: number | null;
  /** When the CLI stated the command's terminal, or `null` while it is live. */
  endedAt: number | null;
  /** The turn this command was bound to, or `null` while it is bound to none. */
  turnId: string | null;
  /** Why a cancelled delivery was cancelled; `null` for a live or cleanly completed one. */
  reason: string | null;
  /** The command's own words while the delivery is live, bounded; `null` once it ends. */
  text: string | null;
};

/**
 * A whole activity snapshot as it arrives over the socket: the store's
 * `activity.snapshot` (sent to a joiner before any change) or an
 * `activity.upsert` (the whole thing again, on every revision). Both carry the
 * same fields — the client replaces its picture rather than applying a delta.
 */
export type ActivitySnapshotFrame = {
  kind: 'activity.snapshot' | 'activity.upsert';
  sessionId: string;
  bootId: string;
  rev: number;
  asOf: number;
  /** The server's turn projection; the dock reads its phase through the heartbeat. */
  turn: unknown;
  tasks: ActivityTaskView[];
  schedules: ActivityScheduleView[];
  /**
   * The session's accepted deliveries in send order — what is still queued or
   * running, plus everything that ended inside the server's retention window.
   * This is the channel a pending row is drawn from and settled by, so a client
   * that reconnects reads the current queue from the snapshot it is handed
   * rather than from anyone replaying a run stream at it.
   *
   * Optional in the type, and only there: every snapshot the server builds
   * carries it, but a frame written before this channel existed, or a hand-built
   * one, is still well formed without it. Read `frame.deliveries ?? []`.
   */
  deliveries?: DeliveryView[];
};
