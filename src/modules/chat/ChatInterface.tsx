import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDownIcon, PencilIcon } from 'lucide-react';

import { NextTaskBanner, useTasksSettings } from '@/modules/task-master';
import { useWebSocket } from '@/shared/context/WebSocketContext';
import { invalidateProjectFileIndex, resolveFileIndexProjectId } from '@/modules/file-tree';
import { MarkdownWorkspaceContext, PermissionContext } from '@/modules/chat-session';
import { api } from '@/shared/api';
import { PROVIDER_DESCRIPTORS } from '@/shared/constants';
import { readModelOptionProviderId } from '@/shared/utils';
import { newControlRequestId } from '@/modules/chat/utils/controlRequestId';
import type {
  ChatMessage,
  ChatReplayCursorMap,
  Project,
  ProjectSession,
  SessionEstablishedContext,
  SessionNavigationOptions,
  TranscriptExportAction,
  UiNavigateReveal,
} from '@/shared/types';
import { useChatProviderState } from '@/modules/chat-session';
import type { TranscriptSourceAccessReading } from '@/modules/chat-session';
import { useScheduledMessages } from '@/modules/chat-composer';
import { useChatSessionState } from '@/modules/chat-session';
import { findUnansweredUserTurn } from '@/modules/chat-session';
import { useInputOutline } from '@/modules/chat-support';
import { InputOutlineDrawer } from '@/modules/chat-support';
import { useChatRealtimeHandlers } from '@/modules/chat-session';
import { useChatComposerState } from '@/modules/chat-composer';
import { useVoiceShortcuts } from '@/modules/chat-support';
import type { DictationToggleRegistration } from '@/modules/chat-support';
import { useActivityDockTurn } from '@/modules/chat-session';
import { useTranscriptSelection } from '@/modules/chat-transcript';
import { useSessionStore } from '@/modules/chat-session';
import { useUiNavigate } from '@/modules/chat-support';
import { useUiStateResponder } from '@/modules/chat-support';
import { UiNavigatePrompt } from '@/modules/chat-support';
import { subscribeTargetFor } from '@/modules/chat-session';
import { createChatSession } from '@/modules/chat-session';
import {
  useProcessingSessions,
  useSessionProtectionActions,
} from '@/shared/context/SessionProtectionContext';
import { useProviderLifecycleDefaults } from '@/shared/hooks/useProviderCapabilities';
import { useNewSessionLifecycle } from '@/modules/chat/hooks/useNewSessionLifecycle';
import { skipsVoiceAutoStart } from '@/modules/chat/utils/voiceAutoStartSeam';
import { useDeviceSettings } from '@/shared/hooks/useDeviceSettings';
import {
  consumePendingLocateRequest,
  subscribeToLocateRequests,
} from '@/shared/chatMessageLocator';
import ChatMessagesPane from '@/modules/chat/transcript/ChatMessagesPane';
import ReaderReadOnlyNotice from '@/modules/chat/ReaderReadOnlyNotice';
import { useSharedInstanceAccess } from '@/shared/context/SharedInstanceAccessContext';
import { ChatComposer } from '@/modules/chat-composer';
import { useModelFallbackNotice, usePermissionModeNotice } from '@/modules/chat/hooks/useComposerControlNotices';
import { readRecoveryPermissionModeNotice } from '@/modules/chat/utils/recoveryPermissionModeNotice';
import { ComposerModelMenu } from '@/modules/chat-composer';
import { PermissionRequestsBanner } from '@/modules/chat-composer';
import {
  VoicePendingMessageCard,
  VoiceRealtimeBar,
  collectUndeliveredUtterances,
  primeVoiceCues,
  releaseWarmMicrophoneSource,
  useFollowSentRun,
  useVoiceRealtimeSession,
  warmMicrophoneSource,
} from '@/modules/chat-voice';
import { CommandResultModal } from '@/modules/chat-support';
import { downloadTranscriptExport } from '@/modules/chat/export/chatExport';
import {
  findLatestReplyItems,
  resolveReplyReference,
} from '@/modules/chat-transcript';

import { useRegisterTranscriptExport } from '@/shared/context/TranscriptExportContext';

/** Stable empty list for a draft that points at no reply items. */
const NO_REPLY_ORDINALS: readonly number[] = [];

type ChatInterfaceProps = {
  isActive: boolean;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  onFileOpen?: (filePath: string, diffInfo?: any) => void;
  onNavigateToSession?: (targetSessionId: string, options?: SessionNavigationOptions) => void;
  onSessionEstablished?: (sessionId: string, context: SessionEstablishedContext) => void;
  onShowSettings?: () => void;
  showRawParameters?: boolean;
  showThinking?: boolean;
  sendByCtrlEnter?: boolean;
  externalMessageUpdate?: number;
  newSessionTrigger?: number;
  onTaskClick?: (...args: unknown[]) => void;
  onShowAllTasks?: (() => void) | null;
  /**
   * Reveals a diff or a task an incoming MCP navigation asked for, switching the
   * workspace to the panel that owns it. Implemented by the workspace, which is
   * the only place that can switch tabs; answers false when it cannot.
   */
  onRevealNavigate?: (reveal: UiNavigateReveal) => boolean;
  /**
   * The notice slot mounted above the transcript, supplied by the workspace. The notices module
   * owns it; chat must not import that feature module's slot itself (char supplied by the
   * workspace, which already imports both barrels), so the workspace hands the node down.
   */
  noticeSlot?: React.ReactNode;
};

/**
 * Used by the project-workspace module (via the chat barrel) to render a
 * project session's chat tab; it owns the session, provider, realtime and
 * composer state that ChatMessagesPane and ChatComposer render.
 */
function ChatInterface({
  isActive,
  selectedProject,
  selectedSession,
  ws,
  sendMessage,
  onFileOpen,
  onNavigateToSession,
  onSessionEstablished,
  onShowSettings,
  showRawParameters,
  showThinking,
  sendByCtrlEnter,
  externalMessageUpdate,
  newSessionTrigger,
  onShowAllTasks,
  onRevealNavigate,
  noticeSlot,
}: ChatInterfaceProps) {
  const { tasksEnabled, isTaskMasterInstalled } = useTasksSettings();
  const { subscribe, isConnected } = useWebSocket();
  const { t } = useTranslation('chat');
  // Reader: transcript stays, no write controls. Single-user keeps the default access.
  const access = useSharedInstanceAccess();
  const readOnly = access.readOnly;
  const processingSessions = useProcessingSessions();
  const {
    markSessionProcessing: onSessionProcessing,
    markSessionIdle: onSessionIdle,
  } = useSessionProtectionActions();

  // A turn just ended, so an agent may have written files since this tab read
  // the project's flat file index. Mark it stale rather than fetching here: the
  // next @-mention / palette activation pays one shared revalidation, and the
  // currently open dropdown keeps its old list in the meantime. The project id
  // is held as primitives so the idle callback stays stable across renders.
  const sessionFileIndexProjectId = selectedSession?.__projectId ?? null;
  const selectedFileIndexProjectId = selectedProject?.projectId ?? null;
  const invalidateFileIndexForSession = useCallback(() => {
    const projectId = resolveFileIndexProjectId(
      { __projectId: sessionFileIndexProjectId },
      { projectId: selectedFileIndexProjectId },
    );
    if (projectId) {
      invalidateProjectFileIndex(projectId);
    }
  }, [sessionFileIndexProjectId, selectedFileIndexProjectId]);

  const markSessionIdle = useCallback(
    (sessionId: string | null | undefined) => {
      onSessionIdle(sessionId);
      invalidateFileIndexForSession();
    },
    [invalidateFileIndexForSession, onSessionIdle],
  );

  const sessionStore = useSessionStore();
  const streamTimerRef = useRef<number | null>(null);
  const accumulatedStreamRef = useRef('');
  // When each session's `chat.subscribe` was last sent; idle acks older than
  // a later local request are discarded as stale.
  const statusCheckSentAtRef = useRef(new Map<string, number>());
  // Per-session replay cursor: which run this client's `seq` count belongs to,
  // and how far into it. Written by the realtime handler on every sequenced
  // frame and every `chat_subscribed` ack; read whenever a `chat.subscribe` is
  // sent so the server replays only the events this client actually missed —
  // and, when the run changed underneath the cursor, replays from the start.
  const lastSeqRef = useRef<ChatReplayCursorMap>(new Map());
  // The processing map as of the last commit, for the callbacks below that are
  // subscribed once and must not be resubscribed when a turn starts or ends.
  // Synced in an effect rather than during render: a render-time write to a ref
  // is exactly the pattern React's own lint rejects in a component body.
  const processingSessionsRef = useRef(processingSessions);
  useEffect(() => {
    processingSessionsRef.current = processingSessions;
  });

  const resetStreamingState = useCallback(() => {
    if (streamTimerRef.current) {
      clearTimeout(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    accumulatedStreamRef.current = '';
  }, []);


  const {
    chatMessages,
    addMessage,
    markUserTurnUndelivered,
    markUserTurnFailed,
    clearUserTurnFailure,
    restoreUserTurn,
    sessionActivity,
    isProcessing,
    canAbortSession,
    currentSessionId,
    setCurrentSessionId,
    isLoadingSessionMessages,
    isLoadingMoreMessages,
    hasMoreMessages,
    totalMessages, loadedMessageCount,
    isUserScrolledUp,
    setIsUserScrolledUp,
    liveFrame,
    setLiveFrame,
    authoritativeReading,
    visibleMessages,
    showEarlierMessages,
    showAllMessages,
    loadOlderPage,
    loadAllMessages,
    loadFullTranscript,
    allMessagesLoaded,
    isLoadingAllMessages,
    loadAllJustFinished,
    olderPageError,
    retryOlderPage,
    createDiff,
    scrollContainerRef,
    scrollContentRef,
    scrollToBottom,
    scrollToBottomAndReset,
    handleScroll,
    requestLatestMessages,
    jumpToMessage,
    jumpToLoadedMessage,
  } = useChatSessionState({
    isActive,
    selectedProject,
    selectedSession,
    ws,
    sendMessage,
    externalMessageUpdate,
    newSessionTrigger,
    processingSessions,
    onSessionIdle: markSessionIdle,
    resetStreamingState,
    statusCheckSentAtRef,
    lastSeqRef,
    sessionStore,
  });

  /**
   * The transcript-source reading for the open session, and its explicit
   * re-read.
   *
   * The reading is owned by the workspace's source ledger (opened per history
   * read, refused when its chain is superseded); the pane only draws it. Retry
   * issues the ordinary latest-page read, which opens a NEW request chain — a
   * response from the failed chain can no longer replace the rendered rows.
   */
  const sourceAccessSessionId = selectedSession?.id ?? currentSessionId ?? null;
  const sourceAccess: TranscriptSourceAccessReading | null = sourceAccessSessionId
    ? sessionStore.getSourceAccess?.(sourceAccessSessionId)?.reading ?? null
    : null;
  const retrySourceAvailability = useCallback(() => {
    if (sourceAccessSessionId) void requestLatestMessages(sourceAccessSessionId);
  }, [requestLatestMessages, sourceAccessSessionId]);

  // The input outline drawer's entries: the session's user inputs, each a jump
  // destination for the shared `jumpToMessage`.
  const {
    provider,
    setProvider,
    providerModels,
    setStoredProviderModel,
    currentProviderEffort,
    currentProviderEffortOptions,
    currentProviderModel,
    currentProviderModelProviderId,
    currentProviderModelOptions,
    permissionMode,
    recordedPermissionModeSource,
    defaultPermissionMode,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    availablePermissionModes,
    selectPermissionMode,
    cyclePermissionMode,
    providerModelCatalog,
    providerModelsLoading,
    providerModelActions,
    selectProviderModel,
    rebindProviderServiceProfile,
    selectProviderEffort,
    resolvePermissionModeForProvider,
    supportsMessageEditing,
    providerCapabilitiesLoaded,
    supportsSessionForking,
    attachmentMode,
    modelSelectionPending,
    awaitPendingModelSelection,
    applyResolvedSessionModel,
    requestRuntimeCatalogRefresh,
  } = useChatProviderState({ selectedSession, selectedProject, currentSessionId });

  /*
   * The next-new-session lifecycle choice.
   *
   * The capability matrix is the only source of a provider's default; until it
   * arrives the switch is hidden (`canToggle` is false). The controller owns the
   * one-selectable override and spends it after a successful creation, so the
   * switch's position and the created row's lifecycle mode cannot disagree.
   */
  const providerLifecycleDefaults = useProviderLifecycleDefaults();
  /**
   * Whether the provider's resident process takes a prompt while a turn is in
   * flight. Read off the same capability record the lifecycle switch uses; an
   * absent value keeps the historical "resident takes it" behaviour rather than
   * inventing an answer before the matrix loads.
   */
  const acceptsBusyInput = providerLifecycleDefaults[provider]?.acceptsBusyInput ?? true;
  const {
    mode: newSessionLifecycleMode,
    canToggle: canToggleNewSessionLifecycle,
    toggle: toggleNewSessionLifecycle,
    spend: spendNewSessionLifecycle,
    lifecycleModeForCreate,
  } = useNewSessionLifecycle(provider, providerLifecycleDefaults[provider] ?? null);

  const inputOutline = useInputOutline({
    isActive,
    sessionId: currentSessionId ?? selectedSession?.id ?? null,
    sessionStore,
  });
  const { isMobile } = useDeviceSettings({ trackPWA: false });

  /** Opens a session on the workspace's route, the way a sidebar click would. */
  const handleUiNavigateToSession = useCallback((sessionId: string) => {
    onNavigateToSession?.(sessionId);
  }, [onNavigateToSession]);

  /**
   * Names the session an incoming navigation targets, for the confirmation bar.
   *
   * The project's own listing already carries every session's title, so the bar
   * can name a session that is not the open one; the open session is consulted
   * as well because a freshly created session reaches `selectedSession` before
   * the listing is refreshed.
   */
  const resolveUiNavigateSessionTitle = useCallback((sessionId: string): string | null => {
    const listed = selectedProject?.sessions?.find((session) => session.id === sessionId);
    const listedTitle = listed?.summary || listed?.title || listed?.name;
    if (listedTitle && listedTitle.trim()) {
      return listedTitle.trim();
    }
    if (selectedSession?.id === sessionId) {
      const openTitle = selectedSession.summary || selectedSession.title;
      return openTitle && openTitle.trim() ? openTitle.trim() : null;
    }
    return null;
  }, [selectedProject, selectedSession]);

  // Incoming MCP navigation requests: an external client asking this device to
  // open a session and place the transcript inside it. Mounted here rather than
  // in the websocket provider because the two entries that actually place the
  // transcript — `jumpToMessage` and `scrollToBottomAndReset` — live in this
  // component's session state, while the provider sits above the router and owns
  // no route of its own. `subscribe` is the provider's own fan-out, so this is
  // the same socket the rest of the app reads.
  const uiNavigate = useUiNavigate({
    subscribe,
    sendMessage,
    navigateToSession: handleUiNavigateToSession,
    activeSessionId: currentSessionId ?? selectedSession?.id ?? null,
    locateMessage: jumpToMessage,
    scrollToLatest: scrollToBottomAndReset,
    resolveSessionTitle: resolveUiNavigateSessionTitle,
    revealTarget: onRevealNavigate,
  });

  // A "locate this message" request from another module (the architecture
  // inspector's mention hits). The subscription only bumps a counter; the
  // request is CONSUMED once this pane is active, because centring a message in
  // a hidden pane does nothing (`WorkspaceMain` keeps Chat mounted behind the
  // architecture tab). A request made while hidden therefore waits in the
  // shared store until the tab becomes visible.
  const [locateSignal, setLocateSignal] = useState(0);
  // The id of the last locate request that found no message. `null` hides the
  // light status line; a new request clears it before the jump is attempted.
  const [locateMissId, setLocateMissId] = useState<string | null>(null);
  useEffect(
    () => subscribeToLocateRequests(() => setLocateSignal((signal) => signal + 1)),
    [],
  );
  useEffect(() => {
    if (!isActive) return undefined;
    const request = consumePendingLocateRequest();
    if (request === null) return undefined;
    let cancelled = false;
    setLocateMissId(null);
    void jumpToMessage(request.messageId).then((found) => {
      if (!cancelled && !found) setLocateMissId(request.messageId);
    });
    return () => {
      cancelled = true;
    };
  }, [isActive, locateSignal, jumpToMessage]);

  // How many of this session's messages are still waiting to be sent, read off the
  // transcript the chat state owns. The conversation's live state — the open
  // project and session, the pending approvals, the queue — is what an MCP caller's
  // `ui_visible_context` reads, so the answer to a `ui.state_request` is composed
  // here where that state lives, alongside the navigation responder above.
  const queuedMessageCount = useMemo(
    () => chatMessages.filter((message) => message.commandState === 'queued').length,
    [chatMessages],
  );
  useUiStateResponder({
    subscribe,
    sendMessage,
    selectedProject: selectedProject?.projectId ?? null,
    selectedSession: currentSessionId ?? selectedSession?.id ?? null,
    pendingApprovals: pendingPermissionRequests.length,
    queuedMessages: queuedMessageCount,
  });

  // Publish this conversation's export into the shared seam the workspace
  // header's overflow menu reads, so the menu can offer Export without either
  // module importing the other. Null while there is nothing to export, and the
  // menu then hides its export group entirely.
  const transcriptExport = useMemo<TranscriptExportAction | null>(() => {
    if (chatMessages.length === 0) return null;
    const sessionTitle = selectedSession?.summary || selectedSession?.title;
    return {
      messages: chatMessages,
      sessionTitle,
      provider,
      selectedProject,
      createDiff,
      onLoadFullTranscript: loadFullTranscript,
      runExport: async (format) => {
        // The transcript is paged; without this the export would silently be the
        // last page rather than the conversation.
        const fullMessages = (await loadFullTranscript?.()) ?? chatMessages;
        await downloadTranscriptExport(format, {
          messages: fullMessages.length > 0 ? fullMessages : chatMessages,
          sessionTitle: sessionTitle?.trim() || t('export.untitled'),
          provider,
          selectedProject,
          createDiff,
        });
      },
    };
  }, [chatMessages, createDiff, loadFullTranscript, provider, selectedProject, selectedSession, t]);
  useRegisterTranscriptExport(transcriptExport);

  // Brand-new conversation: the composer allocated a stable session id via
  // the session gateway before the first send. Record it locally and put it
  // in the URL — this id never changes again, so there is no later handoff.
  const handleSessionEstablished = useCallback<NonNullable<ChatInterfaceProps['onSessionEstablished']>>((sessionId, context) => {
    setCurrentSessionId(sessionId);
    onSessionEstablished?.(sessionId, context);
    onNavigateToSession?.(sessionId);
  }, [setCurrentSessionId, onSessionEstablished, onNavigateToSession]);

  /*
   * Live Voice and the ordinary text composer are mutually exclusive inputs
   * (GOAL-033 / AC-316) sharing this one pane's session/transcript. Defaults
   * to `'text'` so no session is surprised into an open microphone by
   * reloading or switching sessions — entering Live Voice is always an
   * explicit action.
   */
  const voiceSessionId = currentSessionId ?? selectedSession?.id ?? null;
  /**
   * Which session Live Voice was entered for, or `null` while the text composer
   * is showing.
   *
   * The mode is DERIVED from this rather than stored as its own flag: storing a
   * `'voice'` flag and clearing it from an effect on session change meant every
   * session switch rendered the bar once before the effect corrected it, and a
   * live microphone connection briefly outlived the session it was bound to. Held
   * this way, switching sessions falls back to the text composer in the same
   * render, because the remembered id simply stops matching.
   */
  const [voiceModeSession, setVoiceModeSession] = useState<string | null>(null);
  const composerMode: 'text' | 'voice' = voiceModeSession !== null && voiceModeSession === voiceSessionId ? 'voice' : 'text';
  /**
   * True only for the window in which a brand-new conversation's Live Voice
   * entry is asking the session gateway for the id the voice connection has to
   * bind to. The entry is held unavailable for that window alone — it used to
   * be unavailable whenever no id existed yet, which made it dead in the very
   * conversation a reader most wants it in.
   */
  const [voiceEntryAllocating, setVoiceEntryAllocating] = useState(false);
  /**
   * The visible reply an allocation that failed leaves behind, or `null`.
   *
   * A notice rather than a disable: the entry stays tappable so the reader can
   * try again, and answerless taps are exactly what the visible-notice contract
   * on `ChatComposer` exists to prevent.
   */
  const [voiceEntryNotice, setVoiceEntryNotice] = useState<string | null>(null);

  /**
   * The cross-profile model pick waiting for an explicit confirmation.
   *
   * Choosing a model another service profile advertises does not change the
   * session silently: the process has to be re-opened under that profile, so
   * the pick is held here until the person confirms in the dialog below.
   */
  const [pendingServiceProfileRebind, setPendingServiceProfileRebind] = useState<{
    model: string;
    serviceProfileId: string;
    profileLabel: string;
  } | null>(null);
  /** A failed or refused model change, shown above the composer (`role="alert"`). */
  const [modelSelectionNotice, setModelSelectionNotice] = useState<string | null>(null);

  /**
   * A model substitution and a live permission-mode mismatch, both persistent
   * until dismissed and both reset when the viewed session changes. The hooks
   * own their state so this page stays inside the size baseline.
   */
  const viewSessionId = selectedSession?.id || currentSessionId || null;
  const {
    notice: modelFallbackNotice,
    onFallback: handleModelFallback,
    dismiss: dismissModelFallbackNotice,
  } = useModelFallbackNotice({ viewSessionId, applyResolvedSessionModel });
  const {
    notice: permissionModeNotice,
    onLive: handlePermissionModeLive,
    dismiss: dismissPermissionModeNotice,
  } = usePermissionModeNotice({
    displayedMode: permissionMode,
    viewSessionId,
  });
  // Derived, not stored: switching mode or sending (which records it) resolves it.
  const recoveryPermissionModeNotice = readRecoveryPermissionModeNotice({
    displayedMode: permissionMode,
    modeSource: recordedPermissionModeSource,
    defaultMode: defaultPermissionMode,
  });

  /**
   * The latest run failure, used to mark the optimistic user row it left
   * unanswered. A counter makes two identical failures two events (a retry that
   * fails the same way must mark the row again).
   */
  const [runFailure, setRunFailure] = useState<{
    sessionId: string;
    code?: string;
    message?: string;
    token: number;
  } | null>(null);
  const runFailureTokenRef = useRef(0);
  const handledRunFailureTokenRef = useRef(0);

  // A brand-new conversation (New Session, no row allocated yet) has no id to
  // bind a voice connection to. The server keys `session_send` on the id, so
  // the entry allocates one FIRST — through the same session gateway the
  // composer's first send uses — and then enters voice mode on the id it
  // returned. The mode has to be set to that NEW id, not to the still-null
  // `voiceSessionId` captured at tap time: `composerMode` is derived by matching
  // the two, so the stale null would leave the composer in 'text' after the
  // re-render and the bar would never appear.
  const enterVoiceMode = useCallback(async () => {
    // The microphone is the slow leg of the first "Connecting voice…" window: permission, the
    // capture `AudioContext`, and the worklet bundle load all happen before the first frame can
    // be captured. Begin that on the TAP itself — in parallel with the allocation below — instead
    // of after it; `useVoiceRealtimeSession`'s `start()` adopts this warmed acquisition, so what
    // is said while the socket is still dialing reaches the hook's pending-frame buffer.
    // ...but a spec that injects a file instead (the seam below) has declared that this page never
    // touches the microphone, and its criterion reads the `getUserMedia` count as 0 — so the
    // warm-up obeys the same seam as the capture start rather than opening the microphone anyway.
    if (!skipsVoiceAutoStart()) void warmMicrophoneSource();
    // The Live Voice cues are synthesized locally, but a browser only lets this document start audio
    // from a gesture — this tap. Primed here, beside the microphone warm-up, so the entry cue is
    // already allowed to sound by the time the first captured frame arrives.
    primeVoiceCues();
    if (voiceSessionId) {
      setVoiceEntryNotice(null);
      setVoiceModeSession(voiceSessionId);
      return;
    }
    setVoiceEntryNotice(null);
    setVoiceEntryAllocating(true);
    try {
      if (!selectedProject) {
        throw new Error('no project open to allocate a session for');
      }
      // The switch's position for THIS allocation. Absent means "follow the
      // provider default", which the server resolves as it mints the row; an
      // explicit value is the person's one-session override. Either way the mode
      // is stored before this call returns, so the voice turn that follows
      // cannot start under a mode the page is not showing.
      const lifecycleMode = lifecycleModeForCreate();
      const created = await createChatSession({
        provider,
        projectPath: selectedProject.fullPath || selectedProject.path || '',
        // The selection the page is showing, stated on the allocation itself. This
        // conversation's first turn is the relay's `session_send` — an utterance,
        // not a composer send — so it carries no model, and this call is the only
        // chance to record one before the child process exists. Without it the
        // session runs the provider CLI's default with none of the custom model's
        // env rows applied (measured 2026-10-15: `--model default`, no
        // ANTHROPIC_BASE_URL, host account spent instead of the entry's gateway).
        model: currentProviderModel,
        modelProviderId: currentProviderModelProviderId,
        effort: currentProviderEffort,
        permissionMode,
        ...(lifecycleMode === undefined ? {} : { lifecycleMode }),
      });
      handleSessionEstablished(created.sessionId, {
        provider,
        project: selectedProject,
        summary: created.sessionName || undefined,
      });
      // The override was spent on the session it was set for. Clearing it here
      // is what makes the NEXT new session draw the provider default again — a
      // manually switched-off session does not stick.
      spendNewSessionLifecycle();
      setVoiceModeSession(created.sessionId);
    } catch (error) {
      // The tap ended without voice mode ever starting, so nothing will adopt the microphone
      // opened above: release it rather than leave the capture running behind a notice.
      releaseWarmMicrophoneSource();
      console.error('Live Voice session allocation failed:', error);
      // The same notice the entry shows when it cannot start a connection for
      // this conversation — now answering a failed ALLOCATION rather than the
      // absence of a conversation, since the entry no longer needs one to exist.
      setVoiceEntryNotice(
        t('voice.realtime.needsSession', {
          defaultValue: 'Live Voice needs a conversation. Send a message first, then start Live Voice.',
        }),
      );
    } finally {
      setVoiceEntryAllocating(false);
    }
  }, [
    voiceSessionId,
    selectedProject,
    provider,
    handleSessionEstablished,
    t,
    // Both are stable controller commands; the mode is read at call time, so a
    // stale render cannot allocate with the switch position of a moment ago.
    lifecycleModeForCreate,
    spendNewSessionLifecycle,
    addMessage,
    // The three selections the allocation states; a callback that read them from a
    // stale render would mint the row with the model the page showed a moment ago.
    currentProviderModel,
    currentProviderEffort,
    permissionMode,
  ]);
  const exitVoiceMode = useCallback(() => setVoiceModeSession(null), []);

  /**
   * The composer's current dictation toggle, registered by the composer.
   *
   * A ref rather than a lifted callback because the composer re-creates its
   * handler on every draft/caret change; the pane only ever needs the latest one
   * at the instant a bound key is pressed. Registered and cleared by the composer
   * itself, so leaving text mode (where the composer unmounts) also retires the
   * shortcut rather than calling into a gone component.
   */
  const dictationRegistration = useRef<DictationToggleRegistration | null>(null);
  const registerDictationToggle = useCallback((registration: DictationToggleRegistration | null) => {
    dictationRegistration.current = registration;
  }, []);

  // A tap whose allocation is still in flight when the pane goes away would otherwise leave the
  // prewarmed microphone running with no owner. Once capture has started the hook owns the source
  // and its own unmount cleanup ends it, so this only ever releases an unstarted warm-up.
  useEffect(() => () => releaseWarmMicrophoneSource(), []);

  /**
   * The Live Voice connection is owned HERE, not by the bar that renders its
   * controls (GOAL-033 / AC-316-317). AC-317 requires the model's transcription
   * of the user's own audio to appear in the TRANSCRIPT — a sibling of the bar —
   * so the state has to live at the pane that renders both.
   */
  // A spoken instruction opens its run on the server, with no socket of this page bound to it,
  // so none of the reply's frames stream in. Re-reading once on `sent` showed only the first words
  // of the answer; this keeps reading until the run ends.
  const { follow: followSentVoiceRun } = useFollowSentRun({
    sessionId: voiceSessionId,
    isWorking: isProcessing,
    refresh: (sessionId) => {
      void requestLatestMessages(sessionId, isActive);
    },
  });
  const voice = useVoiceRealtimeSession({
    sessionId: voiceSessionId,
    onSent: followSentVoiceRun,
    // The session's own transcript, exactly what the pane renders — Live Voice adds no rows of its
    // own to it any more. The hook reads this through a ref, so passing the array by identity on
    // every render is free.
    contextMessages: visibleMessages,
  });
  const { start: startVoiceCapture, end: endVoiceCapture } = voice;

  /**
   * THE TRANSCRIPT IS THE TRANSCRIPT (operator's ruling, 2026-10-14).
   *
   * There is no voice-specific row algebra here any more. What the person said reaches the
   * conversation the one way anything does — as the ordinary message the model relayed — and this
   * pane renders exactly the session's own messages, in Live Voice mode as in any other. The rows
   * this used to add (a line per refused utterance, per segment with no transcript, per segment the
   * ACK reported lost, and a closing line counting the words that never reached the screen) are
   * gone: they were a second, voice-only account of a conversation that already has one, and they
   * were what made the mode read as a different, noisier page. The live transcript of what is being
   * said right now is still on screen — on the bar's own caption line, where it belongs.
   *
   * Nothing replaces it. A refusal, a lost segment and a dead connection are reported on the bar
   * (the phase, and the one failure sentence), and the words a leave never delivered are handed back
   * to the composer's draft on the way out — see `handleVoiceExit`.
   */
  // Live Voice captures continuously from the moment the mode is entered — there
  // is no "press start" gesture in the shipped UI. The skip flag lets a spec that
  // wants the file-injection path instead suppress this and drive
  // `startWithFile` itself.
  useEffect(() => {
    if (composerMode !== 'voice') {
      return;
    }
    if (skipsVoiceAutoStart()) {
      // This spec drives `startWithFile` itself, so nothing will adopt the tap's warm-up.
      releaseWarmMicrophoneSource();
      return;
    }
    startVoiceCapture();
    // Leaving voice mode — an explicit End, or the pane moving to another session, which
    // makes `composerMode` fall back to 'text' in the same render — must also end the
    // connection. Nothing did: the bar unmounted, the microphone and the upstream session
    // stayed up, and the next mode entry opened a second one beside them.
    return () => endVoiceCapture();
  }, [composerMode, voiceSessionId, startVoiceCapture, endVoiceCapture]);

  /**
   * Whether the activity dock is drawing a turn, from the dock's own decision
   * (server-backed freshness plus this client's processing entry). The empty-box
   * suggestion chips obey it: the local `isLoading` mark can already be clear
   * while a server-confirmed turn — a voice turn, another client's turn, a
   * reloaded page — is still running, and the chips must follow the status bar
   * rather than the local mark. Read here, above the composer hook, because the
   * chips' `visible` is an input to it. `sendFailed` is deliberately not passed:
   * it lives inside the composer hook and cannot change this answer, since it
   * only replaces the dock's reading when there is no turn at all.
   */
  const isDockTurnShown = useActivityDockTurn({
    sessionId: currentSessionId ?? selectedSession?.id ?? null,
    activity: sessionActivity,
  });

  /**
   * The passage selected inside the transcript, recorded into the selection
   * store for its two readers (the floating action and the composer's Suggest
   * anchor). Installing the listeners here keeps the state — and therefore the
   * re-render a settle would cause — out of the transcript itself.
   */
  useTranscriptSelection();

  /**
   * Stable identity of the last assistant reply, the model chips' draw key.
   *
   * The provider's own id is preferred (`id` for a streamed row, `transcriptRowId`
   * for a read one); a row carrying neither falls back to its timestamp and index,
   * which is stable across re-renders of the same transcript. A new value means
   * the assistant answered again, and that is the only thing that asks the server
   * for another batch.
   */
  const lastAssistantMessageId = useMemo(() => {
    for (let index = chatMessages.length - 1; index >= 0; index -= 1) {
      const message = chatMessages[index];
      if (message.type !== 'assistant') {
        continue;
      }
      return message.id
        ?? message.transcriptRowId
        ?? message.blockKey
        ?? `assistant-${index}-${String(message.timestamp)}`;
    }
    return null;
  }, [chatMessages]);

  const {
    input,
    setInput,
    textareaRef,
    inputHighlightRef,
    isTextareaExpanded,
    slashCommandsCount,
    filteredCommands,
    frequentCommands,
    commandQuery,
    showCommandMenu,
    selectedCommandIndex,
    resetCommandMenuState,
    handleCommandSelect,
    handleToggleCommandMenu,
    showFileDropdown,
    filteredFiles,
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    attachedFiles,
    setAttachedFiles,
    fileErrors,
    getRootProps,
    getInputProps,
    isDragActive,
    openAttachmentPicker,
    handleSubmit,
    queuedDraft,
    editQueuedDraft,
    deleteQueuedDraft,
    handleVoiceTranscript,
    handleVoiceListeningStart,
    voiceRange,
    handleInputChange,
    handleKeyDown,
    handlePaste,
    handleTextareaClick,
    handleTextareaInput,
    syncInputOverlayScroll,
    handleClearInput,
    handleAbortSession,
    handlePermissionDecision,
    handleGrantToolPermission,
    handleInputFocusChange,
    commandModalPayload,
    closeCommandModal,
    showCostModal,
    editingAnchorId,
    beginEditMessage,
    cancelEditMessage,
    editAsNewSource,
    beginEditAsNewMessage,
    cancelEditAsNewMessage,
    submitComposerMessage,
    draftScope,
    sendFailed,
    sendNotice,
    dismissSendNotice,
    handleRetryFailedSend,
    chipStrip,
    draftRewrite,
  } = useChatComposerState({
    selectedProject,
    selectedSession,
    currentSessionId,
    provider,
    acceptsBusyInput,
    attachmentMode,
    permissionMode,
    cyclePermissionMode,
    currentProviderModel,
    currentProviderModelProviderId,
    currentProviderEffort,
    modelSelectionPending,
    awaitPendingModelSelection,
    isLoading: isProcessing,
    // The chips' idle-only reading comes from the dock, not from the local
    // processing mark alone: a server-confirmed turn outlives that mark.
    isDockTurnShown,
    processingSessions,
    canAbortSession,
    // `/cost` reads the authoritative session reading. The composer's own
    // counter is the `tokenBudget` prop on ChatComposer, fed the live frame.
    authoritativeReading,
    sendMessage,
    // A closed socket cannot carry the send, so the composer has to know: it
    // fails such a send at once rather than arming a deadline for an answer
    // that cannot arrive.
    isConnected,
    sendByCtrlEnter,
    onSessionProcessing,
    // The send path marks a turn before the frame leaves the socket, so it needs
    // the other half of that pair: a send the server never took takes the mark
    // back, or the dock keeps claiming a turn that was never started.
    onSessionIdle: markSessionIdle,
    // The answer to the send that is in flight arrives as a socket frame; the
    // composer listens for the first one the server addresses to the session.
    subscribe,
    onSessionEstablished: handleSessionEstablished,
    onFileOpen,
    onShowSettings,
    scrollToBottom,
    addMessage,
    // A send that was never delivered hides the row it added; its retry puts the
    // same row back rather than minting a second one for one message.
    markUserTurnUndelivered,
    restoreUserTurn,
    // The composer hands a message to a resident process through the same store
    // the live `command_lifecycle` events land in, so the row it writes is the
    // row those events update — one object per held command, not two halves
    // that a refresh could separate.
    addResidentPending: sessionStore.addResidentPending,
    // The switch's position for the next brand-new session: an explicit mode
    // when the person overrode the provider default, or `undefined` to let the
    // server apply the default it declared. The spend callback clears the
    // override once that session exists, so the next New Session starts from
    // the default again.
    newSessionLifecycleMode: lifecycleModeForCreate(),
    onNewSessionLifecycleSpent: spendNewSessionLifecycle,
    setIsUserScrolledUp,
    setPendingPermissionRequests,
    resolvePermissionModeForProvider,
    lastAssistantMessageId,
  });

  // The floating action has no strip to click: accept its passage through the
  // composer's one quoted entry (a harness that omits the strip draws no action).
  const acceptQuotedSelection = useCallback((text: string) =>
    chipStrip?.onAccept?.({ id: 'quoted-0', text, source: 'quoted', index: 0 }), [chipStrip]);

  /**
   * What the draft points at in the latest assistant reply.
   *
   * One derivation for both surfaces: the composer's preview line and the
   * transcript's item highlight read this same reference, so they cannot
   * disagree about which point 「1–2」 means. `findLatestReplyItems` answers
   * null when the last reply has no numbered structure — the preview then says
   * nothing rather than reaching back to an older reply.
   */
  const latestReplyItems = useMemo(
    () => findLatestReplyItems(visibleMessages),
    [visibleMessages],
  );
  const replyReference = useMemo(
    () =>
      latestReplyItems && input.trim()
        ? resolveReplyReference(input, latestReplyItems.items)
        : null,
    [latestReplyItems, input],
  );
  /** The ordinals the draft names, for the transcript's highlight. */
  const highlightedReplyOrdinals = useMemo(
    () =>
      replyReference && replyReference.kind === 'items'
        ? replyReference.ordinals
        : NO_REPLY_ORDINALS,
    [replyReference],
  );

  /**
   * Leaves Live Voice, carrying what was heard but never delivered into the composer's draft.
   *
   * The words the model heard and never had sent to Claude go nowhere when the mode ends — the
   * relay's pending parts are per-connection and die with it. Instead of dropping them, they are
   * handed to the composer as a DRAFT: the person can read, edit and send them, and nothing is
   * re-delivered automatically (the criterion reads the duplicate-delivery count as 0). Appended
   * under whatever was already typed rather than overwriting it, and only when there is a backlog:
   * an orderly leave with nothing unheard must leave the box exactly as it was.
   *
   * The relay's own HELD message is the one exception to "the parts die with the connection": the
   * proxy delivers it on teardown, so its words are on their way and must NOT come back as a draft.
   * `collectUndeliveredUtterances` is told what is held so it can leave those words out.
   */
  const handleVoiceExit = useCallback(() => {
    // The message the relay is STILL HOLDING is excluded: those words are undelivered by the
    // delivery test, but the proxy delivers the hold once on teardown, exactly as it does on this
    // leave — offering them back to the composer would put the same words out twice.
    const backlog = collectUndeliveredUtterances(voice.captions, voice.deliveries, voice.pendingMessage);
    if (backlog !== '') {
      setInput((previous) => (previous.trim() === '' ? backlog : `${previous}\n${backlog}`));
    }
    exitVoiceMode();
  }, [voice.captions, voice.deliveries, voice.pendingMessage, setInput, exitVoiceMode]);

  const toggleDictation = useCallback(() => {
    dictationRegistration.current?.toggle();
  }, []);
  const stopAndSendDictation = useCallback(() => {
    dictationRegistration.current?.stopAndSend();
  }, []);
  const isDictationAvailable = useCallback(
    () => dictationRegistration.current?.available === true,
    [],
  );
  const isDictationRecording = useCallback(
    () => dictationRegistration.current?.recording === true,
    [],
  );

  /**
   * One key for both directions of Live Voice: a press enters the mode, and a
   * press while the mode is on screen leaves it. Read against `composerMode`
   * rather than `voiceModeSession` because that is the value the pane renders.
   *
   * Leaving goes through `handleVoiceExit`, the same path the bar's own exit
   * uses: the unheard backlog returns to the composer and only the mode (and
   * with it the microphone connection) ends — the run keeps going.
   */
  const toggleLiveVoice = useCallback(() => {
    if (composerMode === 'voice') {
      handleVoiceExit();
      return;
    }
    void enterVoiceMode();
  }, [composerMode, enterVoiceMode, handleVoiceExit]);
  /** The entry's own guard: an allocation already in flight must not be started twice. */
  const isLiveVoiceAvailable = useCallback(() => !voiceEntryAllocating, [voiceEntryAllocating]);
  const isLiveVoiceActive = useCallback(() => composerMode === 'voice', [composerMode]);

  /**
   * The Escape guard's own condition, read from the pane: the composer is the
   * mode on screen, there is a draft to clear, no turn is running, the dock
   * shows no turn, and no slash/file menu is open. A clear shortcut must not be
   * a second, laxer way to dismiss any of those.
   */
  const isClearAvailable = useCallback(
    () => composerMode === 'text'
      && input !== ''
      && !isProcessing
      && !isDockTurnShown
      && !showCommandMenu
      && !showFileDropdown,
    [composerMode, input, isProcessing, isDockTurnShown, showCommandMenu, showFileDropdown],
  );

  // The keyboard bindings the user stored in Voice settings, wired to the same
  // entry points the on-screen controls use.
  useVoiceShortcuts({
    toggleDictation,
    toggleLiveVoice,
    stopAndSendDictation,
    clearInput: handleClearInput,
    isDictationAvailable,
    isLiveVoiceAvailable,
    isDictationRecording,
    isLiveVoiceActive,
    isClearAvailable,
  });

  // On WebSocket reconnect, request a bounded persisted-tail sync (deferred
  // while Chat is hidden), then re-subscribe — the
  // `chat_subscribed` ack restores or clears the activity indicator, replays
  // missed live events, and re-attaches a still-running stream to this socket.
  const handleWebSocketReconnect = useCallback(async () => {
    if (!selectedProject || !selectedSession) return;
    // Skip store refresh during active streaming — the same guard the
    // session-state hook's refresh paths carry. The re-subscribe below still
    // runs: it is what replays the events missed while the socket was down,
    // and the turn's own `complete` is what reconciles the persisted tail.
    if (!processingSessionsRef.current?.get(selectedSession.id)) {
      await requestLatestMessages(selectedSession.id, isActive);
    }
    statusCheckSentAtRef.current.set(selectedSession.id, Date.now());
    sendMessage({
      type: 'chat.subscribe',
      sessions: [subscribeTargetFor(selectedSession.id, lastSeqRef.current.get(selectedSession.id))],
    });
  }, [isActive, requestLatestMessages, selectedProject, selectedSession, sendMessage]);

  /** Clears the stale notice and re-reads the runtime catalog on a manual click. */
  const handleRefreshModelList = useCallback(() => {
    setModelSelectionNotice(null);
    requestRuntimeCatalogRefresh(provider, 'user-refresh');
  }, [provider, requestRuntimeCatalogRefresh]);
  /** A new-session picker opening is another bounded catalog re-read. */
  const handleModelPickerOpen = useCallback(() => requestRuntimeCatalogRefresh(provider, 'picker-open'), [provider, requestRuntimeCatalogRefresh]);

  const handleRunFailure = useCallback((failure: {
    sessionId: string;
    code?: string;
    message?: string;
  }) => {
    runFailureTokenRef.current += 1;
    setRunFailure({
      sessionId: failure.sessionId,
      code: failure.code,
      message: failure.message,
      token: runFailureTokenRef.current,
    });
  }, []);

  /**
   * Marks the optimistic user row of a turn that ended without an answer.
   *
   * The row must stay visible: a failure that only lives in the composer's
   * draft state disappears on reload, leaving the send looking successful. The
   * assistant-row check is what keeps a mid-run error on a turn that did answer
   * from marking its prompt failed.
   */
  useEffect(() => {
    if (!runFailure || runFailure.token === handledRunFailureTokenRef.current) {
      return;
    }
    const viewedSessionId = selectedSession?.id || currentSessionId || null;
    if (!viewedSessionId || runFailure.sessionId !== viewedSessionId) {
      return;
    }
    const unanswered = findUnansweredUserTurn(chatMessages);
    if (!unanswered?.id) {
      return;
    }
    handledRunFailureTokenRef.current = runFailure.token;
    markUserTurnFailed(unanswered.id, {
      code: runFailure.code,
      message: runFailure.message,
    });
  }, [chatMessages, currentSessionId, markUserTurnFailed, runFailure, selectedSession?.id]);

  useChatRealtimeHandlers({
    isActive,
    subscribe,
    provider,
    selectedSession,
    currentSessionId,
    setLiveFrame,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    streamTimerRef,
    accumulatedStreamRef,
    lastSeqRef,
    statusCheckSentAtRef,
    onSessionProcessing,
    onSessionIdle: markSessionIdle,
    onWebSocketReconnect: handleWebSocketReconnect,
    requestLatestMessages,
    sessionStore,
    onModelFallback: handleModelFallback,
    onPermissionModeLive: handlePermissionModeLive,
    onRunFailure: handleRunFailure,
  });

  useEffect(() => {
    if (!canAbortSession) {
      return;
    }

    // Escape stops the turn only when the composer is where the user is and nothing is floating
    // over it. It runs on the document's capture phase, ahead of every floating layer's own
    // Escape handling, and both the resident pill's panel and the shared Dialog leave the event's
    // `defaultPrevented` false — so a bare "is Escape" test here closed the layer *and* aborted a
    // turn the user never asked to stop, leaving the round running server-side behind a page that
    // had already given up on it. Two premises are read before the key is claimed:
    //
    //   1. focus is inside the composer's textarea (the node ChatComposer binds), not on a button,
    //      the transcript, or the page;
    //   2. no floating layer is open.
    //
    // Failing either, the event is left completely alone — no `preventDefault`, so the layer above
    // still closes itself — rather than being handled and re-fired.
    //
    // The layer selector is the set of open-layer roles this app renders (the Dialog and the pill
    // panel use `dialog`, the composer popovers `menu`, the command menu `listbox`), each present
    // in the DOM only while open. A layer that stops propagation earlier on the way in (the
    // composer's own `useComposerMenuAnchor` listens on `window` capture) never reaches here at
    // all.
    const handleGlobalEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented) {
        return;
      }

      const textarea = textareaRef.current;
      const active = document.activeElement;
      if (!textarea || !active || !textarea.contains(active)) {
        return;
      }

      if (document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]') !== null) {
        return;
      }

      event.preventDefault();
      handleAbortSession();
    };

    document.addEventListener('keydown', handleGlobalEscape, { capture: true });
    return () => {
      document.removeEventListener('keydown', handleGlobalEscape, { capture: true });
    };
  }, [canAbortSession, handleAbortSession, textareaRef]);

  useEffect(() => {
    return () => {
      resetStreamingState();
    };
  }, [resetStreamingState]);

  /**
   * Branches the conversation into a new session that ends at this message,
   * then opens it. The session being viewed is left exactly as it was.
   */
  const handleForkFromMessage = useCallback(async (message: ChatMessage) => {
    // The fork anchor names the *answer*, so the branch ends at this reply
    // rather than at the prompt that produced it. `transcriptAnchorId` is the
    // user-input anchor and belongs to editing, not to this.
    const anchorId = message.forkAnchorId;
    const sourceSessionId = selectedSession?.id;
    if (!anchorId || !sourceSessionId) return;

    try {
      const response = await api.forkSession(sourceSessionId, { upToAnchorId: anchorId });
      const payload = await response.json();
      const forkedSessionId = payload?.data?.sessionId;
      if (!response.ok || typeof forkedSessionId !== 'string') {
        throw new Error(payload?.message || `HTTP ${response.status}`);
      }
      onNavigateToSession?.(forkedSessionId);
    } catch (error) {
      console.error('Error forking session:', error);
    }
  }, [onNavigateToSession, selectedSession?.id]);

  /**
   * Asks the resident process holding one of this client's messages to take it
   * back.
   *
   * The uuid is the message's own — the host assigned it and the client adopted
   * it off the host's `queued` event — because that is the only name the
   * process's queue answers to. Nothing here reports whether the withdrawal
   * worked: this frame is a request, and the process's answer arrives as a
   * `command_lifecycle` event, which is what the transcript draws. Reading the
   * acknowledgement instead would make the UI's state a claim about a request
   * rather than about the queue.
   */
  const handleWithdrawResidentCommand = useCallback((message: ChatMessage) => {
    const targetSessionId = currentSessionId || selectedSession?.id || null;
    const commandUuid = message.residentCommandUuid;
    if (!targetSessionId || !commandUuid) return;

    sendMessage({
      type: 'chat.cancel-queued',
      sessionId: targetSessionId,
      messageUuid: commandUuid,
      // The gateway requires it: without a requestId the withdrawal is refused
      // with a protocol error before it can reach the queue.
      requestId: newControlRequestId(),
    });
  }, [currentSessionId, selectedSession?.id, sendMessage]);

  const { scheduledMessages, schedule: scheduleMessage, cancel: cancelScheduledMessage } =
    useScheduledMessages(currentSessionId || selectedSession?.id || null);

  /**
   * Hands the composer's current text to the server to send later, and clears
   * the box as a send would — the message has left the composer either way.
   */
  const handleScheduleMessage = useCallback(async (scheduledFor: Date) => {
    const content = input.trim();
    if (!content) return;

    const scheduled = await scheduleMessage({
      content,
      scheduledFor,
      options: { model: currentProviderModel, effort: currentProviderEffort, permissionMode },
    });
    if (scheduled) {
      setInput('');
    }
  }, [currentProviderEffort, currentProviderModel, input, permissionMode, scheduleMessage, setInput]);

  const permissionContextValue = useMemo(() => ({
    pendingPermissionRequests, handlePermissionDecision, alwaysAllowMode: PROVIDER_DESCRIPTORS[provider].alwaysAllowMode,
    // The card reads its digest from this provider and hides the action until the matrix names a mode; `bypassPermissions` resolves to the capability default.
    provider, sessionId: viewSessionId, quickExitPermissionMode: resolvePermissionModeForProvider(provider, 'bypassPermissions'), selectPermissionMode,
  }), [pendingPermissionRequests, handlePermissionDecision, provider, viewSessionId, resolvePermissionModeForProvider, selectPermissionMode]);

  // Lets markdown image paths in the transcript resolve against this project.
  const markdownWorkspaceValue = useMemo(() => ({
    projectId: selectedProject?.projectId ?? null,
  }), [selectedProject?.projectId]);

  /** The visible sentence for a refused model change, including the server's code. */
  const describeModelSelectionFailure = useCallback((error: unknown) => {
    const code = (error as { code?: string }).code;
    const message = error instanceof Error ? error.message : String(error);
    return code
      ? t('composer.serviceProfileRebind.failedWithCode', {
        code,
        message,
        defaultValue: '{{code}}: {{message}}',
      })
      : t('composer.serviceProfileRebind.failed', {
        message,
        defaultValue: '{{message}}',
      });
  }, [t]);

  // A composer pick becomes the default for new chats and, when a session is
  // open, is recorded against that session so reopening it restores this model.
  // A cross-profile agy pick is NOT a model switch: it opens the confirm dialog
  // instead, and only the confirmation closes the host and rebinds the profile.
  const handleSelectComposerModel = useCallback(async (
    model: string,
    modelProviderId?: string | null,
  ) => {
    setModelSelectionNotice(null);
    try {
      const result = await selectProviderModel(
        provider,
        model,
        currentSessionId || selectedSession?.id || null,
        modelProviderId ?? null,
      );
      if (result.scope !== 'rebind-required') {
        return;
      }
      if (isProcessing) {
        setModelSelectionNotice(t('composer.serviceProfileRebind.busy', {
          defaultValue: 'The current turn is still running — switch profiles after it finishes.',
        }));
        return;
      }
      const target = modelProviderId ?? null;
      const offer = currentProviderModelOptions.find((option) => (
        option.value === model && readModelOptionProviderId(option) === target
      ));
      setPendingServiceProfileRebind({
        model,
        serviceProfileId: result.serviceProfileId,
        profileLabel: offer?.binding?.label ?? result.serviceProfileId,
      });
    } catch (error) {
      setModelSelectionNotice(describeModelSelectionFailure(error));
    }
  }, [
    currentProviderModelOptions,
    currentSessionId,
    describeModelSelectionFailure,
    isProcessing,
    provider,
    selectProviderModel,
    selectedSession?.id,
    t,
  ]);

  // The confirmed half of a cross-profile pick: close, atomic rebind, move the
  // composer. A failure stays visible instead of collapsing to console.error.
  const confirmServiceProfileRebind = useCallback(async () => {
    const pending = pendingServiceProfileRebind;
    setPendingServiceProfileRebind(null);
    if (!pending) {
      return;
    }
    const sessionId = currentSessionId || selectedSession?.id || null;
    if (!sessionId) {
      return;
    }
    setModelSelectionNotice(null);
    try {
      await rebindProviderServiceProfile(provider, sessionId, {
        model: pending.model,
        serviceProfileId: pending.serviceProfileId,
      });
    } catch (error) {
      setModelSelectionNotice(describeModelSelectionFailure(error));
    }
  }, [
    currentSessionId,
    describeModelSelectionFailure,
    pendingServiceProfileRebind,
    provider,
    rebindProviderServiceProfile,
    selectedSession?.id,
  ]);

  const handleSelectComposerEffort = useCallback(async (effort: string) => {
    try {
      await selectProviderEffort(provider, effort, currentSessionId || selectedSession?.id || null);
    } catch (error) {
      console.error('Error changing the active session reasoning effort:', error);
    }
  }, [currentSessionId, provider, selectProviderEffort, selectedSession?.id]);

  // The pane draws the turn's status as an in-flow line at the end of the message
  // list; this is its reading of whether that line is handed the turn or `null`.
  const hasActivityIndicator = Boolean(sessionActivity && pendingPermissionRequests.length === 0);

  /*
   * Whether the empty state offers the resident switch.
   *
   * Owned by the lifecycle selection above: the switch exists only when the
   * capability matrix has answered AND the provider implements `resident`. Its
   * position is the selection's resolved mode, `on` by default for a provider
   * whose declared default is resident.
   */
  const canRunResident = canToggleNewSessionLifecycle;
  const residentEnabled = newSessionLifecycleMode === 'resident';

  // The composer names the session's assistant from the descriptor table, so a
  // provider this view never heard of still reads its own name instead of Claude.
  const selectedProviderDescriptor = PROVIDER_DESCRIPTORS[provider];
  const selectedProviderLabel = t(selectedProviderDescriptor.messageLabelKey, {
    defaultValue:
      selectedProviderDescriptor.messageLabelDefault ?? selectedProviderDescriptor.displayName,
  });

  if (!selectedProject) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center text-muted-foreground">
          <p className="text-sm">
            {t('projectSelection.startChatWithProvider', {
              provider: selectedProviderLabel,
              defaultValue: 'Select a project to start chatting with {{provider}}',
            })}
          </p>
        </div>
      </div>
    );
  }

  return (
    <PermissionContext.Provider value={permissionContextValue}>
      <div className="relative flex h-full min-h-0 flex-col">
        {uiNavigate.prompt && (
          <UiNavigatePrompt
            requester={uiNavigate.prompt.requester}
            sessionTitle={uiNavigate.prompt.sessionTitle}
            target={uiNavigate.prompt.target}
            onJump={uiNavigate.accept}
            onIgnore={uiNavigate.ignore}
            onAlwaysAccept={uiNavigate.alwaysAccept}
            onAlwaysReject={uiNavigate.alwaysReject}
          />
        )}

        {/* A locate request that found no message must not fail silently: the
            reader asked for a specific message and gets a status line instead. */}
        {locateMissId !== null && (
          <p
            role="status"
            data-chat-locate-notice={locateMissId}
            className="shrink-0 border-b border-border/60 bg-muted/50 px-3 py-1 text-xs text-muted-foreground"
          >
            {t('messageNotFound', { defaultValue: 'No message with that id was found.' })}
          </p>
        )}

        {/* 暂停中，待 Chat 页信号设计定稿：会话任务链不再挂载在聊天页。 */}

        {/* The interrupt slot: at most one notice, the rest folded behind a count. Supplied by
            the workspace rather than imported here — see `noticeSlot`. */}
        {noticeSlot}

        <MarkdownWorkspaceContext.Provider value={markdownWorkspaceValue}>
          <ChatMessagesPane
            scrollContainerRef={scrollContainerRef}
            scrollContentRef={scrollContentRef}
            // Not redundant with the `scroll` listener. A first page is 20 rows,
            // tool results fold into their calls, and a short transcript is often
            // not scrollable at all and never emits `scroll` — so the pane forwards
            // an older-direction wheel/touch here to reach the pager. The pane gates
            // it on the shared direction contract: a downward wheel must not fetch
            // history merely because the viewport sits near the top.
            onWheel={handleScroll}
            onTouchMove={handleScroll}
            isLoadingSessionMessages={isLoadingSessionMessages}
            isProcessing={isProcessing}
            hasActivityIndicator={hasActivityIndicator}
            activity={sessionActivity}
            sendFailed={sendFailed}
            // The running turn's Stop belongs to the row, not the composer: it stays reachable in Live Voice.
            // A Reader cannot stop a turn; the server gate refuses `messages.stop` anyway.
            canStopTurn={!readOnly && canAbortSession}
            onStopTurn={handleAbortSession}
            chatMessages={chatMessages}
            selectedSession={selectedSession}
            currentSessionId={currentSessionId}
            provider={provider}
            setProvider={setProvider}
            textareaRef={textareaRef}
            providerModels={providerModels}
            setProviderModel={setStoredProviderModel}
            providerModelCatalog={providerModelCatalog}
            providerModelActions={providerModelActions}
            providerModelsLoading={providerModelsLoading}
            onModelPickerOpen={handleModelPickerOpen}
            tasksEnabled={tasksEnabled}
            isTaskMasterInstalled={isTaskMasterInstalled}
            onShowAllTasks={onShowAllTasks}
            // The empty state is in the transcript package, which must not depend on
            // task-master; the banner is handed in from here, which already does.
            nextTaskBanner={NextTaskBanner}
            setInput={setInput}
            canRunResident={canRunResident}
            residentEnabled={residentEnabled}
            onToggleResident={toggleNewSessionLifecycle}
            isLoadingMoreMessages={isLoadingMoreMessages}
            hasMoreMessages={hasMoreMessages}
            totalMessages={totalMessages}
            sessionMessagesCount={chatMessages.length}
            loadedMessagesCount={loadedMessageCount}
            visibleMessages={visibleMessages}
            onLoadOlderPage={loadOlderPage}
            onShowEarlierMessages={showEarlierMessages}
            onShowAllMessages={showAllMessages}
            loadAllMessages={loadAllMessages}
            allMessagesLoaded={allMessagesLoaded}
            isLoadingAllMessages={isLoadingAllMessages}
            loadAllJustFinished={loadAllJustFinished}
            olderPageError={olderPageError}
            olderPageFailureSource={sessionStore.getOlderPageFailureSource?.(selectedSession?.id ?? '') ?? 'older'}
            onRetryOlderPage={retryOlderPage}
            sourceAccess={sourceAccess}
            onRetrySource={retrySourceAvailability}
            createDiff={createDiff}
            onFileOpen={onFileOpen}
            onShowSettings={onShowSettings}
            onGrantToolPermission={readOnly ? () => ({ success: false }) : handleGrantToolPermission}
            showRawParameters={showRawParameters}
            showThinking={showThinking}
            selectedProject={selectedProject}
            // Editing replaces the turn and everything after it, so it is only
            // offered when the session is idle — a half-truncated transcript with
            // a live stream writing into it is not recoverable.
            onWithdrawResidentCommand={handleWithdrawResidentCommand}
            onEditMessage={!readOnly && supportsMessageEditing && !isProcessing ? beginEditMessage : undefined}
            // The fallback belongs to providers the matrix says cannot rewind at
            // all. On an editable provider an unanchored row is an unreconciled
            // row (an aborted run's optimistic `local_…` row, say): drawing the
            // as-new pencil there put "append a second turn" behind the same
            // pencil as the real "replace this turn". Both arms wait for the matrix.
            onEditAsNewMessage={
              !readOnly && providerCapabilitiesLoaded && !isProcessing && !supportsMessageEditing
                ? beginEditAsNewMessage
                : undefined
            }
            onForkFromMessage={!readOnly && supportsSessionForking ? handleForkFromMessage : undefined}
            onRetryMessage={readOnly ? undefined : handleRetryFailedSend}
            highlightedReplyOrdinals={highlightedReplyOrdinals}
            onAcceptQuotedSelection={readOnly ? undefined : acceptQuotedSelection}
          />
        </MarkdownWorkspaceContext.Provider>

        {isActive && <InputOutlineDrawer outline={inputOutline} isMobile={isMobile} onJump={jumpToMessage} onLocalJump={jumpToLoadedMessage} />}

        {/* data-chat-composer marks the input area; Live Voice and the text composer never co-render. */}
        <div className="relative flex-shrink-0" data-chat-composer={readOnly ? undefined : ''}>
          {readOnly ? (
            // No composer rather than a disabled one. The server gate refuses the write.
            <ReaderReadOnlyNotice role={access.role} projectName={selectedProject?.displayName}
              sessionTitle={selectedSession?.title ?? selectedSession?.summary} sessionId={selectedSession?.id} />
          ) : (
            <>
          {isUserScrolledUp && chatMessages.length > 0 && (
            <div className="pointer-events-none absolute -top-11 left-0 right-0 z-20 flex justify-center">
              <button
                type="button"
                onClick={scrollToBottomAndReset}
                aria-label={t('input.scrollToBottom', { defaultValue: 'Scroll to bottom' })}
                className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-full border border-border/50 bg-card text-muted-foreground shadow-sm transition-all duration-200 hover:bg-accent hover:text-foreground"
                title={t('input.scrollToBottom', { defaultValue: 'Scroll to bottom' })}
              >
                <ArrowDownIcon className="h-4 w-4" aria-hidden />
              </button>
            </div>
          )}

          {/* A refused model change or profile switch is stated above the composer,
              with the server's own code, rather than swallowed by console.error. */}
          {modelSelectionNotice && (
            <div
              role="alert"
              data-testid="model-selection-notice"
              className="mx-3 mb-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-snug text-amber-900 dark:text-amber-200"
            >
              {modelSelectionNotice}
            </div>
          )}

          {/* Cross-profile agy pick: the explicit confirmation that closes the
              current Antigravity process and re-opens the same conversation on
              the chosen profile. Nothing is closed until this is accepted. */}
          {pendingServiceProfileRebind && (
            <div
              role="dialog"
              aria-label={t('composer.serviceProfileRebind.title', {
                defaultValue: 'Switch service profile?',
              })}
              data-testid="service-profile-rebind-dialog"
              className="mx-3 mb-2 rounded-lg border border-border bg-card px-3 py-2.5 text-xs leading-snug text-foreground shadow-sm"
            >
              <p className="font-medium">
                {t('composer.serviceProfileRebind.title', { defaultValue: 'Switch service profile?' })}
              </p>
              <p className="mt-1 text-muted-foreground">
                {t('composer.serviceProfileRebind.description', {
                  profile: pendingServiceProfileRebind.profileLabel,
                  defaultValue:
                    'This model runs under the {{profile}} profile. Switching closes the current Antigravity process and reloads this same conversation on that profile; the history is kept.',
                })}
              </p>
              <div className="mt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingServiceProfileRebind(null)}
                  className="rounded-md px-2 py-1 text-muted-foreground transition-colors hover:bg-muted"
                >
                  {t('composer.serviceProfileRebind.cancel', { defaultValue: 'Cancel' })}
                </button>
                <button
                  type="button"
                  onClick={() => { void confirmServiceProfileRebind(); }}
                  className="rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground transition-opacity hover:opacity-90"
                >
                  {t('composer.serviceProfileRebind.confirm', { defaultValue: 'Switch profile' })}
                </button>
              </div>
            </div>
          )}

          {isActive && composerMode === 'voice' ? (
            <VoiceRealtimeBar
              voice={voice}
              // Leaving the mode is not stopping the turn: the exit re-homes anything still undelivered
              // into the composer and drops the live connection, while a running turn keeps running.
              onExit={handleVoiceExit}
              // The session's own "a turn is in flight" reading: while it is true the person's next
              // words can only wait, so the bar shows how long it has been busy and how many bytes of
              // their speech are queued — the backlog the byte budget is measured against, before it
              // overflows and a refusal is what finally says so.
              busy={isProcessing}
              // The same answerable surface the text composer draws, kept on screen above the
              // voice bar: replacing the composer must not take the only way to answer a
              // pending permission/question request with it. Answering here runs the ordinary
              // decision path — it neither leaves voice mode nor touches the connection.
              banner={
                pendingPermissionRequests.length > 0 ? (
                  <PermissionRequestsBanner
                    pendingPermissionRequests={pendingPermissionRequests}
                    handlePermissionDecision={handlePermissionDecision}
                    handleGrantToolPermission={handleGrantToolPermission}
                  />
                ) : null
              }
              // THE ONE message waiting, in its two states (ruling 2026-10-14). `text` is the relay's
              // hold — every sentence spoken since the run started is merged into it, and the card is
              // read-only: the per-sentence withdrawal stack it replaces is gone, because there is one
              // bubble and nothing to press. `queuedText` is the delivered-but-not-yet-started wait the
              // hold leaves behind (2026-10-14 evening reading): the words are in the CLI's queue and
              // the page has no row of its own for them until the host reports `started`. The card
              // prefers the hold, so the two never both draw — still ONE card at any moment.
              pendingMessage={<VoicePendingMessageCard text={voice.pendingMessage} queuedText={voice.queuedDeliveryText} />}
              modelMenu={
                <ComposerModelMenu
                  effort={currentProviderEffort}
                  effortOptions={currentProviderEffortOptions}
                  onSelectEffort={handleSelectComposerEffort} provider={provider}
                  model={currentProviderModel}
                  modelProviderId={currentProviderModelProviderId}
                  modelOptions={currentProviderModelOptions}
                  onSelectModel={handleSelectComposerModel}
                  modelsLoading={providerModelsLoading}
                />
              }
            />
          ) : (
            <>
              {voiceEntryNotice && (
                // The entry's own reply to a tap it could not fulfil: a session
                // allocation that failed. Visible rather than a state on the
                // button, because the button stays available to try again.
                <div
                  role="status"
                  data-testid="live-voice-notice"
                  className="px-4 pb-2 text-[11px] leading-snug text-muted-foreground"
                >
                  {voiceEntryNotice}
                </div>
              )}
              {/* The no-rewind fallback's own state, stated before the send:
                  the text is back in the box, but the conversation is not being
                  replaced. The confirm button runs the ordinary submit path —
                  there is no second send implementation for this affordance. */}
              {editAsNewSource && (
                <div
                  role="status"
                  data-testid="edit-as-new-notice"
                  className="mx-3 mb-2 flex max-w-[54.25rem] items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground sm:mx-auto"
                >
                  <PencilIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
                  <span className="min-w-0 flex-1">
                    {t('composer.editAsNew.title', { defaultValue: 'Sending as a new message' })}
                    {' — '}
                    <span className="text-muted-foreground">
                      {t('composer.editAsNew.kept', {
                        defaultValue:
                          'The original message and the rest of this conversation stay in the history; nothing is rewound.',
                      })}
                    </span>
                  </span>
                  <button
                    type="button"
                    data-testid="edit-as-new-confirm"
                    onClick={submitComposerMessage}
                    className="shrink-0 rounded-md bg-amber-600 px-2 py-1 font-medium text-white transition-opacity hover:opacity-90"
                  >
                    {t('composer.editAsNew.confirm', { defaultValue: 'Send as new message' })}
                  </button>
                  <button
                    type="button"
                    onClick={cancelEditAsNewMessage}
                    className="shrink-0 rounded-md px-2 py-1 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {t('composer.editAsNew.cancel', { defaultValue: 'Cancel' })}
                  </button>
                </div>
              )}
              <ChatComposer
          onLiveVoice={enterVoiceMode}
          liveVoiceDisabled={voiceEntryAllocating}
          // Only while an allocation is in flight, not for the whole of a
          // brand-new conversation: the entry now allocates a session itself
          // instead of asking for one to exist. A tap is answered rather than
          // silently swallowed, per the entry's visible-notice contract.
          liveVoiceDisabledReason={t('voice.realtime.needsSession', {
            defaultValue: 'Live Voice needs a conversation. Send a message first, then start Live Voice.',
          })}
          pendingPermissionRequests={pendingPermissionRequests}
          handlePermissionDecision={handlePermissionDecision}
          handleGrantToolPermission={handleGrantToolPermission}
          activity={sessionActivity}
          sendFailed={sendFailed}
          acceptsBusyInput={acceptsBusyInput}
          modelSelectionPending={modelSelectionPending}
          sendNotice={sendNotice}
          onDismissSendNotice={dismissSendNotice}
          modelFallbackNotice={modelFallbackNotice}
          onDismissModelFallback={dismissModelFallbackNotice}
          onRefreshModelList={handleRefreshModelList}
          onModelPickerOpen={handleModelPickerOpen}
          permissionModeNotice={permissionModeNotice}
          onDismissPermissionModeNotice={dismissPermissionModeNotice}
          recoveryPermissionModeNotice={recoveryPermissionModeNotice}
          onSwitchRecoveryPermissionMode={() => selectPermissionMode(defaultPermissionMode)}
          isLoading={isProcessing}
          onAbortSession={handleAbortSession}
          permissionMode={permissionMode}
          availablePermissionModes={availablePermissionModes}
          attachmentMode={attachmentMode}
          onSelectPermissionMode={selectPermissionMode} provider={provider}
          providerLabel={selectedProviderLabel}
          effort={currentProviderEffort}
          availableEffortOptions={currentProviderEffortOptions}
          onSelectEffort={handleSelectComposerEffort}
          model={currentProviderModel}
          modelProviderId={currentProviderModelProviderId}
          availableModelOptions={currentProviderModelOptions}
          onSelectModel={handleSelectComposerModel}
          modelsLoading={providerModelsLoading}
          tokenBudget={liveFrame ?? authoritativeReading}
          onShowTokenUsage={showCostModal}
          isEditingSentMessage={Boolean(editingAnchorId)}
          onCancelEditMessage={cancelEditMessage}
          scheduledMessages={scheduledMessages}
          onScheduleMessage={handleScheduleMessage}
          onCancelScheduledMessage={cancelScheduledMessage}
          slashCommandsCount={slashCommandsCount}
          onToggleCommandMenu={handleToggleCommandMenu}
          hasInput={Boolean(input.trim())}
          onClearInput={handleClearInput}
          onSubmit={handleSubmit}
          isDragActive={isDragActive}
          queuedDraft={queuedDraft}
          onEditQueuedDraft={editQueuedDraft}
          onDeleteQueuedDraft={deleteQueuedDraft}
          attachedFiles={attachedFiles}
          onRemoveAttachment={(index) =>
            setAttachedFiles((previous) =>
              previous.filter((_, currentIndex) => currentIndex !== index),
            )
          }
          fileErrors={fileErrors}
          showFileDropdown={showFileDropdown}
          filteredFiles={filteredFiles}
          selectedFileIndex={selectedFileIndex}
          onSelectFile={selectFile}
          filteredCommands={filteredCommands}
          selectedCommandIndex={selectedCommandIndex}
          onCommandSelect={handleCommandSelect}
          onCloseCommandMenu={resetCommandMenuState}
          isCommandMenuOpen={showCommandMenu}
          frequentCommands={commandQuery ? [] : frequentCommands}
          getRootProps={getRootProps as (...args: unknown[]) => Record<string, unknown>}
          getInputProps={getInputProps as (...args: unknown[]) => Record<string, unknown>}
          openAttachmentPicker={openAttachmentPicker}
          inputHighlightRef={inputHighlightRef}
          renderInputWithMentions={renderInputWithMentions}
          textareaRef={textareaRef}
          input={input}
          onVoiceTranscript={handleVoiceTranscript}
          onVoiceListeningStart={handleVoiceListeningStart}
          registerDictationToggle={registerDictationToggle}
          voiceRange={voiceRange}
          contextMessages={visibleMessages}
          scope={draftScope}
          sessionId={currentSessionId || selectedSession?.id || null}
          projectId={selectedProject?.projectId ?? null}
          isActive={isActive}
          onInputChange={handleInputChange}
          onTextareaClick={handleTextareaClick}
          onTextareaKeyDown={handleKeyDown}
          onTextareaPaste={handlePaste}
          onTextareaScrollSync={syncInputOverlayScroll}
          onTextareaInput={handleTextareaInput}
          onInputFocusChange={handleInputFocusChange}
          placeholder={t('input.placeholder', { provider: selectedProviderLabel })}
          isTextareaExpanded={isTextareaExpanded}
          sendByCtrlEnter={sendByCtrlEnter}
          chipStrip={chipStrip}
          draftRewrite={draftRewrite}
          replyReference={replyReference}
          replyItems={latestReplyItems?.items}
        />
            </>
          )}
            </>
          )}
        </div>
      </div>

      <CommandResultModal
        payload={commandModalPayload}
        onClose={closeCommandModal}
        providerModelCatalog={providerModelCatalog}
        providerModelActions={providerModelActions}
        activeProvider={provider}
        activeProviderModel={currentProviderModel}
        currentSessionId={currentSessionId || selectedSession?.id || null}
        onSelectProviderModel={async (targetProvider, model, sessionId) => {
          const result = await selectProviderModel(targetProvider, model, sessionId);
          if (result.scope === 'rebind-required') {
            // This panel has no confirmation surface; the composer's model menu
            // is where a profile change is confirmed. Say so instead of writing.
            throw new Error(
              'This model runs under another service profile; switch it from the composer model menu.',
            );
          }
          return result;
        }}
      />
    </PermissionContext.Provider>
  );
}

export default React.memo(ChatInterface);
