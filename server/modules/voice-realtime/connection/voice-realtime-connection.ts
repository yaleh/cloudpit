/**
 * One Live Voice connection's state object.
 *
 * WHY THIS MODULE EXISTS. This class used to live in `voice-realtime-ws-proxy.service.ts`, the
 * composition root that imports every chunk installer. The installers take a connection as their
 * `this`, so importing the class from the composition root made five leaf modules import the file
 * that imports them — the file-level import cycle routine finding
 * `file-scc-server-voice-realtime-connection-15` names. The class is now BELOW the installers: its
 * fields and constructor only name types (and the two bridge functions it copies), and the startup
 * order — the list of installer calls — stays in the composition root that owns both halves.
 *
 * THE STARTUP ORDER IS NOT HERE. `handleVoiceRealtimeConnection` in `voice-realtime-ws-proxy.service.ts`
 * constructs one of these and runs the chunk installers in order, exactly as `start()` used to.
 * A chunk is a plain function that takes this connection as its `this`, so the split changes no
 * variable's lifetime, no callback's identity and no line's execution order.
 */
import type { WebSocket } from 'ws';

import {
  connect,
  withoutToolResume,
  type RealtimeBridge,
  type RealtimeSegmentCommitMode,
  type RealtimeSegmentPhaseEvent,
  type RealtimeTransport,
} from "../frames/voice-realtime-bridge.service.js";
import type {
  OmissionFillExecuted,
  OmissionFillFinal,
  OmissionFillParams,
} from "../frames/voice-realtime-omission-fill.js";
import type { RealtimeToolDescriptor } from '../frames/voice-realtime-tools.js';
import type { UplinkVadGate, UplinkVadGateStats } from "../frames/voice-realtime-uplink-vad-gate.js";
import type { VoiceRealtimeModeResolution } from '../frames/voice-realtime-mode.js';
import type { SpeakerWindowAccumulator } from '../core/voice-realtime-speaker-seam.js';
import type { VoiceBusyRelease } from '../transport/connection-tuning.js';
import type { LocalSpeechBoundary, LocalSpeechGate } from '../transport/voice-realtime-local-speech.js';
import type { SilenceTailGate, SilenceTailOptions } from '../transport/voice-realtime-silence-tail.js';
import type { TurnDetectionResolution } from '../transport/voice-realtime-turn-detection.js';
import type { UplinkVadClassifier } from '../transport/voice-realtime-uplink-vad.js';
import type {
  HostQueueReading,
  VoiceRealtimeExecStatus,
  VoiceRealtimeExecStatusPatch,
  VoiceRealtimeNarratorQueue,
  VoiceRealtimeOutboundFrame,
  VoiceRealtimeRunDigestPatch,
  VoiceRealtimeRunEndAckSeam,
  VoiceRealtimeRunEndSummarySeams,
} from './voice-realtime-contract.js';
import type {
  VoiceRealtimeFrameConnectionState,
  VoiceRealtimeFrameContext,
  VoiceRealtimeFrameRegistry,
} from './voice-realtime-frame-registry.js';
import type { VoiceRealtimeProxySeams } from './voice-realtime-proxy-seams.js';
import type { VoiceContextPackRuntimeResolution, VoiceRealtimeSettings } from './voice-realtime-settings.js';
import type {
  VoiceRealtimeTrunkPayloads,
  VoiceRealtimeTrunkStepRegistry,
  VoiceRealtimeTrunkTiming,
} from './trunk/voice-realtime-trunk-steps.js';

export class VoiceRealtimeConnection {
  socket!: WebSocket;
  boundSessionId!: string;
  seams!: VoiceRealtimeProxySeams;
  acceptedTail!: string;
  advertisedTools!: readonly RealtimeToolDescriptor[];
  send!: (frame: VoiceRealtimeOutboundFrame) => void;
  sending!: boolean;
  closed!: boolean;
  audioFramesFromBrowser!: number;
  trunkSteps!: VoiceRealtimeTrunkStepRegistry;
  runTrunk!: <TTiming extends VoiceRealtimeTrunkTiming>(timing: TTiming, payload: VoiceRealtimeTrunkPayloads[TTiming]) => void;
  narratorQueue!: VoiceRealtimeNarratorQueue | null;
  announceNarrationSeq!: number;
  earlyAnnounceSeq!: number;
  earlyAnnounceArmed!: boolean;
  lastEarlyAnnounceAt!: number | null;
  EARLY_ANNOUNCE_SUPPRESS_MS!: number;
  modelReplyNarrationSeq!: number;
  narratorInterruptsOnUserSpeech!: boolean;
  narratorInterruptsOnLocalSpeech!: boolean;
  noteUserSpokeForNarrator!: () => void;
  localSpeechGate!: LocalSpeechGate;
  reportLocalSpeechBoundary!: (boundary: LocalSpeechBoundary | null) => void;
  settings!: VoiceRealtimeSettings;
  contextPackRuntime!: VoiceContextPackRuntimeResolution;
  turnDetection!: TurnDetectionResolution;
  shippedOmissionFill!: { params: OmissionFillParams | null; problem: string | null };
  omissionFillParams!: OmissionFillParams | null;
  contextText!: string;
  contextChars!: number;
  contextRows!: number;
  advertisedKey!: string | null;
  execStatus!: VoiceRealtimeExecStatus;
  statusRateMs!: number;
  statusInjectionsThisRun!: number;
  statusChangesThisRun!: number;
  statusCapReached!: boolean;
  statusMarker!: { more: number; } | null;
  statusTimer!: NodeJS.Timeout | null;
  noteStatus!: (patch: VoiceRealtimeExecStatusPatch) => void;
  advertiseInstructions!: () => boolean;
  flushStatus!: () => void;
  segmentCommitMode!: RealtimeSegmentCommitMode;
  modeResolution!: VoiceRealtimeModeResolution;
  segmentedRelay!: boolean;
  silenceTailOptions!: SilenceTailOptions | null;
  silenceTail!: SilenceTailGate | null;
  speakerWindows!: SpeakerWindowAccumulator | null;
  speakerObserveFailureLogged!: boolean;
  uplinkVadRequested!: boolean;
  uplinkVad!: UplinkVadGate | null;
  uplinkVadClassifier!: UplinkVadClassifier | null;
  uplinkVadExitWaitMs!: number;
  uplinkVadChain!: Promise<void>;
  uplinkVadExitSignals!: number;
  uplinkVadExitResolve!: (() => void) | null;
  signalUplinkVadExit!: (bit: number) => void;
  uplinkVadStats!: UplinkVadGateStats | null;
  uplinkVadBytesIn!: number;
  uplinkVadBytesOut!: number;
  uplinkVadFramesSinceCommit!: number;
  upstreamTurnCloseCount!: number;
  forcedCommitCloseSnapshot!: number | null;
  closeUplinkVadHeldTurn!: () => void;
  enqueueUplinkVad!: (audio: string) => void;
  activeSegmentSeq!: number | null;
  activeSegmentIsReplay!: boolean;
  deliveredSegmentSeqs!: Set<number>;
  unforwardedUserUtterances!: number;
  utteranceSeq!: number;
  deliveredSeqByCommandUuid!: Map<string, number>;
  coveredSeqs!: Set<number>;
  utteranceTextBySeq!: Map<number, string>;
  lastQueuedNotStartedText!: string | null;
  itemTranscriptEmpty!: Map<string, boolean>;
  itemTranscriptText!: Map<string, string>;
  transcribedSinceWatermark!: string[];
  lastCommittedUserItemId!: string | null;
  committedPendingTranscription!: Set<string>;
  committedCoveredByResponse!: Set<string>;
  finalTranscriptHeard!: boolean;
  speechEpoch!: number;
  deliveredEpoch!: number;
  recentDeliveredTexts!: string[];
  omissionFinals!: OmissionFillFinal[];
  omissionExecuted!: OmissionFillExecuted[];
  omissionSpeechStarts!: number[];
  omissionIndexByItemId!: Map<string, number>;
  omissionSettled!: Set<number>;
  omissionTimer!: NodeJS.Timeout | null;
  abortedTriggerSeq!: number | null;
  lastAcceptedRelayText!: string;
  segmentFrameCounts!: Map<number, number>;
  awaitingTranscriptionSeqs!: number[];
  segmentTranscriptEmpty!: Map<number, boolean>;
  emptiedSegmentSeqs!: Set<number>;
  committedSegmentSeqs!: Set<number>;
  segmentSeqByItemId!: Map<string, number>;
  rejectedSegmentSeqs!: Set<number>;
  endedSegmentSeqs!: Set<number>;
  heldDelivery!: { seq: number; isReplay: boolean; args: Record<string, unknown>; resolve: (value: unknown) => void; } | null;
  heldTimer!: NodeJS.Timeout | null;
  transcriptGraceMs!: number;
  segmentSeqForCaption!: (itemId: string) => number | null;
  base!: Readonly<Record<string, (args: Record<string, unknown>) => unknown | Promise<unknown>>>;
  waitingForBusySession!: boolean;
  waitingExtraMessages!: string[];
  cliQueuedDeliveries!: number;
  cliQueuedBytes!: number;
  hostQueueSource!: ((sessionId: string) => HostQueueReading | null) | undefined;
  hostQueueSample!: HostQueueReading | null;
  refreshHostQueue!: () => void;
  aftermathNote!: string | null;
  lastDeliveryCarriedNote!: boolean;
  readInFlightTool!: () => string | null;
  readRunBusy!: () => boolean | null;
  sampleRunBusy!: () => { busy: boolean | null; source: "host-rounds" | "turn-phase" | null; };
  cliQueueTerm!: () => { known: boolean; items: number; bytes: number; };
  queuedMessageUuidOf!: (result: unknown) => string | null;
  enqueueConfirmed!: (result: unknown) => boolean;
  rememberDeliveredCommand!: (result: unknown) => void;
  refreshInterruptCovers!: () => void;
  pendingQueueUuids!: () => string[];
  pushQueueReconcile!: () => void;
  lastReconcileKey!: string;
  reconcilePollTimer!: NodeJS.Timeout | null;
  armReconcilePoll!: (watch: boolean) => void;
  sampleRunDigest!: () => VoiceRealtimeRunDigestPatch;
  deliverSessionSend!: (args: Record<string, unknown>, answeredThroughItemId?: string | null) => Promise<unknown>;
  coalesceMs!: number;
  pendingParts!: string[];
  pendingExtra!: Record<string, unknown>;
  coalesceTimer!: NodeJS.Timeout | null;
  pendingBoundary!: string | null;
  queuedDepth!: () => number;
  joinParts!: (parts: readonly string[]) => string;
  queuedBytes!: () => number;
  drainPollTimer!: NodeJS.Timeout | null;
  armDrainPoll!: () => void;
  pollDrain!: () => void;
  runEndSummary!: VoiceRealtimeRunEndSummarySeams | undefined;
  runEndAck!: VoiceRealtimeRunEndAckSeam | undefined;
  runEndSettleMs!: number;
  runEndOutputWaitMs!: number;
  runEndPollMs!: number;
  runEndVerbatimTailMax!: number;
  runEndWatchTimer!: NodeJS.Timeout | null;
  runEndSettleTimer!: NodeJS.Timeout | null;
  runOutputPending!: { requestId: string; generation: number; runId: string | null; } | null;
  runOutputTimer!: NodeJS.Timeout | null;
  runOutputSeq!: number;
  runEndGeneration!: number;
  runEndAckDeferredGeneration!: number | null;
  clearRunEndSettle!: () => void;
  speakRunEndAck!: (runId?: string | null) => void;
  clearRunOutputRequest!: () => void;
  requestRunOutput!: (generation: number, runId: string | null) => void;
  summarizeRunOutput!: (generation: number, runId: string | null, output: string) => Promise<void>;
  scheduleRunEndSummary!: (options?: { deferAck?: boolean }) => void;
  pollRunEnd!: () => void;
  armRunEndWatch!: () => void;
  flushCoalesced!: (busyRelease?: VoiceBusyRelease | null) => void;
  armCoalesce!: () => void;
  busyPollMs!: number;
  busyQuietWindowMs!: number;
  busyQuietSincePieceMs!: number;
  busyQuietCapMs!: number;
  busyPollTimer!: NodeJS.Timeout | null;
  busyQuietTimer!: NodeJS.Timeout | null;
  busyWindowOpenedAt!: number | null;
  lastBusyPieceAt!: number | null;
  upstreamTalking!: boolean;
  lastUpstreamSilenceAt!: number | null;
  busyBufferEngaged!: boolean;
  emitPending!: () => void;
  clearBusyPoll!: () => void;
  clearBusyQuiet!: () => void;
  busyQuietDueAt!: (now: number) => number | null;
  armBusyQuietWindow!: () => void;
  releaseBusyQuiet!: () => void;
  resetHeldBuffer!: () => void;
  armBusyPoll!: () => void;
  pollBusy!: () => void;
  handledWithoutDelivery!: () => unknown;
  noteNotDelivered!: (reason: string) => void;
  answerSegmentDropped!: (seq: number, reason: "empty-transcript" | "commit-refused") => void;
  markSegmentEmpty!: (seq: number) => void;
  proceedRelay!: (args: Record<string, unknown>, segmentSeq: number | null, segmentIsReplay: boolean) => Promise<unknown>;
  releaseHeldDelivery!: () => void;
  holdUntilTranscriptKnown!: (seq: number, isReplay: boolean, args: Record<string, unknown>) => Promise<unknown>;
  logOmissionFill!: (payload: Record<string, unknown>) => void;
  clearOmissionTimer!: () => void;
  deliverOmissionFill!: (message: string) => Promise<unknown>;
  evaluateOmissionFill!: () => void;
  registerOmissionFinal!: (text: string, itemId: string) => void;
  closeOmissionFillsDeliveredVerbatim!: (itemIds: readonly string[]) => void;
  registerOmissionExecuted!: (message: unknown) => void;
  registerOmissionSpeechStart!: () => void;
  claimOutstandingCommits!: () => void;
  relaySessionSend!: (args: Record<string, unknown>) => Promise<unknown>;
  sessionSend!: (args: Record<string, unknown>) => Promise<unknown>;
  writeInterruptAudit!: (args: Record<string, unknown>, outcome: "aborted" | "no-run" | "refused" | "covered", queuedStillPending: number, inFlightTool: string | null, noteCarried: boolean) => { runId: string | null; triggerSeq: number | null; queuedStillPending: number; };
  sessionInterrupt!: (args: Record<string, unknown>) => Promise<unknown>;
  executor!: Readonly<Record<string, (args: Record<string, unknown>) => unknown | Promise<unknown>>>;
  reportTransportError!: (error: { code: string; } & Record<string, unknown>) => void;
  onSegmentPhase!: (event: RealtimeSegmentPhaseEvent) => void;
  bridge!: RealtimeBridge;
  lastSendingTransport!: RealtimeTransport | null;
  openTransport!: () => RealtimeTransport;
  uplinkVadExiting!: boolean;
  uplinkVadExitStarted!: boolean;
  teardown!: () => void;
  exitUplinkVad!: () => Promise<void>;
  frameRegistry!: VoiceRealtimeFrameRegistry;
  frameState!: VoiceRealtimeFrameConnectionState;
  frameContext!: VoiceRealtimeFrameContext;
  browserKeepaliveMs!: number;
  browserAnsweredPing!: boolean;
  browserKeepaliveTimer!: NodeJS.Timeout | null;
  connect!: typeof connect;
  withoutToolResume!: typeof withoutToolResume;

  constructor(socket: WebSocket, boundSessionId: string, seams: VoiceRealtimeProxySeams) {
    this.socket = socket;
    this.boundSessionId = boundSessionId;
    this.seams = seams;
    this.connect = connect;
    this.withoutToolResume = withoutToolResume;
  }
}
