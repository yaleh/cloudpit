/**
 * The streaming-row commands: the live delta row, its settle-in-place
 * finalization, and the resident pending row a busy send mints.
 *
 * These three write `slot.realtimeMessages` and nothing else, so they can live
 * apart from the realtime ingestion commands without sharing any state beyond
 * the slot getter the context hands them.
 */

import type { LLMProvider, NormalizedMessage } from '@/shared/types';
import { createLiveRowId, isLiveRowId } from '@/modules/chat-transcript';
import { residentPendingRow } from '@/modules/chat-session/store/session/sessionStoreTokenUsage';
import { recomputeMergedIfNeeded } from '@/modules/chat-session/store/session/sessionStoreWindow';
import type { SessionStoreContext } from '@/modules/chat-session/store/core/sessionStoreContext';

export function createStreamCommands(context: SessionStoreContext) {
  const { getSlot, findSlot, notify } = context;

  /**
   * Update or create the message the session is streaming into (accumulated text
   * so far).
   *
   * The row is selected by what it *is* — the one turn in flight — rather than by
   * a per-session constant, because the id it is created with is the id it keeps
   * for the rest of its life: `finalizeStreaming` settles the row instead of
   * re-minting it, so a second turn must not find the first one's row here and
   * write over the reply it just finished.
   */
  const updateStreaming = (
    sessionId: string,
    accumulatedText: string,
    msgProvider: LLMProvider,
    opts: { blockKey?: string; timestamp?: string } = {},
  ) => {
    const slot = getSlot(sessionId);
    const { blockKey, timestamp } = opts;

    if (blockKey) {
      // A block that already settled must not be reopened by a straggling delta:
      // the terminal text frame is the block's whole content, and resurrecting
      // the live row here would put a second copy of it beside the settled one.
      const settled = slot.realtimeMessages.find(m => m.blockKey === blockKey);
      if (settled && settled.kind !== 'stream_delta') {
        return;
      }
      const existing = settled ?? null;
      const msg: NormalizedMessage = {
        ...existing,
        id: existing?.id ?? createLiveRowId(sessionId),
        blockKey,
        sessionId,
        // The block keeps the timestamp of its first frame. Re-stamping it on
        // every flush is what made the live row sort *after* the persisted echo
        // of the same reply, leaving the two non-adjacent (a tool row between
        // them) and so uncollapsible by the adjacent-echo pass.
        timestamp: existing?.timestamp ?? timestamp ?? new Date().toISOString(),
        provider: msgProvider,
        kind: 'stream_delta',
        content: accumulatedText,
      };
      slot.realtimeMessages = [...slot.realtimeMessages];
      if (existing) {
        slot.realtimeMessages[slot.realtimeMessages.findIndex(m => m.id === existing.id)] = msg;
      } else {
        slot.realtimeMessages.push(msg);
      }
      slot.blockKeyByRowId.set(msg.id, blockKey);
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
      return;
    }

    const existingIndex = slot.realtimeMessages.findIndex(m => m.kind === 'stream_delta' && isLiveRowId(m.id));
    const existing = existingIndex >= 0 ? slot.realtimeMessages[existingIndex] : null;
    const msg: NormalizedMessage = {
      ...existing,
      id: existing?.id ?? createLiveRowId(sessionId),
      sessionId,
      timestamp: new Date().toISOString(),
      provider: msgProvider,
      kind: 'stream_delta',
      content: accumulatedText,
    };
    if (existingIndex >= 0) {
      slot.realtimeMessages = [...slot.realtimeMessages];
      slot.realtimeMessages[existingIndex] = msg;
    } else {
      slot.realtimeMessages = [...slot.realtimeMessages, msg];
    }
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  };

  /**
   * Finalize streaming: convert the streaming message to a regular text message.
   *
   * The row's own id is kept. It is the transcript's React key, and a key that
   * changes here is an unmount followed by a mount on the very frame the turn
   * settles: the freshly inserted row is laid out at its `content-visibility`
   * intrinsic height for that frame, the pane's content collapses under a
   * viewport that is still on the bottom, and the browser clamps the offset to
   * the top — a jump the user sees and nothing reports. Settling the row in
   * place is what keeps the node it is drawn into.
   */
  const finalizeStreaming = (sessionId: string, opts: { blockKey?: string } = {}) => {
    const slot = findSlot(sessionId);
    if (!slot) return;
    const { blockKey } = opts;
    const idx = blockKey
      ? slot.realtimeMessages.findIndex(m => m.blockKey === blockKey && m.kind === 'stream_delta')
      : slot.realtimeMessages.findIndex(m => m.kind === 'stream_delta' && isLiveRowId(m.id));
    if (idx >= 0) {
      const stream = slot.realtimeMessages[idx];
      slot.realtimeMessages = [...slot.realtimeMessages];
      slot.realtimeMessages[idx] = {
        ...stream,
        kind: 'text',
        role: 'assistant',
      };
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
    }
  };

  /**
   * Records a message this client sent into a resident process that was already
   * in a turn.
   *
   * The row is a realtime row like any other — it is what makes the message
   * appear in the record the moment it is sent, before the process has said
   * anything about it — but its kind is `command_lifecycle`, which is the
   * dialect's name for what it is: a command being held by a process, not a
   * turn. The id is a live-row id, which is what tells this client's own row
   * apart from the rows the same dialect serves back over REST.
   *
   * The uuid is left null. The host owns it and has not named it yet; the row
   * picks it up from the host's own `queued` event
   * ({@link applyCommandLifecycle}), which is also the only thing that makes the
   * withdrawal button addressable.
   */
  const addResidentPending = (sessionId: string, text: string) => {
    const slot = getSlot(sessionId);
    // The row's shape lives in `residentPendingRow`, the same builder the pure
    // scenario surface mints it with. The absent uuid is what
    // `applyCommandLifecycle` matches the host's first `queued` event against.
    slot.realtimeMessages = [...slot.realtimeMessages, residentPendingRow(sessionId, text)];
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  };

  return { updateStreaming, finalizeStreaming, addResidentPending };
}
