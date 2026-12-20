import { useEffect, useMemo, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type {
  ServerEvent,
  ChatReplayCursorMap,
  MarkSessionIdle,
  MarkSessionProcessing,
  PendingPermissionRequest,
  ProjectSession,
  LLMProvider,
} from '@/shared/types';
import { dedupePendingPermissionRequests } from '@/modules/chat-session/utils/session/delivery/pendingApprovalDedupe';
import { showCompletionTitleIndicator } from '@/modules/chat-session/utils/session/delivery/pageTitleNotification';
import { applyActivityFrame, readSessionDeliveries } from '@/modules/chat-session/hooks/useSessionActivity';
import { playChatCompletionSound, playNotificationSound } from '@/shared/utils';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import {
  createSessionWorkspace,
  isSessionWorkspace,
} from '@/modules/chat-session/store/workspace/sessionWorkspaceStore';

const isActionablePermissionRequest = (request: { toolName?: unknown } | null | undefined): boolean => {
  return request?.toolName !== 'ExitPlanMode' && request?.toolName !== 'exit_plan_mode';
};

const hasActionablePermissionRequests = (requests: Array<{ toolName?: unknown }> | null | undefined): boolean =>
  Array.isArray(requests) && requests.some((request) => isActionablePermissionRequest(request));

type UseChatRealtimeHandlersArgs = {
  isActive: boolean;
  subscribe: (listener: (event: ServerEvent) => void) => () => void;
  provider: LLMProvider;
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  /** The live token_budget frame, feeding the composer's counter (never `/cost`). */
  setLiveFrame: (frame: Record<string, unknown> | null) => void;
  pendingPermissionRequests: PendingPermissionRequest[];
  setPendingPermissionRequests: Dispatch<SetStateAction<PendingPermissionRequest[]>>;
  streamTimerRef: MutableRefObject<number | null>;
  accumulatedStreamRef: MutableRefObject<string>;
  /**
   * The replay cursor observed per session: which run this client's `seq` count
   * belongs to, and how far into it. The workspace writes it through this ref, so
   * every `chat.subscribe` site reads the cursor the workspace recorded.
   */
  lastSeqRef: MutableRefObject<ChatReplayCursorMap>;
  /** When each session's `chat.subscribe` was last sent; guards stale idle acks. */
  statusCheckSentAtRef: MutableRefObject<Map<string, number>>;
  onSessionProcessing?: MarkSessionProcessing;
  onSessionIdle?: MarkSessionIdle;
  onWebSocketReconnect?: () => void;
  requestLatestMessages: (sessionId: string, allowNetwork?: boolean) => Promise<void>;
  sessionStore: SessionStore;
  onModelFallback?: (fallback: {
    provider: LLMProvider;
    sessionId: string;
    requestedModel: string;
    resolvedModel: string;
    serviceProfileId: string | null;
    content: string;
  }) => void;
  onPermissionModeLive?: (reading: {
    provider: LLMProvider;
    sessionId: string;
    permissionMode: string;
    modeId: string | null;
  }) => void;
  onRunFailure?: (failure: { sessionId: string; code?: string; message?: string; terminal: boolean }) => void;
};

/**
 * Binds the chat surface's UI-only effects to the session workspace's frames.
 *
 * The session facts themselves — transcript rows, replay identity, live stream
 * buffers, activity transitions and pending deliveries — are written by the
 * workspace (`sessionWorkspaceFrames.ts`). This hook attaches the app's one
 * socket to that workspace and registers the effects the facts cannot own:
 * permission prompts, sounds, the title indicator, model/permission notices, the
 * live token-budget frame and the post-turn history refresh. It subscribes to no
 * session state of its own, and it never opens a connection: `attachConnection`
 * is idempotent for the same app subscription.
 */
export function useChatRealtimeHandlers({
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
  onSessionIdle,
  onWebSocketReconnect,
  requestLatestMessages,
  sessionStore,
  onModelFallback,
  onPermissionModeLive,
  onRunFailure,
}: UseChatRealtimeHandlersArgs) {
  // A view change can land between `chat.subscribe` and this effect's rebind;
  // reading the view from a ref keeps an ack matched to the current view.
  const activeViewSessionIdRef = useRef<string | null>(selectedSession?.id || currentSessionId || null);
  activeViewSessionIdRef.current = selectedSession?.id || currentSessionId || null;
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  // A bare store handed in by a unit harness gets one workspace for this hook's
  // life, so the facts it writes still have one owner.
  const fallbackWorkspace = useMemo(
    () => (isSessionWorkspace(sessionStore) ? null : createSessionWorkspace({ store: sessionStore })),
    [sessionStore],
  );
  const workspace = isSessionWorkspace(sessionStore) ? sessionStore : fallbackWorkspace!;

  // Mirror the refs the rest of chat already holds into the owner, so the cursor
  // and the viewed session's stream text keep one home.
  useEffect(() => {
    workspace.bindRuntime({
      viewSessionId: activeViewSessionIdRef.current,
      provider,
      cursors: lastSeqRef,
      subscribeSentAt: statusCheckSentAtRef,
      streamTimer: streamTimerRef,
      streamText: accumulatedStreamRef,
      onProcessing: onSessionProcessing,
      onIdle: onSessionIdle,
      // The activity-frame store lives in a hooks module; injecting it keeps the
      // workspace free of a store→hooks import while it still owns the write.
      applyActivityFrame,
      readDeliveries: readSessionDeliveries,
    });
  });

  // Keep the latest pending-permission snapshot available to the listener so
  // back-to-back permission events dedupe before React rerenders.
  const pendingPermissionRequestsRef = useRef(pendingPermissionRequests);
  useEffect(() => {
    pendingPermissionRequestsRef.current = pendingPermissionRequests;
  }, [pendingPermissionRequests]);

  // The app-scoped connection, attached once per socket. Idempotent: switching
  // sessions or re-rendering never registers a second listener for it.
  useEffect(() => workspace.attachConnection({ subscribe }), [workspace, subscribe]);

  useEffect(() => {
    const handleEvent = (msg: ServerEvent) => {
      const activeViewSessionId = activeViewSessionIdRef.current;
      const sid = (typeof msg.sessionId === 'string' && msg.sessionId) || activeViewSessionId;

      // Facts are already written. Control frames whose only reader is the
      // activity provider (SessionProtectionContext subscribes to the same app
      // socket) need nothing here.
      switch (msg.kind) {
        case 'websocket_reconnected':
          onWebSocketReconnect?.();
          return;
        case 'chat_subscribed': {
          if (!sid) return;
          if (sid === activeViewSessionId && Array.isArray(msg.pendingPermissions)) {
            const nextPendingPermissionRequests = dedupePendingPermissionRequests(msg.pendingPermissions as PendingPermissionRequest[]);
            const hadActionablePermissionRequests = hasActionablePermissionRequests(pendingPermissionRequestsRef.current);
            const hasPendingActionablePermissionRequests = hasActionablePermissionRequests(nextPendingPermissionRequests);
            pendingPermissionRequestsRef.current = nextPendingPermissionRequests;
            setPendingPermissionRequests(nextPendingPermissionRequests);
            if (hasPendingActionablePermissionRequests && !hadActionablePermissionRequests) {
              void playNotificationSound();
            }
          }
          return;
        }
        case 'protocol_error':
        case 'activity.heartbeat':
        case 'activity.snapshot':
        case 'activity.upsert':
        case 'session_upserted':
        case 'loading_progress':
          return;
        default:
          break;
      }

      // --- UI side effects for specific kinds ---
      switch (msg.kind) {
        case 'complete': {
          if (sid === activeViewSessionId) {
            pendingPermissionRequestsRef.current = [];
            setPendingPermissionRequests([]);
          }
          if (!msg.aborted) {
            if (msg.success !== false) {
              showCompletionTitleIndicator();
              void playChatCompletionSound();
            } else if (sid) {
              onRunFailure?.({
                sessionId: sid,
                code: typeof msg.code === 'string' ? msg.code : undefined,
                message: typeof msg.content === 'string' ? msg.content : undefined,
                terminal: true,
              });
            }
          }
          // The persisted copy replaces the optimistic `local_…` row; an aborted
          // run needs the same sync so a later edit finds its anchor.
          if (sid && sid === activeViewSessionId) {
            void requestLatestMessages(sid, isActiveRef.current);
          }
          return;
        }

        // 'error' is an informational row; run teardown is the `complete` after it.
        case 'error': {
          if (sid) {
            onRunFailure?.({
              sessionId: sid,
              code: typeof msg.code === 'string' ? msg.code : undefined,
              message: typeof msg.content === 'string' ? msg.content : undefined,
              terminal: false,
            });
          }
          return;
        }

        case 'permission_request': {
          if (!msg.requestId) return;
          if (isActionablePermissionRequest({ toolName: msg.toolName })) {
            void playNotificationSound();
          }
          if (sid === activeViewSessionId) {
            const previousPendingPermissionRequests = pendingPermissionRequestsRef.current;
            if (!previousPendingPermissionRequests.some((request) => request.requestId === msg.requestId)) {
              const nextPendingPermissionRequests = [...previousPendingPermissionRequests, {
                requestId: msg.requestId as string,
                toolName: (msg.toolName as string) || 'UnknownTool',
                input: msg.input,
                context: msg.context,
                sessionId: sid || null,
                receivedAt: new Date(),
              }];
              pendingPermissionRequestsRef.current = nextPendingPermissionRequests;
              setPendingPermissionRequests(nextPendingPermissionRequests);
            }
          }
          return;
        }

        // `permission_resolved` arrives when any client answers the prompt: it
        // retracts a replayed `permission_request` after a mid-run refresh.
        case 'permission_resolved':
        case 'permission_cancelled': {
          if (msg.requestId && sid === activeViewSessionId) {
            const nextPendingPermissionRequests = pendingPermissionRequestsRef.current.filter(
              (request: PendingPermissionRequest) => request.requestId !== msg.requestId,
            );
            pendingPermissionRequestsRef.current = nextPendingPermissionRequests;
            setPendingPermissionRequests(nextPendingPermissionRequests);
          }
          return;
        }

        case 'status': {
          if (
            msg.status === 'model_fallback'
            && sid
            && typeof msg.requestedModel === 'string'
            && typeof msg.resolvedModel === 'string'
          ) {
            onModelFallback?.({
              provider,
              sessionId: sid,
              requestedModel: msg.requestedModel,
              resolvedModel: msg.resolvedModel,
              serviceProfileId: typeof msg.serviceProfileId === 'string' ? msg.serviceProfileId : null,
              content: typeof msg.content === 'string' ? msg.content : '',
            });
            return;
          }
          if (msg.status === 'permission_mode' && sid && typeof msg.permissionMode === 'string') {
            onPermissionModeLive?.({
              provider,
              sessionId: sid,
              permissionMode: msg.permissionMode,
              modeId: typeof msg.modeId === 'string' ? msg.modeId : null,
            });
            return;
          }
          if (msg.text === 'token_budget' && msg.tokenBudget) {
            // The counter shows the viewed session's context only.
            if (sid === activeViewSessionId) setLiveFrame(msg.tokenBudget as Record<string, unknown>);
          }
          return;
        }

        default:
          return;
      }
    };

    return workspace.onFrame(handleEvent);
  }, [
    workspace,
    provider,
    selectedSession,
    currentSessionId,
    setLiveFrame,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    onWebSocketReconnect,
    requestLatestMessages,
    onModelFallback,
    onPermissionModeLive,
    onRunFailure,
  ]);
}
