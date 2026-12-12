import { promises as fsPromises } from 'node:fs';
import path from 'node:path';

import type { LLMProvider } from '@/shared/types.js';

/**
 * The watcher's corpus-inventory half, split out of
 * `sessions-watcher.service.ts` so the oversize ratchet on that file can absorb
 * the per-journal coalescing (which is a correctness fix, not new surface).
 *
 * Both exports are unchanged from their previous definitions; the service
 * re-imports them and remains the only caller.
 */

/** How deep the watcher's walk goes into each root. */
export const WATCH_DEPTH = 6;

/**
 * The largest number of entries `countTrackedFiles` visits before it stops.
 *
 * The count only ever sizes a timer, and a root past this many entries is
 * already at the backoff's ceiling, so the walk stops rather than paying a full
 * traversal of an arbitrarily large tree.
 */
const WATCHER_FILE_COUNT_SCAN_MAX = 50_000;

/** Filters watcher events to provider-specific session artifact file types. */
export function isWatcherTargetFile(provider: LLMProvider, filePath: string): boolean {
  if (provider === 'opencode') {
    return path.basename(filePath) === 'opencode.db';
  }

  return filePath.endsWith('.jsonl');
}

/**
 * Estimates how many of this root's files the watcher tracks, which is what the
 * polling backoff scales on.
 *
 * An estimate is the point: an exact count would be another full traversal, and
 * the number only ever sizes a timer. Ignored directories are counted too, so
 * this is an upper bound — which is the safe direction, since an over-count only
 * widens the interval. The walk is bounded in depth (`WATCH_DEPTH`, the
 * watcher's own) and in entries (`WATCHER_FILE_COUNT_SCAN_MAX`), and it reads
 * directory listings only: no file is stat'ed, so the sizing step cannot itself
 * become the cost it is sizing.
 */
export async function countTrackedFiles(rootPath: string, provider: LLMProvider): Promise<number> {
  let count = 0;
  let visited = 0;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootPath, depth: 0 }];

  while (queue.length > 0 && visited < WATCHER_FILE_COUNT_SCAN_MAX) {
    const next = queue.shift();
    if (!next) {
      break;
    }

    let entries;
    try {
      entries = await fsPromises.readdir(next.dir, { withFileTypes: true });
    } catch {
      // A missing or unreadable root is expected on a first run; it tracks nothing.
      continue;
    }

    for (const entry of entries) {
      visited += 1;
      if (visited > WATCHER_FILE_COUNT_SCAN_MAX) {
        break;
      }

      const fullPath = path.join(next.dir, entry.name);
      if (entry.isDirectory()) {
        if (next.depth < WATCH_DEPTH) {
          queue.push({ dir: fullPath, depth: next.depth + 1 });
        }
        continue;
      }

      if (entry.isFile() && isWatcherTargetFile(provider, fullPath)) {
        count += 1;
      }
    }
  }

  return count;
}
