/**
 * The narrator's queue, seams and run-end seam types, moved out of `voice-realtime-contract.ts` by
 * the 2026-12-09 god-package split of `modules/voice-realtime/connection`.
 *
 * WHY THIS LEAF EXISTS. The narration subpackage must not import its parent (`connection/`): the
 * parent imports it, so that edge would close a directory SCC the AC-394 ratchet rejects. These
 * declarations are the closure the narration files name. `voice-realtime-contract.ts` re-exports
 * every name here, so existing import paths resolve unchanged.
 *
 * PURITY. Type declarations only; no runtime code.
 */
import type { VoiceRealtimeTtsFrame, VoiceRealtimeTtsInput, VoiceRealtimeTtsResult } from '../../core/voice-realtime-tts.js';

import type { VoiceRealtimeNarratorInterruptReason } from './voice-realtime-wire-frames.js';

export type { VoiceRealtimeNarratorInterruptReason } from './voice-realtime-wire-frames.js';

//----------------- narrator queue ------------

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
