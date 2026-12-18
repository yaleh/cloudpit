/**
 * The remaining inbound frames of one Live Voice connection: the graded
 * segment ACK, the turn outcomes, the narrator frames and the failure path.
 *
 * Extracted verbatim from `voiceRealtimeController.ts`.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import type { ChatMessage } from '@/shared/types';
import { buildVoiceRunOutput } from '@/modules/chat-voice/utils/voice/voiceContextPack';
import { voiceLog, type ServerFrame } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes';
import type { VoiceSegmentation } from '@/modules/chat-voice/voice-realtime/controllers/voiceRealtimeSegmentController';
import type { NarratorTtsRuntime } from '@/modules/chat-voice/voice-realtime/controllers/voiceRealtimeTtsController';

export type VoiceSignalArgs = {
  socket: WebSocket;
  contextMessagesRef: MutableRef<readonly ChatMessage[]>;
  serverEndedRef: MutableRef<boolean>;
  segment: VoiceSegmentation;
  tts: NarratorTtsRuntime;
  stopNarratorAudio: () => void;
  setUnansweredSeconds: (value: number | null) => void;
  setHeardNotForwarded: (value: boolean) => void;
  setPhase: (value: 'failed') => void;
  fail: (message: string, code: string | null) => void;
  ringAttentionCueOnce: () => void;
  releaseInFlightDelivery: () => void;
};

export type VoiceSignalHandlers = {
  handleSegmentAck: (frame: Extract<ServerFrame, { type: 'segment_ack' }>) => void;
  handleTurnUnanswered: (frame: Extract<ServerFrame, { type: 'turn_unanswered' }>) => void;
  handleHeardNotForwarded: () => void;
  handleNarratorSpeak: (frame: Extract<ServerFrame, { type: 'narrator_speak' }>) => void;
  handleRunOutputRequest: (frame: Extract<ServerFrame, { type: 'run_output_request' }>) => void;
  handleTtsAudio: (frame: Extract<ServerFrame, { type: 'tts_audio' }>) => void;
  handleTtsDone: (frame: Extract<ServerFrame, { type: 'tts_done' }>) => void;
  handleTtsError: (frame: Extract<ServerFrame, { type: 'tts_error' }>) => void;
  handleNarratorStop: (frame: Extract<ServerFrame, { type: 'narrator_stop' }>) => void;
  handleRecoverableError: (frame: Extract<ServerFrame, { type: 'error' }>) => void;
  handleFatalError: (frame: Extract<ServerFrame, { type: 'error' }>) => void;
};

export function createVoiceSignalHandlers(args: VoiceSignalArgs): VoiceSignalHandlers {
  const {
    socket,
    contextMessagesRef,
    serverEndedRef,
    segment,
    tts,
    stopNarratorAudio,
    setUnansweredSeconds,
    setHeardNotForwarded,
    setPhase,
    fail,
    ringAttentionCueOnce,
    releaseInFlightDelivery,
  } = args;

  const handleSegmentAck = (frame: Extract<ServerFrame, { type: 'segment_ack' }>): void => {
    if (frame.state === 'dropped') {
      segment.clearTranscriptDeadline(frame.seq);
      segment.clearSegmentOutcome(frame.seq);
      segment.markSegmentUnrecognized(frame.seq, frame.reason ?? 'dropped');
    } else if (frame.state === 'committed') {
      segment.clearSegmentOutcome(frame.seq);
    } else if (frame.state === 'written') {
      segment.recordSegmentOutcome({ seq: frame.seq, state: 'written' });
    } else if (frame.state === 'lost') {
      segment.recordSegmentOutcome({
        seq: frame.seq,
        state: 'lost',
        reason: frame.reason === 'connection-closed' ? 'connection-closed' : 'upstream-drop',
      });
    }
    voiceLog(`segment_ack seq=${frame.seq} ${frame.state}${frame.reason ? ` reason=${frame.reason}` : ''}`);
  };

  const handleTurnUnanswered = (frame: Extract<ServerFrame, { type: 'turn_unanswered' }>): void => {
    setUnansweredSeconds(frame.seconds);
  };

  const handleHeardNotForwarded = (): void => {
    setHeardNotForwarded(true);
    voiceLog('heard-not-forwarded disposition');
  };

  const handleNarratorSpeak = (frame: Extract<ServerFrame, { type: 'narrator_speak' }>): void => {
    voiceLog(`narrator speak ${frame.utteranceId} chars=${frame.text.length}`);
  };

  const handleRunOutputRequest = (frame: Extract<ServerFrame, { type: 'run_output_request' }>): void => {
    const text = buildVoiceRunOutput(contextMessagesRef.current);
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'run_output', requestId: frame.requestId, text }));
      voiceLog(`run_output ${frame.requestId} chars=${text.length}`);
    }
  };

  const handleTtsAudio = (frame: Extract<ServerFrame, { type: 'tts_audio' }>): void => {
    tts.handleTtsAudio(frame);
  };

  const handleTtsDone = (frame: Extract<ServerFrame, { type: 'tts_done' }>): void => {
    tts.finishNarratorTts(frame);
  };

  const handleTtsError = (frame: Extract<ServerFrame, { type: 'tts_error' }>): void => {
    voiceLog(`tts error ${frame.utteranceId} ${frame.code}: ${frame.message}`);
    stopNarratorAudio();
    fail(frame.message, frame.code);
    tts.ackNarratorDone(frame.utteranceId);
  };

  const handleNarratorStop = (frame: Extract<ServerFrame, { type: 'narrator_stop' }>): void => {
    voiceLog(`narrator stop ${frame.utteranceId} reason=${frame.reason ?? '-'}`);
    stopNarratorAudio();
  };

  const handleRecoverableError = (frame: Extract<ServerFrame, { type: 'error' }>): void => {
    console.warn('[voice-realtime] recoverable error', frame.code, frame.message);
  };

  const handleFatalError = (frame: Extract<ServerFrame, { type: 'error' }>): void => {
    // The first fatal frame wins: a concurrent, vaguer frame must not overwrite it.
    if (serverEndedRef.current) {
      return;
    }
    serverEndedRef.current = true;
    releaseInFlightDelivery();
    fail(frame.message, frame.code);
    setPhase('failed');
    ringAttentionCueOnce();
  };

  return {
    handleSegmentAck,
    handleTurnUnanswered,
    handleHeardNotForwarded,
    handleNarratorSpeak,
    handleRunOutputRequest,
    handleTtsAudio,
    handleTtsDone,
    handleTtsError,
    handleNarratorStop,
    handleRecoverableError,
    handleFatalError,
  };
}
