/**
 * The Live Voice connection's injected seam bag — what the handler needs from the composition root.
 *
 * WHY THIS MODULE EXISTS. `VoiceRealtimeProxySeams` used to live in
 * `voice-realtime-contract.ts` beside the wire frames. It is the ONE contract type that names the
 * connection's collaborators (`VoiceRealtimeFrameRegistry`, `VoiceRealtimeSettings`,
 * `VoiceRealtimeTrunkStepRegistry`), so keeping it there made the wire contract import the
 * registry/settings modules while those modules imported the wire types back — a file-level import
 * cycle involving every file of `connection/` (routine finding
 * `file-scc-server-voice-realtime-connection-15`). The seam bag now sits ABOVE both sides of that
 * edge: it imports them, they never import it. A module below the seams (the frame registry, the
 * trunk step table) types its context with a narrow structural `seams` view instead of this bag.
 *
 * The type is a verbatim relocation; no seam gained or lost a member and no runtime value moved.
 */
import type { VoiceRealtimeAudioCapture } from "../transport/voice-realtime-audio-capture.js";
import type { RealtimeSegmentCommitMode, RealtimeToolExecutor, RealtimeTransport } from "../frames/voice-realtime-bridge.service.js";
import type { VoiceRealtimeClosingTurn } from "../frames/voice-realtime-closing-turn.js";
import type { VoiceRealtimeTransport } from "../frames/voice-realtime-mode.js";
import type { OmissionFillParams } from "../frames/voice-realtime-omission-fill.js";
import type { SilenceTailOptions } from "../transport/voice-realtime-silence-tail.js";
import type { VoiceSpeakerTrackerSeam } from '../core/voice-realtime-speaker-seam.js';
import type { UpstreamPoolRotation } from '../core/voice-realtime-upstream-pool.js';
import type { TurnDetectionValues } from "../transport/voice-realtime-turn-detection.js";
import type {
  HostCommandLifecycleReading,
  HostQueueReading,
  HostRunActivityReading,
  UplinkVadSeam,
  VoiceRealtimeExecStatusReading,
  VoiceRealtimeNarratorSeams,
  VoiceRealtimeRunEndAckSeam,
  VoiceRealtimeRunEndSummarySeams,
} from './voice-realtime-contract.js';
import type { VoiceRealtimeFrameRegistry } from './voice-realtime-frame-registry.js';
import type { VoiceRealtimeSettings } from './voice-realtime-settings.js';
import type { VoiceRealtimeTrunkStepRegistry } from './trunk/voice-realtime-trunk-steps.js';

//----------------- the injected seams ------------

/**
 * What the handler needs from the composition root, all injected.
 *
 * Functions rather than values because both halves are per-connection: the
 * transport carries the upstream socket, and the executor carries the
 * `boundSessionId` whitelist. A closed gate or a missing upstream credential is
 * therefore reported per connection, where the browser can see it, rather than
 * aborting the whole server at boot.
 */
export type VoiceRealtimeProxySeams = {
  /**
   * Builds a fresh upstream transport for one browser connection.
   *
   * `reportError` is the transport's own error channel (a rejected function call,
   * a malformed upstream frame, …). A transport that is handed no `onError` drops
   * those silently, which is how a rejected `session_send` once read as "Listening…"
   * forever; pass it straight through as the transport's `onError`.
   *
   * `settingsTurnDetection` is THIS connection's settings-file reading, VALIDATED by the
   * loader (the fields the file named, or `{}` when it named none). It travels through the
   * seam because only the proxy reads the file, while only the composition root builds the
   * transport: without it the file's `silence_duration_ms` reached the local uplink gate and
   * the log line but never the `session.update`, which kept the shipped 800 ms (live,
   * 2026-10-20 — "the log says 1500, the wire says 800"). The builder resolves it with the
   * SAME precedence as every other reader (override > environment > file > shipped default).
   */
  createTransport(
    reportError: (error: { code: string } & Record<string, unknown>) => void,
    settingsTurnDetection?: TurnDetectionValues,
  ): RealtimeTransport;
  /** Builds the live executor whose `session_send` is whitelisted to `boundSessionId`. */
  createExecutor(input: { boundSessionId: string }): RealtimeToolExecutor;
  /** The session instructions sent upstream once connected, and the base of the defaults a settings file overrides. */
  instructions: string;
  /**
   * Whether the model is asked to speak again after a delivered `session_send`. Selects the wording
   * of the tool results the model reads — `silent` asks for nothing, `respond` asks for "OK" — and
   * must agree with the transport's declared `respondToToolOutputs` intent and with `instructions`
   * (see {@link voiceRealtimeInstructionsFor}); the composition root resolves all three from one
   * value. The transport always resumes the turn; this seam decides only whether the model is asked
   * to say anything on that resumed turn.
   * Optional: absent is {@link DEFAULT_VOICE_REALTIME_CLOSING_TURN}, never the environment.
   */
  closingTurn?: VoiceRealtimeClosingTurn;
  /**
   * Whether the voice plane advertises `session_send` with `message` alone. Optional: absent is
   * {@link DEFAULT_VOICE_REALTIME_SLIM_SEND_TOOL}, never the environment.
   */
  slimSendTool?: boolean;
  /**
   * The settings file to read for this connection, overriding {@link VOICE_REALTIME_SETTINGS_ENV}.
   * A criterion points it at a file it owns; a deployment sets the environment variable instead.
   */
  settingsPath?: string;
  /**
   * THIS connection's settings reading, already taken by the composition root — the ONE reading the
   * connection uses for every file-sourced knob.
   *
   * WHY IT TRAVELS THROUGH THE SEAM. `server/index.ts` resolves the spend guard before the proxy
   * starts, and the proxy needs the same reading for the context pack's size and the injected
   * prompt. If each side read the file itself, an edit landing between the two reads would give one
   * connection a cap from the old file and a pack budget from the new one — exactly the split
   * reading this seam exists to prevent. The proxy uses this reading when present and only falls
   * back to loading the file when a criterion constructs the connection without a composition root.
   *
   * Optional: absent is the historical per-connection `loadVoiceRealtimeSettings` call, so a leaf
   * test's hand-built seams keep working unchanged.
   */
  settings?: VoiceRealtimeSettings;
  /**
   * How a spoken instruction waits for a session that is mid-turn. Optional: the defaults
   * ({@link BUSY_RETRY_INTERVAL_MS}, {@link BUSY_RETRY_MAX_MS}) are what ships; a criterion
   * shrinks them so the wait is observable in milliseconds.
   */
  busyRetry?: { intervalMs: number; maxMs: number };
  /**
   * How many UTF-8 bytes of the person's as-yet-undelivered text may be waiting before the relay
   * refuses the next message (see {@link VOICE_QUEUE_MAX_BYTES}). Optional: the constant is what
   * ships, and a criterion shrinks it to reach the bound in a couple of calls.
   */
  maxQueuedVoiceBytes?: number;
  /**
   * The S-A rate window (SPEC §8.3: at most one status line per 2 s, a window's changes collapsing to
   * the latest). Optional: {@link VOICE_REALTIME_STATUS_RATE_MS} is what ships, and a criterion shrinks
   * it so the collapse is observable in milliseconds rather than in seconds.
   */
  statusRateMs?: number;
  /**
   * How often the browser socket is pinged, in ms; `0` disables it. Optional: 25 s ships, under the
   * idle limits common reverse proxies apply to a WebSocket that a muted microphone leaves silent.
   */
  browserKeepaliveMs?: number;
  /**
   * Receives the aggregator reading behind each status line that goes upstream — the provenance
   * reading SPEC §8.2 wants shared between S-A and the future S-B/S-C. A criterion reads it to prove
   * the line and the reading are ONE source (`statusSeq` included), not two computations of the same
   * thing. Never the line's text: this is the reading, not the wire.
   */
  onExecStatus?: (reading: VoiceRealtimeExecStatusReading) => void;
  /**
   * Receives one plain line per event worth knowing about on the BROWSER side of the
   * connection — what was sent to the page, and how long a spoken instruction took to
   * deliver. `server/index.ts` writes it to the server log: the upstream log alone
   * cannot say whether the page was ever told.
   */
  log?: (line: string) => void;
  /** Overrides the bridge's stall threshold (ms). Production leaves it unset; a criterion shrinks it. */
  stallMs?: number;
  /**
   * How long speech must be quiet before what the model relayed is delivered as ONE message.
   * The server VAD cuts a sentence at every pause and the model relays each piece, so without this
   * one thought reached Claude as four or five fragments ("这个逻辑不要放在前。" / "端。" / "放到 server。"
   * / "那边去。" — measured on three clips: 13 messages). Unset or 0 delivers every call at once.
   */
  coalesceMs?: number;
  /**
   * How often the relay re-reads {@link HostRunActivityReading.busy} while it is HOLDING a merged
   * message, so the words reach the session the moment the run ends (ruling 2026-10-14).
   *
   * A BOUNDED POLL, for the same reason {@link hostQueueTurnBoundaryRefresh} is one: the host's own
   * activity record is a PULL reading and the relay is never told a run ended, so "Claude is idle
   * now, deliver" has to be observed. It is armed only while a merged message is actually held, it
   * costs one reading per tick, and it is dropped the instant the buffer is spent or the connection
   * closes — so a connection that never holds anything never polls.
   *
   * Optional: {@link VOICE_REALTIME_BUSY_POLL_MS} is what ships, and a criterion shrinks it so a run
   * ending is observed in milliseconds rather than in seconds.
   */
  busyPollMs?: number;
  /**
   * How long the upstream must be quiet before a held merged message is released into the RUNNING
   * turn (X3' replay, 2026-10-15). The hold no longer waits for the turn to end: once the endpoint's
   * own turn has closed and this much time has passed with nothing more said, the merged message goes
   * in — under `next`, so the turn in flight picks it up at its next tool boundary rather than
   * finishing without having heard it.
   *
   * Optional: {@link VOICE_BUSY_QUIET_WINDOW_MS} is what ships. Setting the window AND the cap to
   * zero (or a non-positive number) restores the ruling this replaces — the hold releases only when
   * the run ends, which is what `pollBusy` alone did. A criterion shrinks both so a release is
   * observable in milliseconds.
   */
  busyQuietWindowMs?: number;
  /**
   * The floor under {@link busyQuietWindowMs}: how long after the LAST held piece joined the buffer
   * the earliest possible release may land. See {@link VOICE_BUSY_QUIET_SINCE_PIECE_MS}.
   */
  busyQuietSincePieceMs?: number;
  /**
   * The ceiling on a busy hold, counted from its first piece — released at this point whatever the
   * upstream says. See {@link VOICE_BUSY_QUIET_CAP_MS}.
   */
  busyQuietCapMs?: number;
  /**
   * How long one relayed instruction may wait for its committed segment's transcription to come back
   * before it stops being held and is delivered anyway. See {@link SEGMENT_TRANSCRIPT_GRACE_MS}.
   */
  transcriptGraceMs?: number;
  /**
   * How the segmented path closes a segment upstream: `manual` (the endpoint's own VAD
   * off, one `commit` + `response.create` per `segment_end`) or `server-vad` (the
   * fallback the SPEC names, where real silence between segments is what the endpoint's
   * detector reads). A criterion sets it directly; a deployment sets
   * {@link VOICE_REALTIME_SEGMENT_COMMIT_ENV} instead (see {@link resolveSegmentSelection}).
   * Left unset by both, the segmented path still runs — the browser's own frames are what
   * select it — with the adopted protocol (`manual`).
   */
  segmentCommit?: RealtimeSegmentCommitMode;
  /** Fallback mode only: the ceiling on the real silence that closes a segment. See the bridge. */
  commitGapMs?: number;
  /**
   * The C3 upstream session pool (SPEC §C3). When set, this connection runs over one active
   * session plus a pre-warmed standby and switches to the standby after `idleRotateMs` idle;
   * when omitted it is exactly one session, as before. The pool IS a `RealtimeBridge`, so the
   * connection below cannot tell the difference — which is the point: the rotation is a
   * property of the transport, not of the protocol the page speaks.
   *
   * `onRotate` is how the DIAGNOSIS report gets its `rotations[]`: the pool itself is built
   * here, so the readings are handed out as they happen rather than reconstructed afterwards.
   */
  upstreamPool?: { idleRotateMs: number; onRotate?: (rotation: UpstreamPoolRotation) => void };
  /**
   * Whether this connection answers a matching `hello` with `ready{protocol:'segmented-v1'}` — the
   * P4 rollout switch (AC-322).
   *
   * LEFT UNSET BY EVERY CALLER THAT HAS NO OPINION, and that is deliberate: unset means "resolve from
   * {@link VOICE_REALTIME_MODE_ENV} with the same pure resolver `server/index.ts` calls", so the
   * shipped default (segmented) is what a caller that passes nothing gets. `server/index.ts` passes
   * it EXPLICITLY, because it is the composition root and the resolution belongs at the assembly
   * point; a criterion passes nothing, so it reads the real default rather than re-declaring it.
   */
  segmentedRelay?: boolean;
  /**
   * The omission-fill rule's parameters for this connection, or a test-shaped override of them.
   *
   * ABSENT USES THE LOCKED FILE. The rule's parameters live in exactly one place —
   * `experiments/voice-relay-qb/omission-fill-params.json`, the file the replay gate reads — and
   * this seam only lets a criterion shrink the (12 s / 3 s) windows so a fill is observable in
   * milliseconds. A partial is merged OVER the locked values, so a test that names one window still
   * exercises the locked thresholds.
   *
   * `null` DISABLES the producer. That is not a deployment switch: it exists so a criterion about
   * some other relay behaviour (interrupts, the busy hold, segments) does not have fills landing in
   * the middle of its readings. A deployment leaves it unset.
   */
  omissionFillParams?: Partial<OmissionFillParams> | null;
  /**
   * THIS connection's transport choice, or absent (the per-connection opt-in).
   *
   * The other axis of {@link VoiceRealtimeProxySeams.segmentedRelay}: that one is the DEPLOYMENT's
   * answer, this one is the BROWSER's, asked per connection on the URL. When set it WINS — the
   * connection resolves `segmentedRelay` from it rather than from the environment, so one browser can
   * take the continuous transport while every other connection keeps the default — and it is what the
   * handshake branch names when it stays silent, so "this connection asked for continuous" is told
   * apart in the log from "the deployment turned the relay off".
   *
   * `server/index.ts` passes it from the connection URL's {@link VOICE_REALTIME_TRANSPORT_PARAM}; a
   * criterion that passes nothing reads the environment's resolution, exactly as before.
   */
  transport?: VoiceRealtimeTransport;
  /**
   * THIS connection's uplink audio capture, or absent (see `transport/voice-realtime-audio-capture.ts`).
   *
   * A SIDE CHANNEL, never a replacement: the proxy tells it what crossed the wire and it decides what
   * lands on disk. Every call below is `?.`-guarded and the recorder behind the seam is fail-open, so a
   * connection that was given no capture — and one whose capture cannot be written — forwards exactly
   * the frames it always did. That is what makes "capture off" byte-neutral (AC6), and why the capture
   * resolves its own directory rather than the proxy ever seeing one: the environment belongs to the
   * assembly point (`server/index.ts`), which passes this only when `VOICE_REALTIME_CAPTURE` turned it on.
   */
  audioCapture?: VoiceRealtimeAudioCapture;
  /**
   * Silence Tail Suppression's parameters (decision doc §10), or absent for "off".
   *
   * PRESENCE IS THE SWITCH, and it is deliberately not a boolean here: STS is off unless a deployment
   * names {@link SILENCE_TAIL_ENV}, and `server/index.ts` — the composition root — turns a resolution
   * into this seam only when it resolved to enabled. A criterion passes the three readings-backed
   * numbers directly (often shrunk, so a suppression is observable in milliseconds).
   *
   * IT ONLY EVER APPLIES TO THE CONTINUOUS WIRE. The gate is built, if at all, on the branch a
   * `{type:'audio'}` frame with no `seq` arrives on — the continuous path. A connection that answered
   * the segmented handshake never reaches it (see {@link VoiceRealtimeProxySeams.segmentedRelay}),
   * which is what §10.4 S-6 means by "manual / segmented 下关闭".
   */
  silenceTail?: SilenceTailOptions;
  /**
   * The uplink VAD's per-connection classifier and window, or absent for "off" (see {@link UplinkVadSeam}).
   *
   * THE OTHER UPLINK GATE, and deliberately a SEPARATE seam from {@link silenceTail} rather than a
   * widening of it. STS decides WHEN to stop forwarding and for how long; the uplink VAD decides WHICH
   * frames are speech. They are orthogonal by design (scheme §7: 正交、不得耦合, both default off), so
   * they are two seams, and the handler REFUSES to run both at once — see the setup below — rather than
   * defining a composition order neither the scheme nor a measurement backs.
   *
   * IT ONLY EVER APPLIES TO THE CONTINUOUS WIRE, like {@link silenceTail}: the branch a `{type:'audio'}`
   * frame with no `seq` arrives on. A connection that answered the segmented handshake never reaches it.
   */
  uplinkVad?: UplinkVadSeam;
  /**
   * This connection's SPEAKER TRACKING observer (Phase 1, shadow), or absent for "off".
   *
   * PRESENCE IS THE SWITCH, exactly like {@link audioCapture}: `server/index.ts` builds this only when
   * `VOICE_SPEAKER_TRACKING=shadow` resolved AND the CAM++ model finished loading, so a deployment that
   * named nothing — or whose model failed to load — gets `speakerTracker === undefined` and the relay is
   * byte-for-byte the one it was before this seam existed (AC6).
   *
   * WHAT IT CAN SEE. The proxy hands it completed 2 s windows decoded from the browser's PCM. It is a
   * SIDE CHANNEL: the frame is forwarded before, and independently of, the observation. The seam has no
   * way to drop, rewrite, delay or commit audio, and nothing it returns is sent to the browser — only
   * `speaker_shadow` log lines. That is what "shadow" means here, and it is structural rather than a
   * convention.
   *
   * IT READS BOTH WIRES. Unlike {@link silenceTail}/{@link uplinkVad} (which rewrite the continuous
   * uplink and therefore only apply there), the observer takes a copy of every `{type:'audio'}` frame,
   * segmented or continuous: the default relay is segmented, so a shadow that only looked at the
   * continuous wire would observe nothing on a stock deployment.
   */
  speakerTracker?: VoiceSpeakerTrackerSeam;
  /**
   * The inbound-frame dispatch seam: the registry this connection routes parsed frames through.
   *
   * Optional, and absent is the shipped set — {@link createDefaultVoiceRealtimeFrameRegistry},
   * whose handlers live in `voice-realtime-frame-handlers.ts`. A criterion hands in its own
   * registry so a probe registered from the test file is what a real connection dispatches on
   * (and so unregistering that probe proves the dispatch really consults the registry). The
   * handlers never see this object; it is the connection's routing table, not a handler input.
   */
  frameRegistry?: VoiceRealtimeFrameRegistry;
  /**
   * The connection-lifecycle step table: the ordered steps this connection runs at each trunk
   * timing (after the handshake, around every frame, at the interrupt fence, at each status
   * injection, on the way out).
   *
   * Optional, and absent is the shipped set — {@link createDefaultVoiceRealtimeTrunkSteps}, whose
   * steps live in `voice-realtime-trunk-step-handlers.ts`. A criterion hands in its own table so a
   * step registered from the test file is what a real connection runs at that timing (and so
   * unregistering that step proves the traversal really consults the table). The steps never see
   * this object; it is the connection's schedule, not a step input.
   */
  trunkSteps?: VoiceRealtimeTrunkStepRegistry;
  /**
   * A fresh, read-only sample of the BOUND session's own queue, or `null` when it cannot be taken.
   *
   * THE ONE READING THE RELAY CANNOT PRODUCE. Every other term in {@link queuedDepth} is an event
   * the proxy saw; the messages the session's own queue accepted are held by the CLI, which drains
   * them at a turn boundary the proxy is never told about — so the relay's own count could only
   * grow (SPEC §18.1 F-3: reported `queued=8→9→10` against a real peak of 7 that then fell ≤2).
   * When present, this seam is consulted at each report point (each delivery result, before each
   * status line, after a stop) and the CLI term is read from it instead of counted.
   *
   * `null` means the reading could not be taken — a per-run session, a host that is gone — and the
   * CLI term is then UNKNOWN, not zero: the line says so
   * ({@link VoiceRealtimeExecStatusReading.queuedKnown} `false`) rather than presenting the L3-only
   * remainder as a complete depth.
   *
   * LEFT UNSET BY A CALLER WITH NO HOST. `server/index.ts` — the composition root — always passes
   * it, so a deployed connection always reconciles; a criterion that stands up a bare proxy keeps
   * the relay's own optimistic count, exactly as before this seam existed.
   */
  hostQueueReading?: (sessionId: string) => HostQueueReading | null;
  /**
   * Whether the connection re-samples {@link hostQueueReading} ON THE TURN BOUNDARY the relay is
   * never told about — the residue AC-338 (GOAL-041) left. The host reconciliation reads a fresh
   * depth at each event the proxy already handles (a delivery result, a stop, before a status line),
   * but a turn boundary that drains the CLI's queue while NO voice event fires leaves the reported
   * depth at its old value until the next event, which may never come — against SPEC §18.5's
   * 「回合边界深度误差 = 0」.
   *
   * HOW IT REFRESHES, AND WHY A BOUNDED POLL RATHER THAN A SUBSCRIPTION. The host's own account of
   * its queue is a PULL reading (`pendingQueuedInputs`); the resident driver holds the
   * `command_lifecycle`/`result` events in its own process state ({@link HostCommandLifecycleReading}
   * is the same pull, sampled for the fence) and exposes no push channel to the proxy. A subscription
   * would need a new cross-module emitter carried driver → runtime → composition root → these seams
   * for this one consumer; the bounded poll rides the seam that already exists. It samples the host
   * once per S-A rate window ({@link statusRateMs}, SPEC §8.3's 2 s) while a run is believed active
   * (`phase !== 'idle'`) and the connection is open, folds a moved reading through the SAME
   * `noteStatus` dedup+cap path every other change uses, and injects NOTHING when the reading has
   * not moved — so §8.3's event-driven rule (no periodic no-change injection) is untouched. It is
   * bounded by that window cadence and terminates on `idle`, on teardown, or when the host answers
   * `null` (an unreadable host stays UNKNOWN rather than being re-read as a zero).
   *
   * OMITTED MEANS ENABLED — the deployed behaviour, so the fix ships without a composition-root
   * change. `false` is the FALSE FORM a criterion builds: the host is sampled only at the events the
   * relay already handles, so a drain no event announces is never seen and the reading stays at its
   * old value (the exact gap this task closes).
   */
  hostQueueTurnBoundaryRefresh?: boolean;
  /**
   * The host's own `command_lifecycle` `started` reading for the bound session (SPEC §18.3), sampled
   * by the interrupt FENCE so a stop for an utterance the current run already covers is answered
   * `covered` instead of aborting (SPEC §18.4 G2, GOAL-041 AC-343).
   *
   * A SIBLING OF {@link hostQueueReading}, not a widening of it: the depth reading is two numbers,
   * this one is the set of commands the CLI has dequeued. Both are the host's account of its own
   * queue, and both come from the same `command_lifecycle` the CLI writes; they are separate seams
   * because a caller reconciling a depth and a caller deciding an interrupt are different readers.
   *
   * LEFT UNSET BY A CALLER WITH NO LIFECYCLE CHANNEL. The fence then degrades to its idempotent half
   * — the same `triggerSeq` runs once — which is the honest behavior for a non-resident session with
   * no `command_lifecycle` to read (SPEC §18.4 G2). A criterion stands a scripted host up through
   * this seam; the pre-seam proxy simply has no coverage reading.
   */
  hostCommandLifecycle?: (sessionId: string) => HostCommandLifecycleReading | null;
  /**
   * What the bound session's run is executing right now, sampled at the interrupt so the stop's
   * audit record and the next turn's note can name the tool the interrupted turn stopped in
   * (SPEC §0.3 D-8, §18.5; see {@link HostRunActivityReading}).
   *
   * A THIRD SIBLING of {@link hostQueueReading} / {@link hostCommandLifecycle}, and separate for the
   * same reason: the depth is two numbers, the fence reads a set of dequeued commands, and this one
   * reads which `tool_use` is open. All three are the host's account of its own run, pulled at the
   * moments the proxy reports on it.
   *
   * LEFT UNSET BY A CALLER WITH NO ACTIVITY RECORD. The stop then records `inFlightTool: null` and
   * the next turn's note is the tool-free form — the pre-seam behaviour, and the honest reading for
   * a session whose activity this process does not track. `server/index.ts` — the composition root —
   * always passes it, resolved from the process-wide activity store's turn reading.
   */
  hostRunActivity?: (sessionId: string) => HostRunActivityReading | null;
  /**
   * The narrator's run-end summary (task `voice-output-run-end-summary`), or absent for "no
   * narrator on this connection".
   *
   * LEFT UNSET BY EVERY CALLER WITH NO NARRATOR, and absence is byte-neutral: nothing below is
   * armed, sampled or sent, so every criterion written before this seam existed keeps its exact
   * behaviour. The composition root that owns the side text model passes it.
   *
   * WHEN IT FIRES. The status aggregator's `running → idle` transition — observed either from the
   * host watcher below (`hostRunActivity` answering `busy: false`) or from a stop — schedules the
   * summarizer once, `settleMs` later, with the context pack standing THEN. A new run beginning
   * inside that window supersedes the pending summary instead of producing two.
   */
  runEndSummary?: VoiceRealtimeRunEndSummarySeams;
  /**
   * The run-end confirmation (`VOICE_REALTIME_RUN_END_ACK`), or absent for the pre-ack wire.
   *
   * Fired at the SAME `running → idle` transition that schedules the summary, but BEFORE the
   * settle wait: the person hears that the run ended immediately instead of after the side model's
   * answer. Presence is the switch, and the seam is independent of `runEndSummary` — a deployment
   * with an ack but no summarizer still speaks the ack.
   */
  runEndAck?: VoiceRealtimeRunEndAckSeam;
  /**
   * The narrator's playback queue and the duplex rule's switch, or absent for "no narrator".
   *
   * The queue is the droppable layer of Live Voice output (GOAL-047): narration is played ONE
   * utterance at a time, and a new user utterance stops what is playing and clears what is queued.
   * A composition root that owns a narrator producer passes {@link VoiceRealtimeNarratorSeams} and
   * enqueues through the queue it receives in `attach`; a caller with no narrator passes nothing and
   * the connection is byte-neutral.
   */
  narrator?: VoiceRealtimeNarratorSeams;
};
