/** Realtime transport frames: UI state reports and MCP-driven navigation/replay messages. */
//----------------- REALTIME TRANSPORT ------------

/**
 * The one frame a browser sends the chat websocket to say who it is.
 *
 * Sent once per connection — so also on every reconnect — and never again while
 * that socket lives: the server keeps the identity in memory and drops it when
 * the connection closes, so a reconnect has to re-announce rather than assume
 * the previous announcement survived.
 *
 * `deviceId` is this browser's stable identity and is what an MCP caller selects
 * a device by; `tabId` distinguishes the tabs of one browser; `deviceName` is
 * the human-readable name this device chose for itself. The connection's own
 * server-side id is deliberately absent — the caller addresses a device, never a
 * socket.
 */
export type UiHelloFrame = {
  type: 'ui.hello';
  deviceId: string;
  tabId: string;
  deviceName: string;
};

/**
 * The frame the server broadcasts when an MCP caller asks what the connected
 * browsers are showing.
 *
 * It carries a `requestId` and nothing else: the question is the same for every
 * tab, and the id is what the server matches an answer against. A tab that does
 * not answer is simply not reported — the request asks, it does not instruct.
 */
export type UiStateRequestFrame = {
  type: 'ui.state_request';
  requestId: string;
};

/**
 * The Git diffs this tab currently has expanded.
 *
 * Expanded is multi-valued — the Git panel keeps a Set of expanded files — so
 * the reading is a collection rather than "the one current diff". `null` means
 * the Git panel is not the active panel; `{ view, files: [], commits: [] }` is
 * the different fact "the Git panel is active but nothing is expanded".
 *
 * Paths and hashes are identifiers, not content: the diff BODY is deliberately
 * absent, exactly like a message id without its message.
 */
export type UiCurrentDiff = {
  /** The active Git sub-view: 'changes' | 'history' | 'branches' | 'worktrees'. */
  view: string;
  /** Workspace file paths expanded in the changes view. */
  files: string[];
  /** Commit hashes expanded in the history view. */
  commits: string[];
};

/**
 * The task this tab currently has focused, or null when none is.
 *
 * `source` is required: TaskMaster tasks (`tasks` panel) and quay tasks are two
 * different id namespaces, and an unlabelled id would read as the wrong one.
 * Only TaskMaster has a selection surface today, so `source` is always
 * `'taskmaster'`; the field exists so the ambiguity cannot recur silently.
 */
export type UiCurrentTask = {
  /** Which task system this id belongs to. */
  source: 'taskmaster';
  /** The task's id in its own namespace. */
  id: string;
  /** The task's title, or null when the surface carries none. */
  title: string | null;
};

/**
 * The text the user currently has selected in the transcript, already reduced.
 *
 * `truncated` records that the selection was longer than the cap and `text` is
 * its head, so a caller can tell a short selection from a clipped one. `region`
 * is always `'transcript'` and doubles as proof that the region check ran.
 */
export type UiSelectedTextReading = {
  text: string;
  truncated: boolean;
  region: 'transcript';
};

/**
 * What this tab reports about what it is showing, in answer to a
 * `ui.state_request`.
 *
 * Identifiers and ranges ONLY — message ids, counts, and the names of things.
 * A message body and a panel's content have no field here on purpose: the
 * server projects an answer down to exactly this shape, so a browser that sent
 * more would only be sending what nothing can read, and a caller that wants the
 * text behind a message id asks `session_read` for it. The one content-bearing
 * field, `selectedText`, is carried by the browser (it cannot know the caller's
 * token) but is delivered only through the separately-scoped `ui_selected_text`
 * tool — `ui_visible_context` never returns it.
 */
export type UiVisibleContextReport = {
  /** This browser's stable device id, the same value `ui.hello` announced. */
  deviceId: string;
  /** This tab's id, distinguishing the tabs of one browser. */
  tabId: string;
  /** The name this device chose for itself. */
  deviceName: string;
  /** This device's MCP navigation policy at the moment it answered. */
  navigationPolicy: string;
  /** Whether this page is in the foreground. */
  visibility: 'visible' | 'hidden';
  /** Whether this tab holds keyboard focus. */
  hasFocus: boolean;
  /** Epoch ms of the last moment this tab was focused; null when it never was. */
  lastFocusedAt: number | null;
  /**
   * The workspace panel this tab is showing: the active view's id, `null` when
   * this tab shows no workspace at all (so the question does not apply), or
   * `'unknown'` when a workspace is mounted but no view reports itself active.
   *
   * The two non-id values are deliberately different. A caller that sees `null`
   * learns there is no panel here; a caller that sees `'unknown'` learns the tab
   * does have a workspace and the reading failed — which is the case worth
   * acting on, and which a shared `null` used to hide.
   */
  panel: string | null;
  /** The project this tab has open, or null. */
  selectedProject: string | null;
  /** The session this tab has open, or null. */
  selectedSession: string | null;
  /** The first and last message ids currently visible in the transcript. */
  visibleMessages: { first: string | null; last: string | null };
  /** How many tool approvals are waiting for the user here. */
  pendingApprovals: number;
  /** How many of this tab's messages are still waiting in the send queue. */
  queuedMessages: number;
  /** The Git diffs expanded here, or null when the Git panel is not active. */
  currentDiff: UiCurrentDiff | null;
  /** The TaskMaster task focused here, or null. */
  currentTask: UiCurrentTask | null;
  /** The transcript selection here, or null; content is delivered only to a scoped caller. */
  selectedText: UiSelectedTextReading | null;
};

/**
 * The reply to a `ui.state_request`: the request's own id, echoed verbatim so
 * the server can match it, plus this tab's reading of what it is showing.
 */
export type UiStateResponseFrame = {
  type: 'ui.state_response';
  requestId: string;
} & UiVisibleContextReport;

//----------------- MCP-DRIVEN UI NAVIGATION ------------

/**
 * Where an incoming navigation request wants the target browser positioned.
 *
 * Five placements are supported, in two families:
 *
 *  - IN THE TRANSCRIPT — `{ latest: true }` pins the newest turns, `{ messageId }`
 *    centres one message, and `{ turnId }` centres one turn (addressed by the
 *    turn's `messageAnchorId`). A request that carries none of these is treated as
 *    `{ latest: true }`, so the common case needs no field at all.
 *  - ON ANOTHER SURFACE — `{ diffFile }` expands a file's diff in the Git panel and
 *    `{ taskId }` opens a task's detail. These do not move inside the transcript;
 *    the browser hands them to the surface that owns the target.
 */
export type UiNavigateTarget =
  | { latest: true }
  | { messageId: string }
  | { turnId: string }
  | { diffFile: string }
  | { taskId: string };

/**
 * A placement that changes a surface OTHER than the transcript, handed to the
 * host that owns it.
 *
 * The two transcript placements are the chat module's own business (`locateMessage`
 * / `scrollToLatest`), but the Git panel and the task-master panel live in sibling
 * modules, so the chat hook cannot reach them directly: it reduces the frame's `at`
 * to this shape and calls the host's reveal entry, which owns the view state.
 */
export type UiNavigateReveal =
  | { kind: 'diff'; filePath: string }
  | { kind: 'task'; taskId: string };

/**
 * A request from an external MCP caller — relayed by the server — for this
 * device's browser to open a session and place the transcript inside it.
 *
 * `requester` names the calling client (shown in the confirmation prompt) and
 * `navigationId` correlates the reply frames with this request. The right to
 * act belongs to this device's own policy, which is why the frame asks rather
 * than instructs.
 */
export type UiNavigateFrame = {
  type: 'ui.navigate';
  navigationId: string;
  requester: string;
  sessionId: string;
  at?: UiNavigateTarget;
};

/** The three delivery states this browser can answer a `ui.navigate` with; the server waits only for this frame. */
export type UiNavigateAckStatus = 'shown' | 'applied' | 'declined';

/** The states a navigation can settle into *after* its acknowledgement, once the user has answered the prompt or the request has lapsed. */
export type UiNavigateResultStatus = 'applied' | 'declined' | 'ignored' | 'superseded' | 'expired';

/**
 * The acknowledgement this browser sends the server for a `ui.navigate`.
 *
 * It answers "what did this device do with the request" at the moment it is
 * received: `reject` policies answer `declined`, an accepted request answers
 * `applied`, and a prompt that was shown answers `shown`. `reason` carries the
 * policy decision or a partial-success cause (for example a message id that
 * could not be located) and is absent when the status alone says everything.
 */
export type UiNavigateAckFrame = {
  type: 'ui.navigate_ack';
  navigationId: string;
  status: UiNavigateAckStatus;
  reason?: string;
};

/**
 * The frame a navigation settles into when its outcome only becomes known after
 * the user answers the prompt (or never answers it): applied, declined, ignored,
 * superseded by a newer request, or expired.
 */
export type UiNavigateResultFrame = {
  type: 'ui.navigate_result';
  navigationId: string;
  status: UiNavigateResultStatus;
  reason?: string;
};

/**
 * One frame received from the chat websocket. The server guarantees every
 * frame carries a `kind` (provider message kinds plus gateway kinds such as
 * `chat_subscribed`, `session_upserted`, `hosts_changed`, `loading_progress`,
 * `protocol_error`). The synthetic `websocket_reconnected` kind is injected
 * client-side when the socket re-opens after a drop.
 */
export type ServerEvent = {
  kind?: string;
  type?: string;
  sessionId?: string;
  seq?: number;
  /** Identity of the run `seq` belongs to; see `NormalizedMessage.runId`. */
  runId?: string;
  [key: string]: unknown;
};

/**
 * The `hosts_changed` invalidation frame, mirrored from the server's
 * `HostsChangedEvent`.
 *
 * It carries no listing — only the session-host manager's revision — because
 * `GET /api/session-hosts` stays the one place the snapshot is built. The
 * session-hosts store reads `rev` to tell a frame it has already applied from a
 * fresh one and then re-reads that endpoint, so the push and the REST read can
 * never disagree about the shape of a host.
 */
export type HostsChangedEvent = {
  kind: 'hosts_changed';
  /** The manager's listing revision; strictly increasing across one server run. */
  rev: number;
  timestamp: string;
};

/**
 * One session's `chat.subscribe` replay cursor: the run the client last saw
 * (`runId`) and the highest `seq` it observed for that run.
 *
 * `seq` is numbered per run by the server, so a cursor is only meaningful for
 * the run it was recorded against. `runId` is what distinguishes "my `lastSeq`
 * is still good for your current run" (send it back unchanged) from "my
 * `lastSeq` is from an earlier run and means nothing to you" (send the new
 * run's id, or reset to seq 0). `runId` is `null` when no run id has been seen
 * — a server that does not publish them — in which case `seq` keeps its old
 * only-increasing, per-session meaning.
 */
export type ChatReplayCursor = {
  runId: string | null;
  seq: number;
};

/**
 * The per-session replay cursors a chat view keeps, shared between the realtime
 * handler that records them and the `chat.subscribe` sites that read them.
 *
 * A value is either a `ChatReplayCursor` or a bare `seq` number: the bare
 * number is the seq-only cursor a server without run ids produces, and reads go
 * through `readReplayCursor` so callers never branch on the form.
 */
export type ChatReplayCursorMap = Map<string, ChatReplayCursor | number>;
