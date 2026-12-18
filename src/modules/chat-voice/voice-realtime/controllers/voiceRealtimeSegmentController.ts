/**
 * The segmented-relay half of one Live Voice connection: the VAD-driven
 * segmenter, its `seq` numbering, the per-segment transcript deadlines and the
 * graded verdicts, plus the send path (`segment_start` → `audio` → `segment_end`).
 *
 * Extracted verbatim from `voiceRealtimeController.ts`; the state lives in the
 * controller's refs and slot setters, which are injected.
 */
import type { MutableRef } from '@/shared/hooks/hookRuntime';
import type { VoiceRealtimeSegmentOutcome } from '@/shared/types';
import { segmentFrames } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeProtocol';
import { createLiveSegmenter, type LiveSegment, type LiveSegmenter } from '@/modules/chat-voice/utils/voice/voiceLiveSegmenter';
import type { VoiceRealtimeAudioFrame } from '@/modules/chat-voice/voice-realtime/audio/audioSource';
import { StreamingVad } from '@/shared/voice/voiceEndpoint';
import { SEGMENT_TRANSCRIPT_GRACE_MS, voiceLog } from '@/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes';

export type VoiceSegmentationArgs = {
  segmenterRef: MutableRef<LiveSegmenter | null>;
  vadRef: MutableRef<StreamingVad | null>;
  segmentRateRef: MutableRef<number>;
  atSampleRef: MutableRef<number>;
  seqRef: MutableRef<number>;
  transcriptDeadlinesRef: MutableRef<Map<number, ReturnType<typeof setTimeout>>>;
  unrecognizedRef: MutableRef<number[]>;
  segmentOutcomesRef: MutableRef<VoiceRealtimeSegmentOutcome[]>;
  socketRef: MutableRef<WebSocket | null>;
  setUnrecognizedSeqs: (seqs: readonly number[]) => void;
  setSegmentOutcomes: (outcomes: readonly VoiceRealtimeSegmentOutcome[]) => void;
  setDisconnected: (value: boolean) => void;
  ringAttentionCueOnce: () => void;
};

export type VoiceSegmentation = {
  resetSegmentation: () => void;
  clearTranscriptDeadline: (seq: number) => void;
  markSegmentUnrecognized: (seq: number, why: string) => void;
  clearSegmentOutcome: (seq: number) => void;
  recordSegmentOutcome: (outcome: VoiceRealtimeSegmentOutcome) => void;
  settleSegmentTranscript: (seq: number | null) => void;
  resetSegmentVerdicts: () => void;
  sendSegment: (segment: LiveSegment) => void;
  feedSegmented: (frame: VoiceRealtimeAudioFrame) => void;
  flushSegments: () => void;
};

export function createVoiceSegmentation(args: VoiceSegmentationArgs): VoiceSegmentation {
  const {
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
  } = args;

  /** Drops the segmentation pipeline so the next frame opens a fresh segment stream. */
  const resetSegmentation = (): void => {
    segmenterRef.current = null;
    vadRef.current = null;
    segmentRateRef.current = 0;
    atSampleRef.current = 0;
  };

  /** Stops waiting on one segment's transcript. Safe for a segment with no deadline. */
  const clearTranscriptDeadline = (seq: number): void => {
    const timer = transcriptDeadlinesRef.current.get(seq);
    if (timer === undefined) {
      return;
    }
    clearTimeout(timer);
    transcriptDeadlinesRef.current.delete(seq);
  };

  /** Records that one segment produced no transcript. Idempotent, one line per segment. */
  const markSegmentUnrecognized = (seq: number, why: string): void => {
    if (unrecognizedRef.current.includes(seq)) {
      return;
    }
    unrecognizedRef.current = [...unrecognizedRef.current, seq].sort((a, b) => a - b);
    setUnrecognizedSeqs(unrecognizedRef.current);
    voiceLog(`segment seq=${seq} has no transcript (${why}): shown as not recognised`);
  };

  /** Drops one segment's graded outcome because a later answer made it untrue. */
  const clearSegmentOutcome = (seq: number): void => {
    if (!segmentOutcomesRef.current.some((entry) => entry.seq === seq)) {
      return;
    }
    segmentOutcomesRef.current = segmentOutcomesRef.current.filter((entry) => entry.seq !== seq);
    setSegmentOutcomes(segmentOutcomesRef.current);
  };

  /** Records the graded ACK's verdict on one segment; one entry per seq, latest wins. */
  const recordSegmentOutcome = (outcome: VoiceRealtimeSegmentOutcome): void => {
    if (unrecognizedRef.current.includes(outcome.seq)) {
      unrecognizedRef.current = unrecognizedRef.current.filter((value) => value !== outcome.seq);
      setUnrecognizedSeqs(unrecognizedRef.current);
    }
    segmentOutcomesRef.current = [
      ...segmentOutcomesRef.current.filter((entry) => entry.seq !== outcome.seq),
      outcome,
    ].sort((left, right) => left.seq - right.seq);
    setSegmentOutcomes(segmentOutcomesRef.current);
    if (outcome.state === 'lost' && outcome.reason === 'connection-closed') {
      setDisconnected(true);
      ringAttentionCueOnce();
    }
  };

  /** The transcript for one segment arrived: stop its deadline and retract a guess. */
  const settleSegmentTranscript = (seq: number | null): void => {
    if (seq === null) {
      return;
    }
    clearTranscriptDeadline(seq);
    clearSegmentOutcome(seq);
    if (!unrecognizedRef.current.includes(seq)) {
      return;
    }
    unrecognizedRef.current = unrecognizedRef.current.filter((value) => value !== seq);
    setUnrecognizedSeqs(unrecognizedRef.current);
  };

  /** Drops every segment verdict and every outstanding deadline (both connection ends). */
  const resetSegmentVerdicts = (): void => {
    for (const timer of transcriptDeadlinesRef.current.values()) {
      clearTimeout(timer);
    }
    transcriptDeadlinesRef.current.clear();
    if (segmentOutcomesRef.current.length > 0) {
      segmentOutcomesRef.current = [];
      setSegmentOutcomes([]);
    }
    if (unrecognizedRef.current.length === 0) {
      return;
    }
    unrecognizedRef.current = [];
    setUnrecognizedSeqs([]);
  };

  /** Sends one committed segment as `segment_start` → `audio{seq}` → `segment_end`. */
  const sendSegment = (segment: LiveSegment): void => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    const seq = seqRef.current;
    seqRef.current += 1;
    transcriptDeadlinesRef.current.set(
      seq,
      setTimeout(() => {
        transcriptDeadlinesRef.current.delete(seq);
        // A segment the graded ACK already answered must not be overwritten (AC-367).
        if (segmentOutcomesRef.current.some((entry) => entry.seq === seq)) {
          return;
        }
        markSegmentUnrecognized(seq, `no transcript within ${SEGMENT_TRANSCRIPT_GRACE_MS}ms`);
      }, SEGMENT_TRANSCRIPT_GRACE_MS),
    );
    for (const frame of segmentFrames(segment, seq, Date.now())) {
      socket.send(frame);
    }
    const seconds = (segment.durationSec ?? segment.endSec - segment.startSec).toFixed(2);
    voiceLog(
      `segment seq=${seq} duration=${seconds}s reason=${segment.reason ?? 'end'} frames=1 bytes=${segment.wav.length}`,
    );
  };

  /** Feeds one captured frame through the segmenter and sends the pauses it closed. */
  const feedSegmented = (frame: VoiceRealtimeAudioFrame): void => {
    if (segmentRateRef.current !== frame.sourceRate) {
      segmenterRef.current = createLiveSegmenter({ sampleRate: frame.sourceRate, profile: 'relay' });
      vadRef.current = new StreamingVad({ sampleRate: frame.sourceRate });
      segmentRateRef.current = frame.sourceRate;
      atSampleRef.current = 0;
    }
    const vad = vadRef.current;
    const segmenter = segmenterRef.current;
    if (!vad || !segmenter) {
      return;
    }
    const events = vad.push(frame.samples);
    const atSample = atSampleRef.current;
    atSampleRef.current += frame.samples.length;
    for (const segment of segmenter.push(frame.samples, atSample, events)) {
      sendSegment(segment);
    }
  };

  /** Closes the segment still being accumulated and sends it, then restarts segmentation. */
  const flushSegments = (): void => {
    const segmenter = segmenterRef.current;
    if (segmenter) {
      for (const segment of segmenter.flush()) {
        sendSegment(segment);
      }
    }
    resetSegmentation();
  };

  return {
    resetSegmentation,
    clearTranscriptDeadline,
    markSegmentUnrecognized,
    clearSegmentOutcome,
    recordSegmentOutcome,
    settleSegmentTranscript,
    resetSegmentVerdicts,
    sendSegment,
    feedSegmented,
    flushSegments,
  };
}
