/** Chat messages, permissions and the normalized session-store shapes a transcript renders. */
import type { MessageKind } from '@/shared/types/internals';
import type { LLMProvider } from '@/shared/types/providerModels';
import type { Project } from '@/shared/types/quay';

//----------------- CHAT MESSAGES AND PERMISSIONS ------------

/** Permission preset a provider runs a turn under ('default', 'acceptEdits', 'auto', 'bypassPermissions' or 'plan'), chosen in the composer and sent with each message; the backend capability matrix decides which values a given provider accepts. */
export type PermissionMode = 'default' | 'acceptEdits' | 'auto' | 'bypassPermissions' | 'plan' | 'dontAsk' | 'fullAccess';

/** A non-image file attached to a chat message, described by its path in the server-managed attachment store plus display metadata so it can be listed and downloaded. */
export type ChatAttachment = {
  /** Absolute path inside the server-managed chat attachment store. */
  path?: string;
  name?: string;
  mimeType?: string;
  size?: number;
};

/** A chat attachment that is an image, extending ChatAttachment with the inline base64 data URL that Claude history uses when no stored path is available. */
export type ChatImage = {
  /** Inline data URL (Claude history stores image attachments as base64). */
  data?: string;
} & ChatAttachment;

/** One stored memory an assistant reply drew on, naming the file and line range read plus what was taken from it, shown as a footnote under the reply so a memory-derived claim stays traceable. */
export type MemoryCitation = {
  /** File and line range that was read, e.g. `MEMORY.md:137-142`. */
  source: string;
  /** What the reply took from that range, when the provider states it. */
  note?: string;
};

/** One entry in a subagent's recorded timeline, normalized by the backend from either provider's transcript; `kind` decides whether the tool fields or `content` carry the entry, so read only the set that matches. */
export type SubagentActivity = {
  kind: 'tool' | 'text' | 'thinking';
  timestamp?: string;
  toolId?: string;
  toolName?: string;
  toolInput?: unknown;
  toolResult?: ToolResult | null;
  content?: string;
};

/** Identity and lifecycle of one spawned subagent as the backend reports it; present on the tool call that spawned the agent and used to draw its container header. */
/**
 * A compaction, as the transcript records it.
 *
 * `running` is the status the CLI sends when it starts compacting, `done` the
 * boundary it sends when it has, `failed` a compaction that did not finish.
 * The token counts and duration only come with a boundary.
 */
export type CompactionInfo = {
  phase: 'running' | 'done' | 'failed';
  trigger?: 'manual' | 'auto';
  preTokens?: number;
  postTokens?: number;
  durationMs?: number;
  error?: string | null;
};

export type SubagentInfo = {
  id: string;
  name?: string;
  type?: string;
  description?: string;
  status: 'running' | 'completed' | 'failed';
  model?: string;
  /** The agent's display colour, when the provider assigns one (CodeBuddy Agent Teams). */
  color?: string;
  /** Total entries the agent recorded, which exceeds the received timeline when a long run was truncated for transport. */
  activityCount?: number;
};

/**
 * The graded fate of one Live Voice relay segment, as the page records it (AC-367).
 *
 * The relay's segment ACK has four names, and only two of them are ever this row's business: the
 * segment is either UNCERTAIN or LOST. `written` is the uncertain one — the segment's audio and its
 * commit reached the upstream socket, which died before the endpoint answered, so the bridge may
 * still replay it and the words may yet be transcribed; calling that lost would accuse the endpoint
 * of dropping words that are still coming. `lost` is the terminal one, and its `reason` is the whole
 * difference to the person: `connection-closed` means the voice connection was not open, so the
 * frames never left the page, while `upstream-drop` means they were written and the bridge gave up
 * on ever learning the segment's words — the words never reached the model.
 *
 * The endpoint's own answers (`committed`, `dropped`) are NOT outcomes this row carries: a segment
 * the endpoint committed has its transcript path open, and a `dropped` segment is the transcript's
 * own not-recognised row (see `VoiceRealtimeSession.unrecognizedSeqs`).
 */
export type VoiceRealtimeSegmentOutcome =
  | { seq: number; state: 'written' }
  | { seq: number; state: 'lost'; reason: 'connection-closed' | 'upstream-drop' };

/** One rendered entry in a chat transcript — user turn, assistant turn, tool call and result, local command output, or subagent container — and the shape the chat message list and message components consume. */
export type ChatMessage = {
  type: string;
  content?: string;
  displayText?: string;
  timestamp: string | number | Date;
  /**
   * The session store's identity for the row behind this message, when the
   * message is one this client streamed. Unlike the rest of a streaming message
   * — its text and its timestamp are re-minted on every delta — this is stable
   * for the turn's whole life, including the finalize that settles it, so it is
   * what the transcript derives its React key from. A message without one has no
   * store row of its own and is keyed by its content instead.
   */
  id?: string;
  images?: ChatImage[];
  files?: ChatAttachment[];
  reasoning?: string;
  /**
   * The provider's identifier for the transcript row behind this message, when
   * the provider has stable per-row identity. Present on user turns from
   * Claude; it is the anchor "edit this message" and "fork from here" send back.
   */
  transcriptAnchorId?: string;
  /** Unique viewport continuity ID for this projected row; may include a projection role/ordinal. */
  transcriptViewportId?: string;
  /**
   * The store row's own id, set on the rendered message when that row came from
   * a read rather than from this client's stream.
   *
   * It is the value `session_read mode=around` resolves an id against, which is
   * what lets a rendered row be *named back to the server* — the address
   * `ui_visible_context` publishes and a jump lands on. It is deliberately not
   * the same field as {@link id}: that one is this client's own row id and is
   * left off a read row, because several providers re-mint their row ids on
   * every read and a React key has to survive that. Addressing has the opposite
   * requirement — it only has to survive one read — so the two are two fields.
   */
  transcriptRowId?: string;
  /**
   * The anchor a *fork* taken from this answer cuts at, when this message ends
   * a turn. Separate from `transcriptAnchorId` (which names a user input):
   * forking here yields a conversation whose last row is this reply. Absent on
   * the final turn while its session is running.
   */
  forkAnchorId?: string;
  /**
   * Identity of the stream block this message belongs to, carried onto the
   * rendered row so the transcript keys it by the block rather than by the row
   * id that changes when it settles.
   *
   * The store's stream id (`live:…`) is the client's own and the settled record
   * has the server's (`<uuid>_0`); a React key derived from either re-keys the
   * row on the frame it settles, which is an unmount on a pane pinned to the
   * bottom. Keying by the block keeps one node across streaming → settled →
   * persisted. See `getIntrinsicMessageKey`.
   */
  blockKey?: string;
  /**
   * Set on the optimistic echo of a message being sent as a replacement for an
   * already-sent one, naming the anchor it replaces. Local to this client.
   */
  replacesAnchorId?: string;
  /**
   * Set on an assistant row a provider persisted as a *terminal interruption*
   * rather than as an answer (CodeBuddy's `status:"incomplete"` abort row).
   * The transcript draws it as a "turn was interrupted" marker, not as prose,
   * and offers "edit the previous message and resend" from it.
   */
  interrupted?: boolean;
  /** Who ended the interrupted turn; today only a person aborting. */
  interruptedBy?: 'user';
  /**
   * The user prompt the interruption marker's edit action replaces. Carried on
   * the row so the action never depends on that prompt being in the client
   * store's current page.
   */
  editAnchorId?: string;
  /** The text of the prompt named by {@link editAnchorId}, loaded into the composer. */
  editAnchorContent?: string;
  /**
   * Set (client-side only) on a user message that was SPOKEN: Live Voice relayed the person's words as
   * this message. `heard` holds what the speech recogniser transcribed, which can differ from the
   * message (the relay fixes recognition slips).
   *
   * The pane no longer draws a mark for it: a spoken message is an ordinary message (operator's
   * ruling, 2026-10-14). The field stays where the row algebra still sets it — `placeCaptions.ts`'s
   * `voiceTranscriptRows` — which the lifecycle scenario lane reads.
   */
  voiceTranscript?: { heard: string[] };
  /**
   * Set (client-side only) on a row of its own — one per utterance the relay REFUSED because the
   * session's undelivered backlog was over its byte budget (AC6): the words are not being spoken,
   * not heard and not on their way.
   *
   * No longer rendered: the conversation carries the real messages only, and a refusal is reported
   * on the voice bar. The field stays where the row algebra still sets it.
   */
  voiceRowState?: 'undelivered';
  /**
   * Set (client-side only) on the synthetic row that stands where a Live Voice segment came back with
   * NO transcript (AC4): the relay accepted the audio, refused to commit a transcription of it, and
   * the person's words for that segment never existed. Holds the segment's own number, so the row
   * says WHICH of their sentences was lost rather than that something was. The row is a plain line
   * (`type: 'system'`), never a user bubble, so a silence is not counted as something they said.
   *
   * No longer rendered by the pane; the field stays where the row algebra still sets it.
   */
  voiceUnrecognizedSeq?: number;
  /**
   * Set (client-side only) on the synthetic row that stands where a Live Voice relay segment was
   * reported UNCERTAIN (`written`) or LOST (`lost`) by the graded segment ACK (AC-367): the segment
   * was written to an upstream socket that died before the endpoint answered it (uncertain — the
   * words may still be replayed), or it will never be transcribed at all (lost, with the reason).
   *
   * DISTINCT FROM {@link voiceUnrecognizedSeq} ON PURPOSE. That row means "the endpoint was given
   * this audio and produced no words"; this one means "the words never reached the model, or may
   * not have". Reading a lost segment as not-recognised would blame the endpoint's transcription for
   * a connection failure, and reading it as the person's own row would put words the model never
   * heard into the conversation. The row is a plain line (`type: 'system'`), never a user bubble, at
   * the segment's own spoken place.
   *
   * No longer rendered by the pane; the field stays where the row algebra still sets it.
   */
  voiceSegmentOutcome?: VoiceRealtimeSegmentOutcome;
  isThinking?: boolean;
  isStreaming?: boolean;
  isToolUse?: boolean;
  toolName?: string;
  toolInput?: unknown;
  toolResult?: ToolResult | null;
  toolId?: string;
  toolCallId?: string;
  commandName?: string;
  commandMessage?: string;
  commandArgs?: string;
  isLocalCommand?: boolean;
  isLocalCommandStdout?: boolean;
  isCompactSummary?: boolean;
  /** Set on the row that stands in for a compaction, so it is drawn as one. */
  compact?: CompactionInfo;
  /** The summary that compaction produced, folded into the row above rather than left loose. */
  compactSummary?: string;
  /**
   * Set on the row the projection makes for one Monitor event — a
   * `<task-notification>` whose body carries an `<event>` rather than a
   * background agent's `<result>`.
   *
   * Its presence, together with a non-empty {@link monitorTaskId}, is the only
   * thing `collapseMonitorEventRows` groups by; an ordinary notification (no
   * `<event>`) and a row with no task id are both boundaries, never members of
   * a run. The event body itself lives in {@link monitorEvent}.
   */
  isMonitorEvent?: boolean;
  /**
   * The `<task-id>` a Monitor event reports on — the one grouping key a run is
   * built from. Empty when the notification carried no id, which is what keeps
   * such a row from ever being folded into a run.
   */
  monitorTaskId?: string;
  /** The `<event>` body one Monitor event carried, before any folding. */
  monitorEvent?: string;
  /** The notification's `<summary>`, drawn as the collapsed row's description. */
  monitorDescription?: string;
  /**
   * Set on the single row a run of adjacent Monitor events folds into. The
   * renderer draws this row in place of the individual events, which stay in
   * {@link monitorEvents} for the expandable list.
   */
  isMonitorCollapse?: boolean;
  /** How many Monitor events the collapsed row stands for. */
  monitorEventCount?: number;
  /** Every event body in the run, in arrival order, for the collapsed row's expandable list. */
  monitorEvents?: string[];
  /**
   * Whether the run a collapsed row stands for contains a Monitor timeout.
   * `'stopped'` drives the row's timed-out styling, which is deliberately not
   * the error styling: a stopped monitor is a thing that ended, not a failure.
   */
  monitorStatus?: 'stopped' | 'completed';
  isSubagentContainer?: boolean;
  /** The agent this row spawned, when it spawned one. Its presence is what makes a row a subagent container. */
  subagent?: SubagentInfo;
  /** What that agent did, in order. Empty while the agent is still starting up. */
  subagentActivity?: SubagentActivity[];
  /** Stored memory this reply drew on, shown as a footnote beneath it. */
  memoryCitations?: MemoryCitation[];
  /**
   * The machine-readable half of a provider error row, carried from a
   * `kind: 'error'` frame that named one.
   *
   * The frame publishes the stable `code`, the HTTP-shaped `statusCode` and the
   * provider's structured `details` beside the human sentence in `content`
   * (for an ACP timeout: `mode`, elapsed time, time since the last frame and the
   * tool calls still in flight). Reading only `content` draws all three timeout
   * instruments the same and leaves "is it still working?" unanswerable, so the
   * three travel here and the row can disclose them. They are absent on an
   * error that never carried them — a plain sentence stays a plain row.
   */
  errorCode?: string;
  /** The HTTP-shaped status the provider attached to the error, when it sent one. */
  errorStatusCode?: number;
  /** The provider's structured error details, shown as a key/value disclosure under the row. */
  errorDetails?: Record<string, unknown>;
  /**
   * Set on the optimistic user row when the turn it stands for ended before the
   * provider ever answered it: the dispatch failed before the first prompt, so
   * no assistant row follows and the failure is the row's own fact.
   *
   * The row stays in the transcript (unlike an undelivered send, which is
   * withheld) and draws a failed state with a retry action, because a reload
   * that merely dropped it would make the failure look like a successful send.
   * The stable code and human sentence ride beside it for the same reason the
   * error row carries them: "what failed" is machine-readable, not only prose.
   */
  sendFailed?: boolean;
  /** The stable code of the failure that left {@link sendFailed} set, when one was published. */
  sendFailureCode?: string;
  /** The human sentence of that failure, when one was published. */
  sendFailureMessage?: string;
  /** Lifecycle the provider reported for this tool call, when it reports one; otherwise the status is inferred from whether a result has arrived. */
  toolStatus?: string;
  /**
   * Who started this turn, when it was not a person at a browser.
   *
   * Carried through from the store row rather than recomputed here: it is the
   * fact the transcript's divider and its non-user styling are both derived
   * from, and its absence is what says "a person typed this".
   */
  origin?: MessageOrigin;
  /**
   * The host's uuid for the command this row is, and where the host says the
   * command is in its own queue.
   *
   * Set on the row drawn for a message a resident process has taken but not
   * started (`type: 'resident_pending'`), and on no other row. The uuid is the
   * same one a withdrawal names, so the row's own button addresses the command
   * the host is holding rather than a message id this client invented; it is
   * `null` for the window between the send and the host's own account of it,
   * which is what makes "not yet acknowledged" a state the row can draw.
   */
  residentCommandUuid?: string | null;
  residentCommandState?: CommandLifecycleState;
  /**
   * The host's own delivery id for the command this row stands for, as the
   * session's activity snapshot named it.
   *
   * This is the row's identity — the same `deliveryId` a withdrawal addresses
   * and the key the activity channel's `deliveries[]` is folded by. It is `null`
   * for the window between the send and the host's own account of it, which is
   * the state a row draws "not yet acknowledged" from, and it is deliberately
   * not the run or the turn: one turn can carry several deliveries, and a row
   * keyed by the turn would merge commands the user sent one at a time.
   */
  residentDeliveryId?: string | null;
  [key: string]: unknown;
};

/** The user's locally persisted Claude preferences (allowed and disallowed tool lists, permission skipping and project sort order) read from and written back to browser storage. */
export type ClaudeSettings = {
  allowedTools: string[];
  disallowedTools: string[];
  skipPermissions: boolean;
  projectSortOrder: string;
  lastUpdated?: string;
  [key: string]: unknown;
};

/** A proposed Claude tool-permission rule derived from a denied tool call, offered to the user so that tool can be added to the stored allow list in one click. */
export type ClaudePermissionSuggestion = {
  toolName: string;
  entry: string;
  isAllowed: boolean;
};

/** Outcome of writing a tool-permission rule into the stored Claude settings, reporting whether it succeeded, whether the rule was already allowed, and the resulting settings. */
export type PermissionGrantResult = {
  success: boolean;
  alreadyAllowed?: boolean;
  updatedSettings?: ClaudeSettings;
};

/** A tool-permission request awaiting the user's decision, identified by its requestId and carrying the tool name, input and context needed to render the prompt and reply to the backend. */
export type PendingPermissionRequest = {
  requestId: string;
  toolName: string;
  input?: unknown;
  context?: unknown;
  sessionId?: string | null;
  receivedAt?: Date;
};

/** One question asked by the AskUserQuestion tool, with its answer options and whether more than one option may be selected. */
export type Question = {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
};

/** Options for a programmatic session navigation, currently only whether the route change should replace the current history entry instead of pushing a new one. */
export type SessionNavigationOptions = {
  replace?: boolean;
};

/** Context handed to the workspace when a chat run creates a session, naming the provider that created it, the owning project and the session summary, so the session can be selected and labelled. */
export type SessionEstablishedContext = {
  provider: LLMProvider;
  project: Project;
  summary?: string | null;
};

/** The result returned for a tool call, carrying its content, error flag, timestamp and any provider-specific extras that the tool renderers read. */
export type ToolResult = {
  content?: unknown;
  isError?: boolean;
  timestamp?: string | number | Date;
  toolUseResult?: unknown;
  [key: string]: unknown;
};

/** One selectable answer for a Question, with the label shown to the user and an optional explanatory description. */
type QuestionOption = {
  label: string;
  description?: string;
};

//----------------- CHAT SESSION STORE ------------

/** A provider-agnostic transcript event as normalized by the backend adapters, with all kind-specific fields kept flat; it is the shape the session store holds and that chat converts into ChatMessage for rendering, so treat it as the wire contract rather than a view model. */
export type NormalizedMessage = {
  id: string;
  /**
   * Identity of the stream block a *live* frame belongs to, as
   * `<message.id>:<index>` (the server declaration is the source of the shape;
   * treat the value as opaque).
   *
   * Set on the Claude frames forwarded off a live run — the `stream_delta`
   * fragments, the `stream_end` that closes the block, and the settled
   * `text`/`thinking`/`tool_use` record that block becomes all carry the same
   * value. It is what lets the store fold a block's fragments onto the single
   * row they settle into, instead of guessing by text equality and adjacency.
   *
   * Claude's history read sets it too, from the persisted row's own API
   * `apiBlockIndex`, so a row read from the transcript and the live frame of
   * the same block name it identically. Providers without block identity leave
   * it unset.
   */
  blockKey?: string;
  /**
   * How many `thinking` updates a merged reasoning row stands for.
   *
   * A provider can return one thought as many consecutive `thinking` blocks
   * under a single response; the store folds that burst onto one row (see
   * `groupThinkingBursts`) and records the update count here, because the
   * concatenated `content` alone no longer says how many updates it was built
   * from. Absent on every row that was not folded.
   */
  thinkingUpdateCount?: number;
  /**
   * The provider's own id for the transcript row behind this message, when the
   * provider has stable per-row identity (today: Claude). Sent back as the
   * anchor for "edit this message" and "fork from here".
   */
  transcriptAnchorId?: string;
  /**
   * The anchor a fork taken from this answer cuts at, when this message ends a
   * turn. Distinct from `transcriptAnchorId`: this one is set on assistant
   * replies, not user prompts, and is what the fork button sends back as
   * `upToAnchorId`. Absent while the turn is still running.
   */
  forkAnchorId?: string;
  /**
   * Set only on the client-side optimistic echo of an edited message, naming
   * the anchor that echo replaces. Never sent by the backend.
   *
   * The truncation that follows an edit clears every live row, because they
   * belonged to the turn being replaced. This tag is what tells the store the
   * replacement itself is not one of them.
   */
  replacesAnchorId?: string;
  /**
   * The **absolute history subscript** of the cut this echo was sent for — its
   * position in the complete normalized history, not an index into whichever
   * page happened to be on screen when the truncation was applied. Stamped when
   * the truncation is applied; the consumer subtracts the current window's
   * origin before using it as a lower bound on the page it holds.
   *
   * The echo is retired once the provider persists it, and that is decided by
   * matching text and attachments inside a time window. That is enough until a
   * rewind re-stamps the surviving turns — a provider that has to branch
   * writes the copy with the timestamps of the copy — because an earlier turn
   * with the same words then sits inside the window and retires the message
   * the user just sent. The replacement can only be a row that was not there
   * when the cut was made, so this is where those rows begin.
   *
   * Kept under this name for the duration of the coordinate fix; the identity
   * phase removes the field entirely.
   */
  replacesAfterRowCount?: number;
  sessionId: string;
  timestamp: string;
  provider: LLMProvider;
  kind: MessageKind;
  /**
   * Per-run monotonic sequence number assigned by the backend to live
   * websocket events. Used to compute `lastSeq` for `chat.subscribe` replay;
   * REST history messages do not carry it.
   */
  seq?: number;
  /**
   * Identity of the run this live event's `seq` belongs to. Because `seq` is
   * numbered per run, this is what lets a reconnecting client tell whether its
   * stored cursor still describes the run now in flight — a frame whose
   * `runId` differs from the stored one restarts the cursor. REST history
   * messages do not carry it.
   */
  runId?: string;

  // kind-specific fields (flat for simplicity)
  role?: 'user' | 'assistant';
  content?: string;
  /**
   * Set on the assistant row a provider persisted as a *terminal interruption*
   * (CodeBuddy: `status:"incomplete"` with `providerData.skipRun:true`), rather
   * than as an ordinary reply. The transcript draws such a row as an
   * interruption marker, never as an answer the model produced.
   */
  interrupted?: boolean;
  /** Who ended the interrupted turn; today only a person aborting. */
  interruptedBy?: 'user';
  /**
   * The user prompt an "edit this turn" action should replace, resolved from
   * the interrupted row's `parentId` chain so the affordance never has to find
   * the anchor in the client store.
   */
  editAnchorId?: string;
  /** The text of the prompt named by {@link editAnchorId}, for the composer. */
  editAnchorContent?: string;
  /**
   * The machine-readable half a provider attaches to a `kind: 'error'` frame,
   * beside the human sentence in `content`. `agyFailureFrameExtras` spreads the
   * stable `code`, the HTTP-shaped `statusCode` and the provider's structured
   * `details` onto the frame's top level (and adds no key when it has none), so
   * these are the wire names and are read as-is by the normalizer.
   */
  code?: string;
  statusCode?: number;
  details?: Record<string, unknown>;
  /**
   * Mirrors optional transcript metadata from the server.
   *
   * These fields are currently used by Claude history normalization so local
   * slash commands, local stdout, and compact summaries do not disappear when
   * the session store hydrates from REST history.
   */
  displayText?: string;
  commandName?: string;
  commandMessage?: string;
  commandArgs?: string;
  isLocalCommand?: boolean;
  isLocalCommandStdout?: boolean;
  isCompactSummary?: boolean;
  /** Set by the provider on the row that stands in for a compaction. */
  compact?: CompactionInfo;
  images?: Array<{ path?: string; data?: string; name?: string }>;
  files?: Array<{ path?: string; name?: string; mimeType?: string; size?: number }>;
  toolName?: string;
  toolInput?: unknown;
  toolId?: string;
  toolResult?: { content: string; isError: boolean; toolUseResult?: unknown } | null;
  isError?: boolean;
  text?: string;
  tokens?: number;
  canInterrupt?: boolean;
  tokenBudget?: unknown;
  requestId?: string;
  input?: unknown;
  context?: unknown;
  newSessionId?: string;
  status?: string;
  /**
   * The `status` frame's typed fallback reading: the model the turn asked for,
   * the model the live provider session actually resolved it to, and the service
   * profile that holds the resolved model.
   *
   * A provider can silently substitute a model when the requested id is not
   * advertised (`status: 'model_fallback'`). The client can only tell the person
   * — and move the composer's selection — if the frame's three facts survive
   * normalization instead of being flattened into `content`.
   */
  requestedModel?: string;
  resolvedModel?: string;
  serviceProfileId?: string | null;
  summary?: string;
  exitCode?: number;
  /**
   * The terminal `complete` frame's two verdicts, beside its exit code: whether
   * the run is a success (`exitCode === 0` and not aborted) and whether it was
   * cancelled. The client reads them off the wire through `ServerEvent`'s index
   * signature; declaring them here is what lets the server's own criteria read
   * the same frame without a cast.
   */
  success?: boolean;
  aborted?: boolean;
  actualSessionId?: string;
  parentToolUseId?: string;
  /** Timeline of a spawned subagent's work, attached by the backend to the tool call that spawned it. */
  subagentTools?: SubagentActivity[];
  /** Identity and lifecycle of that subagent. */
  subagent?: SubagentInfo;
  /** Stored memory this reply drew on, when the provider reports it. */
  memoryCitations?: MemoryCitation[];
  isFinal?: boolean;
  // Cursor-specific ordering
  sequence?: number;
  rowid?: number;
  /**
   * Who started this turn, when it was not a person at a browser.
   *
   * Present only on turns the host layer opened on its own behalf — a
   * background task reporting back, a timer firing, another session writing in.
   * The transcript draws those turns differently from a typed one, and it can
   * only do that from a fact the server published: a client that guessed from
   * the sender's absence would be inferring, not reading.
   */
  origin?: MessageOrigin;
  /**
   * The host-assigned uuid of the queued command a `command_lifecycle` message
   * is about, and where that command is in the CLI's own queue.
   *
   * Both are set only on `kind: 'command_lifecycle'`, and they are the whole
   * payload of it: the server forwards "command <uuid> is now <state>" and
   * nothing else, because that is all the dialect row it normalizes carries.
   * The uuid is the same one a withdrawal names, which is what lets the client
   * hold a message and its queue state as one object instead of two.
   */
  commandUuid?: string;
  commandState?: CommandLifecycleState;
  /**
   * The activity channel's name for the delivery this row is: the `deliveryId`
   * of a snapshot entry, which is the same value `commandUuid` carries on the
   * legacy `command_lifecycle` frame.
   *
   * Set on a row minted from — or adopted by — a delivery the session's activity
   * snapshot named, and it is the ONLY key a pending row is folded by: the run
   * a command ends up executing as is not its identity, so a row keyed by the
   * run would collapse the several commands one turn can carry.
   */
  deliveryId?: string;
};

//----------------- SESSION TURN OUTLINE ------------

/**
 * One user turn in a session's outline, as `GET /api/providers/sessions/:id/outline`
 * reports it.
 *
 * The outline is the navigation rail's index of a conversation: every user
 * prompt, in transcript order, including the parts a client has never loaded.
 * `index` is the turn's *absolute* position in the full normalized history —
 * the subscript of the message in the same array the paginated messages route
 * slices — so it is stable when new turns are appended to the end; a tail
 * offset would move for every already-drawn turn on each append.
 */
export type SessionTurnOutlineTurn = {
  /** `transcriptAnchorId` when the provider has one, else the synthesized message id. */
  id: string;
  /** Absolute 0-based subscript of this message in the full normalized history. */
  index: number;
  /** The provider transcript row's timestamp. */
  timestamp: string;
  /** The first ~80 characters of the turn's text, with line breaks flattened to spaces. */
  preview: string;
};

/**
 * The full outline response: the number of normalized messages in the session
 * (`total`, identical to the paginated messages route's `total`) and every user
 * turn found within them.
 *
 * Mirrored by the backend service's own return shape in
 * `server/modules/providers/services/sessions.service.ts`; the two trees keep
 * separate copies of the shared declaration so the server build never pulls the
 * browser's React/i18next types.
 */
export type SessionTurnOutline = {
  /**
   * Whether the session is actually indexed: `false` means the app session has no
   * provider transcript bound yet (`provider_session_id` is NULL), so `total: 0` and
   * `turns: []` are "not indexed yet", NOT "indexed and empty". Optional for wire
   * compatibility with a server that predates the flag; absent is read as `true` by
   * `requestSessionOutline`, matching that server's bound-sessions-only answer.
   */
  ready?: boolean;
  total: number;
  turns: SessionTurnOutlineTurn[];
};

/**
 * A window of messages centered on one message id, as
 * `GET /api/providers/sessions/:id/messages?around=<id>&before=B&after=A`
 * reports it.
 *
 * `startIndex` is the *absolute* 0-based subscript of `messages[0]` in the full
 * normalized history — the same array the paginated messages route slices — so
 * it does not move when newer messages are appended to the end, unlike a tail
 * offset. `total` is that array's length, identical to the paginated route's
 * `total`, so a client can keep its own count without a second read. The two
 * `hasMore*` flags say whether the window is cut off at that edge; a client
 * loads the next stretch by asking again with the edge message's id as `around`.
 *
 * Mirrored by the backend service's own return shape in
 * `server/modules/providers/services/sessions.service.ts`; the two trees keep
 * separate copies of the shared declaration so the server build never pulls the
 * browser's React/i18next types.
 */
export type SessionMessageWindow = {
  messages: NormalizedMessage[];
  /** Absolute 0-based subscript of `messages[0]` in the full normalized history. */
  startIndex: number;
  /** The full history's length, identical to the paginated route's `total`. */
  total: number;
  /** Whether a message older than `messages[0]` exists before the window. */
  hasMoreBefore: boolean;
  /** Whether a message newer than the last window message exists after it. */
  hasMoreAfter: boolean;
};

/**
 * One messages read, in either of the route's two shapes.
 *
 * `limit`/`offset` is the tail page: `offset` counts back from the newest message,
 * so it moves for already-loaded rows whenever a turn is appended. `around` is the
 * id-anchored window read the {@link SessionMessageWindow} response describes:
 * the server returns `[max(0, X - before), min(total, X + after + 1))` around the
 * message whose `transcriptAnchorId ?? id` equals `around`. When `around` is
 * present the server ignores `limit`/`offset` on purpose — the two shapes answer
 * different questions and honoring both would make them fight over one slice.
 *
 * Kept as one type because the session store picks the shape per call, and used
 * by `src/shared/api/index.ts` to build the request URL.
 */
export type SessionMessagesQuery = {
  limit?: number | null;
  offset?: number;
  around?: string;
  before?: number;
  after?: number;
};

//----------------- COMMAND LIFECYCLE ------------

/**
 * Where one queued user message is in the CLI's own queue.
 *
 * The client's copy of the server's declaration (`server/shared/types.ts`), and
 * the same four members: `queued` and `started` are the two facts that separate
 * "still withdrawable" from "already running", `cancelled` is the ONLY evidence
 * a withdrawal worked — the CLI answers a `cancel_async_message` control frame
 * with no `control_response` at any timing, so the queue's own account of the
 * message is the verdict — and `completed` is the turn having run to its end.
 */
export type CommandLifecycleState = 'queued' | 'started' | 'cancelled' | 'completed';

//----------------- UNATTENDED TURN ORIGIN ------------

/**
 * What started a turn nobody typed.
 *
 * A closed set, and the ONLY one: the divider the transcript draws before such
 * a turn and the lease a host is held for both take their names from the
 * server's own declaration, so the client narrows to these rather than spelling
 * its own list. `background-task` and `cron` are the two turn origins that
 * describe work outliving a turn; the third is a message another session sent,
 * which is why it — and only it — carries a sender. A third held-work lease
 * kind, `monitor`, is not a turn origin and so is not here: it names held work
 * on the host, and it is the resident pill that reports held work rather than a
 * turn's cause. The resident status bar that used to echo this set is retired
 * with its counts.
 */
export type MessageOriginTrigger = 'background-task' | 'cron' | 'cross-session';

/**
 * Why a turn exists, when the answer is not "the user sent it".
 *
 * Absent on every turn a person typed, which is what makes the absence
 * meaningful: a message with no `origin` is a user turn, and the transcript
 * renders it the way it has always been rendered. `sender` is the address the
 * sending conversation answers to, and is null for the two triggers that have
 * no other conversation behind them.
 */
export type MessageOrigin = {
  trigger: MessageOriginTrigger;
  sender: string | null;
};
