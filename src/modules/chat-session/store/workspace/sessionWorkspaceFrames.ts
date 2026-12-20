/**
 * Frame ingestion for the session workspace: the ordered, session-keyed write
 * path from the app's one socket into the session facts.
 *
 * The rules that used to live in the chat realtime hook — sequenced-frame
 * identity, replay-cursor recording, command-lifecycle folding, delivery
 * snapshots, stream accumulation/settle and the activity transitions a frame
 * states — are here, so one connection feeds one owner. The function is
 * React-free and takes the workspace's own commands as ports; the hook only
 * registers a UI-effects listener on the frames it emits.
 */

import type { ChatReplayCursor, CommandLifecycleState, DeliveryView, LLMProvider, NormalizedMessage, ServerEvent } from '@/shared/types';
import type { SessionStore } from '@/modules/chat-session/store/session/sessionStore';
import {
  reconcileReplayCursorOnAck,
  recordReplayCursor,
} from '@/modules/chat-session/utils/session/delivery/replayCursor';

/** The queue states this client can draw, as a value: the wire carries an unvalidated string. */
const COMMAND_LIFECYCLE_STATES: readonly CommandLifecycleState[] = ['queued', 'started', 'cancelled', 'completed'];

/** The queue state one frame names, or null when it names none this build has a word for. */
export function readCommandLifecycleState(value: unknown): CommandLifecycleState | null {
  return typeof value === 'string' && (COMMAND_LIFECYCLE_STATES as readonly string[]).includes(value)
    ? (value as CommandLifecycleState)
    : null;
}

export type SessionFramePorts = {
  store: SessionStore;
  /** The viewed session id, used only when a legacy frame carries none. */
  viewSessionId: () => string | null;
  provider: () => LLMProvider;
  now: () => number;
  readCursor: (sessionId: string) => ChatReplayCursor | number | undefined;
  writeCursor: (sessionId: string, cursor: ChatReplayCursor | number) => void;
  subscribeSentAt: (sessionId: string) => number | undefined;
  markProcessing: (sessionId: string, activity?: { statusText?: string; canInterrupt?: boolean }) => void;
  markIdle: (sessionId: string, opts?: { ifStartedBefore?: number }) => void;
  accumulateDelta: (
    sessionId: string,
    text: string,
    blockKey?: string,
    timestamp?: string,
    identity?: { runId?: string; seq?: number },
  ) => void;
  settleStream: (sessionId: string, blockKey?: string) => void;
  emit: (event: ServerEvent) => void;
  /**
   * The activity-frame store and its delivery read-back, injected by the
   * binding. They live in a hook module, and a store→hooks import would close a
   * directory cycle; injecting them keeps the edge one-directional while the
   * workspace still owns the write.
   */
  applyActivityFrame?: (frame: {
    sessionId: string;
    rev?: unknown;
    tasks?: unknown;
    schedules?: unknown;
    deliveries?: unknown;
  }) => void;
  readDeliveries?: (sessionId: string) => readonly DeliveryView[] | null;
};

/** Returns the one frame ingest for a workspace; its dedupe ledger is per connection. */
export function createSessionFrameIngest(ports: SessionFramePorts): (event: ServerEvent) => boolean {
  const consumed = new Map<string, Set<string>>();
  const consumeSequencedFrame = (sessionId: string, runId: unknown, seq: number): boolean => {
    const identity = `${typeof runId === 'string' ? runId : ''}\u0000${seq}`;
    let seen = consumed.get(sessionId);
    if (!seen) {
      seen = new Set();
      consumed.set(sessionId, seen);
    }
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  };

  return (event: ServerEvent): boolean => {
    const kind = event.kind;
    if (!kind) return true;
    const sid = (typeof event.sessionId === 'string' && event.sessionId) || ports.viewSessionId() || '';
    // Replay is per connection: drop an already-consumed identity before anything reads it.
    if (sid && typeof event.seq === 'number' && !consumeSequencedFrame(sid, event.runId, event.seq)) {
      return false;
    }
    if (sid && typeof event.seq === 'number') {
      ports.writeCursor(sid, recordReplayCursor(ports.readCursor(sid), { runId: event.runId, seq: event.seq }));
    }

    switch (kind) {
      case 'websocket_reconnected':
      case 'activity.heartbeat':
        ports.emit(event);
        return true;
      case 'history_truncated':
        if (sid && typeof event.anchorId === 'string') ports.store.truncateAt(sid, event.anchorId);
        return true;
      case 'chat_subscribed': {
        if (!sid) return true;
        const reconciled = reconcileReplayCursorOnAck(ports.readCursor(sid), event);
        if (reconciled !== undefined) ports.writeCursor(sid, reconciled);
        if (event.isProcessing) ports.markProcessing(sid);
        else ports.markIdle(sid, { ifStartedBefore: ports.subscribeSentAt(sid) });
        ports.emit(event);
        return true;
      }
      case 'activity.snapshot':
      case 'activity.upsert': {
        const target = typeof event.sessionId === 'string' ? event.sessionId : '';
        if (target) {
          ports.applyActivityFrame?.({
            sessionId: target,
            rev: event.rev,
            tasks: event.tasks,
            schedules: event.schedules,
            deliveries: event.deliveries,
          });
          // The pending rows derive from the snapshot's one home, not a second copy.
          const deliveries = ports.readDeliveries?.(target);
          if (deliveries) ports.store.applyDeliveries(target, deliveries);
        }
        ports.emit(event);
        return true;
      }
      case 'protocol_error':
        console.error('[Chat] Protocol error:', event.code, event.error);
        if (sid) {
          ports.markIdle(sid);
          ports.store.appendRealtime(sid, {
            id: `protocol_error_${ports.now()}`,
            sessionId: sid,
            timestamp: new Date().toISOString(),
            provider: ports.provider(),
            kind: 'error',
            content: String(event.error || 'Request failed'),
            ...(typeof event.code === 'string' ? { code: event.code } : {}),
            ...(typeof event.statusCode === 'number' ? { statusCode: event.statusCode } : {}),
            ...(event.details && typeof event.details === 'object'
              ? { details: event.details as Record<string, unknown> }
              : {}),
          } as NormalizedMessage);
        }
        ports.emit(event);
        return true;
      case 'session_upserted':
      case 'loading_progress':
        return true;
      case 'stream_delta': {
        const text = (event.content as string) || '';
        if (text && sid) {
          ports.accumulateDelta(
            sid,
            text,
            typeof event.blockKey === 'string' ? event.blockKey : undefined,
            typeof event.timestamp === 'string' ? event.timestamp : undefined,
            // The accumulator keeps its own last-applied identity: this ledger is
            // per connection and is empty after a reconnect, where a replay can
            // still hand the same frame to the buffer twice.
            { runId: typeof event.runId === 'string' ? event.runId : undefined, seq: event.seq },
          );
        }
        return true;
      }
      case 'stream_end':
        if (sid) ports.settleStream(sid, typeof event.blockKey === 'string' ? event.blockKey : undefined);
        return true;
      case 'command_lifecycle': {
        const state = readCommandLifecycleState(event.commandState);
        if (sid && typeof event.commandUuid === 'string' && state) {
          ports.store.applyCommandLifecycle(sid, { commandUuid: event.commandUuid, state });
        }
        return true;
      }
      case 'queued_input_cancel_result':
        return true;
      default:
        break;
    }

    const shouldPersist = kind !== 'complete'
      && kind !== 'status'
      && kind !== 'permission_request'
      && kind !== 'permission_resolved'
      && kind !== 'permission_cancelled';
    if (sid && shouldPersist) ports.store.appendRealtime(sid, event as unknown as NormalizedMessage);

    if (kind === 'complete') {
      if (sid) {
        ports.settleStream(sid);
        ports.markIdle(sid);
      }
    } else if (kind === 'permission_request') {
      if (sid) ports.markProcessing(sid);
    } else if (kind === 'status') {
      const modelStatus = event.status === 'model_fallback' || event.status === 'permission_mode';
      const budgetOnly = event.text === 'token_budget' && Boolean(event.tokenBudget);
      if (sid && event.text && !modelStatus && !budgetOnly) {
        ports.markProcessing(sid, {
          statusText: event.text as string,
          canInterrupt: event.canInterrupt !== false,
        });
      }
    }
    ports.emit(event);
    return true;
  };
}
