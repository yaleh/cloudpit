/**
 * Append-only JSONL store primitives, shared by the server's disk-backed stores.
 *
 * WHY THIS EXISTS. The discussion-record store (`discussion-records.ts`) and the liaison
 * store (`liaison-store.ts`) each carried a byte-identical `readRows`/`appendRow` pair
 * (the `architecture-analysis` duplicate finding `52e19b19eaf72c41`); the only difference
 * was the corruption label, which is a parameter here. It lives in this zero-import leaf
 * next to `parseJsonObjectRecord` so neither store re-implements the read/write contract.
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * Reads an append-only JSONL file into its raw parsed rows.
 *
 * A missing file is an empty store. An unreadable line THROWS instead of being skipped,
 * naming `storeLabel` (e.g. `discussion store`), the file and the first bad line: silently
 * dropping a row would hide state the person still relies on.
 */
export function readJsonlRows(filePath: string, storeLabel: string): unknown[] {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const rows: unknown[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.trim() === '') continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      throw new Error(`${storeLabel} is corrupt: ${filePath}:${index + 1} is not JSON`);
    }
  }
  return rows;
}

/** Appends one row to a JSONL store, creating its directory on the first write. */
export function appendJsonlRow(filePath: string, row: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(row)}\n`, 'utf8');
}
