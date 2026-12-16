/**
 * The transcript's one row join: identity first, the counted unkeyed fallback
 * second.
 *
 * A streamed reply exists, at different moments, as the client's live row, the
 * server's settled frame for the same block, and the persisted row a history
 * read returns. The provider's block key is the one field all three states
 * share, so that key — not adjacency and not wording — is what joins them. Text
 * equality survives only for providers whose persisted rows carry no such
 * identity; every fold it decides is counted in {@link TranscriptMergeTelemetry}
 * so the remaining fallback is a reading rather than an assumption.
 */

import type { NormalizedMessage } from '@/shared/types';
import { isLiveRowId } from '@/modules/chat-transcript';
import { foldUnkeyedAssistantEchoesAcrossToolRows } from '@/modules/chat-session/utils/session/history/sessionMessageReconciliation';

/**
 * The counts one projection's join reports.
 *
 * `keyedIdentityJoins` is the primary rule: rows joined by the persisted row's
 * own identity (its id, or the content-block key the provider stamped) are one
 * reply. `unkeyedTextEqualityJoins` is the scheduled legacy fallback and the
 * only place text equality decides a fold. `duplicateServerRowIds` counts a
 * persisted page that named the same row twice; the later copy is dropped from
 * the projection and reported in dev.
 */
export type TranscriptMergeTelemetry = {
  duplicateServerRowIds: number;
  keyedIdentityJoins: number;
  unkeyedTextEqualityJoins: number;
};

export function createTranscriptMergeTelemetry(): TranscriptMergeTelemetry {
  return { duplicateServerRowIds: 0, keyedIdentityJoins: 0, unkeyedTextEqualityJoins: 0 };
}

const isAssistantText = (message: NormalizedMessage): boolean =>
  message.kind === 'text' && message.role === 'assistant';

/**
 * True for the kinds that are one state of a streamed body block: the live row
 * while it accumulates (`stream_delta`), the settled row it becomes (`text` with
 * the assistant role), and a thought.
 */
const isStreamedBody = (message: NormalizedMessage): boolean =>
  message.kind === 'stream_delta' || isAssistantText(message) || message.kind === 'thinking';

/**
 * The identity a streamed block is one state of, or null for a row the provider
 * did not key.
 *
 * Thoughts get their own family — a body and a thought never join even if a
 * provider reused a key. Tool rows are excluded: a call and its result share one
 * block key on providers that key tools at all, so folding by that key alone
 * would delete the result. Their two states are joined by `toolId` instead.
 */
export function blockIdentityOf(message: NormalizedMessage): string | null {
  if (!message.blockKey || !isStreamedBody(message)) return null;
  return `${message.kind === 'thinking' ? 'thinking' : 'body'}\u0000${message.blockKey}`;
}

/**
 * Whether a row kind ends a thought's accumulation even when the next frame
 * carries the same block key.
 *
 * A turn may think, act, then think again (a tool call between the two
 * segments). Those are two blocks, not one: folding the second into the first
 * would delete the boundary the tool row draws between them. Every other row
 * kind (a body `stream_delta` flush, an optimistic echo) does not end a thought:
 * the frames of one thought are delivered back to back, and a render flush that
 * lands between two of them is not a new thought.
 *
 * One rule with two readers: `liveThoughtRowToExtend` folds the live frames
 * with it, and {@link collapseBlockIdentityDuplicates} will not join two states
 * of a thought across such a boundary. A thought's block key names a segment,
 * not the whole turn.
 */
export function breaksThoughtSegment(kind: NormalizedMessage['kind']): boolean {
  return kind === 'tool_use' || kind === 'tool_result';
}

/**
 * Drops a persisted page's repeated row ids, keeping the first copy.
 *
 * A page that names one row twice is a server-side duplicate, not two blocks:
 * both copies carry the same id, so drawing both would key two React rows alike
 * and show the same reply twice. In dev the drop is reported — the shape is a
 * defect upstream, and silence would let it reach a release.
 */
export function rejectDuplicateServerRowIds(
  rows: NormalizedMessage[],
  telemetry?: TranscriptMergeTelemetry,
): NormalizedMessage[] {
  const seen = new Set<string>();
  let dropped = 0;
  const kept: NormalizedMessage[] = [];
  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id : '';
    if (id && seen.has(id)) {
      dropped += 1;
      if (import.meta.env?.DEV) {
        console.warn(`[transcript] duplicate server row id ${id}: the later copy is dropped`);
      }
      continue;
    }
    if (id) seen.add(id);
    kept.push(row);
  }
  if (telemetry) telemetry.duplicateServerRowIds += dropped;
  return dropped === 0 ? rows : kept;
}

/**
 * Collapses rows that are two states of the same named block into one.
 *
 * The persisted row owns the fields; a live row owns the React key. Which copy
 * survives therefore follows the same rule as the adjacency fallback below: the
 * client's own row survives so the transcript does not re-key a turn on the
 * frame it settles, while the persisted copy supplies the block's identity and
 * position. Two distinct block keys are two blocks however alike they read —
 * text is never consulted here.
 */
export function collapseBlockIdentityDuplicates(
  rows: NormalizedMessage[],
  telemetry?: TranscriptMergeTelemetry,
): NormalizedMessage[] {
  const at = new Map<string, number>();
  const out: NormalizedMessage[] = [];
  let joined = 0;
  for (const row of rows) {
    const identity = blockIdentityOf(row);
    if (identity === null) {
      out.push(row);
      continue;
    }
    const existingIndex = at.get(identity);
    if (existingIndex === undefined) {
      at.set(identity, out.length);
      out.push(row);
      continue;
    }
    // A thought's block key names one SEGMENT of a turn's reasoning, not the
    // whole turn: `agy` stamps every segment with the same thought key, and a
    // tool call between two segments is what makes them two blocks (see
    // `breaksThoughtSegment`, the rule the live fold applies). Joining across
    // that row would delete the second segment instead of de-duplicating it.
    if (row.kind === 'thinking' && out.slice(existingIndex + 1).some((later) => breaksThoughtSegment(later.kind))) {
      at.set(identity, out.length);
      out.push(row);
      continue;
    }
    joined += 1;
    const existing = out[existingIndex];
    // The live row survives a handover; a persisted row after one is its echo.
    if (isLiveRowId(row.id) && !isLiveRowId(existing.id)) {
      out[existingIndex] = row;
    }
  }
  if (telemetry) telemetry.keyedIdentityJoins += joined;
  return joined === 0 ? rows : out;
}

/**
 * The residual adjacency arm: an unkeyed provider's persisted echo beside the
 * row this client streamed, which no block identity could join.
 *
 * Every fold here is decided by text equality, so every fold is counted in
 * `unkeyedTextEqualityJoins`. The collapse keeps the client's row, which is the
 * transcript's React key — handing that key to the echo would re-key the turn on
 * the frame it settles, and a re-key is an unmount.
 */
export function dedupeAdjacentAssistantEchoes(
  merged: NormalizedMessage[],
  telemetry?: TranscriptMergeTelemetry,
): NormalizedMessage[] {
  const out: NormalizedMessage[] = [];
  for (const m of merged) {
    const prev = out[out.length - 1];
    if (prev) {
      const streamsIntoEcho = prev.kind === 'stream_delta' && m.kind === 'text' && m.role === 'assistant';
      // The same pair with the sides swapped: a persisted echo that already
      // landed, followed by the row still streaming the very segment it echoes.
      // Both sides are pinned to the shape that means one reply drawn twice:
      // `m` is a live row (`updateStreaming` is the only minter of
      // `stream_delta`), and `prev` is not, because a live id on the left is a
      // previous turn that settled in place — a different reply that merely
      // reads the same, which must stay a row of its own.
      const echoesIntoStream = prev.kind === 'text'
        && prev.role === 'assistant'
        && m.kind === 'stream_delta'
        && isLiveRowId(m.id)
        && !isLiveRowId(prev.id);
      const echoesSettled = prev.kind === 'text'
        && m.kind === 'text'
        && prev.role === 'assistant'
        && m.role === 'assistant';
      const sameReply = (() => {
        const ps = (prev.content || '').trim();
        return ps.length > 0 && ps === (m.content || '').trim();
      })();
      // Two rows the server named are two blocks, however alike they read: a
      // turn that says the same words twice is two segments, and folding them
      // would silently delete one. Only a row the server did not name (a
      // provider with no block identity, live or persisted) falls back to text
      // equality.
      const sameBlock = !prev.blockKey || !m.blockKey || prev.blockKey === m.blockKey;

      if ((streamsIntoEcho || echoesIntoStream || echoesSettled) && sameReply && sameBlock) {
        // The pair was not joined by a block identity (that would have been
        // `collapseBlockIdentityDuplicates`), so text equality decided it.
        if (telemetry) telemetry.unkeyedTextEqualityJoins += 1;
        const carryingBlockKey = (survivor: NormalizedMessage, source: NormalizedMessage): NormalizedMessage =>
          survivor.blockKey || !source.blockKey ? survivor : { ...survivor, blockKey: source.blockKey };

        if (isLiveRowId(prev.id)) {
          // A row still streaming is not settled by the echo; its own
          // `stream_end` settles it.
          out[out.length - 1] = streamsIntoEcho ? prev : carryingBlockKey({ ...m, id: prev.id }, prev);
          continue;
        }
        if (isLiveRowId(m.id)) {
          out[out.length - 1] = carryingBlockKey(m, prev);
          continue;
        }
        if (streamsIntoEcho) {
          out[out.length - 1] = carryingBlockKey(m, prev);
          continue;
        }
        continue;
      }
    }
    out.push(m);
  }
  return out;
}

/**
 * The one merge join: identity first, then the counted unkeyed fallback, then
 * the adjacency reduction for the pairs the two could not see.
 */
export function joinTranscriptRows(
  rows: NormalizedMessage[],
  telemetry?: TranscriptMergeTelemetry,
): NormalizedMessage[] {
  const keyed = collapseBlockIdentityDuplicates(rows, telemetry);
  const folded = foldUnkeyedAssistantEchoesAcrossToolRows(keyed);
  if (telemetry && folded.length < keyed.length) {
    telemetry.unkeyedTextEqualityJoins += keyed.length - folded.length;
  }
  return dedupeAdjacentAssistantEchoes(folded, telemetry);
}
