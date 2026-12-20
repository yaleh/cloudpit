/**
 * The pending-delivery rows: one derived row per snapshot delivery, the whole
 * snapshot's row list, the equality that keeps the older list, and the passes
 * that drop the rows a snapshot supersedes.
 */

import type { DeliveryView, NormalizedMessage } from '@/shared/types';
import {
  RESIDENT_PENDING_ECHO_FLOOR_SKEW_MS,
  isDeliverySnapshotRow,
  isOptimisticUserTurnRow,
  isResidentPendingRow,
  readMessageTime,
} from '@/modules/chat-session/store/core/sessionStoreSlot';

// ─── Pending deliveries, as the activity snapshot states them ────────────────

/**
 * Namespace for the row a delivery draws; no provider or server id uses it.
 *
 * The id is minted from the `deliveryId` alone rather than from a counter, so
 * one delivery draws under one id for its whole life — the transcript's row key
 * (and the DOM node behind it) survives the snapshot being restated, which a
 * counter-minted id would not.
 */
export const DELIVERY_ROW_ID_PREFIX = 'live:delivery:';

export const deliveryRowId = (deliveryId: string): string => `${DELIVERY_ROW_ID_PREFIX}${deliveryId}`;

/**
 * The row one snapshot delivery draws, or `null` when it draws none.
 *
 * This is the whole state machine of a pending row, and it is read from the
 * snapshot alone — no run stream, no local bookkeeping — so a client that
 * reconnects mid-queue draws exactly what the sender is looking at. The four
 * states, and why each draws what it does:
 *
 *  - `queued` — the command's own words, plus the "will be handled once this
 *    answer finishes" annotation the component derives from the state.
 *  - `started` — the words stay. `started` says the process dequeued the command
 *    into a turn, NOT that the turn's own rows have arrived: those reach this
 *    client asynchronously, over the socket or on the next history read, and
 *    until they do this row is the only thing carrying the message. Emptying it
 *    here is what made a busy-send message vanish while the process worked on it.
 *    The row is retired once the turn IS on screen
 *    ({@link retireDeliveredResidentPending}) — the same "the replacement is
 *    visible" key the voice side uses for a delivered caption.
 *  - `cancelled` — the row stays, with no words: the message left the record
 *    with the queue, and what is left to draw is that it was taken back
 *    (`id-relations` B-2, unchanged). A row that simply vanished would leave
 *    "did that go out?" unanswerable.
 *  - `completed` — no row at all. The command ran, so the turn's own rows are
 *    the record and this one has nothing left to say.
 *
 * The snapshot's `text` is authoritative once the delivery is known: it is the
 * command's own words as the host holds them, and reading them from the snapshot
 * — rather than from a local copy — is what lets a reconnect with no local copy
 * at all draw the same row.
 */
export function residentDeliveryRow(sessionId: string, delivery: DeliveryView): NormalizedMessage | null {
  if (delivery.state === 'completed') {
    return null;
  }
  const enqueuedAt = Number.isFinite(delivery.enqueuedAt) ? delivery.enqueuedAt : Date.now();
  return {
    id: deliveryRowId(delivery.deliveryId),
    sessionId,
    timestamp: new Date(enqueuedAt).toISOString(),
    provider: 'claude',
    kind: 'command_lifecycle',
    role: 'user',
    // Only the withdrawal empties the words; a live delivery keeps the message
    // on screen — the same rule the legacy fold below applies.
    content: delivery.state === 'cancelled' ? '' : (delivery.text ?? ''),
    commandUuid: delivery.deliveryId,
    commandState: delivery.state,
    deliveryId: delivery.deliveryId,
  } as NormalizedMessage;
}

/**
 * The rows a whole snapshot draws: one per delivery, in send order.
 *
 * Deduplicated by `deliveryId`, and by nothing else. The run a command ends up
 * executing as is NOT its identity — one turn can carry several commands the
 * user sent one at a time, and keying rows by the turn (or by the run behind it)
 * would draw one row for all of them and let a withdrawal take back the wrong
 * one. A snapshot that repeated a delivery would still draw one row for it.
 *
 * VOICE DELIVERIES DRAW NO ROW. A spoken sentence reaches the session through
 * the same control plane a typed one does, but it is not a command: there is no
 * composer to take it back to, no edit, and no withdrawal the person could have
 * asked for — the relay's own read-only card (`VoicePendingMessageCard`) is the
 * one thing that shows it waiting, and the transcript's user row is the message
 * once a turn carries it. Drawing a `PendingResidentMessage` here would put a
 * [withdraw] button on words that were only ever spoken. The snapshot still
 * carries the entry (the host accepted it, and `source` is how this client can
 * tell), so filtering happens HERE, at the one place rows are derived from it.
 */
export function deliveryRowsFromSnapshot(
  sessionId: string,
  deliveries: readonly DeliveryView[],
): NormalizedMessage[] {
  const rows: NormalizedMessage[] = [];
  const seen = new Set<string>();
  for (const delivery of deliveries) {
    // The relay's origin, stated by the host. Skipped BEFORE the identity dedup:
    // a voice delivery is not this client's row under any key.
    if (delivery?.source === 'voice') {
      continue;
    }
    const deliveryId = typeof delivery?.deliveryId === 'string' ? delivery.deliveryId : '';
    if (!deliveryId || seen.has(deliveryId)) {
      continue;
    }
    seen.add(deliveryId);
    const row = residentDeliveryRow(sessionId, delivery);
    if (row) {
      rows.push(row);
    }
  }
  return rows;
}

/**
 * Drops the rows a snapshot has just spoken for.
 *
 * A snapshot does not only draw rows — it also answers for the rows this client
 * drew on its own, and those must leave as one delivery must never be two rows.
 * Two shapes are superseded, and both are this client's:
 *
 *  - the unkeyed row the composer minted at send, before any host named the
 *    command. It is claimed by a delivery in send order, on one of two readings:
 *    the delivery carries the same words (the ordinary case — the snapshot's
 *    `text` IS the command's own), or the delivery is a terminal whose clock is
 *    not before the row's, which is the only reading left for the one delivery
 *    that has no words to match (`cancelled` drops its text with the message).
 *    Claims are one-to-one, so two sends of the same words retire two rows
 *    rather than one row twice, and a row whose send the snapshot does not yet
 *    know about stays — it is newer than the snapshot, not superseded by it.
 *  - a row a legacy `command_lifecycle` frame already keyed, matched by that key
 *    (the frame's `commandUuid` is the delivery's own id).
 */
export function withoutRowsSupersededBySnapshot(
  rows: NormalizedMessage[],
  deliveries: readonly DeliveryView[],
): NormalizedMessage[] {
  // Voice deliveries are not this client's rows to retire anything with: a
  // spoken sentence never minted an optimistic composer row, so letting one
  // claim a typed turn that happens to carry the same words would delete a
  // message the person really sent (and could still edit). Filtered at the
  // source of the claim rather than in each of the two matching branches below.
  const claimingDeliveries = deliveries.filter((delivery) => delivery?.source !== 'voice');
  if (claimingDeliveries.length === 0) {
    return rows;
  }
  const named = new Set(claimingDeliveries.map((delivery) => delivery.deliveryId));
  const speakers = claimingDeliveries.filter((delivery) => delivery.state !== 'completed');

  let dropped = false;
  const kept = rows.filter((row) => {
    if (typeof row.commandUuid === 'string' && named.has(row.commandUuid)) {
      dropped = true;
      return false;
    }
    if (!isResidentPendingRow(row) || row.deliveryId) {
      return true;
    }

    const text = (row.content || '').trim();
    const clock = readMessageTime(row);
    const at = speakers.findIndex((delivery) => {
      const words = (delivery.text ?? '').trim();
      if (words.length > 0) {
        return text.length > 0 && words === text;
      }
      return clock !== null && delivery.enqueuedAt >= clock - RESIDENT_PENDING_ECHO_FLOOR_SKEW_MS;
    });
    if (at < 0) {
      return true;
    }
    speakers.splice(at, 1);
    dropped = true;
    return false;
  });
  return dropped ? kept : rows;
}

/**
 * Drops the snapshot's delivery row when this client already draws the same
 * message as its own optimistic turn.
 *
 * ONE MESSAGE, ONE REPRESENTATIVE. An idle resident send produces two rows — the
 * client's `local_…` turn and the host's delivery for the same send — and
 * drawing both puts two identical bubbles on screen, the second without the `U`
 * avatar (live reading, 2026-10-17). The delivery row's state is a fact about a
 * message the page already shows, so where a client turn represents it the
 * delivery row draws NOTHING: no bubble, no annotation, no withdrawal.
 *
 * THE CLIENT TURN WINS because it is the row that becomes the persisted turn,
 * and because it carries the full text: a live delivery's words are capped
 * (`DELIVERY_TEXT_MAX_CHARS`), so a long send arrives as a PREFIX of what the
 * client wrote. Matching on the prefix is what keeps the capped case from
 * leaving the duplicate behind.
 *
 * CLAIMED ONE-TO-ONE, with a one-sided clock floor: each delivery retires one
 * client turn, and a delivery older than the client's row by more than the
 * pending-echo skew is a different send that merely shares its words (`yes`,
 * `continue`) — it must not take the new row's place. The busy-send path is
 * untouched: it has no optimistic turn, so its delivery row still draws.
 */
export function withoutDeliveryRowsRepresentedByOptimisticTurn(
  realtimeMessages: NormalizedMessage[],
): NormalizedMessage[] {
  const clientTurns = realtimeMessages.filter(isOptimisticUserTurnRow);
  if (clientTurns.length === 0) {
    return realtimeMessages;
  }

  const claimed = new Set<NormalizedMessage>();
  let dropped = false;
  const kept = realtimeMessages.filter((message) => {
    if (!isDeliverySnapshotRow(message)) {
      return true;
    }

    const words = (message.content || '').trim();
    const deliveredAt = readMessageTime(message);
    if (!words || deliveredAt === null) {
      return true;
    }

    const representative = clientTurns.find((candidate) => {
      if (claimed.has(candidate)) {
        return false;
      }
      const candidateWords = (candidate.content || '').trim();
      const sentAt = readMessageTime(candidate);
      if (!candidateWords || sentAt === null) {
        return false;
      }
      if (!candidateWords.startsWith(words)) {
        return false;
      }
      return deliveredAt >= sentAt - RESIDENT_PENDING_ECHO_FLOOR_SKEW_MS;
    });
    if (!representative) {
      return true;
    }

    claimed.add(representative);
    dropped = true;
    return false;
  });

  return dropped ? kept : realtimeMessages;
}
