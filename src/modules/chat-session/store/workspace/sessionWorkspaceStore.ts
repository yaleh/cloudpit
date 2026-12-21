/**
 * The session workspace: one owner for the client facts that belong to a session.
 *
 * `sessionStore.ts` already owns the per-session transcript slots. The rest of
 * what is keyed by the app session id — the replay cursor, the sequenced-frame
 * identity, the live per-block stream buffers, the activity transitions, the
 * selection pointer and the pending-delivery rows — is owned here, with the
 * store composed underneath as the transcript projection. Frame ingestion lives
 * in `sessionWorkspaceFrames.ts`; this file owns the state those frames reach.
 * There is no method here that accepts or writes a scroll reading. The viewport
 * has its own owner (`scroll/transcriptViewportOperationOwner.ts`), so a
 * viewport command cannot reach the transcript through this object.
 * The socket is NOT owned here. `attachConnection` takes the app-scoped
 * subscription the page already has and registers exactly one listener for it;
 * frames route to their session by the stable app session id. Attaching again
 * with the same `subscribe` function is a no-op, so a pane re-render or a
 * session switch cannot open a second connection.
 */

import type {
  ChatReplayCursor,
  ChatReplayCursorMap,
  DeliveryView,
  LLMProvider,
  NormalizedMessage,
  ServerEvent,
  SessionActivity,
} from '@/shared/types';
import { createSessionStore, type SessionStore } from '@/modules/chat-session/store/session/sessionStore';
import { createSourceAccessReads } from '@/modules/chat-session/store/workspace/sourceAccessReads';
import { subscribeTargetFor } from '@/modules/chat-session/utils/session/delivery/replayCursor';
import { createSessionFrameIngest } from '@/modules/chat-session/store/workspace/sessionWorkspaceFrames';
import { createSessionStreamBuffers } from '@/modules/chat-session/store/workspace/sessionWorkspaceStreams';
import {
  createTranscriptSourceAccessLedger,
  type TranscriptSourceApplication,
  type TranscriptSourceEntry,
  type TranscriptSourcePageInput,
} from '@/modules/chat-session/store/core/sessionSourceAccess';

type Ref<T> = { current: T };

export type SessionWorkspaceFrameListener = (event: ServerEvent) => void;
export type SessionWorkspaceConnection = {
  /** The app's one fan-out, never a second socket opened here. */
  subscribe(listener: SessionWorkspaceFrameListener): () => void;
};
export type SessionWorkspaceActivityInput = { statusText?: string; canInterrupt?: boolean };

/**
 * The readings the binding mirrors into the refs the rest of chat already holds.
 * Bound every render; the workspace reads and writes through them so the cursor
 * and the viewed-session stream text keep one home.
 */
export type SessionWorkspaceRuntime = {
  viewSessionId?: string | null;
  provider?: LLMProvider;
  cursors?: Ref<ChatReplayCursorMap>;
  subscribeSentAt?: Ref<Map<string, number>>;
  streamTimer?: Ref<number | null>;
  streamText?: Ref<string>;
  onProcessing?: (sessionId: string, activity?: SessionWorkspaceActivityInput) => void;
  onIdle?: (sessionId: string, opts?: { ifStartedBefore?: number }) => void;
  /** Injected by the binding to keep the store→hooks edge out of this module. */
  applyActivityFrame?: (frame: {
    sessionId: string;
    rev?: unknown;
    tasks?: unknown;
    schedules?: unknown;
    deliveries?: unknown;
  }) => void;
  readDeliveries?: (sessionId: string) => readonly DeliveryView[];
};

export type SessionWorkspace = SessionStore & {
  readonly isSessionWorkspace: true;
  /** App session ids are the only keys; the pointer never clears a slot. */
  getActiveSessionId(): string | null;
  getActivity(sessionId: string): SessionActivity | undefined;
  getActivityMap(): ReadonlyMap<string, SessionActivity>;
  subscribeActivity(listener: () => void): () => void;
  markProcessing(sessionId: string, activity?: SessionWorkspaceActivityInput): void;
  markIdle(sessionId: string, opts?: { ifStartedBefore?: number }): void;
  getReplayCursor(sessionId: string): ChatReplayCursor | number | undefined;
  getSubscribeTarget(sessionId: string): { sessionId: string; lastSeq: number; runId?: string };
  noteSubscribeSent(sessionId: string, at?: number): void;
  flushStreams(sessionId?: string): void;
  attachConnection(connection: SessionWorkspaceConnection): () => void;
  onFrame(listener: SessionWorkspaceFrameListener): () => void;
  /** False when `(sessionId, runId, seq)` was already consumed by this connection. */
  ingestFrame(event: ServerEvent): boolean;
  /** The transcript reading; a viewport command can never change its identity. */
  getTranscriptSnapshot(sessionId: string): NormalizedMessage[];
  /**
   * Opens a source read chain for this session (first open / explicit retry).
   * A response is only applied while its chain is still the newest one.
   */
  beginSourceRead(sessionId: string): number;
  /** A reload / reactivation re-read; the rows on screen survive until it lands. */
  reloadSourceRead(sessionId: string): number;
  /** Applies one history page's source reading + rows; stale chains are refused. */
  acceptSourcePage(sessionId: string, chain: number, page: TranscriptSourcePageInput): TranscriptSourceApplication;
  /** The pane's current source reading + the rows it must keep, or null. */
  getSourceAccess(sessionId: string): TranscriptSourceEntry | null;
  bindRuntime(runtime: SessionWorkspaceRuntime): void;
};

export function createSessionWorkspace(options: { store?: SessionStore } = {}): SessionWorkspace {
  const store = options.store ?? createSessionStore();
  const now = () => Date.now();
  let runtime: SessionWorkspaceRuntime = {};
  let selection: string | null = null;

  // ── activity transitions: the per-session processing reading ──────────────
  let activityMap: ReadonlyMap<string, SessionActivity> = new Map();
  const activityListeners = new Set<() => void>();
  const commitActivity = (next: ReadonlyMap<string, SessionActivity>) => {
    activityMap = next;
    for (const listener of [...activityListeners]) listener();
  };
  const markProcessing = (sessionId: string, activity?: SessionWorkspaceActivityInput) => {
    if (!sessionId) return;
    const existing = activityMap.get(sessionId);
    const next: SessionActivity = {
      statusText: activity?.statusText !== undefined ? activity.statusText : existing?.statusText ?? null,
      canInterrupt: activity?.canInterrupt ?? existing?.canInterrupt ?? true,
      startedAt: existing?.startedAt ?? now(),
    };
    if (!existing || existing.statusText !== next.statusText || existing.canInterrupt !== next.canInterrupt) {
      const updated = new Map(activityMap);
      updated.set(sessionId, next);
      commitActivity(updated);
    }
    // The app-level map is the projection: a send marks processing without a frame,
    // so the port is called even when this ledger already holds the same reading.
    runtime.onProcessing?.(sessionId, activity);
  };
  const markIdle = (sessionId: string, opts?: { ifStartedBefore?: number }) => {
    if (!sessionId) return;
    const existing = activityMap.get(sessionId);
    // A newer local request started after the subscribe was sent; the idle ack
    // describes the older run and must not clear the newer one.
    const stale = opts?.ifStartedBefore !== undefined && existing !== undefined && existing.startedAt >= opts.ifStartedBefore;
    if (existing && !stale) {
      const updated = new Map(activityMap);
      updated.delete(sessionId);
      commitActivity(updated);
    }
    // The port owns the app map and its own guard; it may hold a send-marked entry.
    if (!stale) runtime.onIdle?.(sessionId, opts);
  };

  // ── replay identity: cursor and sequenced-frame consumption ────────────────
  const localCursors: ChatReplayCursorMap = new Map();
  const localSubscribeSent = new Map<string, number>();
  const cursorMap = () => runtime.cursors?.current ?? localCursors;
  const sentAtMap = () => runtime.subscribeSentAt?.current ?? localSubscribeSent;
  const readCursor = (sessionId: string) => cursorMap().get(sessionId);
  const writeCursor = (sessionId: string, cursor: ChatReplayCursor | number) => {
    cursorMap().set(sessionId, cursor);
  };

  // ── live stream buffers: one bucket per session (and per block) ────────────
  const streams = createSessionStreamBuffers(store);
  const flushStreams = (sessionId?: string) => streams.flush(sessionId);

  // ── transcript source access: the pane's availability reading ──────────────
  // The ledger owns "may this page replace the rows"; every read offers its page.
  const sourceAccess = createTranscriptSourceAccessLedger();
  const sourceReads = createSourceAccessReads({ sourceAccess, store });

  // ── the one app-scoped connection ─────────────────────────────────────────
  const frameListeners = new Set<SessionWorkspaceFrameListener>();
  const emit = (event: ServerEvent) => {
    for (const listener of [...frameListeners]) listener(event);
  };
  const ingestFrame = createSessionFrameIngest({
    store,
    viewSessionId: () => runtime.viewSessionId ?? null,
    provider: () => runtime.provider ?? 'claude',
    now,
    readCursor,
    writeCursor,
    subscribeSentAt: (sessionId) => sentAtMap().get(sessionId),
    markProcessing,
    markIdle,
    accumulateDelta: streams.accumulateDelta,
    settleStream: streams.settle,
    emit,
    applyActivityFrame: (frame) => runtime.applyActivityFrame?.(frame),
    readDeliveries: (sessionId) => runtime.readDeliveries?.(sessionId) ?? null,
  });
  let connection: { subscribe: SessionWorkspaceConnection['subscribe']; dispose: () => void } | null = null;
  const attachConnection = (next: SessionWorkspaceConnection): (() => void) => {
    if (connection?.subscribe === next.subscribe) return () => undefined;
    connection?.dispose();
    const dispose = next.subscribe((event) => { ingestFrame(event); });
    connection = { subscribe: next.subscribe, dispose };
    return () => {
      if (connection?.subscribe !== next.subscribe) return;
      connection.dispose();
      connection = null;
    };
  };

  return {
    ...store,
    ...sourceReads,
    isSessionWorkspace: true,
    setActiveSession: (sessionId: string | null) => {
      selection = sessionId;
      store.setActiveSession(sessionId);
    },
    getActiveSessionId: () => selection,
    getActivity: (sessionId: string) => activityMap.get(sessionId),
    getActivityMap: () => activityMap,
    subscribeActivity: (listener: () => void) => {
      activityListeners.add(listener);
      return () => {
        activityListeners.delete(listener);
      };
    },
    markProcessing,
    markIdle,
    getReplayCursor: readCursor,
    getSubscribeTarget: (sessionId: string) => subscribeTargetFor(sessionId, readCursor(sessionId)),
    noteSubscribeSent: (sessionId: string, at?: number) => {
      sentAtMap().set(sessionId, at ?? now());
    },
    flushStreams,
    attachConnection,
    onFrame: (listener: SessionWorkspaceFrameListener) => {
      frameListeners.add(listener);
      return () => {
        frameListeners.delete(listener);
      };
    },
    ingestFrame,
    getTranscriptSnapshot: (sessionId: string) => store.getMessages(sessionId),
    beginSourceRead: (sessionId: string) => sourceAccess.begin(sessionId),
    reloadSourceRead: (sessionId: string) => sourceAccess.reload(sessionId),
    acceptSourcePage: (sessionId: string, chain: number, page: TranscriptSourcePageInput) =>
      sourceAccess.accept(sessionId, chain, page),
    getSourceAccess: (sessionId: string) => sourceAccess.get(sessionId),
    bindRuntime: (next: SessionWorkspaceRuntime) => {
      runtime = next;
      streams.bindSinks({
        viewSessionId: () => runtime.viewSessionId ?? null,
        provider: () => runtime.provider ?? 'claude',
        timer: runtime.streamTimer,
        text: runtime.streamText,
      });
    },
  };
}

export function isSessionWorkspace(value: unknown): value is SessionWorkspace {
  return typeof value === 'object' && value !== null && (value as { isSessionWorkspace?: unknown }).isSessionWorkspace === true;
}
