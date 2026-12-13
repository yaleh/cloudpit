import { randomUUID } from 'crypto';
import type { WebSocket } from 'ws';

import type { AuthenticatedWebSocketRequest } from '@/shared/types.js';
import {
    applyVoiceRealtimeTransport,
    createVoiceRealtimeCaptureRecorder,
    createVoiceRealtimeCaptureStore,
    createVoiceRealtimeRecorder,
    handleVoiceRealtimeConnection,
    parseVoiceRealtimeTransport,
    resolveVoiceRealtimeMode,
    VOICE_REALTIME_TRANSPORT_PARAM,
} from './modules/voice-realtime/index.js';

import type { VoiceRealtimeSeamsWiring } from './voice-realtime-seams-wiring.js';

/**
 * The `/voice-realtime` connection handler, moved out of `server/index.ts`.
 *
 * The handler is the browser-facing half of the same assembly the HTTP
 * diagnosis route drives; it takes that assembly whole so the two cannot drift
 * into different transports, voices or executors.
 */
export function createVoiceRealtimeHandler(input: { seams: VoiceRealtimeSeamsWiring }) {
    const {
        buildVoiceRealtimeSeams,
        voiceRealtimeLogStore,
        voiceRealtimeCaptureDirectory,
        voiceRealtimeCaptureMaxBytes,
        voiceRealtimeCaptureMode,
    } = input.seams;

    // The `/voice-realtime` handler (GOAL-031 / AC-312). The browser opens this path
    // with the session it is looking at; the handler dials the real DashScope
    // transport (credentials stay here, never in the browser) and hands the
    // connection the same MCP services a direct call would use. `boundSessionId` is
    // the ONLY session a voice `session_send` can reach — the executor refuses a
    // call naming any other, so "the currently open session" is structural rather
    // than a policy the UI has to enforce.
const voiceRealtime = (ws: WebSocket, request: AuthenticatedWebSocketRequest): void => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const boundSessionId = url.searchParams.get('session');
    if (!boundSessionId) {
        ws.close();
        return;
    }
    // THIS connection's transport opt-in, as the browser named it (`?transport=continuous`). Read here,
    // once, so the same choice decides the seams AND the journal's own mode cell — a connection whose
    // recorder said `segmented` while the relay ran continuous would be the kind of stale reading this
    // journal exists to prevent.
    const transportChoice = parseVoiceRealtimeTransport(url.searchParams.get(VOICE_REALTIME_TRANSPORT_PARAM));

    // The browser already authenticated the upgrade with its own JWT, so the
    // connection acts with the user's own authority. The scopes are the full
    // first-party vocabulary the gateway's tools check against.
    const userId = Number(request.user?.userId ?? request.user?.id ?? 0);

    // Always-on upstream log: what the endpoint said, one line each, audio and interim
    // deltas left out. "It heard me but nothing happened" used to leave no server-side
    // trace at all; this is that trace.
    //
    // AS OF the relay journal it is also the on-disk trace: the recorder tees every line the proxy
    // emits — and every frame the transport observes — into this connection's journal, so the
    // readings that used to require grepping the launcher's stdout redirect (per-response tokens with
    // the text/audio split, each segment, each `session_send`'s latency) are a file an operator can
    // open. The `log`/`observe` seams are the proxy's OWN, unchanged: what changed is who receives
    // them.
    //
    // The recorder also owns the running totals and prints the SAME usage line this handler used to
    // print itself — one accumulator, so the journal's `usage` entry and the stdout line cannot
    // disagree.
    const tag = boundSessionId.slice(0, 8);
    // ONE id per connection, minted once here: the journal's file name AND the capture's file name
    // derive from this same value, so a connection's two on-disk records name one connection by
    // construction rather than by two files happening to agree.
    const connectionId = randomUUID();
    const recorder = createVoiceRealtimeRecorder({
        store: voiceRealtimeLogStore,
        connectionId,
        sessionId: boundSessionId,
        tag,
        mode: applyVoiceRealtimeTransport(resolveVoiceRealtimeMode(process.env), transportChoice).mode,
    });
    // THIS connection's uplink capture, over the directory and ceiling resolved at the assembly point.
    // Built unconditionally; whether a byte is written is the recorder's `enabled`, resolved once from
    // the environment — an OFF recorder is a no-op that never reaches the store, so no directory and no
    // file can appear for a deployment that left the switch off.
    const captureRecorder = createVoiceRealtimeCaptureRecorder({
        store: createVoiceRealtimeCaptureStore({
            directory: voiceRealtimeCaptureDirectory,
            connectionId,
            maxBytes: voiceRealtimeCaptureMaxBytes,
        }),
        connectionId,
        enabled: voiceRealtimeCaptureMode.enabled,
    });
    handleVoiceRealtimeConnection(
        ws,
        boundSessionId,
        buildVoiceRealtimeSeams({
            userId,
            dryRun: false,
            log: recorder.log,
            transport: transportChoice,
            // BOTH recorders observe the SAME wire: the journal's tee is unchanged, and the capture reads
            // the endpoint's judgement events (`speech_started` / `.speech_stopped` / `.committed`) off
            // the identical stream. One clock, one id, so the audio's offsets and the journal's lines are
            // measured against the same origin.
            observe: (observation) => {
                recorder.observe(observation);
                captureRecorder.observe(observation);
            },
            audioCapture: captureRecorder,
            // THE SHADOW SPEAKER OBSERVER, per connection. This is the live browser path, so it
            // opts in; the seam is `undefined` in every state except "shadow resolved AND the model
            // for that path is ready", which is exactly the condition under which the proxy's
            // read-only branch exists at all.
            observeSpeakers: true,
        }),
    );
};
    return { voiceRealtime };
}

/** The handler shape `createWebSocketServer` takes. */
export type VoiceRealtimeHandler = ReturnType<typeof createVoiceRealtimeHandler>;
