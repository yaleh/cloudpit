import type { LLMProvider, NormalizedMessage } from '@/shared/types';

/**
 * Providers whose live transcript frames re-send one tool call's own id on every
 * preview/progress frame, so the store must upsert that id instead of appending.
 *
 * Measured on a CodeBuddy resident turn (2026-12-11): 6134 frames in 15s, of
 * which 517 `tool_use` frames carried only 77 distinct ids — one
 * `chatcmpl-tool-…` arrived 19 times. Claude's live rows key on their own row
 * id rather than the tool-call id, and agy's live tool rows are owned by their
 * own turn-granularity criteria, so the scope is the provider that has this
 * frame contract, not a capability those rows carry.
 */
const LIVE_TOOL_ROW_UPSERT_PROVIDERS: readonly LLMProvider[] = ['codebuddy'];

/**
 * The tool-call id a row belongs to: the provider's `toolId` when it has one,
 * else the row's own id.
 *
 * Both sides of the join agree on this value — the live frame carries it as
 * `id` AND `toolId`, the persisted row carries it only as `toolId` — which is
 * why the upsert and the server de-dupe must key on it rather than on `id`.
 */
const toolCallIdOf = (message: NormalizedMessage): string | null => message.toolId || message.id || null;

/** Whether this row is a live tool frame the upsert/de-dupe rules apply to. */
const isLiveToolRow = (message: NormalizedMessage): boolean =>
  (message.kind === 'tool_use' || message.kind === 'tool_result')
  && LIVE_TOOL_ROW_UPSERT_PROVIDERS.includes(message.provider);

/**
 * The realtime rows with `message` folded onto the tool row it continues, or
 * `null` when there is none to fold onto (the caller appends).
 *
 * A call draws TWO rows — its `tool_use` and the `tool_result` that settles it —
 * because the transcript pairs the two to render the tool's output; the match is
 * therefore per kind, never across it. Within a kind, the later frame wins every
 * field it carries (a preview's placeholder input is replaced by the real one),
 * while the first frame's timestamp and the row's own id survive: the transcript
 * keys the row by that id, and a re-key is an unmount.
 */
export function upsertLiveToolRow(
  rows: NormalizedMessage[],
  message: NormalizedMessage,
): NormalizedMessage[] | null {
  if (!isLiveToolRow(message)) return null;
  const key = toolCallIdOf(message);
  if (!key) return null;
  const at = rows.findIndex((row) => row.kind === message.kind && toolCallIdOf(row) === key);
  if (at < 0) return null;
  const existing = rows[at];
  const next = [...rows];
  next[at] = {
    ...existing,
    ...message,
    id: existing.id,
    timestamp: existing.timestamp,
    blockKey: existing.blockKey ?? message.blockKey,
  };
  return next;
}

/**
 * Whether `server` already holds the persisted row a live tool frame draws — the
 * same call, in the same kind.
 *
 * The live row and its persisted copy never share an `id` (the frame's is the
 * provider's tool-call id, the transcript row's is its own), so the merge would
 * otherwise render every call twice after a refresh. This is the same identity
 * the upsert folds on, applied across the two sources instead of within one.
 */
export function serverHasLiveToolRow(
  server: NormalizedMessage[],
  message: NormalizedMessage,
): boolean {
  if (!isLiveToolRow(message)) return false;
  const key = toolCallIdOf(message);
  if (!key) return false;
  return server.some((row) => row.kind === message.kind && isLiveToolRow(row) && toolCallIdOf(row) === key);
}
