import { DEFAULT_DASHSCOPE_REALTIME_VOICE, DEFAULT_SESSION_DEFAULTS, isVoiceSessionActive, rulesFor, VOICE_REALTIME_CAPTURE_DIR_ENV, VOICE_REALTIME_CAPTURE_ENV, VOICE_REALTIME_CAPTURE_MAX_BYTES_ENV, VOICE_REALTIME_IDLE_ROTATE_MS_ENV, VOICE_REALTIME_LOG_DIR_ENV, VOICE_REALTIME_LOG_MAX_BYTES_ENV, VOICE_REALTIME_TRANSPORT_PARAM, applyVoiceRealtimeTransport, clearVoiceRealtimeCaptureDir, composeHostRunActivityReading, createDashscopeTransport, createUplinkVadArmPoint, createVoiceRealtimeCaptureRecorder, createVoiceRealtimeCaptureStore, createVoiceRealtimeLiveExecutor, createVoiceRealtimeLogStore, createVoiceRealtimeRecorder, createVoiceRealtimeRouter, handleVoiceRealtimeConnection, parseVoiceRealtimeTransport, runVoiceRealtimeDiagnosis, describeTurnDetection, describeUplinkVad, describeVoiceRealtimeMode, resolveTurnDetection, resolveSpendWindowLimit, describeSpendWindowLimit, resolveRealtimeApiKey, isMaskedDashscopeApiKey, resolveSilenceTail, describeSilenceTail, resolveUplinkVad, resolveVoiceRealtimeCaptureDir, resolveVoiceRealtimeCaptureMaxBytes, resolveVoiceRealtimeCaptureMode, resolveVoiceRealtimeLogDir, resolveVoiceRealtimeLogMaxBytes, resolveVoiceRealtimeMode, voiceRealtimeCaptureStartupLine, voiceRealtimeLogDirStartupLine, VOICE_REALTIME_CALLER_SCOPES, describeVoiceRealtimeClosingTurn, describeVoiceRealtimeSlimSendTool, resolveVoiceRealtimeClosingTurn, resolveVoiceRealtimeEndpoint, resolveVoiceRealtimeSlimSendTool, buildVoiceRealtimeNarratorWiring, describeVoiceRealtimeSummaryStandin, resolveVoiceRealtimeSummaryStandin, VOICE_REALTIME_SUMMARY_MODEL_ENV, VOICE_REALTIME_RUN_END_ACK_ENV, resolveVoiceRealtimeRunEndAckCandidates, createVoiceRealtimeRunEndSummarizer, type VoiceRealtimeRunEndSummarizer, createVoiceRealtimeTtsCache, loadVoiceRealtimeSettings, readVoiceRealtimeRuntimeConfig, DEFAULT_VOICE_REALTIME_TTS_VOICE, VOICE_REALTIME_TTS_ENDPOINT_ENV, VOICE_REALTIME_TTS_VOICE_ENV, VOICE_REALTIME_TTS_LOCAL_ENV, VOICE_REALTIME_TTS_LOCAL_DIR_ENV, VOICE_REALTIME_TTS_LOCAL_SID_ENV, VOICE_REALTIME_TTS_LOCAL_DEFAULT_SID, createLocalVoiceRealtimeTtsSeam, type VoiceRealtimeNarratorTtsSeam, voiceRealtimeInstructionsFor, SpeakerTrackerRegistry, createSpeakerTrackerSeam, resolveSpeakerTrackingSettings, type SpeakerTrackingSettingsBlock, type VoiceSpeakerTrackerSeam, type DashscopeSocket, type DashscopeWireObserver, type TurnDetectionOverride, type VoiceRealtimeAudioCapture, type VoiceRealtimeProxySeams, createVoiceSpeakerModelService } from './modules/voice-realtime/index.js';
import { resolveLocalTtsModelDir } from './modules/voice-realtime/voice-realtime-tts-local.js';
import os from 'os';
import { WebSocket as WebSocketClient } from 'ws';
import type { LLMProvider } from '@/shared/types.js';
import { readVoiceSettings } from './modules/voice/index.js';
import { providerRuntimeService } from '@/modules/providers/index.js';
import { activityStore, type createChatControlService } from '@/modules/websocket/index.js';
import { sessionsDb } from './modules/database/index.js';
import { buildSessionInterruptDeps } from './modules/mcp-gateway/index.js';
import type {
    McpApprovalsDeps,
    McpReadToolDeps,
    McpRunGetDeps,
    McpSessionBackgroundDeps,
    McpSessionSendDeps,
    McpUiVisibleContextDeps,
} from './modules/mcp-gateway/index.js';

/**
 * The `/voice-realtime` seam assembly, moved out of `server/index.ts`.
 *
 * Builds the log/capture stores the handler and the diagnosis route share and
 * the ONE proxy-seam assembly both paths call, so a diagnosis exercises the same
 * construction the microphone does. Its MCP members are the deps bags the root
 * already built — one control plane, one registry, one approval table.
 */
export function createVoiceRealtimeSeamsWiring(input: {
    chatControl: ReturnType<typeof createChatControlService>;
    mcp: {
        approvals: McpApprovalsDeps;
        readTools: McpReadToolDeps;
        runGet: McpRunGetDeps;
        sessionBackground: McpSessionBackgroundDeps;
        sessionSend: McpSessionSendDeps;
        visibleContext: McpUiVisibleContextDeps;
    };
}) {
    const { chatControl } = input;
    const {
        approvals: mcpApprovalsDeps,
        readTools: mcpReadToolDeps,
        runGet: mcpRunGetDeps,
        sessionBackground: mcpSessionBackgroundDeps,
        sessionSend: mcpSessionSendDeps,
        visibleContext: mcpUiVisibleContextDeps,
    } = input.mcp;
// The `/voice-realtime` handler (GOAL-031 / AC-312). The browser opens this path
// with the session it is looking at; the handler dials the real DashScope
// transport (credentials stay here, never in the browser) and hands the
// connection the same MCP services a direct call would use. `boundSessionId` is
// the ONLY session a voice `session_send` can reach — the executor refuses a
// call naming any other, so "the currently open session" is structural rather
// than a policy the UI has to enforce.
/**
 * Builds the proxy seams for ONE voice connection. Shared by the browser's
 * `/voice-realtime` socket and the HTTP diagnosis route, so a diagnosis exercises the
 * very construction the microphone path uses — the same transport options, voice,
 * executor and instructions — and differs only in `observe` (where upstream traffic is
 * reported) and `dryRun` (whether a spoken `session_send` is delivered or recorded).
 */
/** Quiet time after the last relayed piece before the joined message is delivered. */
const VOICE_REALTIME_COALESCE_MS = 1_000;

// THE LIVE RELAY'S OWN RECORD, assembled once here. The two variables are read at THIS point — the
// composition root — and the pure resolvers (`resolveVoiceRealtimeLogDir` /
// `resolveVoiceRealtimeLogMaxBytes`) turn them into a directory and a ceiling, the same split
// `voice.module.ts` makes for the recordings store. The directory defaults beside the database, so a
// deployment that moved its database moves its journal with it.
//
// The start-up line names where it landed: the one thing an operator needs to find a connection's
// record without reading this file.
const voiceRealtimeLogDirectory = resolveVoiceRealtimeLogDir(
    process.env[VOICE_REALTIME_LOG_DIR_ENV],
    process.env.DATABASE_PATH,
);
const voiceRealtimeLogStore = createVoiceRealtimeLogStore({
    directory: voiceRealtimeLogDirectory,
    maxBytes: resolveVoiceRealtimeLogMaxBytes(process.env[VOICE_REALTIME_LOG_MAX_BYTES_ENV]),
});
console.log(voiceRealtimeLogDirStartupLine(voiceRealtimeLogDirectory));

// THE UPLINK AUDIO CAPTURE, assembled here beside the journal it shadows. OFF unless the deployment
// says otherwise: `VOICE_REALTIME_CAPTURE` unset, `off`, or unrecognised reads as disabled and — this
// is the load-bearing half — an unrecognised value is REPORTED, so a typo cannot quietly read as "off".
//
// The directory resolver is called unconditionally, so the start-up line can name where a capture
// WOULD land. Nothing on disk is created by resolving a path: the store makes its directory on the
// first frame, and an OFF recorder never reaches the store at all (see the capture module), so a
// deployment that leaves the switch off gets no directory from this block.
const voiceRealtimeCaptureDirectory = resolveVoiceRealtimeCaptureDir(
    process.env[VOICE_REALTIME_CAPTURE_DIR_ENV],
    process.env.DATABASE_PATH,
);
const voiceRealtimeCaptureMode = resolveVoiceRealtimeCaptureMode(process.env[VOICE_REALTIME_CAPTURE_ENV]);
const voiceRealtimeCaptureMaxBytes = resolveVoiceRealtimeCaptureMaxBytes(process.env[VOICE_REALTIME_CAPTURE_MAX_BYTES_ENV]);
if (voiceRealtimeCaptureMode.warning !== null) {
    console.warn(voiceRealtimeCaptureMode.warning);
}
console.log(voiceRealtimeCaptureStartupLine(voiceRealtimeCaptureDirectory, voiceRealtimeCaptureMode.enabled));

// THE SPEAKER TRACKER (Phase 1, SHADOW), resolved PER CONNECTION from the settings file. The
// `speakerTracking` block of `voice-realtime.settings.json` is the normal entry; `VOICE_SPEAKER_*`
// remain the escape hatches and win when set (`environment > settings file > default`). Because the
// settings file is read once per connection, an edit reaches the NEXT connection only — exactly the
// contract the rest of the file's keys follow.
//
// THE MODEL IS CACHED PER RESOLVED PATH, not per process and not per connection. A CAM++ ONNX
// session is expensive, so the speaker module's `SpeakerTrackerRegistry` starts the load in the
// background the first time a path is seen and the SAME model is reused by every later connection
// that resolves to that path. The registry OWNS that cache; this file only assembles it. A load
// failure is memoized inside the model: ONE log line and a null embedder, which is what keeps the
// proxy's `speakerTracker` seam undefined — a broken speaker model must never take a voice
// connection down.
//
// ABSENT IS THE SHIPPED STATE: with no `speakerTracking` block and no `VOICE_SPEAKER_TRACKING`, there
// is no model, no seam, and the relay is byte-for-byte the one it was before this feature existed.
const speakerTrackerRegistry = new SpeakerTrackerRegistry({ log: (line) => console.log(line) });

/**
 * THIS connection's shadow seam, or `undefined` for "off".
 *
 * `undefined` covers four states on purpose — the deployment did not ask for shadow, the settings
 * block was refused, the model is still loading, or its load failed — because all of them must leave
 * the proxy's seam absent and the relay unchanged. A connection that starts before the model is
 * ready simply gets no readings; it is never delayed or refused.
 *
 * The settings-file block and the environment are resolved HERE, once per connection, so the mode,
 * path and thresholds a connection runs at are the ones that were on disk when it opened. The
 * resolver writes one `source=` line per effective value to the connection's log.
 */
function buildSpeakerTrackerSeam(
    settings: SpeakerTrackingSettingsBlock | null,
    log: (line: string) => void,
): VoiceSpeakerTrackerSeam | undefined {
    const resolution = resolveSpeakerTrackingSettings({ env: process.env, settings, log });
    if (resolution.mode !== 'shadow') {
        return undefined;
    }
    const model = speakerTrackerRegistry.modelFor(resolution.modelPath);
    const embedder = model.embedder();
    if (embedder === null) {
        return undefined;
    }
    // No core is supplied in Phase 1: there is no profile store yet, so every session cluster is
    // provisional and `authorizeTse` stays false. That is the SAFE posture — the probe measures
    // tracking coverage first, and authorization waits for a persisted, user-confirmed core.
    return createSpeakerTrackerSeam({
        embed: (samples) => embedder.embed(samples),
        thresholds: resolution.thresholds,
    });
}

const buildVoiceRealtimeSeams = (input: {
    userId: number;
    observe: DashscopeWireObserver;
    dryRun: boolean;
    log?: (line: string) => void;
    /**
     * THIS connection's uplink capture, or absent. The handler builds it from the SAME connection id
     * the journal recorder got, so the two on-disk records name one connection; the HTTP diagnosis
     * route passes none, because a diagnosis is a scripted clip, not a microphone.
     */
    audioCapture?: VoiceRealtimeAudioCapture;
    /**
     * Whether this connection may observe speakers (the browser path) or must not (a scripted
     * diagnosis clip).
     *
     * The live browser path passes `true`; the HTTP diagnosis route passes nothing, because a
     * scripted clip is not a live speaker session. Even when `true`, the seam is built only if the
     * resolved mode is `shadow` AND the model for the resolved path has finished loading — absent
     * is the shipped state and every degraded state.
     */
    observeSpeakers?: boolean;
    /** Overrides the per-window spend limit (CNY). The browser path uses the configured default. */
    spendWindowLimitCny?: number;
    /**
     * The HTTP diagnosis route's per-run turn-detector override, if any. The BROWSER path passes none,
     * so a browser connection always gets the deployment's own resolution.
     */
    turnDetection?: TurnDetectionOverride;
    /**
     * THIS connection's transport choice, as the browser spelled it on the connection URL, or absent.
     *
     * The browser path reads it from {@link VOICE_REALTIME_TRANSPORT_PARAM}; the HTTP diagnosis route
     * passes none, so a diagnosis follows the deployment's own `VOICE_REALTIME_MODE`. A choice here
     * OVERRIDES that environment for this connection alone (see {@link applyVoiceRealtimeTransport}).
     */
    transport?: string | null;
}): VoiceRealtimeProxySeams => {
    // The endpoint override exists for ONE caller: a criterion run, whose config points this
    // server at a stand-in it hosts itself. AC-323: the address may instead come from a file the
    // spec writes AFTER its listener is bound (read here, per connection, so each serial spec can
    // publish its own port); a fixed `VOICE_REALTIME_ENDPOINT` still wins when set.
    const upstreamEndpoint = resolveVoiceRealtimeEndpoint(process.env);
    const idleRotateMs = resolveIdleRotateMs();
    // The P4 rollout switch (GOAL-034 / AC-322), resolved HERE because this is the assembly point both
    // the browser socket and the HTTP diagnosis route share. Segmented is the default; the escape
    // hatch is a deployment's `VOICE_REALTIME_MODE=continuous`. An unknown value resolves to the
    // default and is logged, so a typo cannot pass for a working rollback.
    //
    // The per-connection opt-in layers ON TOP of that resolution: a browser that named a transport on
    // the connection URL gets it for THIS connection while every other connection keeps the
    // deployment's answer. The environment is still resolved first and its note still logged, so a
    // typo'd `VOICE_REALTIME_MODE` is reported even for a connection that overrode it.
    const envRelayMode = resolveVoiceRealtimeMode(process.env);
    const transportChoice = parseVoiceRealtimeTransport(input.transport);
    const relayMode = applyVoiceRealtimeTransport(envRelayMode, transportChoice);
    const relayModeNote = describeVoiceRealtimeMode(envRelayMode);
    if (relayModeNote !== null) {
        input.log?.(relayModeNote);
    }
    // Silence Tail Suppression (GOAL-044 / AC-364, decision doc §10) — DEPRECATED AND DISCONNECTED.
    // The 2026-10-14 ruling 「STS 已证实无效，取消生产调用」 retires this from the production path: the
    // assembly point NEVER hands a silence-tail seam to the proxy, on any path, for any environment, so
    // `createSilenceTailGate` (in `voice-realtime-ws-proxy.service.ts`) is unreachable from production
    // and the continuous wire forwards every captured frame exactly as it did before STS existed
    // (§10.4 S-6). The switch is still READ here, so a deployment that spelled
    // `VOICE_REALTIME_SILENCE_TAIL=1` is TOLD it changed nothing rather than being silently swallowed;
    // unset (or any value that does not spell the switch on), nothing is logged — silence means
    // "unconfigured", unchanged from before. The module, its tests and its probe docs are kept as
    // evidence that the state machine itself was correct; only the production call site is gone.
    const silenceTail = resolveSilenceTail(process.env);
    const silenceTailNote = describeSilenceTail(silenceTail);
    if (silenceTail.enabled) {
        input.log?.(
            'silence-tail: DEPRECATED and IGNORED — VOICE_REALTIME_SILENCE_TAIL no longer turns on silence ' +
                'tail suppression; the continuous wire forwards every captured frame unchanged' +
                (silenceTailNote === null ? '' : ` (${silenceTailNote})`),
        );
    }
    // The upstream turn detector (GOAL-037 / AC-325). THIS assembly-time resolution exists to REPORT
    // a refused value (out of range, or an "off" spelling) once, for both the browser socket and the
    // HTTP diagnosis route, so a typo cannot pass for a working rollback. The value the WIRE uses is
    // resolved per connection inside `createTransport` below, because only the proxy reads this
    // connection's settings file — resolving here would silently drop it (live, 2026-10-20: the log
    // said 1500 ms, the `session.update` said 800 ms).
    const turnDetection = resolveTurnDetection(process.env, input.turnDetection);
    const turnDetectionNote = describeTurnDetection(turnDetection);
    if (turnDetectionNote !== null) {
        input.log?.(turnDetectionNote);
    }
    // The per-window spend cap is resolved BELOW, after this connection's settings file has been
    // read once — the file is a source (override > environment > file > default), and resolving it
    // here would either need a second read or produce a cap from a different file revision than the
    // prompt and pack budget this connection uses.
    // THE UPLINK VAD'S PRODUCTION ARM POINT (scheme §5). Resolved at this same assembly point and built
    // ONCE PER CONNECTION, because the state machine it carries is per connection: the backend classifier
    // owns a model session that must not outlive its connection (`UplinkVadSeam`'s contract). A
    // deployment that configured nothing gets `uplinkVad === undefined` — the proxy's `=== null` fast
    // path, byte-for-byte the relay it was before this feature existed (AC1) — and no line at all, so the
    // shipped default is silent. A typo is REPORTED through `describeUplinkVad` (the shape
    // `resolveVoiceRealtimeMode` established), so an unrecognised spelling cannot pass for a working
    // switch (AC6). No `weightsPath` guessing: Silero/TEN report `unavailable` without one, and the
    // WebRTC backend needs none. The arm point is handed over as the SEAM'S CLASSIFIER — the proxy reads
    // its `state` per frame and flips it to `failed` on a backend throw (AC3).
    const uplinkVadResolution = resolveUplinkVad(process.env);
    const uplinkVadNote = describeUplinkVad(uplinkVadResolution);
    if (uplinkVadNote !== null) {
        input.log?.(uplinkVadNote);
    }
    const uplinkVadArmPoint =
        uplinkVadResolution.enabled && uplinkVadResolution.backend !== null
            ? createUplinkVadArmPoint({
                  backend: uplinkVadResolution.backend,
                  weightsPath: uplinkVadResolution.weightsPath,
                  log: input.log,
              })
            : null;

    // The closing turn and the slim `session_send`, resolved ONCE here so the prompt, the proxy's
    // tool-result wording and the transport's DECLARED closing-turn intent all read the SAME value and
    // cannot disagree about whether the model is asked to speak again. Defaults are the new behaviour
    // (2026-10-16: 18 of 38 responses on the previous hour's journals were the "OK" remark, 46% of the
    // spend); `VOICE_REALTIME_CLOSING_TURN=respond` and `VOICE_REALTIME_SLIM_SEND_TOOL=off` are the
    // rollbacks and need a restart, no browser release. A misspelt value falls back to the default AND
    // is logged, so a typo cannot pass for a rollback.
    const closingTurn = resolveVoiceRealtimeClosingTurn(process.env);
    const slimSendTool = resolveVoiceRealtimeSlimSendTool(process.env);
    for (const note of [describeVoiceRealtimeClosingTurn(closingTurn), describeVoiceRealtimeSlimSendTool(slimSendTool)]) {
        if (note !== null) {
            input.log?.(note);
        }
    }
    // THE SETTINGS FILE, READ ONCE PER CONNECTION (2026-10-20). The run-end confirmation, the
    // summary model and the announce table all come from this ONE reading, so a connection cannot
    // take one knob from a file and another from a stale second read — and the TTS cache below
    // warms the exact table the proxy's announce gate will speak. `env > file > default` is applied
    // by each consumer below; this loader only reports what the file said (`null`/`[]` = it said
    // nothing), which is what keeps the environment the escape hatch rather than a deleted knob.
    const voiceRealtimeSettings = loadVoiceRealtimeSettings({
        baseInstructions: voiceRealtimeInstructionsFor(closingTurn.closingTurn),
    });
    // THE PER-WINDOW SPEND CAP, resolved from THIS connection's ONE settings reading. The file is
    // the normal entry (`spendGuard.maxCnyPerWindow` / `.windowMs`), the environment stays the
    // escape hatch, and the HTTP diagnosis route's per-run override outranks both. The default is
    // ¥0.05/30 s and the guard is ALWAYS armed: a refused value resolves to the default and is
    // reported, so a typo cannot silently disarm it. `windowMs` travels with the cap, from the same
    // reading, so the threshold and the window can never describe two different files.
    const spendWindowLimit = resolveSpendWindowLimit(
        process.env,
        input.spendWindowLimitCny,
        voiceRealtimeSettings.spendGuard,
    );
    const spendWindowLimitNote = describeSpendWindowLimit(spendWindowLimit);
    if (spendWindowLimitNote !== null) {
        input.log?.(spendWindowLimitNote);
    }
    // THE SPEAKER OBSERVER, decided from THIS connection's reading. `observeSpeakers` is the
    // browser path's opt-in; the diagnosis route never sets it, because a scripted clip is not a
    // live speaker session. The resolution (env escape hatch > file > default) writes a `source=`
    // line per effective value to the connection's log, and `undefined` keeps the relay byte-for-byte
    // unchanged in every off/degraded state.
    const connectionLog = input.log ?? ((line: string) => console.log(line));
    const speakerTracker =
        input.observeSpeakers === true
            ? buildSpeakerTrackerSeam(voiceRealtimeSettings.speakerTracking, connectionLog)
            : undefined;
    // THE NARRATOR (GOAL-047). The announce closing turn's remark and the run-end summary are spoken
    // through one per-connection queue; `buildVoiceRealtimeNarratorWiring` hands the proxy the `attach`
    // seam and, when a producer is named, the summary producer. `null` means this deployment has no
    // narrator at all — the proxy then builds no queue and every pre-narrator criterion keeps its wire.
    //
    // THE RUN-END SUMMARY HAS TWO SOURCES, resolved in this order:
    //   · `VOICE_REALTIME_SUMMARY_MODEL` set → the side text model leaf below (a REAL producer); the
    //     variable's value names the model, the credential is the user's Live Voice DashScope key;
    //   · else the settings file's `summaryModel` → the same leaf, so the file is now the PRIMARY
    //     knob and the environment the escape hatch (`env > file > default`);
    //   · else `VOICE_REALTIME_SUMMARY_STANDIN` set → that fixed sentence (the backward-compatible
    //     arm, reported because it changes what the narrator says without a credential);
    //   · neither → no summary producer at all (the shipped state).
    const envSummaryModel = (process.env[VOICE_REALTIME_SUMMARY_MODEL_ENV] ?? '').trim();
    const summaryModel =
        envSummaryModel !== '' ? envSummaryModel : (voiceRealtimeSettings.summaryModel ?? '');
    const summaryStandin = summaryModel === '' ? resolveVoiceRealtimeSummaryStandin(process.env) : null;
    const summaryStandinNote = describeVoiceRealtimeSummaryStandin(summaryStandin);
    if (summaryStandinNote !== null) {
        input.log?.(summaryStandinNote);
    }
    if (summaryModel !== '') {
        const source = envSummaryModel !== '' ? 'the environment' : 'the settings file';
        input.log?.(
            `run-end summary: model ${summaryModel} from ${source} — the narrator asks the side text model`,
        );
    }
    // THE TTS DOWNLINK (GOAL-047 / AC-408). The narrator's text is SPEECH, not just display: every
    // sentence the queue starts is synthesized by the Qwen3-TTS leaf and streamed to the page as
    // `tts_audio`/`tts_done`/`tts_error` frames on the same socket. The credential is the user's own
    // Live Voice DashScope key (one account key for both realtime and TTS), and the voice resolves to
    // the deployment's `VOICE_REALTIME_TTS_VOICE` or the leaf's `Cherry` system voice.
    //
    // A MASKED PLACEHOLDER IS NOT A CREDENTIAL. The settings page renders a saved key as `••••••••`;
    // if that round-tripped into storage, sending it would dial with the wrong bearer. It is blanked
    // here so the leaf refuses before any request — the same reading the realtime transport's own
    // `MASKED_API_KEY` guard gives.
    //
    // THE ENDPOINT OVERRIDE IS CRITERION-ONLY, exactly like `VOICE_REALTIME_ENDPOINT`: its presence
    // is the switch as well as the address, so it also says "no real service, no real credential".
    const ttsEndpointOverride = (process.env[VOICE_REALTIME_TTS_ENDPOINT_ENV] ?? '').trim();
    const storedLiveVoiceKey = resolveRealtimeApiKey(
        readVoiceSettings(input.userId).liveVoiceDashscopeApiKey,
    );
    const liveVoiceKey = isMaskedDashscopeApiKey(storedLiveVoiceKey) ? '' : storedLiveVoiceKey;
    const ttsVoice = (process.env[VOICE_REALTIME_TTS_VOICE_ENV] ?? '').trim() || DEFAULT_VOICE_REALTIME_TTS_VOICE;
    // The side-model leaf and the stand-in are the same seam; only how the words are obtained differs.
    // A blank Live Voice key is passed through deliberately: the leaf answers `null` without dialling,
    // exactly as the stand-in path is unaffected by credentials.
    const summarizeRunEnd: VoiceRealtimeRunEndSummarizer['summarize'] | null =
        summaryModel !== ''
            ? createVoiceRealtimeRunEndSummarizer({ apiKey: liveVoiceKey, model: summaryModel }).summarize
            : summaryStandin === null
              ? null
              : async () => summaryStandin;
    // THE RUN-END ACK (2026-10-20). The transition speaks one fixed confirmation immediately, then
    // the summary follows through the same queue. `|`-separated candidates from `VOICE_REALTIME_RUN_END_ACK`
    // (the escape hatch) or the settings file's `runEndAck` (the primary knob); both blank means no
    // ack (the pre-ack wire). Independent of the summary producer above, so an ack-only deployment
    // still keeps the narrator wiring alive.
    const envRunEndAckCandidates = resolveVoiceRealtimeRunEndAckCandidates(process.env);
    const runEndAckCandidates =
        envRunEndAckCandidates.length > 0 ? envRunEndAckCandidates : voiceRealtimeSettings.runEndAck;
    if (runEndAckCandidates.length > 0) {
        const source = envRunEndAckCandidates.length > 0 ? 'the environment' : 'the settings file';
        input.log?.(`run-end ack: ${runEndAckCandidates.length} candidate(s) from ${source}`);
    }
    const narratorWiring = buildVoiceRealtimeNarratorWiring({
        closingTurn: closingTurn.closingTurn,
        summarizeRunEnd,
        runEndAck: runEndAckCandidates,
    });
    // THE LOCAL TTS SWITCH (2026-10-19). When `VOICE_REALTIME_TTS_LOCAL` is set, the narrator
    // synthesizes through the bundled Kokoro model (`sherpa-onnx-node`) instead of the DashScope
    // cloud. A local sentence is ~0.1 s, so this path needs no pre-synthesis cache — the announce
    // phrases and the model's own reply are spoken on the spot. Unset (the shipped state) keeps the
    // cloud leaf and its cache.
    const ttsLocalEnabled = (process.env[VOICE_REALTIME_TTS_LOCAL_ENV] ?? '').trim() !== '';
    const ttsLocalDir = resolveLocalTtsModelDir({ envDir: process.env[VOICE_REALTIME_TTS_LOCAL_DIR_ENV], homeDir: os.homedir() });
    const ttsLocalSid = parseLocalTtsSid(process.env[VOICE_REALTIME_TTS_LOCAL_SID_ENV]);
    if (ttsLocalEnabled) {
        input.log?.(`narrator TTS: local Kokoro (dir=${ttsLocalDir}, sid=${ttsLocalSid})`);
    }
    // THE ANNOUNCE PHRASE CACHE (2026-10-19). The announce closing turn no longer speaks the model's
    // own wording; it speaks one of a fixed short table (see `voice-realtime-announce-phrases.ts`),
    // and this per-connection cache pre-synthesizes the whole table as soon as the credential is
    // known. A cached sentence then costs zero synthesis requests when it is announced. An unwarmed
    // or failed entry simply falls back to the on-the-spot path, so the cache adds no failure mode.
    //
    // THE TABLE COMES FROM THE SETTINGS FILE (2026-10-20), not from the compiled-in constant: this is
    // the SAME reading taken at the top of this assembly (one file read per connection), so a
    // deployment's `announcePhrases` override is both what is spoken and what is warmed. Reading it
    // here rather than importing the default table is what keeps the two legs from drifting apart.
    const announcePhrases = voiceRealtimeSettings.announcePhrases;
    const ttsCache =
        narratorWiring === null || ttsLocalEnabled
            ? null
            : createVoiceRealtimeTtsCache({
                  options: {
                      apiKey: ttsEndpointOverride === '' ? liveVoiceKey : 'voice-realtime-tts-standin',
                      voice: ttsVoice,
                      ...(ttsEndpointOverride === '' ? {} : { baseUrl: ttsEndpointOverride }),
                  },
                  phrases: announcePhrases,
                  log: input.log,
              });
    if (ttsCache !== null && closingTurn.closingTurn === 'announce') {
        // Fire and forget: the connection must not wait for synthesis, and a failed phrase is
        // re-synthesized on the spot when it is actually announced.
        void ttsCache.warm();
    }
    const localTtsSeam =
        narratorWiring === null || !ttsLocalEnabled
            ? null
            : createLocalVoiceRealtimeTtsSeam({ modelDir: ttsLocalDir, sid: ttsLocalSid });
    // The TTS seam rides the SAME narrator wiring object the proxy reads. A silent deployment
    // (`null` here) synthesizes nothing at all — the pre-narrator, pre-TTS wire is unchanged.
    const narratorWiringWithTts =
        narratorWiring === null || (ttsCache === null && localTtsSeam === null)
            ? null
            : {
                  ...narratorWiring,
                  narrator: {
                      ...narratorWiring.narrator,
                      tts:
                          localTtsSeam ??
                          ({
                              speak: (utterance, downlink) => ttsCache!.speak(utterance, downlink),
                          } satisfies VoiceRealtimeNarratorTtsSeam),
                  },
              };
    // THE OMISSION-FILL PRODUCER (GOAL-046). Delivery is no longer gated on the model choosing to
    // call `session_send`: the proxy registers every final transcription and delivers the endpoint's
    // own words only when the model's executed messages do not carry them (rule v2). The rule's
    // parameters live in `experiments/voice-relay-qb/omission-fill-params.json`, the same file the
    // replay gate reads; no deployment switch is offered, because "did the model answer for this
    // sentence" is not an arm to A/B — it is the defect the rule closes.

    // The provenance cell behind `session_status` (SPEC §6.3/§8.2): the LAST aggregator reading the
    // S-A status line was rendered from, captured as the proxy publishes it. A `session_status` call
    // answers from THIS reading, so the tool's `statusSeq` is provably the injected line's own — one
    // source, not a second computation of the same thing. Declared per call here, so each connection
    // closes over its own cell and two sessions can never read each other's plane.
    let latestExecStatus: Parameters<NonNullable<VoiceRealtimeProxySeams['onExecStatus']>>[0] | null = null;

    return {
        // THE ONE SETTINGS READING FOR THIS CONNECTION. The spend guard above was resolved from it,
        // and the proxy reads the pack budget and the prompt from this same object instead of
        // loading the file a second time — so an edit landing between two reads cannot give one
        // connection two different file revisions.
        settings: voiceRealtimeSettings,
        // Whether this connection answers the browser's `hello` with `ready{protocol:'segmented-v1'}`.
        // Declared by default; `continuous` restores the pre-P4 wire without a browser release.
        segmentedRelay: relayMode.mode === 'segmented',
        // Carried through so the handshake branch can tell the two silences apart in the log: this
        // connection asked for continuous, vs. the deployment turned the relay off. Absent for a
        // connection that asked for nothing, which is byte-identical to before this seam existed.
        ...(transportChoice === null ? {} : { transport: transportChoice }),
        createTransport: (reportError, settingsTurnDetection) =>
            createDashscopeTransport({
                endpoint: upstreamEndpoint,
                onError: reportError,
                observer: input.observe,
                // The SAME sink the journal writes to, so the outbound audio heartbeat lands on one
                // clock with the browser-side `from-browser audio frames=` line. Without it nothing
                // on disk says WHEN audio crossed the server→upstream wire, which is what left a
                // 118 s upstream silence unattributable on 2026-10-12.
                log: input.log,
                // THE DETECTOR'S PARAMETERS TRAVEL AS SESSION DEFAULTS, not as a new transport option:
                // the transport spreads these into every `session.update`, so the resolved value lands
                // on the wire through the ONE path that already carried the hard-coded literal. Only
                // `turn_detection` is replaced — the formats, modalities and voice stay the transport's
                // own defaults, so this cannot drift from them.
                //
                // RESOLVED PER CONNECTION, WITH THE SETTINGS FILE THE PROXY READ. The proxy hands the
                // file's validated `turnDetection` through the seam; resolving here (rather than at
                // assembly time, before the proxy has read the file) is what keeps precedence
                // override > environment > file > shipped default. Without the third argument the
                // file's value stopped at the local gate/log and the frame kept the shipped 800 ms
                // (live, 2026-10-20).
                sessionDefaults: {
                    ...DEFAULT_SESSION_DEFAULTS,
                    turn_detection: resolveTurnDetection(
                        process.env,
                        input.turnDetection,
                        settingsTurnDetection ?? {},
                    ).turnDetection,
                },
                // A connection is ended when it spends more than the resolved cap in its resolved
                // window. The default is ¥0.05/30 s (`DEFAULT_SPEND_WINDOW_LIMIT_CNY`), overridable
                // through the settings file (`spendGuard`) and `VOICE_REALTIME_MAX_CNY_PER_30S`; a
                // refused value is reported but leaves the default armed. It is a RATE limit, not a
                // cost line: the observed 30 s windows have p90 ¥0.0376 / p99 ¥0.0654, so ¥0.05
                // leaves ~96% of normal connections untouched, while the recorded runaway loop
                // (≈¥0.49/min) crosses it several times over. There is deliberately no default cap
                // on a connection's TOTAL or length — using Live Voice for an hour is normal use.
                // `VOICE_REALTIME_MAX_CNY_PER_CONNECTION` can still impose a total, and it is the
                // only thing that puts `maxCnyTotal` here.
                spendGuard: {
                    windowMs: spendWindowLimit.windowMs,
                    maxCnyPerWindow: spendWindowLimit.maxCnyPerWindow,
                    ...(process.env.VOICE_REALTIME_MAX_CNY_PER_CONNECTION
                        ? { maxCnyTotal: Number(process.env.VOICE_REALTIME_MAX_CNY_PER_CONNECTION) }
                        : {}),
                },
                // The model's one-line remark after a delivered `session_send` is OFF by default
                // (`VOICE_REALTIME_CLOSING_TURN`, resolved above). It was tried on 2026-10-10 and reverted
                // the same day: with the spoken request removed but the tool result and the prompt still
                // saying "Reply with the single word OK", the model owed a reply and spent the NEXT
                // utterance's response on it — "No response requested." in text, 3 of 5 spoken
                // instructions never relayed. The two requests now move together (the proxy's result
                // wording and `voiceRealtimeInstructionsFor`, both driven by `closingTurn.closingTurn`),
                // and the transport resumes the turn regardless: a `function_call_output` without a
                // `response.create` leaves the turn unconsumed upstream, and eight of those fill the
                // endpoint's queue until the ninth user turn is refused (`Turn queue overflow:
                // capacity=8`, 2026-10-18). So `false` here means "ask for silence", never "skip the
                // resume". Replayed on 2026-10-15/16 through this transport and bridge over ten whole
                // sessions and windows (`experiments/voice-realtime-closing-turn`): no stop missed, no
                // unit lost that the closing turn had delivered, at 46–50% of its cost. `respond`
                // restores the spoken wire. `announce` expects the model to speak its one-sentence
                // "starting" report, so the intent is set for it the same way; the frame itself is
                // protocol traffic either way.
                respondToToolOutputs:
                  closingTurn.closingTurn === 'respond' || closingTurn.closingTurn === 'announce',
                // The SAME DashScope key the one-shot `dashscope-omni` path uses: the user's saved
                // setting first, the deployment's environment variable as the fallback. Realtime
                // used to read only the environment, so a user who saved a key on the settings page
                // heard the browser recognise their speech but got no Live Voice connection. Two
                // empty keys still reach the transport as `''`, where its `MISSING_API_KEY` guard
                // reports the missing credential instead of dialling with a blank bearer header.
                apiKey: resolveRealtimeApiKey(readVoiceSettings(input.userId).liveVoiceDashscopeApiKey),
                // THE ADOPTED MODEL REQUIRES AN EXPLICIT VOICE. Left unset, the
                // endpoint falls back to its own default (`Chelsie`) and rejects
                // the session the moment a response is created:
                //   <400> InternalError.Algo.InvalidParameter: Voice 'Chelsie' is not supported.
                // Omitting this is silent at `session.update` time — the session is
                // accepted, the user's audio is even transcribed — and only fails
                // when the model tries to answer, which reads as "it hears me but
                // never replies" until the socket drops.
                voice: DEFAULT_DASHSCOPE_REALTIME_VOICE,
                // The transport refuses to dial the REAL endpoint without a
                // credential, and that guard is load-bearing. A stand-in holds
                // no credential, so the criterion supplies the socket factory
                // the guard stands in for — the seam the transport exposes for
                // exactly this — and every shipped path supplies none.
                ...(upstreamEndpoint === undefined
                    ? {}
                    : {
                          socketFactory: (target: string, headers: Record<string, string>) =>
                              new WebSocketClient(target, {
                                  headers,
                              }) as unknown as DashscopeSocket,
                      }),
            }),
        createExecutor: ({ boundSessionId: bound }) => {
            const executor = createVoiceRealtimeLiveExecutor({
                boundSessionId: bound,
                caller: { userId: input.userId, scopes: VOICE_REALTIME_CALLER_SCOPES },
                visibleContext: mcpUiVisibleContextDeps,
                readTools: mcpReadToolDeps,
                runGet: mcpRunGetDeps,
                approvals: mcpApprovalsDeps,
                sessionBackground: mcpSessionBackgroundDeps,
                sessionSend: mcpSessionSendDeps,
                // The SAME abort verb the MCP gateway's own `session_interrupt` reaches
                // (built just below from the one `chatControl`), so a spoken stop and a
                // browser stop button are one path, not two.
                sessionInterrupt: buildSessionInterruptDeps({ control: chatControl }),
                // `session_status`'s window onto the execution plane: the SAME aggregator reading the
                // injected status line came from (captured above by `onExecStatus`), never a live
                // re-read — SPEC §6.3's "同一份状态" and §8.2's single-source rule. `reading()` is
                // `null` until the proxy has injected a line, which the tool reports as the idle plane.
                sessionStatus: { reading: () => latestExecStatus },
                onSessionRefusal: (refusal) => {
                    // A refusal is not a crash: the model named another session
                    // and the executor held the line. Logged so the operator can
                    // see the attempt rather than only its absence.
                    console.log('[voice-realtime] refused a send for another session', JSON.stringify(refusal));
                },
            });
            if (!input.dryRun) {
                return executor;
            }
            // A diagnosis must not inject a message into a real conversation: the
            // spoken send is recorded and answered with a stand-in result, every
            // other tool stays real (they only read).
            return {
                ...executor,
                session_send: async (args: Record<string, unknown>) => ({
                    runId: 'dry-run',
                    queued: false,
                    queuedMessageUuid: null,
                    source: 'dry-run',
                    blockedBy: null,
                    dryRun: true,
                    wouldSend: args,
                }),
                // Neither may a diagnosis abort a real run — a stop word in a
                // scripted clip is recorded, not carried out.
                session_interrupt: async (args: Record<string, unknown>) => ({
                    aborted: false,
                    dryRun: true,
                    wouldInterrupt: args,
                }),
            };
        },
        instructions: voiceRealtimeInstructionsFor(closingTurn.closingTurn),
        closingTurn: closingTurn.closingTurn,
        slimSendTool: slimSendTool.slim,
        // The narrator's queue handoff and, when this deployment named one, its run-end summary
        // producer. Absent entirely when neither exists, so the proxy's `narrator === undefined` branch
        // — the pre-narrator wire — is what a default deployment still gets.
        ...(narratorWiringWithTts === null ? {} : narratorWiringWithTts),
        log: input.log,
        // Publish each injected status line's aggregator reading into the per-connection cell the
        // `session_status` tool reads (SPEC §6.3/§8.2). This is the ONLY writer of `latestExecStatus`,
        // so the tool and the line can never disagree: they are one reading, handed out twice.
        onExecStatus: (reading) => {
            latestExecStatus = reading;
        },
        // The bound session's OWN queue, read from the host that holds it (SPEC §18.1 F-3). The relay
        // cannot count this itself — the CLI drains at a turn boundary nothing tells the relay about —
        // so every depth it reports is reconciled against this reading. Resolved through the same
        // runtime gateway every resident control verb uses; `null` (a per-run session, a host that is
        // gone, an unknown provider) is the honest "unknown depth" the line degrades to, never a zero.
        hostQueueReading: (sessionId) => {
            const provider = sessionsDb.getSessionById(sessionId)?.provider;
            if (typeof provider !== 'string' || provider === '') {
                return null;
            }
            return providerRuntimeService.pendingQueuedInputs(provider as LLMProvider, sessionId);
        },
        // WHICH OF THE BOUND SESSION'S SENTENCES THE RUN HAS ALREADY TAKEN UP (SPEC §18.3 R-4.3 /
        // §18.4 G2, GOAL-041 AC-343). The interrupt fence joins the host's own `command_lifecycle`
        // `started` reading back to the utterance each delivered command carried, so a stop the model
        // asks for a sentence the current run already contains is answered `covered` instead of
        // aborting the very turn answering it — the repeated-interrupt churn §0.3 D-7 forbids.
        //
        // The SIBLING of `hostQueueReading` above, resolved the same way and for the same reason: the
        // dequeued set is the resident process's own account of itself (a per-run session has no
        // `command_lifecycle` to read), never ids the proxy inferred from the messages it sent.
        // `null` — a per-run session, a host that is gone, an unknown provider, a driver with no
        // lifecycle record — degrades the fence to its idempotent half, which is honest; an empty
        // list stays a real reading (`started: []`) and is NOT collapsed into the same `null`.
        hostCommandLifecycle: (sessionId) => {
            const provider = sessionsDb.getSessionById(sessionId)?.provider;
            if (typeof provider !== 'string' || provider === '') {
                return null;
            }
            const started = providerRuntimeService.startedQueuedCommands(provider as LLMProvider, sessionId);
            return started === null ? null : { started };
        },
        // WHICH TOOL THE RUN IS EXECUTING, for the stop's aftermath (SPEC §0.3 D-8 / §18.5,
        // GOAL-041 AC-344). The proxy's own state knows the messages it sent, never the `tool_use`
        // the CLI took up, so the reading comes from the process-wide activity store's turn — the
        // same record the chat UI's activity protocol serves and the same one `run_get` reads its
        // `phase`/`toolName` from. `phase: 'tool'` is the ONLY state in which a tool is in flight;
        // every other phase answers `inFlightTool: null`, and so does a session the store holds no
        // snapshot for. `null` is the honest "cannot read it" the note's tool-free form covers —
        // never a guess, and never a stale tool name carried over from some earlier reading.
        hostRunActivity: (sessionId) => {
            const snapshot = activityStore.snapshot(sessionId);
            // THE HOST'S OWN ROUNDS DECIDE "BUSY" WHEN THEY CAN (2026-10-14 evening reading). The
            // activity store's turn phase is a REDUCTION of stream traffic — no "turn began" signal, so
            // it leaves `idle` only on the first `thinking_tokens`/text/`tool_use` and returns there
            // after a `tool_result` — which let the relay release its ONE held message mid-turn four
            // times, dropping the words into the CLI's own queue (the defect this seam's `busy` half
            // exists to close). The resident driver's `rounds` FIFO is the same process's own account
            // of an armed turn, so it is asked FIRST; the phase reduction is kept only for the sessions
            // no resident driver hosts (`null` — debug-agent, a per-run session), which leaves those
            // paths byte-identical to before. `inFlightTool` is unchanged: it is always the activity
            // store's half.
            const provider = sessionsDb.getSessionById(sessionId)?.provider;
            const roundsBusy =
                typeof provider === 'string' && provider !== ''
                    ? providerRuntimeService.runInFlight(provider as LLMProvider, sessionId)
                    : null;
            return composeHostRunActivityReading({
                roundsBusy,
                turn: snapshot === null ? null : { phase: snapshot.turn.phase, toolName: snapshot.turn.toolName },
            });
        },
        // One spoken thought is one message: relayed pieces within this quiet window are joined.
        coalesceMs: VOICE_REALTIME_COALESCE_MS,
        // SPEC §C3: the connection runs over one active session plus a pre-warmed standby,
        // and switches to the standby after this much idle. The switch costs the user nothing
        // because the standby is already open — P0a-S2 measured the session open at
        // p50=259ms p90=736ms, which is exactly the latency a warm standby hides.
        //
        // `VOICE_REALTIME_IDLE_ROTATE_MS` is the switch, read here because the seams are the
        // ONE construction both the browser socket and the HTTP diagnosis route share, and
        // neither of their inputs carries a pool threshold. Unset means no pool.
        ...(idleRotateMs === null ? {} : { upstreamPool: { idleRotateMs } }),
        // The uplink capture is per connection and built by the caller; the seams only carry it through.
        // Absent (the diagnosis route, a capture that is off) leaves `seams.audioCapture` undefined, and
        // the proxy's every capture call is `?.`-guarded — the branch is byte-identical to before.
        ...(input.audioCapture === undefined ? {} : { audioCapture: input.audioCapture }),
        // The speaker tracker's read-only observer, or absent. Absent is the shipped state AND every
        // degraded state (no shadow request, a refused settings block, model still loading, model
        // load failed): the proxy then never allocates an accumulator and the audio branch is the
        // one it always was (AC6).
        ...(speakerTracker === undefined ? {} : { speakerTracker }),
        // The uplink VAD's per-frame speech gate, or absent. ABSENT is the shipped state and the one that
        // matters: `uplinkVad === undefined` leaves the proxy's continuous branch on its pre-feature
        // `=== null` fast path, so a deployment that named no backend forwards every captured frame
        // exactly as it did before this feature existed. Present only when the environment asked for a
        // backend (see `resolveUplinkVad` above), and then the arm point IS the classifier the proxy's
        // gate consults.
        ...(uplinkVadArmPoint === null ? {} : { uplinkVad: { classifier: uplinkVadArmPoint } }),
    };
};

/**
 * The pool's idle threshold for this deployment, from {@link VOICE_REALTIME_IDLE_ROTATE_MS_ENV} —
 * or `null` for "no pool at all", which is what a deployment that says nothing gets.
 *
 * WHY OFF UNTIL ASKED FOR, when the SPEC's default threshold is 90 s anyway. Because a standby
 * is a SECOND upstream connection, and a second connection is observable: the e2e specs host
 * their own stand-in upstream and assert exact connection counts — `voice-realtime-composer-embedded.spec.ts`
 * requires that "a retry dials the upstream exactly once". Turning a pool on under them would
 * add one connection per pool and red those specs for a behaviour no deployment asked for yet.
 * So the capability lands switchable, and turning it on is a deployment's explicit choice:
 * `VOICE_REALTIME_IDLE_ROTATE_MS=<ms>` gives the pool that threshold, and the SPEC's 90 000 is
 * what a deployment names to adopt it as written.
 */
function resolveIdleRotateMs(): number | null {
    const raw = process.env[VOICE_REALTIME_IDLE_ROTATE_MS_ENV];
    if (raw === undefined || raw.trim() === '') {
        return null;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || Math.trunc(parsed) <= 0) {
        // `0` (or nonsense) is the escape hatch: exactly one session, the pre-C3 behaviour.
        return null;
    }
    return Math.trunc(parsed);
}

/**
 * The local Kokoro speaker id, parsed from the environment, or the first Chinese female voice.
 *
 * A non-blank, non-negative integer wins; anything else falls back to the default rather than
 * passing a fractional or negative sid to the synthesizer, which would fail in a way the narrator
 * cannot attribute. Consumed by the TTS assembly in `handleVoiceRealtimeConnection`.
 */
function parseLocalTtsSid(raw: string | undefined): number {
    const trimmed = (raw ?? '').trim();
    if (trimmed === '') return VOICE_REALTIME_TTS_LOCAL_DEFAULT_SID;
    const parsed = Number(trimmed);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : VOICE_REALTIME_TTS_LOCAL_DEFAULT_SID;
}

// The `/voice-realtime` handler (GOAL-031 / AC-312). The browser opens this path
// with the session it is looking at; the handler dials the real DashScope
// transport (credentials stay here, never in the browser) and hands the
// connection the same MCP services a direct call would use. `boundSessionId` is
// the ONLY session a voice `session_send` can reach — the executor refuses a
// call naming any other, so "the currently open session" is structural rather
// than a policy the UI has to enforce.
    return {
        buildVoiceRealtimeSeams,
        voiceRealtimeLogStore,
        voiceRealtimeCaptureDirectory,
        voiceRealtimeCaptureMaxBytes,
        voiceRealtimeCaptureMode,
    };
}

/** The store/assembly surface the handler and the diagnosis route consume. */
export type VoiceRealtimeSeamsWiring = ReturnType<typeof createVoiceRealtimeSeamsWiring>;
