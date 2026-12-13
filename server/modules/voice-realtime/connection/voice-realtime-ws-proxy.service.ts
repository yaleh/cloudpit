/**
 * The `/voice-realtime` WebSocket handler — the browser's half of a Realtime
 * voice connection (GOAL-031 / AC-312).
 *
 * WHY IT EXISTS. AC-310 wired the Realtime TOOL table to the real MCP services
 * (`voice-realtime-live-executor.ts`) and AC-311 made the bridge survive a
 * dropped connection, but both are server-side leaves: nothing let a BROWSER
 * open a Realtime session. This handler is that wire. It sits between the
 * browser socket and a real DashScope transport, so the credentials stay on the
 * server (the browser never dials the upstream itself) and the browser speaks
 * one small JSON protocol rather than DashScope's.
 *
 * WHY THERE IS NO INTENT CONFIRMATION (GOAL-033 / AC-316). Earlier builds
 * surfaced the model's proposed `session_send` as an editable draft and
 * awaited a browser `decision` frame before calling the real AC-310 handler.
 * AC-316 removed that step: Live Voice is a continuous-capture mode with no
 * per-utterance confirmation UI, so `session_send` now executes the moment the
 * model calls it. The bridge routes `function_call` frames straight into the
 * executor's routing table and exposes no `onFunctionCall` hook — deliberately,
 * so the bridge stays an offline-provable leaf — so this handler's executor
 * wrapper is now a thin single-flight guard rather than a confirmation gate.
 *
 * WHAT THE BROWSER MAY SAY (inbound, one JSON object per frame):
 *   - `{ type: 'hello', protocol }` — the segmented-relay offer, sent the moment the socket opens
 *     (P4 / AC-322). The server answers it, or does not, and that answer is the whole protocol
 *     switch: silence keeps the connection on the continuous frames below.
 *   - `{ type: 'segment_start' | 'audio' | 'segment_end' }` — one relay segment (SPEC §C1).
 *   - `{ type: 'context', text, chars, rows }` — the C2 context pack.
 *   - `{ type: 'audio', audio }`  — one base64 PCM frame from the capture
 *     pipeline (microphone or an injected test file), sent only while the
 *     browser is not muted.
 *   - `{ type: 'close' }` — the browser is done; the upstream is closed.
 *
 * WHAT THE SERVER SAYS (outbound):
 *   - `{ type: 'ready', protocol }` — the segmented-relay acceptance; absent means "stay continuous".
 *   - `{ type: 'state', state }`   — the bridge's connection state.
 *   - `{ type: 'sent', sessionId, result }` — the real `session_send` answer.
 *   - `{ type: 'error', code, message }` — a reported bridge/transport failure.
 *
 * The tool whitelist that pins every send onto the connection's one session is
 * NOT re-implemented here: the executor the caller injects is
 * `createVoiceRealtimeLiveExecutor`, whose `boundSessionId` already refuses a
 * call naming another session. This handler only decides WHEN a send happens,
 * never WHICH session it reaches.
 */
import { WebSocket } from 'ws';
// The injected seam bag moved one level above its collaborators: it names the frame registry, the
// settings reader and the trunk step table, so it cannot live in the wire contract those modules
// import (`file-scc-server-voice-realtime-connection-15`).
import type { VoiceRealtimeProxySeams } from './voice-realtime-proxy-seams.js';
// THE CONNECTION'S SMALLER CONCERNS LIVE IN frames/ AND transport/ (2026-11-03 god-package
// split), and its STATE OBJECT lives in `voice-realtime-connection.ts` (2026-11-18, so the chunk
// installers can name it without importing this composition root back — routine finding
// `file-scc-server-voice-realtime-connection-15`). What stays here is the startup order and the
// re-export surface; the prompt/status text, the narrator queue, the relay predicates, the shipped
// omission-fill parameters, the run-end quality readings and the bridge/transport error vocabulary
// each moved to a sibling subdirectory, and the re-exports keep every existing
// `…ws-proxy.service.js` import path resolving.

export {
  VOICE_MAX_TIMER_DELAY_MS,
  VOICE_REALTIME_STATUS_MAX_BYTES,
  VOICE_REALTIME_STATUS_MAX_INJECTIONS_PER_RUN,
  VOICE_REALTIME_STATUS_RATE_MS,
  createVoiceRealtimeExecStatus,
} from "./voice-realtime-exec-status.js";
export {
  VOICE_REALTIME_INSTRUCTIONS,
  buildInterruptAftermathNote,
  composeHostRunActivityReading,
  voiceRealtimeInstructionsFor,
  type ModelInterruptDecision,
} from "./voice-realtime-instructions.js";
export { createVoiceRealtimeNarratorQueue } from "./narration/voice-realtime-narrator-queue.js";
export {
  SEGMENT_TRANSCRIPT_GRACE_MS,
  VOICE_QUEUE_FULL_REASON,
  VOICE_REALTIME_CONTEXT_MAX_CHARS,
  normalizeRelayText,
  relayRestatesDelivery,
  voiceMessageBytes,
} from '../frames/relay-text.js';
export {
  DEFAULT_RUN_END_SUMMARY_POLL_MS,
  DEFAULT_RUN_END_SUMMARY_SETTLE_MS,
  DEFAULT_RUN_OUTPUT_WAIT_MS,
  RUN_END_SUMMARY_MAX_VERBATIM_TAIL,
  type VoiceRealtimeSummaryQuality,
  readVoiceRealtimeSummaryQuality,
} from '../frames/run-end-quality.js';
export {
  BUSY_RETRY_INTERVAL_MS,
  BUSY_RETRY_MAX_MS,
  UPLINK_VAD_EXIT_WAIT_MS,
  VOICE_BUSY_QUIET_CAP_MS,
  VOICE_BUSY_QUIET_SINCE_PIECE_MS,
  VOICE_BUSY_QUIET_WINDOW_MS,
  VOICE_BUSY_RELEASE_PRIORITY,
  VOICE_REALTIME_BUSY_POLL_MS,
} from '../transport/connection-tuning.js';
export {
  VOICE_REALTIME_SEGMENT_COMMIT_ENV,
  resolveSegmentSelection,
} from "../frames/segment-selection.js";
export {
  describeBridgeError,
  describeTransportError,
} from "./voice-realtime-transport-errors.js";

// The wire contract (frames, execution-status reading, seams) moved into
// `voice-realtime-contract.js` so a leaf that needs one shape does not have to import this handler.
// It is re-exported from here so every existing `…ws-proxy.service.js` import path keeps resolving;
// the handler keeps only the behaviour. The relay queue's byte budget moved with it: the reason it
// is an ADMISSION axis and cannot be a cancellation — `cancelQueuedInput` is `true` for the Claude
// provider, measured by E9 and E10/U4 — is documented on `VOICE_QUEUE_MAX_BYTES` there, not here.
export { VOICE_QUEUE_MAX_BYTES } from './voice-realtime-contract.js';
export type { VoiceRealtimeProxySeams } from './voice-realtime-proxy-seams.js';
export type {
  HostCommandLifecycleReading,
  HostQueueReading,
  HostRunActivityReading,
  UplinkVadSeam,
  VoiceRealtimeExecPhase,
  VoiceRealtimeExecStatus,
  VoiceRealtimeExecStatusPatch,
  VoiceRealtimeExecStatusReading,
  VoiceRealtimeInboundFrame,
  VoiceRealtimeNarration,
  VoiceRealtimeNarratorInterruptReason,
  VoiceRealtimeNarratorQueue,
  VoiceRealtimeNarratorReading,
  VoiceRealtimeNarratorSeams,
  VoiceRealtimeNarratorTtsSeam,
  VoiceRealtimeOutboundFrame,
  VoiceRealtimePendingInteraction,
  VoiceRealtimeRunDigest,
  VoiceRealtimeRunDigestPatch,
  VoiceRealtimeRunEndAckSeam,
  VoiceRealtimeRunEndSummarySeams,
} from './voice-realtime-contract.js';
// The `before-frame` parse and the `interrupt-decision` fence moved into the trunk step file
// beside this one (a step body runs them and a value import back would close a module cycle);
// they are re-exported here so every existing caller's import path is unchanged.
export { decideModelInterrupt, readVoiceRealtimeInboundFrame } from './trunk/voice-realtime-trunk-step-handlers.js';

/** The WebSocket path this handler answers. Mounted by the websocket gateway. */
export const VOICE_REALTIME_PATH = '/voice-realtime';

/**
 * The scopes a first-party voice connection carries.
 *
 * A voice connection presents no PAT and reaches no HTTP endpoint: it is opened
 * by an already-authenticated browser, so the browser's own authority is what it
 * acts with. The set is the full first-party vocabulary the gateway's tools
 * check against, listed in one place so a tool that later adds a scope names a
 * missing entry rather than silently narrowing what the user can say.
 */
export const VOICE_REALTIME_CALLER_SCOPES = [
  'cloudcli:approve',
  'cloudcli:navigate',
  'cloudcli:read',
  'cloudcli:session:control',
  'cloudcli:session:create',
  'cloudcli:session:send',
] as const;

/**
 * Parses one raw browser frame.
 *
 * THE READER MOVED to `voice-realtime-trunk-step-handlers.ts` with the `before-frame` step that
 * runs it; it is re-exported above, so the body and its reasoning are one edit away. `null` is
 * the drop reading it always was: a malformed or unknown frame is refused rather than answered,
 * because the browser speaks a protocol this server owns and a reply per mismatch would be a
 * frame storm.
 */

//----------------- THE LIVE VOICE REGISTRY — the one fact the dispatch hook gates on -------------
//
// The resident launch's `UserPromptSubmit` hook injects the "foreground schedules, background works"
// rules ONLY for a session that has a Live Voice connection at that moment, and this module is what
// tells it: a connection is handled ⇒ {@link markVoiceSessionActive}, every path that ends one ⇒
// {@link clearVoiceSessionActive}. The state lives in `frames/voice-realtime-active.ts`, in this process.
//
// IT USED TO BE A FILE AT `~/.cloudcli/voice-active/<session id>`. The hook was a command hook the
// CLI spawned in its own process, so a file was the cheapest channel across that boundary — at the
// price of a spawn per prompt and of a marker that outlived a relay which was killed, which is why a
// start-up sweep had to exist. The hook is now an in-process callback and both ends are here, so the
// gate is a `Set`. Nothing to clean up at start-up: a `Set` cannot outlive its process.


// The connection state object lives one level BELOW the chunk installers, which take it as their
// `this`; keeping it here made five leaf modules import this composition root back (routine finding
// `file-scc-server-voice-realtime-connection-15`). It is re-exported so every existing
// `…ws-proxy.service.js` import path still resolves.
import { VoiceRealtimeConnection } from './voice-realtime-connection.js';
export { VoiceRealtimeConnection } from './voice-realtime-connection.js';
import {
  installConnectionSetup,
  installConnectionStatus,
  installDelivery,
  installInboundFrameRouting,
  installInterrupt,
  installRelay,
  installTranscriptBridge,
} from './voice-realtime-connection-frames.js';
import {
  installBusyWindow,
  installHostQueue,
  installRunEndSummary,
} from './voice-realtime-connection-turn.js';
import {
  installConnectionTeardown,
  installConnectionTransport,
  installUplinkVadWiring,
} from './voice-realtime-connection-transport.js';

/**
 * Runs the chunk installers that define one connection's behaviour, in startup order.
 *
 * THE ORDER USED TO BE `VoiceRealtimeConnection.start()`. It stays here because this file owns both
 * halves: the installers (which name the state type) and the composition entry point. A chunk is a
 * plain function that takes the connection as its `this`, so the split changes no variable's
 * lifetime, no callback's identity and no line's execution order.
 */
function startVoiceRealtimeConnection(connection: VoiceRealtimeConnection): void {
  installConnectionSetup.call(connection);
  installConnectionStatus.call(connection);
  installUplinkVadWiring.call(connection);
  installTranscriptBridge.call(connection);
  installHostQueue.call(connection);
  installDelivery.call(connection);
  installRunEndSummary.call(connection);
  installBusyWindow.call(connection);
  installRelay.call(connection);
  installInterrupt.call(connection);
  // A synchronous transport-construction failure is the one fatal startup branch: the original
  // function RETURNED there, before the teardown definitions and the socket handlers existed.
  // The chunk reports that, and the startup order preserves the same exit.
  if (!installConnectionTransport.call(connection)) {
    return;
  }
  installConnectionTeardown.call(connection);
  installInboundFrameRouting.call(connection);
}

/**
 * Runs one browser voice connection to completion.
 *
 * Consumed by `server/index.ts`, which derives `boundSessionId` and the caller
 * from the authenticated upgrade request and hands the result to the websocket
 * gateway's `/voice-realtime` branch.
 *
 * The socket is closed by this function on every terminal path — an upstream
 * failure, the browser's own `close`, or the socket's `close` event — because a
 * browser that keeps its microphone open against a dead upstream is the one
 * state this must not leave behind.
 */
export function handleVoiceRealtimeConnection(
  socket: WebSocket,
  boundSessionId: string,
  seams: VoiceRealtimeProxySeams,
): void {
  startVoiceRealtimeConnection(new VoiceRealtimeConnection(socket, boundSessionId, seams));
}

