/**
 * The block identity a Claude *history* row carries, so it joins its live frame.
 *
 * Live frames are keyed by `trackStreamBlock` (`<message.id>:<content block
 * index>`) from the Anthropic streaming envelope. The persisted transcript is a
 * different read: it must reproduce the same key from the row alone, or the
 * client can only guess which persisted row is the echo of a live segment — a
 * guess that needs the turn-opening user row on the page and the two copies
 * adjacent, and misses on a mid-turn tail window.
 *
 * Everything here is stateless per row except the tool-call memory, which is
 * keyed by call id (never by "the block a run has open"), so a history read can
 * never pick up another run's block.
 */

import type { AnyRecord } from '@/shared/types.js';

/**
 * How many tool calls one provider remembers a block key for.
 *
 * A result consumes its call's entry, so what survives is an abandoned call —
 * an assistant turn interrupted before its result was written — not the number
 * of calls in the conversation. The bound keeps a long-lived provider from
 * growing without limit on turns that never finish.
 */
const MAX_REMEMBERED_TOOL_BLOCK_KEYS = 1024;

/**
 * The API content-block index a persisted assistant row records, when it
 * carries one.
 *
 * This, not the row's position inside `message.content`, is the block's index:
 * the CLI writes ONE content block per JSONL row, so that position is always 0
 * and using it would collapse every block of a message onto the same
 * `<message.id>:0` key. `apiBlockIndex` is the same index the live stream's
 * `content_block_start.index` carries, so the two sides join on it. A live
 * settled record carries no such field (its index arrives on the streaming
 * envelope), which is why the live path is untouched and its tracker remains
 * the authority.
 */
export function readClaudeApiBlockIndex(raw: AnyRecord): number | null {
  const index = raw.apiBlockIndex;
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index : null;
}

/**
 * Remembers the block each tool call was normalized under, so its
 * `tool_result` row can carry the same identity.
 *
 * A result row lives in a `user` record and names its call only by
 * `tool_use_id`, so the key has to be remembered between the two rows. It is
 * keyed by session and call id — never by "the block currently open", which is
 * what makes it safe for the history reads that share the normalizer: a call id
 * is unique, so one read cannot hand another read a key. An unpaired result
 * therefore carries no key rather than inventing one that collides with
 * another call. The entry is consumed by its result; abandoned calls are
 * evicted oldest-first at {@link MAX_REMEMBERED_TOOL_BLOCK_KEYS}.
 */
export class ClaudeToolCallBlockKeys {
  private readonly byScope = new Map<string, string>();

  /** The scope one tool call's block key is remembered under. */
  private static scope(sessionId: string | null, toolUseId: string): string {
    return `${sessionId ?? ''}\u0000${toolUseId}`;
  }

  /** Records the block a `tool_use` block belongs to, for its result to share. */
  remember(sessionId: string | null, toolUseId: string, blockKey: string): void {
    const scope = ClaudeToolCallBlockKeys.scope(sessionId, toolUseId);
    if (!this.byScope.has(scope) && this.byScope.size >= MAX_REMEMBERED_TOOL_BLOCK_KEYS) {
      const oldest = this.byScope.keys().next();
      if (!oldest.done) {
        this.byScope.delete(oldest.value);
      }
    }
    this.byScope.set(scope, blockKey);
  }

  /** The block of the call a `tool_result` answers, once — a redelivered result gets none. */
  take(sessionId: string | null, toolUseId: string): string | undefined {
    const scope = ClaudeToolCallBlockKeys.scope(sessionId, toolUseId);
    const blockKey = this.byScope.get(scope);
    if (blockKey !== undefined) {
      this.byScope.delete(scope);
    }
    return blockKey;
  }
}
