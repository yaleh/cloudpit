import type { NormalizedMessage } from '@/shared/types';

/**
 * Folds one turn's *consecutive* reasoning updates onto a single row.
 *
 * WHY THIS EXISTS. A Claude turn run through a custom endpoint (LiteLLM in front
 * of an upstream model) returns its reasoning as many short `thinking` content
 * blocks under ONE assistant response — the target session carried 14 and 20
 * blocks, each one to three bolded sub-headings, 19–109 characters. Every block
 * is a different content index, so the live runtime gives each its own
 * `blockKey` (`<message.id>:<index>`) and the history read gives each its own
 * row id. Neither the same-key fold in `appendRealtime` nor the history
 * projection had any rule that saw them as one thought: the reader got N
 * "Thought for a few seconds" rows in a row, one per update.
 *
 * THE RULE IS THE *BURST*, NOT THE TEXT. Adjacent `thinking` rows fold only while
 * nothing but reasoning separates them — a `tool_use` / `tool_result` / visible
 * `text` / `stream_delta` between two thoughts is the boundary a turn draws when
 * it thinks, acts, then thinks again, and a change of `parentToolUseId` is the
 * boundary between two subagents' thoughts. Text is never compared: the readings
 * that opened this task measured zero exact repeats, zero prefixes and zero
 * ≥12-character overlaps between adjacent blocks, so a text rule would either
 * merge different thoughts or split one.
 *
 * WHAT THE FOLDED ROW KEEPS. The first update's identity (`id`, `timestamp`,
 * `blockKey`) is the stable key the transcript renders against, and `content`
 * is every update's text concatenated in arrival order — the same bytes, in the
 * same order, with nothing reordered, truncated or de-duplicated. `thinkingUpdateCount`
 * records how many updates the row stands for, so the reader (and the criterion)
 * can still say "one Thinking group of 34 updates".
 *
 * Pure and store-agnostic: the session store applies it to the merged
 * transcript, and the criterion calls it directly on a row sequence.
 */
export function groupThinkingBursts(messages: NormalizedMessage[]): NormalizedMessage[] {
  const folded: NormalizedMessage[] = [];
  let index = 0;

  while (index < messages.length) {
    const message = messages[index];

    if (message.kind !== 'thinking') {
      folded.push(message);
      index += 1;
      continue;
    }

    const updates: NormalizedMessage[] = [message];
    let nextIndex = index + 1;
    while (nextIndex < messages.length) {
      const candidate = messages[nextIndex];
      if (candidate.kind !== 'thinking') {
        break;
      }
      // Two subagents' thoughts are two thoughts even when adjacent; the turn
      // identity is what separates them.
      if ((candidate.parentToolUseId ?? null) !== (message.parentToolUseId ?? null)) {
        break;
      }
      updates.push(candidate);
      nextIndex += 1;
    }

    if (updates.length === 1) {
      folded.push(message);
    } else {
      folded.push({
        ...message,
        content: updates.map((update) => update.content ?? '').join(''),
        thinkingUpdateCount: updates.length,
      });
    }

    index = nextIndex;
  }

  return folded;
}

/** How many reasoning updates a row stands for — the folded count, or the row itself. */
export function thinkingUpdateCountOf(message: NormalizedMessage): number {
  return message.thinkingUpdateCount ?? 1;
}
