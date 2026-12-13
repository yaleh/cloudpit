/**
 * React-free owner of one Live Voice connection.
 *
 * The connection state machine (phase, capture, socket frames, deliveries,
 * narrator playback and reconnect bookkeeping) lives here, on the shared hook
 * runtime; `useVoiceRealtimeSession` is the React binding that supplies the
 * auth token and subscribes one pane to the snapshot.
 *
 * The cohesive halves are composed from sibling modules so this file stays the
 * orchestration: `voiceRealtimeSegmentController` (VAD/segment relay),
 * `voiceRealtimeTtsController` + `voiceRealtimeNarratorStreamController`
 * (narrator playback), `voiceRealtimeCaptionController` and
 * `voiceRealtimeDeliveryController` (row/delivery algebra),
 * `voiceRealtimeSignalController` (remaining frames + failures),
 * `voiceRealtimeConnectionController` (socket lifecycle) and
 * `voiceRealtimeCaptureController` / `voiceRealtimeLifecycleController`.
 *
 * Command -> write path (one entry per slot a command writes):
 *   start / startWithFile / connect -> phase, captureReady, connectedAt, error*, socket refs
 *   mute / unmute -> phase, captureReady
 *   end -> every connection-scoped slot (phase, captions, deliveries, queue readings)
 *   socket frames -> one handler branch per frame type; each writes only its own slots
 *   reconnect timer -> reconnecting, then `connect` (same write path as start)
 */
import {
  createControllerRuntime,
  type ControllerRuntime,
  type MutableRef,
  type ReactFreeHooks,
} from '@/shared/hooks/hookRuntime';
import {
  fileAudioSource,
  microphoneAudioSource,
  pacedFileAudioSource,
  type PacedAudioSourceOptions,
  type VoiceRealtimeAudioFrame,
  type VoiceRealtimeAudioSource,
} from '@/modules/chat-voice/voice-realtime/audioSource';
import {
  contextFrame,
  declaresSegmentedRelay,
  SEGMENTED_RELAY_PROTOCOL,
} from '@/modules/chat-voice/voice-realtime/voiceRealtimeProtocol';
import { buildVoiceContextPack } from '@/modules/chat-voice/utils/voice/voiceContextPack';
import type { LiveSegmenter } from '@/modules/chat-voice/utils/voice/voiceLiveSegmenter';
import {
  playVoiceAttentionCue,
  playVoiceEnterCue,
} from '@/modules/chat-voice/voice-realtime/soundCue';
import type { NarratorStream } from '@/modules/chat-voice/voice-realtime/narratorWav';
import { voiceRealtimeSocketUrl } from '@/shared/api';
import { readVoiceRuntimeConfig } from '@/shared/voice/voiceRuntimeConfig';
import type { ChatMessage, VoiceRealtimeSegmentOutcome } from '@/shared/types';
import type {
  VoiceRealtimeCaption,
  VoiceRealtimeDelivery,
} from '@/modules/chat-voice/voice-realtime/voiceRealtimeCaptionTypes';
import type { StreamingVad } from '@/shared/voice/voiceEndpoint';

import {
  VOICE_CONTEXT_RESEND_DEBOUNCE_MS,
  voiceLog,
  type NarratorPlaying,
  type NarratorTtsBuffer,
  type ServerFrame,
} from '@/modules/chat-voice/voice-realtime/voiceRealtimeWireTypes';
import type {
  VoiceRealtimePhase,
  VoiceRealtimeRefusal,
  VoiceRealtimeSession,
  VoiceRealtimeStopped,
} from '@/modules/chat-voice/voice-realtime/voiceRealtimeSessionTypes';
import { createVoiceSegmentation } from '@/modules/chat-voice/voice-realtime/voiceRealtimeSegmentController';
import { createNarratorTts, stopNarratorPlayback } from '@/modules/chat-voice/voice-realtime/voiceRealtimeTtsController';
import { createVoiceCaptionHandlers } from '@/modules/chat-voice/voice-realtime/voiceRealtimeCaptionController';
import { createVoiceDeliveryHandlers } from '@/modules/chat-voice/voice-realtime/voiceRealtimeDeliveryController';
import { createVoiceSignalHandlers } from '@/modules/chat-voice/voice-realtime/voiceRealtimeSignalController';
import { createVoiceSocketWiring } from '@/modules/chat-voice/voice-realtime/voiceRealtimeConnectionController';
import { createBeginCapture } from '@/modules/chat-voice/voice-realtime/voiceRealtimeCaptureController';
import { teardownVoiceConnection } from '@/modules/chat-voice/voice-realtime/voiceRealtimeLifecycleController';

export type {
  VoiceRealtimeCaption,
  VoiceRealtimeDelivery,
} from '@/modules/chat-voice/voice-realtime/voiceRealtimeCaptionTypes';
export type {
  VoiceRealtimePhase,
  VoiceRealtimeRefusal,
  VoiceRealtimeSession,
  VoiceRealtimeStopped,
} from '@/modules/chat-voice/voice-realtime/voiceRealtimeSessionTypes';

/**
 * Owns one Live Voice connection: the `/voice-realtime` socket and the
 * continuous audio capture that feeds it.
 */
export type VoiceRealtimeControllerInputs = {
  sessionId: string | null;
  token: string | null;
  onSent?: (() => void) | undefined;
  /** The conversation the C2 context pack is built from (read through a ref; see the body). */
  contextMessages?: readonly ChatMessage[] | undefined;
};

function voiceRealtimeBody(
  hooks: ReactFreeHooks,
  inputs: VoiceRealtimeControllerInputs,
): VoiceRealtimeSession {
  const { sessionId, token, onSent, contextMessages } = inputs;
  const [phase, setPhase] = hooks.useState<VoiceRealtimePhase>('idle');
  const [captureReady, setCaptureReady] = hooks.useState(false);
  const captureReadyRef = hooks.useRef(false);
  const [error, setError] = hooks.useState<string | null>(null);
  const [errorCode, setErrorCode] = hooks.useState<string | null>(null);
  const fail = hooks.useCallback((message: string, code: string | null) => {
    setError(message);
    setErrorCode(code);
  }, []);
  const [unansweredSeconds, setUnansweredSeconds] = hooks.useState<number | null>(null);
  const [heardNotForwarded, setHeardNotForwarded] = hooks.useState(false);
  const [captions, setCaptions] = hooks.useState<VoiceRealtimeCaption[]>([]);
  const [connectedAt, setConnectedAt] = hooks.useState<number | null>(null);
  const [disconnected, setDisconnected] = hooks.useState(false);
  const [reconnecting, setReconnecting] = hooks.useState<{ attempt: number; of: number } | null>(null);
  const reconnectTimerRef = hooks.useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = hooks.useRef(0);
  const reconnectableRef = hooks.useRef(false);
  const serverEndedRef = hooks.useRef(false);
  const connectRef = hooks.useRef<(source: VoiceRealtimeAudioSource, options: { reconnectable: boolean; reconnect?: boolean }) => void>(
    () => undefined,
  );
  const cancelReconnect = hooks.useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    reconnectAttemptRef.current = 0;
    setReconnecting(null);
  }, []);
  const [micSuspended, setMicSuspended] = hooks.useState(false);
  const levelRef = hooks.useRef(0);
  const sessionStartedRef = hooks.useRef(false);
  const enterCuedRef = hooks.useRef(false);
  const attentionCuedRef = hooks.useRef(false);
  const ringEnterCueOnce = hooks.useCallback(() => {
    if (enterCuedRef.current) return;
    enterCuedRef.current = true;
    playVoiceEnterCue();
  }, []);
  const ringAttentionCueOnce = hooks.useCallback(() => {
    if (attentionCuedRef.current) return;
    attentionCuedRef.current = true;
    playVoiceAttentionCue();
  }, []);
  const [deliveries, setDeliveries] = hooks.useState<VoiceRealtimeDelivery[]>([]);
  const [closedUnshown, setClosedUnshown] = hooks.useState(0);
  const [unrecognizedSeqs, setUnrecognizedSeqs] = hooks.useState<readonly number[]>([]);
  const unrecognizedRef = hooks.useRef<number[]>([]);
  const [segmentOutcomes, setSegmentOutcomes] = hooks.useState<readonly VoiceRealtimeSegmentOutcome[]>([]);
  const segmentOutcomesRef = hooks.useRef<VoiceRealtimeSegmentOutcome[]>([]);
  const transcriptDeadlinesRef = hooks.useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const [delivering, setDelivering] = hooks.useState(false);
  const [queuedDepth, setQueuedDepth] = hooks.useState(0);
  const [queuedBytes, setQueuedBytes] = hooks.useState(0);
  const [pendingMessage, setPendingMessage] = hooks.useState('');
  const [undelivered, setUndelivered] = hooks.useState<readonly string[]>([]);
  const [refusal, setRefusal] = hooks.useState<VoiceRealtimeRefusal | null>(null);
  const [stopped, setStopped] = hooks.useState<VoiceRealtimeStopped | null>(null);
  const captionsRef = hooks.useRef<VoiceRealtimeCaption[]>([]);
  const attributedRef = hooks.useRef<Set<string>>(new Set());
  const priorDeliveryWindowRef = hooks.useRef<Set<string>>(new Set());
  const deliveriesRef = hooks.useRef<VoiceRealtimeDelivery[]>([]);
  const lateClaimRef = hooks.useRef<Map<string, number>>(new Map());

  const releaseInFlightDelivery = hooks.useCallback(() => {
    const remaining = deliveriesRef.current.filter((delivery) => delivery.inFlight !== true);
    if (remaining.length === deliveriesRef.current.length) {
      return;
    }
    const stillClaimed = new Set(remaining.flatMap((delivery) => delivery.itemIds));
    for (const delivery of deliveriesRef.current) {
      if (delivery.inFlight !== true) continue;
      for (const itemId of delivery.itemIds) {
        if (!stillClaimed.has(itemId)) attributedRef.current.delete(itemId);
      }
    }
    deliveriesRef.current = remaining;
    setDeliveries(deliveriesRef.current);
  }, []);
  const queuePendingRef = hooks.useRef<Set<string> | null>(null);

  const latestRef = hooks.useRef({ sessionId, token });
  hooks.useEffect(() => {
    latestRef.current = { sessionId, token };
  });

  const socketRef = hooks.useRef<WebSocket | null>(null);
  const narratorAudioRef = hooks.useRef<HTMLAudioElement | null>(null);
  const narratorTtsRef = hooks.useRef<NarratorTtsBuffer | null>(null);
  const narratorPlayingRef = hooks.useRef<NarratorPlaying | null>(null);
  const narratorStreamRef = hooks.useRef<NarratorStream | null>(null);
  const sourceRef = hooks.useRef<VoiceRealtimeAudioSource | null>(null);
  const mutedRef = hooks.useRef(false);
  const pendingFramesRef = hooks.useRef<VoiceRealtimeAudioFrame[]>([]);
  const socketOpenRef = hooks.useRef(false);
  const segmentedRef = hooks.useRef(false);
  const segmenterRef = hooks.useRef<LiveSegmenter | null>(null);
  const vadRef = hooks.useRef<StreamingVad | null>(null);
  const segmentRateRef = hooks.useRef(0);
  const atSampleRef = hooks.useRef(0);
  const seqRef = hooks.useRef(0);
  const onSentRef = hooks.useRef(onSent);
  hooks.useEffect(() => {
    onSentRef.current = onSent;
  });

  const contextMessagesRef = hooks.useRef<readonly ChatMessage[]>(contextMessages ?? []);
  hooks.useEffect(() => {
    contextMessagesRef.current = contextMessages ?? [];
  });

  const sentContextTextRef = hooks.useRef<string | null>(null);
  const contextResendTimerRef = hooks.useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearContextResend = hooks.useCallback(() => {
    if (contextResendTimerRef.current !== null) {
      clearTimeout(contextResendTimerRef.current);
      contextResendTimerRef.current = null;
    }
  }, []);
  const sendContextPack = hooks.useCallback((socket: WebSocket) => {
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }
    const pack = buildVoiceContextPack(contextMessagesRef.current, readVoiceRuntimeConfig() ?? {});
    const frame = contextFrame(pack);
    if (frame === null || frame.text === sentContextTextRef.current) {
      return;
    }
    sentContextTextRef.current = frame.text;
    socket.send(JSON.stringify(frame));
    voiceLog(`context chars=${frame.chars} rows=${frame.rows}`);
  }, []);
  hooks.useEffect(() => {
    clearContextResend();
    const socket = socketRef.current;
    if (contextMessages === undefined || socket === null || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    contextResendTimerRef.current = setTimeout(() => {
      contextResendTimerRef.current = null;
      const current = socketRef.current;
      if (current === null) {
        return;
      }
      sendContextPack(current);
    }, VOICE_CONTEXT_RESEND_DEBOUNCE_MS);
    return clearContextResend;
  }, [contextMessages, clearContextResend, sendContextPack]);

  const releaseCapture = hooks.useCallback(() => {
    const source = sourceRef.current;
    sourceRef.current = null;
    source?.stop();
  }, []);

  const stopNarratorAudio = hooks.useCallback(() => {
    stopNarratorPlayback({
      narratorAudioRef,
      narratorTtsRef,
      narratorPlayingRef,
      narratorStreamRef,
    });
  }, []);

  const segmentation = hooks.useMemo(() => createVoiceSegmentation({
    segmenterRef,
    vadRef,
    segmentRateRef,
    atSampleRef,
    seqRef,
    transcriptDeadlinesRef,
    unrecognizedRef,
    segmentOutcomesRef,
    socketRef,
    setUnrecognizedSeqs,
    setSegmentOutcomes,
    setDisconnected,
    ringAttentionCueOnce,
  }), [ringAttentionCueOnce]);

  const beginCapture = hooks.useMemo(() => createBeginCapture({
    sourceRef,
    captureReadyRef,
    mutedRef,
    levelRef,
    socketRef,
    socketOpenRef,
    segmentedRef,
    pendingFramesRef,
    setCaptureReady,
    setPhase,
    setMicSuspended,
    ringEnterCueOnce,
    ringAttentionCueOnce,
    feedSegmented: segmentation.feedSegmented,
    fail,
  }), [fail, ringAttentionCueOnce, ringEnterCueOnce, segmentation.feedSegmented]);

  const end = hooks.useCallback(() => {
    teardownVoiceConnection({
      socketRef,
      sourceRef,
      sessionStartedRef,
      seqRef,
      captionsRef,
      deliveriesRef,
      contextMessagesRef,
      mutedRef,
      captureReadyRef,
      levelRef,
      pendingFramesRef,
      socketOpenRef,
      segmentedRef,
      setClosedUnshown,
      setCaptureReady,
      setConnectedAt,
      setDisconnected,
      setMicSuspended,
      setDelivering,
      setUnansweredSeconds,
      setHeardNotForwarded,
      setQueuedDepth,
      setQueuedBytes,
      setPendingMessage,
      setRefusal,
      setStopped,
      setUndelivered,
      setPhase,
      cancelReconnect,
      releaseCapture,
      flushSegments: segmentation.flushSegments,
      resetSegmentVerdicts: segmentation.resetSegmentVerdicts,
      stopNarratorAudio,
      clearContextResend,
    });
  }, [cancelReconnect, clearContextResend, releaseCapture, segmentation, stopNarratorAudio]);

  const endRef = hooks.useRef(end);
  hooks.useEffect(() => {
    endRef.current = end;
  }, [end]);
  hooks.useEffect(() => () => endRef.current(), []);

  /**
   * Opens the `/voice-realtime` socket and begins capture from `source`.
   * Shared by `start()` and `startWithFile()`.
   */
  const connect = hooks.useCallback(
    (source: VoiceRealtimeAudioSource, options: { reconnectable: boolean; reconnect?: boolean }) => {
      const { sessionId, token } = latestRef.current;
      if (options.reconnect === true) {
        reconnectTimerRef.current = null;
      } else {
        cancelReconnect();
      }
      if (options.reconnect !== true) {
        sessionStartedRef.current = false;
        enterCuedRef.current = false;
      }
      attentionCuedRef.current = false;
      reconnectableRef.current = options.reconnectable;
      serverEndedRef.current = false;
      const previous = socketRef.current;
      if (previous || sourceRef.current) {
        voiceLog('start while connected: replacing the existing connection');
        socketRef.current = null;
        releaseCapture();
        previous?.close();
      }
      stopNarratorAudio();
      if (!sessionId || !token) {
        cancelReconnect();
        setPhase('failed');
        fail('Sign in and open a session before starting voice control.', null);
        ringAttentionCueOnce();
        return;
      }

      setError(null);
      setErrorCode(null);
      if (options.reconnect !== true) {
        mutedRef.current = false;
      }
      captionsRef.current = [];
      attributedRef.current = new Set();
      priorDeliveryWindowRef.current = new Set();
      deliveriesRef.current = [];
      lateClaimRef.current.clear();
      setCaptions([]);
      setDeliveries([]);
      setDelivering(false);
      setClosedUnshown(0);
      setUnansweredSeconds(null);
      setHeardNotForwarded(false);
      setQueuedDepth(0);
      setQueuedBytes(0);
      setPendingMessage('');
      setRefusal(null);
      setUndelivered([]);
      voiceLog(`connecting to session ${sessionId}`);
      setDisconnected(false);
      setMicSuspended(false);
      captureReadyRef.current = false;
      setCaptureReady(false);
      setConnectedAt(Date.now());
      setPhase('connecting');
      pendingFramesRef.current = [];
      socketOpenRef.current = false;
      segmentedRef.current = false;
      seqRef.current = 0;
      segmentation.resetSegmentVerdicts();
      segmentation.resetSegmentation();
      clearContextResend();
      sentContextTextRef.current = null;

      let socket: WebSocket;
      try {
        socket = new WebSocket(voiceRealtimeSocketUrl(token, sessionId));
      } catch (failure) {
        cancelReconnect();
        setPhase('failed');
        fail(failure instanceof Error ? failure.message : String(failure), 'SOCKET_ERROR');
        ringAttentionCueOnce();
        return;
      }
      socketRef.current = socket;
      sessionStartedRef.current = true;

      const tts = createNarratorTts({
        socket,
        socketRef,
        narratorAudioRef,
        narratorTtsRef,
        narratorPlayingRef,
        narratorStreamRef,
      });
      const signals = createVoiceSignalHandlers({
        socket,
        contextMessagesRef,
        serverEndedRef,
        segment: segmentation,
        tts,
        stopNarratorAudio,
        setUnansweredSeconds,
        setHeardNotForwarded,
        setPhase,
        fail,
        ringAttentionCueOnce,
        releaseInFlightDelivery,
      });
      const delivery = createVoiceDeliveryHandlers({
        captionsRef,
        attributedRef,
        priorDeliveryWindowRef,
        deliveriesRef,
        queuePendingRef,
        lateClaimRef,
        setDeliveries,
        setUndelivered,
        setDelivering,
        setQueuedDepth,
        setQueuedBytes,
        setPendingMessage,
        setRefusal,
        setStopped,
        setUnansweredSeconds,
        setHeardNotForwarded,
        setError,
        setErrorCode,
        releaseInFlightDelivery,
        onSentRef,
      });
      const caption = createVoiceCaptionHandlers({
        captionsRef,
        attributedRef,
        deliveriesRef,
        lateClaimRef,
        seqRef,
        setCaptions,
        setDeliveries,
        setUndelivered,
        settleSegmentTranscript: segmentation.settleSegmentTranscript,
      });
      const wiring = createVoiceSocketWiring({
        socket,
        socketRef,
        reconnectableRef,
        serverEndedRef,
        socketOpenRef,
        segmentedRef,
        reconnectAttemptRef,
        reconnectTimerRef,
        mutedRef,
        captureReadyRef,
        levelRef,
        pendingFramesRef,
        captionsRef,
        deliveriesRef,
        contextMessagesRef,
        seqRef,
        setClosedUnshown,
        setDelivering,
        setUnansweredSeconds,
        setHeardNotForwarded,
        setQueuedDepth,
        setQueuedBytes,
        setPendingMessage,
        setRefusal,
        setStopped,
        setCaptureReady,
        setDisconnected,
        setMicSuspended,
        setConnectedAt,
        setPhase,
        setReconnecting,
        clearContextResend,
        releaseCapture,
        ringAttentionCueOnce,
        sendContextPack,
        segmentation,
        fail,
        connectRef,
      });

      socket.onopen = wiring.onOpen;
      socket.onmessage = (event: MessageEvent<string>) => {
        let frame: ServerFrame;
        try {
          frame = JSON.parse(event.data) as ServerFrame;
        } catch {
          return;
        }
        if (frame.type !== 'caption') {
          voiceLog(`frame ${frame.type}${'state' in frame ? ` ${frame.state}` : ''}${'code' in frame ? ` ${frame.code}` : ''}`);
        }
        if (declaresSegmentedRelay(frame)) {
          segmentedRef.current = true;
          voiceLog(`server declares ${SEGMENTED_RELAY_PROTOCOL}: only committed speech is sent upstream`);
        }
        if (frame.type === 'state') {
          wiring.handleStateFrame(frame);
          return;
        }
        if (frame.type === 'ready') {
          return;
        }
        if (frame.type === 'caption') {
          caption.handleCaption(frame);
          return;
        }
        if (frame.type === 'queued') {
          delivery.handleQueued(frame);
          return;
        }
        if (frame.type === 'queue_depth') {
          delivery.handleQueueDepth(frame);
          return;
        }
        if (frame.type === 'pending') {
          delivery.handlePending(frame);
          return;
        }
        if (frame.type === 'refused') {
          delivery.handleRefused(frame);
          return;
        }
        if (frame.type === 'sent') {
          delivery.handleSent(frame);
          return;
        }
        if (frame.type === 'segment_ack') {
          signals.handleSegmentAck(frame);
          return;
        }
        if (frame.type === 'turn_unanswered') {
          signals.handleTurnUnanswered(frame);
          return;
        }
        if (frame.type === 'heard_not_forwarded') {
          signals.handleHeardNotForwarded();
          return;
        }
        if (frame.type === 'queue_reconcile') {
          delivery.handleQueueReconcile(frame);
          return;
        }
        if (frame.type === 'stopped') {
          delivery.handleStopped(frame);
          return;
        }
        if (frame.type === 'narrator_speak') {
          signals.handleNarratorSpeak(frame);
          return;
        }
        if (frame.type === 'run_output_request') {
          signals.handleRunOutputRequest(frame);
          return;
        }
        if (frame.type === 'tts_audio') {
          signals.handleTtsAudio(frame);
          return;
        }
        if (frame.type === 'tts_done') {
          signals.handleTtsDone(frame);
          return;
        }
        if (frame.type === 'tts_error') {
          signals.handleTtsError(frame);
          return;
        }
        if (frame.type === 'narrator_stop') {
          signals.handleNarratorStop(frame);
          return;
        }
        if (frame.recoverable === true) {
          signals.handleRecoverableError(frame);
          return;
        }
        signals.handleFatalError(frame);
      };
      socket.onerror = wiring.onError;
      socket.onclose = wiring.onClose;

      beginCapture(source);
    },
    [
      beginCapture,
      cancelReconnect,
      clearContextResend,
      fail,
      releaseCapture,
      releaseInFlightDelivery,
      ringAttentionCueOnce,
      segmentation,
      sendContextPack,
      stopNarratorAudio,
    ],
  );

  hooks.useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  const start = hooks.useCallback(() => connect(microphoneAudioSource(), { reconnectable: true }), [connect]);
  const startWithFile = hooks.useCallback(
    (file: File, options?: PacedAudioSourceOptions) =>
      connect(options ? pacedFileAudioSource(file, options) : fileAudioSource(file), { reconnectable: false }),
    [connect],
  );
  const mute = hooks.useCallback(() => {
    segmentation.flushSegments();
    mutedRef.current = true;
    levelRef.current = 0;
    pendingFramesRef.current = [];
    setPhase((current) => (current === 'listening' || current === 'arming' ? 'muted' : current));
  }, [segmentation.flushSegments]);
  const unmute = hooks.useCallback(() => {
    mutedRef.current = false;
    if (captureReadyRef.current) ringEnterCueOnce();
    setPhase((current) => (current === 'muted' ? (captureReadyRef.current ? 'listening' : 'arming') : current));
  }, [ringEnterCueOnce]);

  let queuedDeliveryText = '';
  for (let index = deliveries.length - 1; index >= 0; index -= 1) {
    const delivery = deliveries[index]!;
    if (delivery.queuePending === true) {
      queuedDeliveryText = delivery.message;
      break;
    }
  }

  return {
    phase,
    captureReady,
    error,
    errorCode,
    unansweredSeconds,
    heardNotForwarded,
    captions,
    deliveries,
    delivering,
    queuedDepth,
    queuedBytes,
    pendingMessage,
    queuedDeliveryText,
    refusal,
    undelivered,
    stopped,
    levelRef,
    connectedAt,
    disconnected,
    reconnecting,
    closedUnshown,
    unrecognizedSeqs,
    segmentOutcomes,
    micSuspended,
    start,
    startWithFile,
    mute,
    unmute,
    end,
  };
}

export type VoiceRealtimeControllerRuntime = ControllerRuntime<
  VoiceRealtimeControllerInputs,
  VoiceRealtimeSession
>;

export function createVoiceRealtimeController(
  inputs: VoiceRealtimeControllerInputs,
): VoiceRealtimeControllerRuntime {
  return createControllerRuntime(voiceRealtimeBody, inputs);
}
