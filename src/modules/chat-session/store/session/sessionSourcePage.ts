/**
 * Records one history page's source reading on its slot.
 *
 * A non-available reading (missing / unreadable / stale / unparseable) must not
 * replace the rows the reader is looking at — the semantic anchor GOAL-069
 * restored — so the caller is told whether the page may be applied at all. An
 * available or partial page is applied as before, and a page that predates the
 * contract (`legacy`) is applied too: its rows came from a real read, it just
 * can never be a successful empty.
 */
import {
  readTranscriptSourceAccess,
  type TranscriptSourceAvailabilityLike,
} from '@/modules/chat-session/store/core/sessionSourceAccess';
import type { SessionSlot } from '@/modules/chat-session/store/core/sessionStoreSlot';

export function applyPageSourceAvailability(
  slot: SessionSlot,
  sourceAvailability: TranscriptSourceAvailabilityLike | null | undefined,
): boolean {
  const reading = readTranscriptSourceAccess(sourceAvailability ?? null);
  slot.sourceAvailability = sourceAvailability ?? null;
  return !reading.preserveRows;
}
