import {
  fail,
  isBuffer,
  parsePb,
  replaceProtobuf,
  sha256,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.js';

/** Pure byte rewriting for the agy history-edit transaction. Nothing here writes. */

const SENTINEL_PREFIX = '\u0000agy-history-edit-sentinel-';

/** An opaque byte run guaranteed absent from the payload and both texts. */
function uniqueSentinel(buffer: Buffer, from: Buffer, to: Buffer): Buffer {
  for (let counter = 0; ; counter += 1) {
    const candidate = Buffer.from(`${SENTINEL_PREFIX}${counter}\u0000`);
    if (!buffer.includes(candidate) && !from.includes(candidate) && !to.includes(candidate)) return candidate;
  }
}

/**
 * Rewrites every occurrence of `from` inside rewritable protobuf string leaves
 * to `to`, where `to` is allowed to contain (or equal) `from`.
 *
 * The success invariant is "the output equals the computable rewrite", never
 * "the old text disappeared". A two-phase sentinel keeps containment safe:
 * phase 1 swaps each occurrence for an opaque sentinel and strictly requires
 * that no `from` byte run survives anywhere (a copy outside a rewritable wire-2
 * leaf refuses); phase 2 swaps the sentinel for `to`. Returns null when the
 * bytes cannot be rewritten safely; `from` empty or `from.equals(to)` returns
 * the input unchanged.
 */
export function rewriteProtobufText(buffer: Buffer, from: Buffer, to: Buffer): Buffer | null {
  if (!from.length || from.equals(to) || !buffer.includes(from)) return buffer;
  const sentinel = uniqueSentinel(buffer, from, to);
  const staged = replaceProtobuf(buffer, from, sentinel);
  if (!staged || staged.includes(from)) return null;
  const rewritten = replaceProtobuf(staged, sentinel, to);
  if (!rewritten || rewritten.includes(sentinel)) return null;
  return parsePb(rewritten) ? rewritten : null;
}

export type PatchedBlobColumns = { patched: Record<string, unknown>; hashes: Record<string, string> };

/**
 * Patches every blob column of a step row that contains `oldText`, returning the
 * patched row and the exact sha256 of each rewritten column for verification.
 * The success invariant is "the written bytes equal this computed rewrite"; a
 * replacement that contains or equals the old prompt is never a rejection, and an
 * empty old prompt rewrites no payload bytes.
 */
export function patchBlobColumns(row: Record<string, unknown>, oldText: string, replacement: string): PatchedBlobColumns {
  const oldBytes = Buffer.from(oldText), newBytes = Buffer.from(replacement);
  const patched: Record<string, unknown> = { ...row };
  const hashes: Record<string, string> = {};
  for (const [column, value] of Object.entries(patched)) {
    if (oldBytes.length === 0 || !isBuffer(value) || !value.includes(oldBytes)) continue;
    const rewritten = rewriteProtobufText(value, oldBytes, newBytes);
    if (!rewritten) fail('AGY_HISTORY_EDIT_PROTOBUF', `cannot safely rewrite steps.${column}.`, 422);
    patched[column] = rewritten;
    hashes[column] = sha256(rewritten);
  }
  return { patched, hashes };
}
