/**
 * The realtime ingestion commands: one socket frame in, the block-keyed folds
 * that keep a call or a thought to one row, and the edit cut.
 *
 * The buffer cap is a property of ingestion, so it lives here rather than in
 * the store shell.
 */

import type { NormalizedMessage } from '@/shared/types';
import { liveThoughtRowToExtend } from '@/modules/chat-session/store/core/sessionStoreRows';
import { EMPTY } from '@/modules/chat-session/store/core/sessionStoreSlot';
import { clampIndex, recomputeMergedIfNeeded } from '@/modules/chat-session/store/session/sessionStoreWindow';
import type { SessionStoreContext } from '@/modules/chat-session/store/core/sessionStoreContext';
import { upsertLiveToolRow } from '@/modules/chat-session/utils/session/liveToolRowUpsert';

const MAX_REALTIME_MESSAGES = 500;

export function createRealtimeCommands(context: SessionStoreContext) {
  const { getSlot, findSlot, notify } = context;

  /**
   * Drops the message carrying `anchorId` and everything after it.
   *
   * Sent when an already-sent message is edited: the replacement streams in
   * from the provider, so the rows it supersedes have to go first or the
   * transcript shows the question twice. Runs on every subscribed client, not
   * just the one that made the edit.
   */
  const truncateAt = (sessionId: string, anchorId: string) => {
    const slot = findSlot(sessionId);
    if (!slot) return;

    // The replacement is looked up first: when the anchor itself is not in the
    // window we still have one, and it is what tells us a cut happened at all.
    const replacements = slot.realtimeMessages.filter(
      (message) => message.replacesAnchorId === anchorId,
    );
    const cutIndex = slot.serverMessages.findIndex(
      (message) => message.transcriptAnchorId === anchorId,
    );

    // The anchor is outside the window this client holds — it was edited from
    // a detached/older page, or it exists only as a live row. There is no old
    // server row here to drop, but the replacement still needs a floor: it can
    // only be persisted after every row the window ends on, so the absolute
    // cut is the window's own end. An anchor with no replacement at all names
    // no cut this client can honour; leave the store untouched.
    if (cutIndex < 0) {
      if (replacements.length === 0) return;
      slot.realtimeMessages = [
        { ...replacements[replacements.length - 1], replacesAfterRowCount: slot.endIndex },
      ];
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
      return;
    }

    // Absolute history subscript, not a page subscript: the page this cut is
    // applied to is not the page the persisted replacement will be read from.
    const absoluteCut = slot.startIndex + cutIndex;
    slot.serverMessages = slot.serverMessages.slice(0, cutIndex);
    // Anything already streamed belonged to the turn being replaced — except
    // the replacement itself. The client that made the edit appends its
    // optimistic echo before the server acknowledges, so clearing live rows
    // outright took the message the user had just sent with it, and it only
    // came back when the run finished and the transcript was re-read.
    // Only the last one: a send that was refused leaves its echo behind, so a
    // second attempt at the same message would otherwise survive the cut
    // alongside the abandoned first and show the user both.
    slot.realtimeMessages = replacements.length > 0
      // Stamped here because this is the only place that knows how much of the
      // conversation survived, which is what tells the echo apart from the
      // turns it now sits after.
      ? [{ ...replacements[replacements.length - 1], replacesAfterRowCount: absoluteCut }]
      : EMPTY;
    // `total` counts what the server would serve; it is about to be re-fetched
    // anyway, but leaving it high makes the pager offer pages that do not exist.
    // The window now ends at the cut, so its absolute end moves with it.
    slot.endIndex = slot.startIndex + slot.serverMessages.length;
    slot.total = slot.endIndex;
    slot.offset = slot.serverMessages.length;
    slot.attached = true;
    slot.anchorIndex = clampIndex(slot.anchorIndex, slot.startIndex, slot.endIndex);
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  };

  /**
   * Adds one realtime row to the record.
   *
   * A block-keyed assistant `text` row is not added but *settles in place* when
   * this client is already streaming that same block: the server's terminal text
   * frame is the whole block's text, so appending it would draw the reply twice —
   * once as the live row still accumulating, once as the frame that just ended
   * it — with whatever tool row arrived between them keeping the two apart. The
   * live row is rewritten into the server's frame (its id, its text, its
   * timestamp), which is the same join the persisted row makes on the next
   * refresh, so the block is one row in all three states.
   */
  const appendRealtime = (sessionId: string, msg: NormalizedMessage) => {
    const slot = getSlot(sessionId);
    const normalizedMessage =
      msg.sessionId === sessionId
        ? msg
        : { ...msg, sessionId };

    if (normalizedMessage.blockKey && normalizedMessage.kind === 'text' && normalizedMessage.role === 'assistant') {
      const liveIndex = slot.realtimeMessages.findIndex(
        m => m.blockKey === normalizedMessage.blockKey && m.kind === 'stream_delta',
      );
      if (liveIndex >= 0) {
        const settled: NormalizedMessage = {
          ...normalizedMessage,
          blockKey: normalizedMessage.blockKey,
        };
        slot.realtimeMessages = [...slot.realtimeMessages];
        slot.realtimeMessages[liveIndex] = settled;
        slot.blockKeyByRowId.set(settled.id, settled.blockKey as string);
        recomputeMergedIfNeeded(slot);
        notify(sessionId);
        return;
      }
    }

    // A turn's thought arrives as many `agent_thought_chunk` frames, all
    // carrying the same thought key. Fold them onto the row the first frame
    // minted — appending each frame's text in arrival order — so the turn draws
    // ONE thought block rather than one block per frame. A tool row between two
    // segments ends the fold: thinking, acting, thinking again is two blocks.
    if (normalizedMessage.kind === 'thinking' && normalizedMessage.blockKey) {
      const thoughtIndex = liveThoughtRowToExtend(slot.realtimeMessages, normalizedMessage.blockKey);
      if (thoughtIndex >= 0) {
        const existing = slot.realtimeMessages[thoughtIndex];
        const merged: NormalizedMessage = {
          ...existing,
          content: (existing.content ?? '') + (normalizedMessage.content ?? ''),
        };
        slot.realtimeMessages = [...slot.realtimeMessages];
        slot.realtimeMessages[thoughtIndex] = merged;
        recomputeMergedIfNeeded(slot);
        notify(sessionId);
        return;
      }
    }

    // A tool frame for a call this client already drew updates that row in
    // place (see `upsertLiveToolRow`): one call draws one `tool_use` row and
    // one `tool_result` row, not one row per preview/progress frame.
    const toolRows = upsertLiveToolRow(slot.realtimeMessages, normalizedMessage);
    if (toolRows) {
      slot.realtimeMessages = toolRows;
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
      return;
    }

    let updated = [...slot.realtimeMessages, normalizedMessage];
    if (updated.length > MAX_REALTIME_MESSAGES) {
      updated = updated.slice(-MAX_REALTIME_MESSAGES);
    }
    slot.realtimeMessages = updated;
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  };

  return { truncateAt, appendRealtime };
}
