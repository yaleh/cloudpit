/**
 * The browser wire frames, moved out of `voice-realtime-contract.ts` by the 2026-12-09
 * god-package split of `modules/voice-realtime/connection`.
 *
 * WHY THIS LEAF EXISTS. The split moves the narrator and trunk-step files into subpackages. The
 * AC-394 directory ratchet rejects a subpackage that imports its parent directly (that edge plus
 * the parent's own import back would close a directory SCC), so every shape a subpackage needs must
 * live at or below it. These two unions are the shapes the trunk step table and the narrator
 * queue both name. `voice-realtime-contract.ts` re-exports every name here, so every existing
 * import path resolves unchanged.
 *
 * PURITY. Type declarations only; no runtime code.
 */
import type {
  RealtimeBridgeState,
  RealtimeSegmentEndReason,
} from '../../frames/voice-realtime-bridge.service.js';
import type { VoiceRealtimeTtsFrame } from '../../core/voice-realtime-tts.js';

/** Why a narration was stopped. One value today, named rather than implied so the wire can grow. */
export type VoiceRealtimeNarratorInterruptReason = 'user-spoke';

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
