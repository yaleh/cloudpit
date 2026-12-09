/** The chat composer: the queue primitive state, queued drafts, slash commands, voice clips and message rendering. */
import type { ChatMessage, PendingPermissionRequest } from '@/shared/types/chatMessages';
import type { LLMProvider, ProviderModelOption } from '@/shared/types/providerModels';

//----------------- SHARED UI PRIMITIVES ------------

/** Progress state of a single queue row, driving the indicator the Queue primitive renders. */
export type QueueItemStatus = 'completed' | 'in_progress' | 'pending';

//----------------- CHAT COMPOSER ------------

/** Result payload of the chat `/model` slash command, describing the session's current provider and model plus the model catalog it may switch to, used to populate the command modal's model picker. */
export type ModelCommandData = {
  current?: {
    provider?: string;
    providerLabel?: string;
    model?: string;
  };
  available?: Partial<Record<LLMProvider, string[]>>;
  availableModels?: string[];
  availableOptions?: ProviderModelOption[];
  defaultModel?: string;
};

/** One provider-reported usage quantity set: a session cumulative total or one latest request. Every field is optional because "not reported" must stay distinct from an explicit zero; cached input is a subset of input and reasoning output a subset of output, so they are never added in again. */
export type TokenUsageCounts = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  /** Cached write tokens; already contained in `inputTokens`, like cache reads. */
  cacheWriteTokens?: number;
  reasoningOutputTokens?: number;
  totalTokens?: number;
};

/** One provider's normalized whole-session cost view; cache quantities are subsets of `input`. */
export type CostViewSession = {
  total?: number;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoningOutput?: number;
  /** `cacheRead / input`, present only when cache reads and a positive input were reported. */
  cacheHitRatio?: number;
  /** `input - cacheRead - cacheWrite`, floored at 0; present only with `cacheHitRatio`. */
  fresh?: number;
};

/** The current context reading: newest-request occupancy and the window capacity. */
export type CostViewContext = {
  used?: number;
  window?: number;
};

/** Result payload of the chat `/cost` slash command: the server-derived cost view the modal renders. */
export type CostCommandData = {
  cost?: {
    session?: CostViewSession;
    context?: CostViewContext;
    lastRequest?: TokenUsageCounts;
    accountingNote: string;
  };
  provider?: string;
  model?: string;
  /** The title Claude generated for this session; omitted when the transcript has none, so absence means "render nothing". */
  aiTitle?: string;
};

/** Result payload of the chat `/status` slash command, carrying server version, uptime, provider/model and process telemetry for the command modal's status view. */
export type StatusCommandData = {
  version?: string;
  packageName?: string;
  uptime?: string;
  model?: string;
  provider?: string;
  nodeVersion?: string;
  platform?: string;
  pid?: number;
  memoryUsage?: {
    rssMb?: number;
    heapUsedMb?: number;
    heapTotalMb?: number;
  };
};

/** Result payload of the chat `/help` slash command, carrying either pre-rendered help content or the list of available commands for the command modal's help view. */
export type HelpCommandData = {
  content?: string;
  format?: string;
  commands?: Array<{
    name: string;
    description?: string;
    namespace?: string;
  }>;
};

/** Wrapper pairing a CommandModalKind with its matching command result data; pass it as the single payload prop that tells the chat command modal which slash-command result to render, or null to close it. */
export type CommandModalPayload = {
  kind: CommandModalKind;
  data: HelpCommandData | ModelCommandData | CostCommandData | StatusCommandData;
};

/** A composer message queued while its session is still busy, holding the text, the in-memory and already-uploaded attachments and the send options snapshotted at queue time so it can be auto-sent unchanged once the session goes idle. */
export type QueuedDraft = {
  content: string;
  /** Browser files retained while this composer stays mounted, for editing. */
  attachments: File[];
  /** JSON-safe descriptors uploaded when the message is queued. */
  uploadedAttachments?: unknown[];
  /**
   * Send options snapshotted at queue time. Persisted with the draft so the
   * app-level auto-send can dispatch the message with the right model and
   * permission settings while another session is being viewed.
   */
  options?: QueuedSendOptions;
};

/** Viewport-relative placement box (right/bottom offsets plus max height and width) computed for a composer popover so the model and permission menus stay inside the window. */
export type ComposerMenuAnchor = {
  right: number;
  bottom: number;
  maxHeight: number;
  maxWidth: number;
};

/** One selectable slash command — built-in, user-defined or skill-backed — as listed in the chat composer's command menu and executed when the user picks it. */
export type SlashCommand = {
  name: string;
  description?: string;
  namespace?: string;
  path?: string;
  type?: 'built-in' | 'custom' | 'skill' | string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
};

/** Discriminator naming which slash-command result the chat command modal is showing: 'help', 'models', 'cost' or 'status'. */
type CommandModalKind = 'help' | 'models' | 'cost' | 'status';

//----------------- CHAT VOICE ------------

/** Lifecycle state of the composer's push-to-talk microphone: 'idle', 'recording' or 'transcribing'. */
export type VoiceInputState = 'idle' | 'recording' | 'transcribing';

/** Immutable snapshot of the app-level text-to-speech player for one utterance — its play state plus any error message — read by components so read-aloud state survives re-renders and chat switches. */
export type VoiceSnapshot = { state: VoicePlayState; error: string | null };

/** Playback state of one audio source owned by the voice layer (a read-aloud utterance or a recorded clip): 'idle', 'loading' or 'playing'. */
export type VoicePlayState = 'idle' | 'loading' | 'playing';

/**
 * What the composer knows about a recording without reading the blob back: its size,
 * the container the recorder produced, and how long the user held the mic. Computed
 * once when the clip is captured, because the single slot only ever needs to display it.
 */
export type VoiceClipMeta = {
  bytes: number;
  mimeType: string;
  durationMs: number;
};

/**
 * The composer's recording: an object URL that keeps a blob alive plus the meta its replay
 * control renders. Held by `useVoiceInput` and passed to `VoiceClipButton`; a new recording
 * replaces it, and it is never persisted beyond the open chat.
 */
export type VoiceClip = {
  url: string;
  meta: VoiceClipMeta;
};

/** Which of the slot's two replays a control or a play state belongs to. */
export type VoiceClipTrack = 'original' | 'trimmed';

/**
 * The composer's recording slot: what was recorded, and — when the trim applied — what was sent.
 *
 * Two tracks rather than one because the upload is no longer the recording. The trimmed body is a
 * re-encode, so a replay of it alone cannot answer the question the trim raises — whether it cut
 * something it should have kept — and the same audio heard twice cannot be told apart from a trim
 * that did nothing.
 *
 * At least one track is non-null; a slot with both null is not a slot the composer ever holds.
 *
 * `original` is null when the raw recording exceeded the capture limit and was never kept; the
 * composer then renders the trimmed control alone rather than a disabled one, because a disabled
 * control over audio nobody can play claims a recording that is not there.
 *
 * `trimmed` is null exactly when the chain uploaded the recording untouched (the trim's own
 * `fallback`). The composer then renders one control: a second one over the same bytes would be a
 * claim about a trim the run never made.
 */
export type VoiceClipSlot = {
  original: VoiceClip | null;
  trimmed: VoiceClip | null;
};

/**
 * The slot's replay state, one entry per track. At most one entry is ever non-idle: the two tracks
 * are the same speaker, and starting either is what stops the other.
 */
export type VoiceClipPlayState = {
  original: VoicePlayState;
  trimmed: VoicePlayState;
};

/**
 * A transcription the recogniser refused, kept as the fields the answer carried rather than as
 * the sentence they were flattened into.
 *
 * Structured because two consumers need two different things from one failure: the composer shows
 * the localized sentence its `code` selects, and the technical line shows the machine-readable
 * half. Building the sentence at the moment of failure — which is what the capture chain used to
 * do — spends the code and the status irreversibly: nothing downstream can tell a refusal the
 * vocabulary names from one it does not, and the status number survives only as digits inside a
 * sentence nobody can re-read.
 *
 * `code` is absent when the answer's body carried none, which is NOT the same fact as a code
 * outside the vocabulary: both take the fallback sentence, but only the first says the backend
 * never classified the failure at all. `upstreamCode` is the recogniser's own code string, passed
 * through when the backend had one; it names nothing on its own and is carried for the technical
 * line only.
 */
export type VoiceTranscriptionFailure = {
  code?: string;
  status?: number;
  upstreamCode?: string;
  /**
   * The spoken span this refusal is about, in seconds from the start of the listen.
   *
   * Present only on the continuous path, where one listen is many uploads and a failure is about one
   * segment rather than the whole recording. The notice renders it beside the sentence so the user
   * can tell which part of a long dictation is missing; the single-request path leaves it unset.
   */
  startSec?: number;
  endSec?: number;
};

/**
 * What one capture hands the composer when it fails.
 *
 * A union rather than one shape because the two kinds of failure are already unlike: a refusal from
 * the recogniser arrives with a code and a status and no sentence, while the chain's own local
 * failures (a recording too short to send, a missing microphone, a playback that would not start)
 * have neither a code nor a vocabulary behind them and carry their sentence already written. Sending
 * them through the same channel keeps one failure path; the discriminator is the `typeof` check at
 * the consumer, which is exactly the question "is this a sentence or something to look up?".
 */
export type VoiceFailureReport = string | VoiceTranscriptionFailure;

//----------------- CHAT STORAGE ------------

/**
 * Composer options captured when a message is queued, so the message can be
 * sent later with the exact settings (model, permission mode, tools) the
 * session's composer had at queue time — even from outside the composer,
 * e.g. the app-level auto-send that fires while another session is viewed.
 */
export type QueuedSendOptions = Record<string, unknown>;

//----------------- CHAT MESSAGE RENDERING ------------

/** Function that turns an old/new string pair into rendered diff lines; the chat session state supplies one memoized, caching instance so each file diff is computed only once. */
export type DiffCalculator = (oldStr: string, newStr: string) => DiffLine[];

/** A synthetic transcript entry standing for a run of consecutive calls to the same tool, produced by the message grouping pass and identified by its `_isGroup` flag so the message list can collapse the run into one expandable block. */
export type ToolGroupItem = {
  _isGroup: true;
  toolName: string;
  messages: ChatMessage[];
  timestamp: ChatMessage['timestamp'];
  /**
   * Summary line for the collapsed group, built while grouping so the tool-input
   * JSON parsing it needs never runs during render.
   */
  preview: string;
};

/**
 * A synthetic transcript entry standing for one run of adjacent work rows — the
 * thinking, tool-call and subagent-container rows the work-segment selector
 * (`groupWorkSegments`) absorbs — identified by its `_isWorkSegment` flag.
 *
 * The run is held verbatim: unlike {@link ToolGroupItem} it does not fold
 * same-name tool calls into an xN layer, so `messages.length` is the run's real
 * row count. `key` is the first member's intrinsic key (`getIntrinsicMessageKey`),
 * which is what gives the segment an identity independent of the streaming tail.
 */
export type WorkSegment = {
  _isWorkSegment: true;
  key: string | null;
  messages: ChatMessage[];
  /**
   * The most recent TOOL member's input, collapsed to one line and capped — the
   * "what is it doing right now" reading the collapsed header shows. Built by
   * `groupWorkSegments` (never in render) so the JSON parse happens once per
   * grouping pass; empty when the run contains no tool member with input.
   */
  preview: string;
};

/** One entry of a transcript that has been through the work-segment selector: either a row no segment absorbed, or a {@link WorkSegment} standing in for a run of absorbed rows. */
export type WorkSegmentListItem = ChatMessage | WorkSegment;

/** One line of a rendered file diff, marked 'added' or 'removed', with its text and line number. */
export type DiffLine = {
  type: 'added' | 'removed';
  content: string;
  lineNum: number;
};

/** How many lines one file edit added and removed, for the `+12 -3` badge on a diff's header. */
export type DiffStats = {
  added: number;
  removed: number;
};

//----------------- CHAT TOOL RENDERING ------------

/** One entry of an agent todo list as produced by the TodoWrite/TodoRead tools, rendered as a single status row in the tool todo-list view. */
export type TodoItem = {
  id?: string;
  content: string;
  status: string;
  priority?: string;
  activeForm?: string;
};

/** Display state of a tool call — 'running', 'completed', 'error' or 'denied' — used to choose the status badge and styling shown beside it in the transcript. */
export type ToolStatus = 'running' | 'completed' | 'error' | 'denied';

/** Props contract that every interactive permission panel implements, giving the panel the pending request and the callback it calls to allow or deny that request; use it when registering a panel in the permission panel registry. */
export type PermissionPanelProps = {
  request: PendingPermissionRequest;
  onDecision: (
    requestIds: string | string[],
    decision: { allow?: boolean; message?: string; updatedInput?: unknown },
  ) => void;
};
