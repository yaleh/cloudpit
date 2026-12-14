import { useCallback, useEffect, useRef, useState } from 'react';

import { CHAT_SEND_ACCEPTED_KIND, createSendDelivery } from '@/modules/chat-session';
import type { SendDelivery } from '@/modules/chat-session';
import type { ServerEvent } from '@/shared/types';

/**
 * Whether the last send was ever taken by the server, and the bookkeeping that
 * lets the composer answer that question.
 *
 * The send path lives in the composition (`useChatComposerState`) because it
 * stitches every concern together, but the *delivery* itself is a self-contained
 * machine: one in-flight send, the frame that acknowledges it, the deadline that
 * fails it, and the optimistic row a failure has to take back. That state has to
 * outlive a render and settle outside React, so it is kept here rather than in
 * the composition.
 */

type PendingDelivery = {
  sessionId: string;
  /** The client-minted id this send travelled with; only the matching answer settles it. */
  deliveryId: string;
  delivery: SendDelivery;
};

type UndeliveredTurn = {
  id: string;
  text: string;
};

type UseSendDeliveryStateArgs = {
  /**
   * Subscribes to every server frame, so the send path can hear the answer to
   * the message it just sent.
   *
   * A server that advertised `sendAck: 'chat.send.accepted'` answers an accepted
   * send with exactly one correlated frame, and nothing else on the session
   * settles it: a heartbeat, a subscribe ack or another client's upsert proves
   * the socket is alive, not that this message was taken. A server whose hello
   * lacks the capability is an older one, so a generic frame for the session
   * remains the fallback.
   */
  subscribe?: (listener: (event: ServerEvent) => void) => () => void;
};

/**
 * How the connected server answers a send.
 *
 * `unknown` is the page before the first `chat_subscribed` hello; it behaves
 * like `legacy` so a server too old to announce anything still works. `supported`
 * is a hello that advertised the frame, and only then is the correlated frame
 * the single source of truth.
 */
type SendAckSupport = 'unknown' | 'supported' | 'legacy';

/**
 * Frames that are never an acknowledgement in any mode.
 *
 * A heartbeat is the server proving it is alive, a subscribe ack answers a
 * subscription, and an upsert announces a session row to every watcher — none of
 * them says anything about the frame the user just handed the socket. They are
 * excluded even on the legacy path, because treating them as an ack is the
 * false-delivery bug this machine exists to fix.
 */
const NEVER_AN_ACK_KINDS: readonly string[] = [
  'activity.heartbeat',
  'chat_subscribed',
  'session_upserted',
];


export function useSendDeliveryState({ subscribe }: UseSendDeliveryStateArgs) {
  /**
   * Whether the last send was never taken — the dock reports it in place of a
   * turn. Kept as state rather than derived from the delivery ref because the
   * machine settles outside React and the surface has to redraw when it does.
   */
  const [sendFailed, setSendFailed] = useState(false);
  // The one in-flight send whose acknowledgement (or deadline) is still being
  // awaited. Only ever one: a second submit while a send is unresolved is
  // ignored, so an answer can be attributed to the frame that produced it.
  const pendingDeliveryRef = useRef<PendingDelivery | null>(null);
  // The optimistic row a failed send left behind, so its retry re-shows the same
  // row instead of adding a second one for the same text.
  const undeliveredTurnRef = useRef<UndeliveredTurn | null>(null);
  // What the connected server has said it supports. Written on every hello
  // (never from a provider frame), so a late hello only ever upgrades the
  // reading from the compatibility default.
  const sendAckSupportRef = useRef<SendAckSupport>('unknown');

  // The server's answer to the send that is in flight.
  //
  // A capable server answers with exactly one `chat.send.accepted` carrying this
  // send's own `deliveryId`; a refusal is a `protocol_error` carrying the same
  // id. Anything else the session emits — heartbeats, subscribe acks, upserts,
  // another tab's run frames — is not an answer to this send and must not settle
  // it: settling on one of those is what cleared the draft for a send the server
  // had actually refused.
  //
  // A hello with no `sendAck` is an older server, which never sends the
  // correlated frame; for that case a frame addressed to the session keeps its
  // old meaning (anything but the never-an-ack kinds), so the page still works.
  useEffect(() => {
    if (!subscribe) {
      return undefined;
    }
    return subscribe((event) => {
      if (event.kind === 'chat_subscribed') {
        sendAckSupportRef.current =
          event.sendAck === CHAT_SEND_ACCEPTED_KIND ? 'supported' : 'legacy';
        return;
      }

      const pending = pendingDeliveryRef.current;
      if (!pending || pending.delivery.getPhase() !== 'sending') return;
      if (!event.kind || event.kind === 'websocket_reconnected') return;
      if (event.sessionId !== pending.sessionId) return;

      if (NEVER_AN_ACK_KINDS.includes(event.kind)) return;

      const capable = sendAckSupportRef.current === 'supported';
      if (capable) {
        const correlated = event.deliveryId === pending.deliveryId;
        if (event.kind === CHAT_SEND_ACCEPTED_KIND) {
          if (correlated) pending.delivery.ack();
          return;
        }
        if (event.kind === 'protocol_error' && correlated) {
          pending.delivery.refuse();
        }
        return;
      }

      // Compatibility path: a server that never advertised the frame.
      if (event.kind === 'protocol_error') {
        pending.delivery.refuse();
        return;
      }
      pending.delivery.ack();
    });
  }, [subscribe]);

  useEffect(() => () => {
    pendingDeliveryRef.current?.delivery.dispose();
  }, []);

  /**
   * Starts watching one send to its answer.
   *
   * The caller keeps what a delivered, refused or failed send means for the
   * composer (the row, the draft, the processing mark); this hook owns only the
   * machine and the slot it occupies, so the settle handler is cleared from the
   * slot before it runs and the next submit can never be resolved by this
   * send's frame.
   */
  const beginDelivery = useCallback((
    sessionId: string,
    deliveryId: string,
    onSettle: (phase: 'delivered' | 'refused' | 'failed') => void,
  ) => {
    const delivery = createSendDelivery({
      onSettle: (phase) => {
        if (pendingDeliveryRef.current?.delivery === delivery) {
          pendingDeliveryRef.current = null;
        }
        onSettle(phase);
      },
    });
    pendingDeliveryRef.current = { sessionId, deliveryId, delivery };
    setSendFailed(false);
    delivery.begin();
  }, []);

  return { sendFailed, setSendFailed, beginDelivery, pendingDeliveryRef, undeliveredTurnRef };
}
