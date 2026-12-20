/**
 * React binding for the session workspace.
 *
 * One `createSessionWorkspace()` owns every session-keyed client fact — the
 * transcript slots, replay cursor, live stream buffers, activity transitions and
 * pending deliveries — and this hook is only the `useSyncExternalStore` binding
 * to its version. The workspace is created once per mounted chat surface; the
 * WebSocket remains the application's single connection and is attached to the
 * workspace by whoever consumes frames.
 */
import { useCallback, useState, useSyncExternalStore } from 'react';

import {
  applyCommandLifecycleToRows,
  mergeSessionRows,
  residentPendingRow,
  createSessionStore,
  type SessionStore,
} from '@/modules/chat-session/store/session/sessionStore';
import {
  createSessionWorkspace,
  isSessionWorkspace,
  type SessionWorkspace,
} from '@/modules/chat-session/store/workspace/sessionWorkspaceStore';

export { applyCommandLifecycleToRows, mergeSessionRows, residentPendingRow };
export { createSessionWorkspace, isSessionWorkspace };
export type { SessionStore };
export type { SessionWorkspace };
export type { SessionSlot, SessionStatus, ScrubWindowPage } from '@/modules/chat-session/store/session/sessionStore';
export type {
  SessionWorkspaceActivityInput,
  SessionWorkspaceConnection,
  SessionWorkspaceFrameListener,
  SessionWorkspaceRuntime,
} from '@/modules/chat-session/store/workspace/sessionWorkspaceStore';

export function useSessionStore(): SessionWorkspace {
  const [workspace] = useState(createSessionWorkspace);
  const subscribe = useCallback((listener: () => void) => workspace.subscribe(listener), [workspace]);
  useSyncExternalStore(subscribe, workspace.getVersion, workspace.getVersion);
  return workspace;
}

/** The workspace behind a value the binding handed out, or a fresh one over a bare store. */
export function asSessionWorkspace(value: SessionStore): SessionWorkspace {
  return isSessionWorkspace(value) ? value : createSessionWorkspace({ store: value });
}

export { createSessionStore };
