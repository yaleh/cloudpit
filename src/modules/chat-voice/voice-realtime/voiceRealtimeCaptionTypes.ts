/**
 * The two display records the connection owner and the caption algebra share.
 *
 * A leaf contract: `captionOrdering` and `placeCaptions` need these shapes, and
 * before this file existed they imported them from the hook, which made the
 * owner and its algebra one file-level SCC. Nothing here imports anything local.
 */
/**
 * What the model heard, as the transcript renders it (AC-317).
 *
 * DISPLAY ONLY. This text exists so the user can see their own words; the model
 * itself receives the raw audio. Nothing in this module — or in anything that
 * consumes `captions` — may route it back as a `session_send` argument.
 *
 * One entry per spoken utterance, keyed by the endpoint's `itemId`: successive
 * captions for the same id REPLACE the text rather than appending, which is what
 * keeps an interim stream from rendering as a wall of duplicated bubbles. An
 * utterance the endpoint reports with no words never becomes an entry at all —
 * see the caption branch in `onmessage` (AC-326).
 */
export type VoiceRealtimeCaption = {
  /** The endpoint's grouping key for one spoken utterance. */
  itemId: string;
  /** The running (interim) or final text for that utterance. */
  text: string;
  /** `true` once the endpoint has closed the utterance. */
  final: boolean;
  /**
   * When this client first saw the utterance, in epoch ms.
   *
   * Recorded once, on arrival, and preserved across the identical-`itemId`
   * replacements an interim stream produces: the transcript stamps each row with
   * it, and re-minting it during render would make the row's timestamp drift on
   * every keystroke of the model's own transcription.
   */
  at: number;
  /**
   * The relay segment this utterance was SPOKEN in, or `null` when it belongs to no segment this
   * connection closed (the continuous path, or an item the endpoint's own detector created).
   *
   * THE ONLY KEY THAT SURVIVES THE ENDPOINT'S OWN REORDERING. `at` is the browser's arrival clock,
   * and the endpoint answers its commits in whatever order it finishes — journal `ef9daacd` has
   * seq2's transcript arriving after seq3's commit and seq4's after seq5's — so arrival order is not
   * spoken order, and a late transcript read by `at` sorts to the wrong place in the person's own
   * sentences. `seq` is the order the person actually spoke in, and it is what the transcript places
   * the words by.
   *
   * Optional because it was added to an existing record: a fixture, or a frame from a proxy built
   * before the segmented relay's seq↔itemId pairing, leaves it absent — read as "place this
   * utterance by arrival", never as segment 0.
   */
  seq?: number | null;
};

/**
 * One instruction the proxy confirmed it delivered to the session — the bridge between what the
 * person was HEARD saying (captions) and the real user message that appears in the transcript.
 */
export type VoiceRealtimeDelivery = {
  /** The text delivered to the session. */
  message: string;
  /** When the delivery was confirmed, in epoch ms. */
  at: number;
  /** What the recogniser heard for the utterances this delivery carries (they may differ from `message`). */
  heard: string[];
  /** The captions this delivery accounts for; the pane hides them once the real message is shown. */
  itemIds: string[];
  /**
   * The session's OWN queue id for this delivery's command (`session_send`'s `queuedMessageUuid`),
   * or `null` when the send opened a run instead of joining one, or when the result carried none.
   *
   * THIS IS THE ONLY NAME A WITHDRAWAL CAN USE. The uuid is the address the CLI's queue answers to
   * (`cancelQueuedInput`), so a per-utterance withdraw button that had no uuid would be a button
   * that does nothing. The proxy had it all along — it is what the interrupt fence keys its
   * `commandUuid → utteranceSeq` map on — and the page dropped it on the floor before this; reading
   * it here is what makes one queued spoken sentence withdrawable without touching the run in
   * flight.
   *
   * Optional in the type because it was added to an existing record: a fixture that predates it, or
   * a frame from a proxy that reports no uuid, leaves it absent, which a reader must take as "not
   * withdrawable" rather than as an empty name.
   */
  queuedMessageUuid?: string | null;
  /**
   * Whether the host's own queue still held this delivery's command at the last reconcile frame
   * the voice socket received — the `queue_reconcile` reading (see
   * `voice-realtime-ws-proxy.service.ts`), keyed by the same `queuedMessageUuid` a withdrawal uses.
   *
   * THE SECOND SOURCE FOR THE WITHDRAW ROW. The host's `command_lifecycle` frames are the primary
   * reading, but they travel host → writer → browser and the 2026-10-14 defect was a break on that
   * path: the host had read the CLI's dequeue while the browser still showed the row. This field is
   * set from a frame the proxy derives from the HOST'S OWN `started` reading, so a `queued` row whose
   * uuid the host no longer reports is one to clear even if its terminal lifecycle frame never
   * arrived. `true` = held, `false` = the host's queue no longer has it, `undefined` = no reconcile
   * has named it yet (lifecycle frames remain the only source). The per-row withdraw control the
   * 2026-10-14 ruling retired was its only reader (it dropped a row on `false`); the field is kept as
   * part of the delivery record.
   */
  queuePending?: boolean;
  /**
   * The conversation boundary this delivery answered through — the `sent` frame's
   * `coveredThroughItemId`, when the proxy reported one.
   *
   * WHY IT IS KEPT. The transcription of the item the model answered is a SEPARATE, slower upstream
   * event: a delivery can be confirmed while the caption for the sentence it carries is still being
   * recognised (observed on 2026-10-22, tree `9b141d3f`: the delivery rows landed while one final
   * caption was still on its way). At the `sent` the caption was not on screen, so nothing was
   * claimed, and by the time it arrived no later delivery existed to claim it — leaving the mode
   * handed a sentence the model had already received back to the composer as a draft. The boundary
   * is what the client can still check afterwards: a caption that becomes final for THIS item is one
   * this delivery answered, so it joins `itemIds` late (see the `caption` handler).
   *
   * Optional because a relay that reports no boundary (an older proxy, a stand-in) leaves it absent;
   * there the delivery is judged by its message and window alone, exactly as before.
   */
  coveredThroughItemId?: string;
  /**
   * A delivery the proxy has ACCEPTED (`queued`, its coalescing window opened) whose `sent` has not
   * arrived — its `message` is empty because the proxy has not reported the words yet.
   *
   * WHY THE CLIENT RECORDS IT BEFORE THE CONFIRMATION. Leaving Live Voice closes the browser socket
   * at once, and the `sent` frame is emitted only after `session_send` resolves — which can take
   * seconds (the coalescing window plus the session's own queue). Exit could therefore beat the
   * frame for a delivery the proxy had already accepted; the proxy still finishes it on teardown
   * (`flushCoalesced`), so the words DO reach the session while the page treated them as unheard and
   * put them back in the composer's draft (2026-10-22 01:48, AC-323). The window is the same one the
   * `sent` handler would claim — the finished utterances no delivery has yet taken — recorded early
   * so a leave in the gap keeps them out of the backlog. A refusal or an error withdraws it (the
   * words were never accepted and must be offered back).
   */
  inFlight?: true;
};
