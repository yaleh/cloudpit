import type { ChatMessage, WorkSegment, WorkSegmentListItem } from '@/shared/types';
import { getIntrinsicMessageKey } from '@/modules/chat-transcript/utils/transcript/grouping/messageKeys';
import { getToolInputPreview } from '@/modules/chat-transcript/utils/transcript/grouping/toolGrouping';

/**
 * Longest preview the collapsed header carries. CSS truncation already keeps
 * the row one line; the cap only stops a heredoc-sized Bash command from
 * putting kilobytes of text into the DOM (and into every re-render) that the
 * reader can never see.
 */
const PREVIEW_MAX_CHARS = 200;

/**
 * Whether a row belongs to a work run.
 *
 * Membership is decided by the row's TYPE fields alone — `isThinking`,
 * `isToolUse`, `isSubagentContainer`, `isTaskNotification`. A row's text is
 * deliberately not consulted: a tool row whose prose has not arrived yet is
 * already a member, and an assistant body row is already a boundary, so a run's
 * edges are the same before and after the tail streams in.
 *
 * A task-notification row is a member for the same reason the others are: it is
 * a row *about* the work around it, not a thing said. A background shell's
 * terminal line lands directly behind the tool card that launched it, and while
 * it was a boundary it cut that run into two one-member fragments — the reader
 * saw the card's own header float free of its command. Absorbing it keeps the
 * run whole and still draws the line, because a run of one member is emitted as
 * that member itself.
 *
 * Exported because it is the ONE rule for "this row is work, not something said",
 * and the voice context pack reads it rather than restating it — see
 * `src/modules/chat/utils/voiceContextPack.ts`, which leaves the same rows out of
 * what it hands the voice model. A second definition of this boundary would drift
 * the first time either side changed.
 */
export function isWorkSegmentMember(message: ChatMessage): boolean {
  return Boolean(
    message.isThinking
      || message.isToolUse
      || message.isSubagentContainer
      || message.isTaskNotification,
  );
}

/** Narrows a selected transcript entry to the {@link WorkSegment} standing in for a run of work rows. */
export function isWorkSegment(item: WorkSegmentListItem): item is WorkSegment {
  return '_isWorkSegment' in item && (item as WorkSegment)._isWorkSegment === true;
}

/**
 * Builds the collapsed header's preview: the most recent TOOL member's input,
 * collapsed to one line and capped.
 *
 * Deliberately the most recent tool member, not `messages.at(-1)`: runs
 * interleave thinking rows between calls, so the literal last member is often
 * "Thinking", which names no activity the reader can act on. A run with no tool
 * member at all (only thinking) has no preview — the header falls back to the
 * action label alone.
 *
 * Computed here, once per grouping pass, rather than in the record's render:
 * the tail of a run is re-minted on every 100ms stream tick, so a render-time
 * computation would JSON-parse every member's input on every tick.
 */
function buildSegmentPreview(members: ChatMessage[]): string {
  for (let index = members.length - 1; index >= 0; index -= 1) {
    const member = members[index];
    if (!member.isToolUse) {
      continue;
    }

    // The header's DoD says the preview, like the action, never reads a row's
    // prose: a tool whose input yields nothing is simply not named.
    const preview = getToolInputPreview(member, { fallbackToRowText: false })
      .replace(/\s+/g, ' ')
      .trim();
    if (preview) {
      return preview.length > PREVIEW_MAX_CHARS
        ? `${preview.slice(0, PREVIEW_MAX_CHARS - 1)}…`
        : preview;
    }
  }

  return '';
}

/**
 * Selects the transcript's work segments: every maximal run of adjacent
 * thinking / tool-call / subagent-container rows becomes one `WorkSegment`, and
 * every other row is emitted untouched.
 *
 * Consumed by the chat transcript's message list (`src/modules/chat/transcript`),
 * which runs it before rendering so a run of work rows can be drawn as one
 * segment. The selection is a pure function of the rows' types, which is what
 * makes it stable across the streaming tail, and it keeps the run's rows
 * verbatim — unlike `groupConsecutiveTools` it never folds same-name calls into
 * an xN layer, so a run of N calls has N members. A run of exactly one member is
 * emitted as that member itself rather than wrapped, which keeps a lone tool row
 * rendering exactly as it does today.
 *
 * The segment's `key` is its first member's intrinsic key, so the segment has an
 * identity the tail cannot re-mint.
 */
export function groupWorkSegments(messages: ChatMessage[]): WorkSegmentListItem[] {
  const items: WorkSegmentListItem[] = [];
  let index = 0;

  while (index < messages.length) {
    const message = messages[index];

    if (!isWorkSegmentMember(message)) {
      items.push(message);
      index += 1;
      continue;
    }

    const members: ChatMessage[] = [message];
    let nextIndex = index + 1;

    while (nextIndex < messages.length && isWorkSegmentMember(messages[nextIndex])) {
      members.push(messages[nextIndex]);
      nextIndex += 1;
    }

    if (members.length === 1) {
      items.push(message);
    } else {
      items.push({
        _isWorkSegment: true,
        key: getIntrinsicMessageKey(message),
        messages: members,
        preview: buildSegmentPreview(members),
      });
    }

    index = nextIndex;
  }

  return items;
}
