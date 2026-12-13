import {
  MIN_SNIPPET_LENGTH,
  findSearchTargetIndex,
  messageAnchorId,
  normalizeSearchSnippet,
} from '@/modules/chat-transcript';
import type { SearchTarget } from '@/modules/chat-transcript';
import type { ChatMessage, SessionTurnOutline } from '@/shared/types';

/**
 * Finds the rendered row addressed by `anchorId`.
 *
 * The id is read off the persistent row wrapper (`data-message-anchor-id`), so
 * a row whose content is not currently mounted is still found — which is what
 * lets a jump land on a turn the viewport has never reached. A timestamp lookup
 * cannot do this: the two turns a session may stamp with one millisecond are
 * two rows, and only the id tells them apart.
 */
export function findRenderedMessageElementById(
  container: HTMLElement,
  anchorId: string,
): HTMLElement | null {
  const candidates = container.querySelectorAll<HTMLElement>('[data-message-anchor-id]');
  for (const candidate of candidates) {
    if (candidate.getAttribute('data-message-anchor-id') === anchorId) {
      return candidate;
    }
  }
  return null;
}

/**
 * The identity a transcript row is addressed by — the one rule the pane, the
 * store and the server all read, defined once in {@link messageAnchorId}. This
 * is the same key the server resolves an `around` read against, so a row found
 * in the DOM by this value is the row that read fetched — two turns sharing a
 * millisecond are still two keys.
 */
export function anchorIdOf(message: ChatMessage): string | null {
  return messageAnchorId(message);
}

/**
 * Resolves a sidebar search hit to the transcript anchor id it should jump to.
 *
 * A hit carries a snippet and a timestamp but no id, so the id is derived from
 * what the client already holds: the loaded transcript first (an exact message
 * match), then the session's user-turn outline (a turn whose preview carries
 * the snippet, else the nearest turn by timestamp). Both reads are local — the
 * whole transcript is never pulled just to resolve one hit.
 *
 * The snippet is checked before the timestamp at both steps, because only a
 * snippet names one row: the loaded window is a slice, so the row nearest an
 * old hit's instant inside it is the window's oldest row; and two turns of a
 * session may share a millisecond, so within the outline the nearest instant is
 * the *first* of the pair while the addressed turn is the one whose preview
 * carries the hit's snippet. The timestamp is the fallback for a hit with no
 * snippet, or one whose snippet no preview carries.
 */
export function resolveSearchTargetAnchorId(
  target: SearchTarget,
  loadedMessages: ChatMessage[],
  outline: SessionTurnOutline | null,
): string | null {
  const loadedIndex = findSearchTargetIndex(loadedMessages, target, { allowTimestampFallback: false });
  if (loadedIndex >= 0) {
    const anchorId = anchorIdOf(loadedMessages[loadedIndex]);
    if (anchorId) return anchorId;
  }

  if (!outline) return null;

  if (target.snippet) {
    // The same fragment the loaded-transcript match uses: the outline's preview
    // is capped at that same length, so the phrase has to be cut to it too.
    const phrase = normalizeSearchSnippet(target.snippet);
    if (phrase.length >= MIN_SNIPPET_LENGTH) {
      const turn = outline.turns.find((entry) => entry.preview.toLowerCase().includes(phrase));
      if (turn) return turn.id;
    }
  }

  if (target.timestamp) {
    const targetTime = new Date(target.timestamp).getTime();
    if (Number.isFinite(targetTime)) {
      let nearestId: string | null = null;
      let nearestDistance = Infinity;
      for (const turn of outline.turns) {
        const turnTime = new Date(turn.timestamp).getTime();
        if (!Number.isFinite(turnTime)) continue;
        const distance = Math.abs(turnTime - targetTime);
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearestId = turn.id;
        }
      }
      if (nearestId) return nearestId;
    }
  }

  return null;
}
