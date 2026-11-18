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
import type {
  RealtimeBridgeState,
  RealtimeSegmentEndReason,
} from "../frames/voice-realtime-bridge.service.js";
import type {
  VoiceRealtimeTtsFrame,
  VoiceRealtimeTtsInput,
  VoiceRealtimeTtsResult,
} from '../core/voice-realtime-tts.js';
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

//----------------- browser wire frames ------------

/**
 * One inbound browser frame, as far as this handler distinguishes them.
 *
 * Three of these are the segmented relay's (SPEC §C1): a browser-side segmenter cuts
 * the capture at pauses and numbers each piece, and the number is what makes the whole
 * path idempotent — see {@link VoiceRealtimeOutboundFrame}'s `segment_ack`.
 *
 * The fourth is the ORIGINAL continuous frame and is deliberately still spelled exactly
 * as it was: `{ type: 'audio', audio }`, with no `seq`. A capture that does not segment
 * (an older page, a microphone in the default mode) keeps the behaviour it always had,
 * and `seq` — not a mode flag — is what tells the two apart.
 */
export type VoiceRealtimeInboundFrame =
  /**
   * The segmented-relay offer (P4 / AC-322): the browser names the protocol it can speak and waits to
   * be told the server speaks it too. `protocol` is read as given — the handler answers only the token
   * it actually implements (see {@link SEGMENTED_RELAY_PROTOCOL}).
   */
  | { type: 'hello'; protocol: string }
  /** A segment opens. `startedAtMs` is the browser's own clock reading, for the log only. */
  | { type: 'segment_start'; seq: number; startedAtMs?: number }
  /**
   * One base64 PCM frame. With `seq` it belongs to that segment; without, it is the continuous path.
   *
   * `sourceRate` is the rate the CLIENT says its capture ran at — optional, and absent from the
   * shipped page, which resamples every frame to 16 kHz and names no rate on the wire. It is read for
   * the audio capture's WAV header (a client that downsamples differently must have that recorded),
   * never for the relay: what crosses to the endpoint is the same bytes with or without it.
   */
  | { type: 'audio'; audio: string; seq?: number; sourceRate?: number }
  /** A segment closes: the pause, the max length, or the end of the stream. */
  | { type: 'segment_end'; seq: number; durationMs?: number; reason?: RealtimeSegmentEndReason }
  /**
   * The C2 ContextPack (`VoiceRealtimeContextFrame` in the browser's protocol module): the part of
   * the conversation the user could see said, already rendered as text. It arrives once, right
   * behind the offer, and is what the session's instructions are composed from — see
   * `voice-realtime-settings.ts`.
   *
   * `chars`/`rows` are the browser's own accounting and are used for the log only; the text is the
   * payload, and it is re-checked against {@link VOICE_REALTIME_CONTEXT_MAX_CHARS} here rather than
   * trusted, because the cap is what bounds what reaches the upstream.
   */
  | { type: 'context'; text: string; chars: number; rows: number }
  /**
   * The browser finished playing one narration. THE NARRATOR QUEUE'S PACING SIGNAL: the queue sends
   * one `narrator_speak` at a time and waits for this ack before sending the next, so what is still
   * waiting is held on the SERVER — where a new user utterance can actually drop it. A late ack for
   * an utterance the person already interrupted is ignored (the id is the correlation, and only the
   * utterance standing now can end normally). See {@link VoiceRealtimeNarratorQueue}.
   */
  | { type: 'narrator_done'; utteranceId: string }
  /**
   * The page's answer to `run_output_request`: the output THIS run produced, rendered from the
   * page's own transcript when the request arrives. The server summarizes exactly this text and
   * keeps none of it — there is no pack to go stale. `requestId` correlates the reply with the one
   * request it answers (a late reply to a superseded run is ignored).
   */
  | { type: 'run_output'; requestId: string; text: string }
  | { type: 'close' };

/** One outbound server frame. */
export type VoiceRealtimeOutboundFrame =
  /**
   * The segmented-relay acceptance (P4 / AC-322). `protocol` repeats the token the browser offered;
   * a server frame WITHOUT this — or with another token — leaves the page on the continuous wire.
   */
  | { type: 'ready'; protocol?: string }
  | { type: 'state'; state: RealtimeBridgeState }
  /**
   * One interim-or-final transcription of the user's own audio (AC-317). Display
   * only: the browser renders it as the user's message and MUST NOT route it back
   * as model input — the model hears the audio itself. See `RealtimeCaption`.
   *
   * `seq` is the relay segment the transcript was SPOKEN in, or `null` when it belongs to no segment
   * this connection closed (an item the endpoint's own detector created). It is the transcript's OWN
   * segment, resolved from the endpoint's item id — not the segment that happened to be open when the
   * transcript arrived, which the endpoint's asynchronous transcription makes a different segment. The
   * page uses it to place the words at the segment they were spoken in; `null` is the honest answer
   * and must not be shown as a segment.
   */
  | { type: 'caption'; itemId: string; text: string; final: boolean; seq: number | null }
  /**
   * A `session_send` was ACCEPTED and is waiting in the coalescing window (AC-327). The moment the
   * model decides to deliver — `pendingParts` goes from empty to non-empty — is the real start of
   * the wait that ends at {@link sent}, and this frame is that moment made visible: the page shows
   * the person's row as "being tidied up" instead of leaving it frozen for the whole window.
   *
   * Emitted once per window, only on the coalescing path (`coalesceMs > 0`), and NOT on the replay
   * branch — a segment being replayed has already been delivered and must not open a second window.
   *
   * `depth` is how many of the person's messages are waiting at this instant: the one this frame
   * announces, anything joined into an outstanding busy wait, and everything the session's own queue
   * has accepted and not drained. It is a COUNT reading, kept beside the byte reading below so the
   * page can say both "how many" and "how much".
   *
   * `bytes` is how many UTF-8 bytes of the person's text are waiting at this instant — the same
   * three places as `depth`, measured in the unit the bound is judged in
   * (see {@link VOICE_QUEUE_MAX_BYTES}). It is what the bar shows as "待投递 N 字", the reading
   * a person needs to tell "a sentence is waiting" from "a paragraph is waiting".
   */
  | { type: 'queued'; depth: number; bytes: number }
  /**
   * A correction of the waiting depth that NO delivery announced: the turn-boundary poll
   * (`pollDrain`) saw the session's own queue move. Same `depth`/`bytes` readings as `queued`, but it
   * opens no delivery — without it the badge a `stopped` frame set stayed up until the next `sent`.
   */
  | { type: 'queue_depth'; depth: number; bytes: number }
  /**
   * The ONE message the relay is HOLDING while the session is busy, after every genuinely-queued
   * utterance has been merged into it (ruling 2026-10-14: Live Voice queues as ONE bubble).
   *
   * WHY THIS IS NOT {@link queued}. That frame announces the 1 s coalescing window — a wait measured
   * in `coalesceMs`, one per window, and the sentence it holds is about to be delivered on its own.
   * This frame is the OTHER wait: the one that lasts as long as the run in flight and whose payload
   * is the JOIN of everything said during it. The page draws one read-only card from it, and the two
   * waits are different things, so they are different frames.
   *
   * `text` is the joined text of every piece held so far — the card's whole content — and `bytes` is
   * that text's UTF-8 length, the same unit {@link VOICE_QUEUE_MAX_BYTES} is judged in. An EMPTY
   * `text` is the CLEAR: the buffer was spent (delivered, folded into an interrupt, or lost with the
   * connection), so the card comes down. Every change to the buffer that the browser should see is
   * one frame; the frame precedes the `sent` that ends the wait, so the card never lags the delivery.
   */
  | { type: 'pending'; text: string; bytes: number }
  /**
   * The bound was reached: the `session_send` this frame answers was NOT accepted and will never
   * reach the session (AC1/AC3 — the model's call is answered, the executor is not touched).
   *
   * The person's words are NOT silently dropped: nothing claims them, so their caption stays on
   * screen as an undelivered line rather than being absorbed into a delivered message. That is the
   * disposition this frame's `reason` names — `queue-full` means "kept as the caption you can still
   * read, not sent".
   *
   * `bytes` is the pending byte total this delivery would have pushed over the budget
   * (pending + this message); the page shows it so the refusal names the number it happened at.
   */
  | { type: 'refused'; reason: 'queue-full'; depth: number; bytes: number }
  /**
   * `message` is the text actually delivered to the session (after pieces were joined). The browser
   * uses it to recognise the real user message in the transcript and mark it as having come from
   * the voice transcript, instead of showing the person's words twice.
   *
   * `depth` is the waiting depth AFTER this delivery landed — the reading the page keeps between
   * `queued` frames. A send that started a run (`queued: false`) reports 0, because starting a run
   * means everything queued ahead of it had drained. `bytes` is the same reading in
   * {@link VOICE_QUEUE_MAX_BYTES}'s unit.
   */
  | {
      type: 'sent';
      sessionId: string;
      result: unknown;
      message?: string;
      depth: number;
      bytes: number;
      /**
       * The last user item the endpoint had COMMITTED when this instruction was relayed — the
       * conversation boundary the sentences in it belong to. Present whenever this connection has
       * committed any speech; absent on a connection that has heard none. See the claim step in
       * `useVoiceRealtimeSession.ts`: the browser attributes by THIS, not by the relayed text.
       */
      coveredThroughItemId?: string;
    }
  /**
   * What became of one segment the browser sent (SPEC §C1). Display/diagnosis only: the
   * page uses it to show that a segment was taken rather than silently swallowing it.
   *
   * FOUR STATES, GRADED BY WHAT THE APP ACTUALLY KNOWS — and the distinction is the whole
   * point of this frame, because the page tells the person what happened to their words:
   *
   * - `committed` — the endpoint itself accepted the segment as an utterance: this frame is
   *   sent from the endpoint's own `input_audio_buffer.committed` for the item the segment's
   *   commit created, never from the moment the commit was written. It is the only state that
   *   proves the words reached the model.
   * - `written` — the segment's audio and commit went out on a socket that died before the
   *   endpoint answered. The words MAY have arrived (a replay on the next socket may yet be
   *   answered); the page is owed exactly that uncertainty, because "delivered" would be a
   *   guess and "lost" would tell the person to repeat words the model may already have heard.
   * - `lost` — the app knows this segment will never be transcribed, and `reason` says why:
   *   `connection-closed` (its end was handled with no upstream socket at all, so nothing was
   *   ever written) or `upstream-drop` (its replay budget across reconnects is spent).
   * - `dropped` — the proxy refused the segment itself, with `reason` saying so: it never saw
   *   the segment open (`unknown-segment`), the endpoint refused its commit (`commit-refused`),
   *   or the endpoint reported no words for it (`empty-transcript`). The last two are things the
   *   ENDPOINT said about the segment; only `unknown-segment` is the proxy's own refusal.
   *
   * HOW THE STATES FOLLOW EACH OTHER, for a page that keys its display on a `seq`:
   * `committed` is FINAL — nothing follows it for that segment. `written` is not: the segment
   * may be replayed onto the next socket and answered there, so a `written` may be followed by
   * another `written` (a second socket died too) or by `committed` (it landed). `lost` and
   * `dropped` are final as well. A page must therefore not treat `written` as a settled
   * outcome — that is the intermediate state that exists precisely because the app does not
   * know yet.
   */
  | { type: 'segment_ack'; seq: number; state: 'written' | 'committed' | 'lost' | 'dropped'; reason?: string }
  /**
   * A failure. `recoverable` marks the ones that concern a single model turn (a bad
   * function call) rather than the connection: the browser reports the message but
   * keeps listening, because ending the user's session over one malformed call
   * would turn a model hiccup into a dead microphone. Absent means fatal.
   */
  | { type: 'error'; code: string; message: string; recoverable?: true }
  /**
   * One spoken turn the endpoint never answered (observed live as "我说完之后就没反应了").
   *
   * NOT an `error`. The endpoint heard the utterance, announced `speech_started` and then went
   * silent until the bridge's stall deadline passed — no fault on either side, and nothing left
   * to retry: in the continuous path the audio is already upstream and was never held, so there
   * is no replay to make. What the page was missing was not a worse message but a DESTINATION
   * for that utterance: it got its own frame, so the bar can say the turn ended unanswered
   * (instead of sitting on "Listening…", which is what the real report was about).
   *
   * `seconds` is the deadline that expired, not a measurement of the silence. The connection is
   * untouched: the next utterance is heard normally, and a later `sent` is an answer to it.
   */
  | { type: 'turn_unanswered'; seconds: number }
  /**
   * The model heard the person and chose NOT to forward their words — the continuous relay's
   * "heard, not forwarded" disposition (decision doc §12.6 B-8; §12.5's reserved slot for it).
   *
   * NOT an `error` and NOT a `turn_unanswered`. The model answering in text instead of calling a
   * tool is the "nothing to do" disposition, and here it used to be SILENT: the proxy logged it and
   * sent the browser nothing, so a person whose words never reached Claude saw a working bar with no
   * sign their utterance had been set aside — under `continuous` the bar reads the same whether the
   * model relayed or ignored what it heard. This frame is that utterance's destination: the bar says
   * it was HEARD and NOT FORWARDED, and because it is its own type the page never flashes the
   * failure state an `error` frame produces.
   *
   * CONTINUOUS ONLY. Under segmented relay a text reply is the retired wire's regression and keeps
   * its `error` frame — the segmented criteria (streaming-stages P6, the segmented replay e2e) pin
   * that reading, and this frame exists to give the CONTINUOUS path the disposition §12.5 reserved.
   *
   * No payload: the model's reply text is display-only and never shown (see the `MODEL_TEXT_REPLY`
   * case in {@link describeBridgeError}), so the disposition is the fact "heard, not forwarded" and
   * nothing about what the model said.
   */
  | { type: 'heard_not_forwarded' }
  /**
   * A spoken STOP was carried out: the run in flight was aborted and the person should be told,
   * honestly, what became of everything else.
   *
   * `aborted` is the control service's own verdict — `true` means a run was stopped, `false` means
   * there was nothing in flight to stop (the provider's `session_interrupt` reports both without
   * error; see `NO_RUN_TO_ABORT_MESSAGE`). `depth` is how many of the person's messages are STILL
   * waiting after the stop — the reading the bar turns into "已停止当前回合；已排队的 N 条仍会依次
   * 处理". A stop ends ONE run; it never cancels the messages already accepted, so `depth` is the
   * promise that survives the stop, not a count of what was thrown away.
   *
   * `runId` names the run the stop ENDED — the id the run's own activity carried at the moment of the
   * abort, read once and carried here, in the audit record and on the receipt from the SAME reading
   * (SPEC §18.5's 「哪个回合停了」). It is `null` when no run had been reported to this connection, and
   * the honest reading is then "there was nothing named to end" rather than a placeholder id.
   */
  | { type: 'stopped'; aborted: boolean; depth: number; runId: string | null }
  /**
   * The host's own account of which of the person's delivered commands its queue is STILL holding —
   * the reconcile set (2026-10-14).
   *
   * WHY A SECOND SOURCE WHEN `command_lifecycle` ALREADY EXISTS. The lifecycle rows are the page's
   * primary reading, but they travel host → writer → browser, and the defect was a break on that
   * path: the host had read the CLI's dequeue (`status injected … queued=0`, server.log 01:38:15)
   * while the voice bar's withdraw row stayed on screen. This frame is derived from the SAME host
   * reading the interrupt fence already samples ({@link HostCommandLifecycleReading}'s `started`
   * set) but is pushed to the browser on every state change, so a `queued` row whose own terminal
   * frame was lost is still cleared when the host stops reporting its command.
   *
   * `queuedMessageUuids` names only THIS connection's own deliveries the host has not yet dequeued
   * (this connection's `commandUuid → utteranceSeq` map minus the host's `started` set) — never the
   * host's whole queue breadth, which the relay cannot see. An EMPTY array is the real reading
   * "nothing of yours is still waiting" and is what clears every stale row. A host reading that is
   * absent or unreadable leaves the set UNCHANGED from the relay's perspective (every delivered
   * command still reads as waiting), which KEEPS rows rather than dropping them — the safe
   * direction, because only the host's own word may clear a row.
   */
  | { type: 'queue_reconcile'; queuedMessageUuids: string[] }
  /**
   * The narrator should start speaking this utterance — the browser's queue takes it now, and
   * answers with `narrator_done` when playback ends. TEXT layer: the page owns synthesis/playback
   * (the server's TTS leaf is wired separately), so this frame carries words, not audio.
   *
   * The narrator's output is DROPPABLE by design (see {@link VoiceRealtimeNarratorQueue}): the next
   * user utterance stops it, and a `narrator_stop` for this `utteranceId` is the only thing the page
   * needs to hear to cut playback. A `narrator_speak` for an id that already has a `narrator_stop`
   * never follows it — the queue drops what the person has moved past.
   */
  | { type: 'narrator_speak'; utteranceId: string; text: string }
  /**
   * A request for the output of the run that just ended — the run-end summary's ONLY source.
   *
   * Deliberately a REQUEST: the summary must describe one run, not a stored conversation
   * snapshot. The page renders that turn from its own transcript at request time and answers with
   * `run_output` carrying the same `requestId`; the server summarizes and discards it. Nothing is
   * cached on either side, so there is no "current pack" and no staleness to reason about — only a
   * page that may fail to answer (bounded by `outputWaitMs`).
   */
  | { type: 'run_output_request'; requestId: string }
  /**
   * Stop playing this utterance: the person spoke, and a narration is not worth talking over them.
   *
   * NOT an `error` and not a failure of the utterance — it is the duplex rule working. Nothing more
   * will arrive for this id (the queue cleared it and everything behind it), so the page can drop
   * it without waiting for a closing frame.
   */
  | { type: 'narrator_stop'; utteranceId: string; reason: VoiceRealtimeNarratorInterruptReason }
  /**
   * The narrator's synthesized audio, in the leaf's own frame contract.
   *
   * `tts_audio` frames carry base64 slices in `seq` order, `tts_done` closes the utterance with the
   * byte/duration readings the page needs, and `tts_error` is the destination of every refusal.
   * Declared as the leaf's union rather than re-spelled here: the producer and the wire cannot
   * drift, and the page's own union mirrors the same three shapes. See
   * `voice-realtime-tts.ts` for why silence is never an `ok` answer.
   */
  | VoiceRealtimeTtsFrame;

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

//----------------- narrator queue ------------

/** Why a narration was stopped. One value today, named rather than implied so the wire can grow. */
export type VoiceRealtimeNarratorInterruptReason = 'user-spoke';

/** One narration the narrator wants this connection to speak, with the id the page correlates on. */
export type VoiceRealtimeNarration = { utteranceId: string; text: string };

/** What the narrator queue holds right now. Read by the journal and by the AC-406 criterion. */
export type VoiceRealtimeNarratorReading = {
  /** The id of the utterance being played, or `null` when nothing is playing. */
  current: string | null;
  /** How many narrations are waiting behind it. */
  queued: number;
  /** How many narrations this connection has dropped because the person spoke (monotonic). */
  dropped: number;
};

/** One connection's narrator queue. See the block comment above for the contract. */
export type VoiceRealtimeNarratorQueue = {
  /** Queue one narration; if nothing is playing it starts at once. No-op after {@link close}. */
  enqueue(narration: VoiceRealtimeNarration): void;
  /** The page finished `utteranceId`; advance to the next. A stale id is ignored. */
  completed(utteranceId: string): void;
  /** The person spoke: stop the current narration and DROP everything queued. Returns how many. */
  interrupt(reason: VoiceRealtimeNarratorInterruptReason): number;
  /** What the queue holds right now. */
  reading(): VoiceRealtimeNarratorReading;
  /** The connection is gone: drop everything, send nothing. */
  close(): void;
};

//----------------- narrator seams ------------

/**
 * The narrator's speech synthesis, as the proxy sees it.
 *
 * The proxy owns WHEN an utterance starts and the queue's pacing; the composition root owns the
 * credential, the voice and the endpoint the TTS leaf dials. This seam is that boundary: the proxy
 * hands over the utterance and a downlink, and the leaf decides every frame that reaches the page.
 *
 * `speak` MUST emit either audio frames or exactly one `tts_error` — never neither (see
 * `voice-realtime-tts.ts`). The proxy never inspects the result to decide whether to send a frame;
 * the downlink is the only channel, so a fake implementation in a criterion sees exactly what the
 * browser would. Consumed by `createVoiceRealtimeNarratorQueue` and built in `server/index.ts`.
 */
export type VoiceRealtimeNarratorTtsSeam = {
  speak(
    input: VoiceRealtimeTtsInput,
    downlink: (frame: VoiceRealtimeTtsFrame) => void,
  ): Promise<VoiceRealtimeTtsResult>;
};

/**
 * The narrator seam: this connection's queue handoff and the duplex rule's switch.
 *
 * LEFT UNSET BY EVERY CALLER WITH NO NARRATOR, and absence is byte-neutral: no queue is built, no
 * hook fires, and the wire is exactly what it was before this feature existed.
 */
export type VoiceRealtimeNarratorSeams = {
  /**
   * Receives the connection's narrator queue once the browser downlink exists. The composition
   * root's narrator producers (the run-end summary, the TTS wiring) enqueue through it; the queue
   * owns order, pacing and the interrupt rule.
   */
  attach?: (queue: VoiceRealtimeNarratorQueue) => void;
  /**
   * Whether a new user utterance stops the current narration and clears the queue.
   *
   * OMITTED MEANS ENABLED — the shipped duplex rule, so the mechanism is on without a
   * composition-root change. `false` is the FALSE FORM the AC-406 criterion builds: narration plays
   * and queues through the person's speech, which is what reddens "去掉新语音清空队列的钩子必红".
   */
  interruptOnUserSpeech?: boolean;
  /**
   * Whether a LOCAL speech boundary (`transport/voice-realtime-local-speech.ts`) may also stop the narrator.
   *
   * OMITTED MEANS NO — and no is the shipped rule since the 2026-10-19 live capture: the local gate
   * is deliberately coarse (its own header: "not a VAD and must not become one"), and on that
   * connection its `started` boundary opened five times on ambient noise (RMS 300–470, against
   * speech at 1000–10000). Each one called `interrupt('user-spoke')` while a narration was playing,
   * so `narrator_stop` reached the page before `tts_done` and the whole announcement was cleared
   * before it could be heard — the person heard none of the five.
   *
   * The narrator is interrupted by the two PRECISE readings only: the endpoint's own
   * `speech_started` and the browser's `segment_start`. `true` restores the old wiring and is the
   * false-form switch the local-gate criterion uses to prove the removed line is load-bearing.
   */
  narratorInterruptsOnLocalSpeech?: boolean;
  /**
   * This connection's speech synthesis, or absent for the text-only wire.
   *
   * OMITTED IS THE PRE-TTS CONTRACT: the queue emits text and the page's own ack advances it. A
   * composition root that owns a TTS leaf passes this, and the queue's `pump()` then also sends the
   * leaf's `tts_audio`/`tts_done`/`tts_error` frames. See {@link VoiceRealtimeNarratorTtsSeam}.
   */
  tts?: VoiceRealtimeNarratorTtsSeam;
};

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

//----------------- run-end summary seams ------------

/**
 * The narrator's run-end summary, as the proxy sees it: a side text model, the queue its text is
 * injected into, and the two timings a criterion shrinks.
 *
 * `summarize` is ASYNC and OUTSIDE this module on purpose — the relay must not become the
 * summarizer (the B-1 decision). `inject` is the text-layer boundary: the narrator's own queue (and,
 * in a later task, its TTS) consumes it. Called EXACTLY once per run end, and only for a summary that
 * passes {@link readVoiceRealtimeSummaryQuality}.
 */
export type VoiceRealtimeRunEndSummarySeams = {
  /** Ask the bypass text model for one spoken summary of the run's OWN output. */
  summarize(input: { output: string; runId: string | null }): Promise<string | null>;
  /** Inject the accepted summary text into the narrator's queue. */
  inject(text: string, meta: { runId: string | null }): void;
  /** The settle wait; see {@link DEFAULT_RUN_END_SUMMARY_SETTLE_MS}. */
  settleMs?: number;
  /**
   * How long to wait for the page's `run_output` reply; see
   * {@link DEFAULT_RUN_OUTPUT_WAIT_MS}.
   */
  outputWaitMs?: number;
  /** The host poll cadence; see {@link DEFAULT_RUN_END_SUMMARY_POLL_MS}. */
  pollMs?: number;
  /** Overrides {@link RUN_END_SUMMARY_MAX_VERBATIM_TAIL} (a criterion may tighten it). */
  verbatimTailMax?: number;
};

/**
 * The run-end confirmation, as the proxy sees it: one fixed sentence, spoken at the transition.
 *
 * INDEPENDENT OF THE SUMMARY SEAM ON PURPOSE. The ack answers "the run ended, I am still here" and
 * must not wait for — or depend on — a context pack, a side model answer, or a summary that passes
 * the quality gate. The proxy calls `speak` exactly once per `running → idle` transition, BEFORE
 * the settle timer is armed; the composition root's narrator wiring owns candidate selection and
 * the `run-end-ack-N` id family. Absent means the pre-ack wire, byte for byte.
 */
export type VoiceRealtimeRunEndAckSeam = {
  /** Enqueue one confirmation now, with the run it belongs to. */
  speak(meta: { runId: string | null }): void;
};

