/**
 * The delivery commands: the host's `command_lifecycle` fold and the whole
 * activity-snapshot replacement.
 *
 * One writer (`applyDeliveries`) owns `slot.deliveryRows`; `applyCommandLifecycle`
 * folds into a row that ownership already minted. Keeping them together is what
 * lets "two channels, one row per delivery" be read in one file.
 */

import type { DeliveryView } from '@/shared/types';
import {
  deliveryRowsFromSnapshot,
  withoutRowsSupersededBySnapshot,
} from '@/modules/chat-session/store/core/sessionStoreDelivery';
import {
  applyCommandLifecycleToRows,
  sameDeliveryRows,
} from '@/modules/chat-session/store/session/sessionStoreTokenUsage';
import { recomputeMergedIfNeeded } from '@/modules/chat-session/store/session/sessionStoreWindow';
import type { SessionStoreContext } from '@/modules/chat-session/store/core/sessionStoreContext';

export function createDeliveryCommands(context: SessionStoreContext) {
  const { getSlot, findSlot, notify } = context;

  /**
   * Applies one `command_lifecycle` event from the host to the row it is about.
   *
   * The first `queued` event is also the adoption: the host's uuid names *a*
   * command, and the only row this client has that is waiting for one is the
   * oldest of its own without a uuid — a resident session accepts one command at
   * a time, and a process that had two in flight would have to answer which is
   * which, which its own queue does in order. Adopting in arrival order is
   * therefore the same order the host's queue reports.
   *
   * A command the session's activity snapshot has ALREADY named is a different
   * case, and takes the branch above: the frame's `commandUuid` is the delivery
   * `deliveryId` of a row the snapshot drew, so the event folds into that row
   * rather than minting a second one. Two channels, one row per delivery.
   *
   * What each state does to the row's text, and why the row itself stays:
   *
   *  - `queued` is the only state where the process has not taken the message
   *    yet, so it plainly holds the text.
   *  - `started` keeps the text too. It says the process dequeued the command
   *    into a turn, not that the turn's own rows are on screen — those reach
   *    this client asynchronously, over the socket or on the next history read,
   *    and until they do this row is the only thing carrying the message.
   *    Emptying it here is what made a busy-send message disappear before its
   *    replacement existed; the row is retired by
   *    {@link retireDeliveredResidentPending} once those rows are actually
   *    visible, which is the same "the replacement is visible" key the voice
   *    side uses for a delivered caption.
   *  - `cancelled` drops the text: the message left the record with the queue,
   *    and the state's own notice — the sentence saying it was taken back —
   *    leaves no message of its own to draw. The row stays especially here: a
   *    row that simply vanished would leave "did that go out?" unanswerable.
   *  - `completed` removes the row outright: the command ran, so the turn's own
   *    rows are the record and this one has nothing left to say.
   */
  const applyCommandLifecycle = (
    sessionId: string,
    event: { commandUuid: string; state: 'queued' | 'started' | 'cancelled' | 'completed' },
  ) => {
    const slot = findSlot(sessionId);
    if (!slot) return;

    // A delivery the snapshot already named: fold into THAT row. This is what
    // keeps the transition period honest — the legacy frame and the snapshot are
    // two statements about one delivery, and keying both on the delivery id is
    // what makes them one row instead of two.
    const at = event.commandUuid
      ? slot.deliveryRows.findIndex((row) => row.deliveryId === event.commandUuid)
      : -1;
    if (at >= 0) {
      const row = slot.deliveryRows[at];
      if (row.commandState === event.state) return;
      slot.deliveryRows = event.state === 'completed'
        ? slot.deliveryRows.filter((_candidate, index) => index !== at)
        : slot.deliveryRows.map((candidate, index) => (index === at
          ? { ...candidate, content: event.state === 'cancelled' ? '' : candidate.content, commandState: event.state }
          : candidate));
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
      return;
    }

    // The fold itself lives in `applyCommandLifecycleToRows`, which the pure
    // scenario surface replays the same timeline through. It hands back the same
    // array when the event names no row, which is this callback's no-op signal.
    const next = applyCommandLifecycleToRows(slot.realtimeMessages, event);
    if (next === slot.realtimeMessages) return;
    slot.realtimeMessages = next;

    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  };

  /**
   * Replaces a session's pending-delivery rows with the rows a whole activity
   * snapshot states.
   *
   * The one writer of `slot.deliveryRows`, and the reason the transcript's
   * pending rows survive a reconnect: they are DERIVED from the snapshot rather
   * than accumulated from a run's frames, so a client that reconnects mid-queue
   * draws the queue the server just handed it, with nobody replaying a stream at
   * it. The session is created on demand — exactly as `appendRealtime` does —
   * because the activity feed and the history read are independent, and a
   * snapshot that arrives first must still draw.
   *
   * A no-op when the snapshot states what the session already holds: activity
   * frames ride every revision of the session, including ones about its task
   * table, and re-notifying the transcript for those would redraw it for free.
   */
  const applyDeliveries = (sessionId: string, deliveries: readonly DeliveryView[]) => {
    if (!sessionId) return;
    const slot = getSlot(sessionId);

    const derived = deliveryRowsFromSnapshot(sessionId, deliveries);
    const deliveryRows = sameDeliveryRows(derived, slot.deliveryRows) ? slot.deliveryRows : derived;
    const realtimeMessages = withoutRowsSupersededBySnapshot(slot.realtimeMessages, deliveries);
    if (deliveryRows === slot.deliveryRows && realtimeMessages === slot.realtimeMessages) {
      return;
    }

    slot.deliveryRows = deliveryRows;
    slot.realtimeMessages = realtimeMessages;
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  };

  return { applyCommandLifecycle, applyDeliveries };
}
