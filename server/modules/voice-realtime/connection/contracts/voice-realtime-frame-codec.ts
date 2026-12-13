/**
 * The PURE voice frame codec — the wire seam the `/voice-realtime` connection lifecycle emits and
 * ingests through.
 *
 * WHY THIS MODULE EXISTS. `voice-realtime-connection-frames.ts` is the connection cluster's
 * lifecycle chunk: 2456 lines of `install*` mixins that wired the browser socket, the relay's
 * delivery path and the inbound dispatch together. The actual WIRE FORMAT — turning one outbound
 * frame into the bytes a WebSocket carries, describing it for the journal, and turning one raw
 * inbound message back into a typed frame — was spread between that chunk (the `send` closure) and
 * `trunk/voice-realtime-trunk-step-handlers.ts` (the `before-frame` reader). Both are pure
 * functions over the {@link VoiceRealtimeOutboundFrame}/{@link VoiceRealtimeInboundFrame} unions:
 * they read and write no connection state, so they belong behind one typed port rather than inside
 * the lifecycle.
 *
 * PURITY. Every function here is a pure function of its arguments. It imports only TYPE
 * declarations from the wire-frame contract; there is no runtime dependency on the connection,
 * the transport, the frame registry or the settings. That is what lets a criterion drive
 * round-trip, malformed-input, unknown-event and ordering cases with no connection at all, and it
 * is what keeps the connection lifecycle from owning wire-format details.
 *
 * WHY IT SITS IN `contracts/`. The connection subpackages are a one-way DAG: `trunk/` may import
 * `contracts/` but never the connection root (see `server-import-cycle-budget.test.ts`'s
 * subpackage invariant). The `before-frame` trunk step is the inbound decoder's caller, so the
 * codec has to live at or below `contracts/` for that one edge to stay one-way — placing it in the
 * connection root would close a `connection ↔ connection/trunk` directory SCC. This file is still
 * a leaf: it imports one sibling contract and nothing else.
 *
 * THE PORT. {@link VoiceFrameCodec} is the injected shape — `encode` (typed frame →
 * {@link EncodedVoiceFrame}), `describe` (typed frame → the journal line, or `null` when this kind
 * is deliberately not journalled) and `decode` (raw socket payload → typed frame, or `null` for
 * anything this server does not understand). {@link createVoiceRealtimeFrameCodec} returns the
 * shipped implementation. The connection chunk calls the bare functions through this module's
 * exports; a caller that wants the port (a criterion, a future transport) can take the object.
 *
 * Consumers: `voice-realtime-connection-frames.ts` (`send`: `describe` + `encode`),
 * `trunk/voice-realtime-trunk-step-handlers.ts` (the `before-frame` step: `decode`), and
 * `tests/voice-realtime-frame-codec.test.ts`.
 */
import type {
  VoiceRealtimeInboundFrame,
  VoiceRealtimeOutboundFrame,
} from './voice-realtime-wire-frames.js';

//----------------- the explicit shapes the seam exports ------------

/**
 * One frame in either direction — the union a codec test round-trips.
 *
 * Kept as a named export (rather than making callers spell the two wire unions) so the seam has
 * ONE explicit input/output vocabulary: everything that crosses the socket is a {@link VoiceFrame},
 * and everything written to it is an {@link EncodedVoiceFrame}.
 */
export type VoiceFrame = VoiceRealtimeInboundFrame | VoiceRealtimeOutboundFrame;

/** The bytes one outbound frame is written as. Opaque on purpose: only `encode` makes one. */
export type EncodedVoiceFrame = string;

/**
 * The pure frame port.
 *
 * `encode`/`describe` take an outbound frame (the direction this server writes); `decode` takes a
 * raw inbound payload (the direction the browser writes). Kept as one object so a caller can inject
 * a stand-in codec without reaching for the shipped functions.
 */
export interface VoiceFrameCodec {
  /** The wire representation of one outbound frame. */
  encode(frame: VoiceRealtimeOutboundFrame): EncodedVoiceFrame;
  /** The journal line for one outbound frame, or `null` when this kind is not journalled. */
  describe(frame: VoiceRealtimeOutboundFrame): string | null;
  /** The typed frame one raw browser payload carries, or `null` for a malformed/unknown one. */
  decode(raw: unknown): VoiceRealtimeInboundFrame | null;
}

//----------------- outbound: encode + describe ------------

/** Encodes one outbound frame onto the wire. The ONE place the wire format is serialised. */
export function encodeVoiceRealtimeFrame(frame: VoiceRealtimeOutboundFrame): EncodedVoiceFrame {
  return JSON.stringify(frame);
}

/**
 * Describes one outbound frame for the journal line.
 *
 * One line per outbound frame, EXCEPT non-final captions and `tts_audio` slices: the audio frames
 * are a STREAM (one bounded slice each), and a journal line per slice would bury the
 * utterance-level readings that matter — `narrator speak`, `tts_done` and `tts_error`.
 *
 * Returns `null` for those suppressed kinds, so the caller decides whether to log at all; the
 * shipped `send` logs only a non-null line.
 */
export function describeVoiceRealtimeFrame(frame: VoiceRealtimeOutboundFrame): string | null {
  if (!(frame.type === 'caption' ? frame.final : frame.type !== 'tts_audio')) {
    return null;
  }
  return `to-browser ${frame.type}${frame.type === 'state' ? ` ${frame.state}` : ''}${
    frame.type === 'error' ? ` ${frame.code}${frame.recoverable === true ? ' (recoverable)' : ''}: ${frame.message}` : ''
  }${frame.type === 'caption' ? ` ${JSON.stringify(frame.text)}` : ''}${
    frame.type === 'queued' || frame.type === 'refused' || frame.type === 'stopped' ? ` depth=${frame.depth}` : ''
  }${frame.type === 'queue_reconcile' ? ` held=${frame.queuedMessageUuids.length}` : ''}${
    frame.type === 'narrator_speak' || frame.type === 'narrator_stop' ? ` utterance=${frame.utteranceId}` : ''
  }`;
}

//----------------- inbound: decode ------------

/**
 * Parses one raw browser frame.
 *
 * Returns `null` for anything this handler does not understand. A malformed or
 * unknown frame is dropped rather than answered: the browser speaks a protocol
 * this server owns, so an unknown frame is a version mismatch, and replying to
 * every one of them would turn a mismatch into a frame storm.
 *
 * This is the ONE implementation of the inbound wire shape-check; the `before-frame` trunk step
 * delegates here (and re-exports the historical name `readVoiceRealtimeInboundFrame`), so the
 * connection cluster no longer carries a second reader.
 */
export function decodeVoiceRealtimeFrame(raw: unknown): VoiceRealtimeInboundFrame | null {
  if (typeof raw !== 'string') {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }

  const frame = parsed as Record<string, unknown>;
  // The segmented-relay offer. `protocol` is read as a string and nothing more: whether it is a
  // token this proxy speaks is the HANDLER's decision, because that depends on the connection's mode
  // — the reader stays a pure shape-check so both answers are observable from one parsed frame.
  if (frame.type === 'hello' && typeof frame.protocol === 'string') {
    return { type: 'hello', protocol: frame.protocol };
  }

  // A `seq` makes an audio frame a segment's; its absence keeps the continuous path.
  // A non-integer `seq` is dropped rather than coerced: guessing an idempotency key is
  // worse than refusing the frame, which the browser already treats as unacknowledged.
  if (frame.type === 'audio' && typeof frame.audio === 'string') {
    // The rate the client declared, when it declared a usable one. Absent stays ABSENT (not defaulted
    // here): only the first audio frame's rate reaches the capture's header, and it is the capture, not
    // this reader, that knows what "no rate declared" means. Adding the key only when present is also
    // what keeps this reader's output identical for every existing caller that deep-compares it.
    const rate: { sourceRate?: number } =
      typeof frame.sourceRate === 'number' && Number.isFinite(frame.sourceRate) && frame.sourceRate > 0
        ? { sourceRate: frame.sourceRate }
        : {};
    if (frame.seq === undefined) {
      return { type: 'audio', audio: frame.audio, ...rate };
    }
    return Number.isInteger(frame.seq)
      ? { type: 'audio', audio: frame.audio, seq: frame.seq as number, ...rate }
      : null;
  }

  if (frame.type === 'segment_start' && Number.isInteger(frame.seq)) {
    return {
      type: 'segment_start',
      seq: frame.seq as number,
      ...(typeof frame.startedAtMs === 'number' ? { startedAtMs: frame.startedAtMs } : {}),
    };
  }

  if (frame.type === 'segment_end' && Number.isInteger(frame.seq)) {
    const reason = frame.reason;
    return {
      type: 'segment_end',
      seq: frame.seq as number,
      ...(typeof frame.durationMs === 'number' ? { durationMs: frame.durationMs } : {}),
      ...(reason === 'gap' || reason === 'max' || reason === 'end' ? { reason } : {}),
    };
  }

  if (frame.type === 'context' && typeof frame.text === 'string') {
    // `chars`/`rows` are the browser's own accounting and are logged, so they are read as given and
    // defaulted rather than validated: a frame with the text is usable, and refusing it over a
    // mis-counted integer would drop the context the text carries.
    return {
      type: 'context',
      text: frame.text,
      chars: typeof frame.chars === 'number' && Number.isFinite(frame.chars) ? frame.chars : frame.text.length,
      rows: typeof frame.rows === 'number' && Number.isFinite(frame.rows) ? frame.rows : 0,
    };
  }

  // The narrator queue's pacing ack. Like `hello`'s protocol, the id is read as a string and nothing
  // more: whether it names the utterance standing NOW is the QUEUE's decision (a stale ack must not
  // advance it), not this shape-check's.
  if (frame.type === 'narrator_done' && typeof frame.utteranceId === 'string') {
    return { type: 'narrator_done', utteranceId: frame.utteranceId };
  }

  // The answer to one `run_output_request`. The id and the text are both required: a reply that
  // cannot name its request cannot be matched to a run, and an empty text is the page saying this
  // turn produced nothing visible (a real reading, not a malformed frame).
  if (frame.type === 'run_output' && typeof frame.requestId === 'string' && typeof frame.text === 'string') {
    return { type: 'run_output', requestId: frame.requestId, text: frame.text };
  }

  if (frame.type === 'close') {
    return { type: 'close' };
  }

  return null;
}

//----------------- the shipped port ------------

/** The shipped codec, as one injectable object. Fresh each call; holds no state. */
export function createVoiceRealtimeFrameCodec(): VoiceFrameCodec {
  return {
    encode: encodeVoiceRealtimeFrame,
    describe: describeVoiceRealtimeFrame,
    decode: decodeVoiceRealtimeFrame,
  };
}
