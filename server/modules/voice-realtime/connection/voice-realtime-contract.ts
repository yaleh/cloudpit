/**
 * The Live Voice WebSocket wire contract: the frames the browser and the relay exchange and the
 * execution-status reading the relay renders.
 *
 * WHY THIS MODULE EXISTS. These declarations used to live in `voice-realtime-ws-proxy.service.ts`,
 * the 6.5k-line connection handler. Every leaf that only needed ONE shape — the TTS seam, the
 * narrator queue, the frame registry, the diagnosis route — had to import the whole handler to get
 * it, so the contract could not be reused or type-tested independently of the god file. They are
 * moved here verbatim (a pure relocation; no runtime behaviour changed) and the handler re-exports
 * them, so every existing import path still resolves.
 *
 * THE INJECTED SEAM BAG IS NOT HERE. `VoiceRealtimeProxySeams` names the connection's
 * collaborators (`VoiceRealtimeFrameRegistry`, `VoiceRealtimeSettings`,
 * `VoiceRealtimeTrunkStepRegistry`), so it lives one level above them in
 * `voice-realtime-proxy-seams.ts`; keeping it here made this leaf import the registries while they
 * imported the wire types back. This module must stay importable by every file in `connection/`.
 *
 * PURITY. This module carries only type declarations plus the one constant the contract's callers
 * need (`VOICE_QUEUE_MAX_BYTES`, the relay queue's byte bound). It must not grow runtime logic: the
 * handler owns behaviour, this file owns the shape of what crosses the wire.
 *
 * Consumers: `voice-realtime-ws-proxy.service.ts` (the handler), `voice-realtime-tts-local.ts`,
 * `voice-realtime-narrator.ts`, `voice-realtime-live-executor.ts`,
 * `voice-realtime-frame-registry.ts`, `voice-realtime-diagnose.service.ts`, and the module barrel
 * (`index.ts`). The browser side mirrors these shapes in
 * `src/modules/chat-voice/voice-realtime/useVoiceRealtimeSession.ts`.
 */
import type { UplinkVadClassifier } from "../transport/voice-realtime-uplink-vad.js";
import type { UpstreamPoolRotation } from '../core/voice-realtime-upstream-pool.js';

//----------------- the relay queue's byte bound ------------

/**
 * The most UTF-8 bytes of the person's as-yet-undelivered text the relay will hold before refusing
 * the next `session_send`.
 *
 * WHY A BOUND AT ALL. Measured 2026-10-11 (01:54–01:57 CST, tag `d88c6722`): the operator spoke for
 * over two minutes into a session whose turn was in flight; four deliveries were accepted, three of
 * them silently piled up in the session's own queue, and the screen showed one message. Nothing told
 * the operator that three sentences were still waiting, and nothing bounded how much could. Every
 * accepted message is a promise the session will answer it; an unbounded queue is a promise the
 * session cannot keep, and one the operator cannot see.
 *
 * WHY IT CANNOT BE A CANCELLATION. Withdrawal is a DETERMINISTIC UI act, not an admission one.
 * The provider does carry the verb — `cancelQueuedInput` is `true` for the Claude provider,
 * measured by E9 and E10/U4 (see `provider-capabilities.service.ts`) — and a person can click the
 * pending row that withdraws it. What the relay has is neither half: the model's tool surface is
 * deliberately not given withdrawal (SPEC D-2), and a relayed sentence carries no id a caller
 * could name, so the only thing that could be taken back is a row somebody is looking at. The
 * bound this guard enforces is therefore an ADMISSION decision, taken BEFORE `base.session_send`
 * is reached — which is exactly where {@link handleVoiceRealtimeConnection}'s `sessionSend` judges
 * it — rather than a withdrawal of an item the session is already holding.
 *
 * WHY BYTES, NOT MESSAGES. The bound this replaces counted MESSAGES (`VOICE_QUEUE_MAX_DELIVERIES`,
 * three). Measured 2026-10-11 (19:22–19:30 CST, session `9db75ad5`): a four-minute turn in flight,
 * and the operator's next EIGHT sentences — about 150 CJK characters, well UNDER 500 bytes together
 * — were every one refused (`VOICE_QUEUE_FULL depth=3 max=3`). The count was already spent on the
 * first three; the sentences after them were far inside any sane budget of TEXT and were still
 * thrown away. The thing a person runs out of is the patience to wait, and that is spent by how much
 * they have said, not by how many times they paused. So the admission axis is the UTF-8 byte length
 * of the text still waiting, and 1000 is a page or so of their words: enough that a real
 * mid-turn monologue is carried whole, small enough that the session is never handed a promise it
 * cannot keep.
 */
export const VOICE_QUEUE_MAX_BYTES = 1000;

//----------------- execution status ------------

/**
 * The three session phases SPEC §6.3/§7.2 names for the execution plane.
 *
 * `awaiting-permission` is deliberately ABSENT: the proxy has no event source for a pending
 * interaction (the voice tool surface is `session_send` + `session_interrupt`), so nothing could
 * honestly report it. {@link VoiceRealtimeExecStatusReading.pendingInteraction} is the field it would
 * arrive on, and it stays `null` until the tool that can observe one lands.
 */
export type VoiceRealtimeExecPhase = 'idle' | 'queued' | 'running';

/** The pending interaction a paused session is waiting on — SPEC §8.3 keys the dedup on its `requestId`. */
export type VoiceRealtimePendingInteraction = { requestId: string; toolName: string };

/**
 * The RunDigest (SPEC §12.5's minimal mechanism): the content-level reading that lets the model tell
 * "continue / add / change / stop" apart on something other than a bare count.
 *
 * DERIVED, NEVER A SECOND COMPUTATION. Every term is folded from an execution-plane fact the proxy
 * already has — the host's `command_lifecycle` `started` set (the same one the stop fence reads),
 * the session's own queued-and-not-started depth, the in-flight tool. `covers` says how much of what
 * the person said the CURRENT run has taken up; `queuedNotStarted` says what is waiting behind it;
 * `lastCliActivity` is the tool the run is executing; `freshness` is how old this sample is.
 */
export type VoiceRealtimeRunDigest = {
  /** The person's deliveries the current run has taken up: `count` and the last one's (bounded) text. */
  covers: { count: number; last: string | null };
  /** Messages waiting but NOT yet started: `count` is `null` when the depth cannot be read (§18.5). */
  queuedNotStarted: { count: number | null; last: string | null };
  /** The run's most recent CLI activity — the tool in flight, or `null` when none is readable. */
  lastCliActivity: { tool: string | null };
  /** ms since this digest was sampled (`0` at the sample); `null` before anything was ever sampled. */
  freshness: number | null;
};

/** One digest observation folded into the aggregator. An absent term keeps its previous value. */
export type VoiceRealtimeRunDigestPatch = {
  covers?: { count: number; last: string | null };
  queuedNotStarted?: { count: number | null; last: string | null };
  lastCliActivity?: { tool: string | null };
};

/**
 * One reading of the execution plane — the SINGLE source S-A renders its line from, and the same
 * reading a future S-B (`session_status`) and S-C (the browser event stream) would read (SPEC §8.2,
 * R-8.3). Kept as one object so no consumer can compute a second, disagreeing version of it.
 */
export type VoiceRealtimeExecStatusReading = {
  phase: VoiceRealtimeExecPhase;
  runId: string | null;
  elapsedMs: number;
  queuedItems: number;
  queuedBytes: number;
  /**
   * Whether {@link queuedItems}/{@link queuedBytes} include the bound session's OWN queue.
   *
   * The relay can only see the L3 terms it owns (the coalescing window and the busy wait); the
   * messages the session itself accepted are held by the CLI, which drains them at a turn boundary
   * nothing tells the relay about. So the CLI term is reconciled against the host's own reading
   * ({@link VoiceRealtimeProxySeams.hostQueueReading}) rather than counted here, and when that
   * reading is unavailable this is `false`: the numbers above are then the L3 terms ONLY, and the
   * line says so instead of presenting them as a complete depth (SPEC §18.5: 「读不到…显式记为未知」).
   *
   * Optional and defaulting to KNOWN so a reading literal written before the field existed stays
   * valid and reads as a complete depth — the same convention {@link VoiceRealtimeExecStatusPatch}
   * uses for its absent fields. A consumer that must distinguish them reads `=== false`.
   */
  queuedKnown?: boolean;
  pendingInteraction: VoiceRealtimePendingInteraction | null;
  /**
   * The RunDigest, or `null` before one has been sampled. NOT part of the dedup key: a digest that
   * moves with nothing else changing is not a status CHANGE — it rides the next line that a real
   * change produces rather than putting one of its own on the wire (SPEC §8.3's rate byte-identity).
   */
  digest: VoiceRealtimeRunDigest | null;
  /** Monotone within a run: bumped the moment the dedup key moves. The shared provenance reading. */
  statusSeq: number;
  /** Epoch ms of the last change — the line's `at`, which `ageMs` is measured from. */
  at: number;
};

/** One observation folded into the aggregator. An absent field is left as it was. */
export type VoiceRealtimeExecStatusPatch = {
  phase?: VoiceRealtimeExecPhase;
  /** Present (possibly `null`) means "this is the run now"; a DIFFERENT non-null id opens a new run. */
  runId?: string | null;
  queuedItems?: number;
  queuedBytes?: number;
  /** Whether the queued readings carry a reconciled CLI term. See {@link VoiceRealtimeExecStatusReading.queuedKnown}. */
  queuedKnown?: boolean;
  pendingInteraction?: VoiceRealtimePendingInteraction | null;
  /** A fresh RunDigest sample. Folded into the reading without moving the dedup key (see the reading). */
  digest?: VoiceRealtimeRunDigestPatch;
};

/** The aggregator: the reading, its dedup key, and the one line rendered from them. */
export type VoiceRealtimeExecStatus = {
  /** Whether there is anything worth telling the model yet — false leaves the prompt byte-identical. */
  hasState(): boolean;
  /** The current dedup key (SPEC §8.3's tuple), or `''` before there is any state. */
  key(): string;
  /** The current reading. */
  reading(): VoiceRealtimeExecStatusReading;
  /** Folds one observation in; `changed` says the dedup key moved, `newRun` that a new run opened. */
  update(patch: VoiceRealtimeExecStatusPatch): { changed: boolean; newRun: boolean };
  /**
   * Renders the one injectable line (and the reading it came from) for `nowMs`.
   *
   * The line carries `statusSeq` — the same number on the reading — even though §8.4's example
   * shape omits it. The field is ADDITIVE (the §8.4 budget is bytes, not a field list) and it is
   * what makes §8.3's "同源" requirement checkable from the wire alone: a reader can compare the
   * line's `statusSeq` against the reading's without recomputing anything.
   */
  render(
    nowMs: number,
    marker?: { more: number },
  ): { key: string; text: string; reading: VoiceRealtimeExecStatusReading };
};

// The browser wire frames moved into `contracts/voice-realtime-wire-frames.ts` by the 2026-12-09
// god-package split; re-exported here so every existing import path keeps resolving.
export type {
  VoiceRealtimeInboundFrame,
  VoiceRealtimeNarratorInterruptReason,
  VoiceRealtimeOutboundFrame,
} from './contracts/voice-realtime-wire-frames.js';

//----------------- host readings the seams carry ------------

/**
 * How much of the person's text the bound session's OWN queue is still holding.
 *
 * The count and byte readings the relay reconciles its CLI term against (SPEC §18.1 F-3). The same
 * units {@link queuedDepth}/{@link queuedBytes} use, so the reading and the relay's own terms add
 * up: `items` is a message count and `bytes` is UTF-8 text length. Structurally identical to the
 * runtime gateway's `HostPendingQueuedInputs`, and declared here rather than imported so the
 * voice-realtime module keeps its lean half free of a providers-module dependency — the composition
 * root, not this leaf, is what knows both shapes and joins them.
 */
export type HostQueueReading = { items: number; bytes: number };

/**
 * The host's own `command_lifecycle` `started` reading for the bound session (SPEC §18.3, R-4.3):
 * the `commandUuid`s the CLI has DEQUEUED into a turn.
 *
 * THE ONE READING THE RELAY CANNOT DERIVE ITSELF. Which of the person's sentences the CURRENT run
 * already covers is decided by the CLI — it drains its own queue at a turn boundary nothing tells the
 * relay about — so a relay that inferred it from the message ids it sent would be guessing. SPEC
 * §18.3 R-4.3 forbids exactly that: `covers` comes from the host's `command_lifecycle` `started`
 * events, not from a message id the relay chose. The host hands over the fact here; the proxy joins
 * it with the `commandUuid → utteranceSeq` map it built from its own delivery results.
 *
 * A reader answers `null` (never `{ started: [] }`) when it cannot take the reading at all — a
 * per-run session, a host that is gone — and a caller must read that as UNKNOWN rather than empty.
 */
export type HostCommandLifecycleReading = { started: readonly string[] };

/**
 * What the bound session's run is DOING right now, as the host's own activity record reads it: the
 * name of the tool a run is currently executing, or `null` when no tool is in flight.
 *
 * WHY THE STOP NEEDS THIS AT ALL. A stop's aftermath has to say which tool the interrupted turn was
 * in the middle of and that partial changes from it may remain (SPEC §0.3 D-8, §18.5). The proxy
 * cannot derive that: its own state knows which messages it sent, never which `tool_use` the CLI
 * took up. The host's activity record does — the resident turn reduction's `phase: 'tool'` carries
 * the `tool_use` name — so the reading is pulled from there through this seam.
 *
 * `inFlightTool: null` INSIDE A READING means "the run is not inside a tool" (thinking, writing, no
 * run at all); a reader that cannot take the reading at all answers `null` FOR THE WHOLE READING.
 * Both end up as an unnamed tool at the stop, which is the honest fallback — the note then says the
 * turn was interrupted without naming a tool rather than inventing one (C-3's rule).
 *
 * `busy` IS THE SAME READING'S OTHER HALF, and optional on purpose (ruling 2026-10-14: Live Voice
 * holds ONE merged message while the session is busy). The turn phase that decides whether a tool is
 * in flight already answers "is a turn in flight at all", so a reader that has the phase reports both
 * from one sample; a reader (or a criterion) that only cares about the tool leaves it out.
 *
 * ABSENT IS NOT FALSE. `busy: false` is the host SAYING the session is idle; an ABSENT `busy` is a
 * reader that never made the claim, and the relay must then keep the behaviour it had before this
 * reading existed — the 1 s coalescing window followed by a delivery into the CLI's own queue. That
 * is what makes the single-buffer switch a property of the HOST's answer rather than of the proxy's
 * version: a bare proxy, or a deployment whose activity record cannot say, is unchanged.
 *
 * `source` NAMES WHICH READING PRODUCED `busy`, and exists so a hold's release can be audited (the
 * `busy=… source=…` suffix on the release log line). `'host-rounds'` is the resident driver's own
 * `rounds` FIFO — the authority — and `'turn-phase'` the activity store's reduced phase, which the
 * composition root keeps only for the sessions no driver hosts (see
 * {@link composeHostRunActivityReading}).
 */
export type HostRunActivityReading = {
  inFlightTool: string | null;
  busy?: boolean;
  source?: 'host-rounds' | 'turn-phase';
};

// The narrator queue/seams types moved into `contracts/voice-realtime-narration-contract.ts` by
// the 2026-12-09 god-package split; re-exported here so every existing import path keeps resolving.
export type {
  VoiceRealtimeNarration,
  VoiceRealtimeNarratorQueue,
  VoiceRealtimeNarratorReading,
  VoiceRealtimeNarratorSeams,
  VoiceRealtimeNarratorTtsSeam,
} from './contracts/voice-realtime-narration-contract.js';

//----------------- uplink VAD seam ------------

/**
 * The uplink VAD seam: one connection's classifier, plus the two numbers the gate derives from.
 *
 * PRESENCE IS THE SWITCH, like {@link VoiceRealtimeProxySeams.silenceTail} — the deployment turns the
 * uplink VAD on by passing this, and a connection wired without it takes the same `=== null` fast path
 * the relay took before the feature existed (AC1/AC2). This round ships NO production caller: the seam
 * exists, `uplinkVad === undefined` is the shipped state, and the criterion is what fires it.
 *
 * THE CLASSIFIER BELONGS TO THE CONNECTION. All three backends carry per-stream state (see
 * `transport/voice-realtime-uplink-vad.ts`), so a caller builds a FRESH classifier per connection and hands it
 * over here; the connection then owns it and releases it at teardown. A classifier shared between two
 * connections would attribute one stream's verdicts to the other's audio.
 */
export type UplinkVadSeam = {
  /** The per-stream classifier (see the ownership note above). */
  classifier: UplinkVadClassifier;
  /**
   * The RESOLVED `turn_detection.silence_duration_ms` the head-keep window `a` derives from.
   *
   * OMITTED MEANS "READ THE ENVIRONMENT" — the proxy then resolves it through
   * `transport/voice-realtime-turn-detection.ts`, the single source, exactly as the transport's own default is
   * resolved. A caller that already holds the resolved value (the diagnosis route's per-run override)
   * passes it so the window follows THAT, not the deployment default.
   */
  silenceDurationMs?: number;
  /**
   * The bound on the exit path's wait for the endpoint's `committed` + transcription before the socket
   * closes (§6.3). Optional; a criterion shrinks it so the wait is observable in milliseconds.
   */
  exitWaitMs?: number;
};

// The run-end summary/ack seams moved into `contracts/voice-realtime-narration-contract.ts` by
// the 2026-12-09 god-package split; re-exported here so every existing import path keeps resolving.
export type {
  VoiceRealtimeRunEndAckSeam,
  VoiceRealtimeRunEndSummarySeams,
} from './contracts/voice-realtime-narration-contract.js';

