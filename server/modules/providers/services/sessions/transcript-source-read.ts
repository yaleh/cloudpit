/**
 * The read-side half of the transcript source-availability contract.
 *
 * `transcript-source-availability.ts` classifies a source reading; this module
 * produces the facts that reading is built from, for a real history page:
 *
 *  · a **source snapshot** (path + mtime + size + inode) taken before and after
 *    the page read, so a source that changed while the page was being assembled
 *    is marked `stale` instead of being served as if it were current;
 *  · a **source-integrity probe** for the one case where an empty page can lie:
 *    the reader returned zero messages from a file that still exists. A
 *    genuinely empty transcript is a zero-byte file; a non-empty file whose
 *    lines do not parse is a failed read, not an authoritative empty page;
 *  · the composition of those facts through the same pure resolver the
 *    availability contract exposes.
 *
 * The integrity probe runs only when the page is empty (see
 * {@link needsTranscriptSourceIntegrityProbe}): a page with readable rows is
 * already the evidence that the source was read, and re-parsing a large
 * transcript on every page request would be a regression in the reading
 * experience this goal is meant to protect.
 *
 * This module is a leaf: node builtins plus the sibling contract module, so the
 * history composition (and a verification harness) can evaluate it without the
 * module graph around it. It stores no transcript content — only counts and
 * source identity — so it cannot become a transcript mirror.
 */

import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import readline from 'node:readline';

import {
  probeTranscriptSourceFile,
  resolveTranscriptSourceAvailability,
  type TranscriptSourceAvailability,
  type TranscriptSourceFileProbe,
  type TranscriptSourceIdentity,
  type TranscriptSourceReadProbe,
} from './transcript-source-availability.js';

/** The source version a page was assembled from; null when there is no file to stat. */
export type TranscriptSourceSnapshot = {
  transcriptPath: string;
  mtimeMs: number;
  size: number;
  ino: number;
} | null;

/** What the integrity probe found, or why it did not run. */
export type TranscriptSourceIntegrity =
  | { status: 'ok'; totalLines: number; malformedLines: number }
  | { status: 'skipped' }
  | { status: 'unreadable'; code: string };

/** Everything one page read observed about its source. */
export type TranscriptSourceReadObservation = {
  identity: TranscriptSourceIdentity;
  capability: 'present' | 'missing';
  /** Whether a run is in flight, so the source may still grow. */
  running: boolean;
  /** Readable messages the provider reader returned for the FULL history. */
  messageCount: number;
  file: TranscriptSourceFileProbe;
  integrity: TranscriptSourceIntegrity;
  /** The source version observed before the read began. */
  before: TranscriptSourceSnapshot;
  /** The source version observed once the page was assembled. */
  after: TranscriptSourceSnapshot;
};

/** Stats one transcript source, degrading to null when there is no file to stat. */
export async function snapshotTranscriptSource(
  transcriptPath: string | null,
): Promise<TranscriptSourceSnapshot> {
  if (!transcriptPath) {
    return null;
  }
  let handle;
  try {
    handle = await open(transcriptPath, 'r');
    const stat = await handle.stat();
    return {
      transcriptPath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      ino: stat.ino,
    };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * Counts the lines of a transcript file that are not valid JSON.
 *
 * This is a source-integrity reading, not a second transcript projection: it
 * parses each non-blank line only to answer "did every line parse", keeps no
 * rows, and never decides what the transcript says. A file that cannot be
 * opened is `unreadable`; the file probe already distinguishes that from a
 * missing file, so this only has to say the count could not be produced.
 */
export async function probeTranscriptSourceIntegrity(
  transcriptPath: string | null,
): Promise<TranscriptSourceIntegrity> {
  if (!transcriptPath) {
    return { status: 'skipped' };
  }

  // Readability is checked with `open` first so a permissions failure is
  // reported as `unreadable` rather than surfacing from the stream mid-scan.
  try {
    const handle = await open(transcriptPath, 'r');
    await handle.close();
  } catch (error) {
    return { status: 'unreadable', code: (error as NodeJS.ErrnoException).code ?? 'EUNKNOWN' };
  }

  let totalLines = 0;
  let malformedLines = 0;
  const lines = readline.createInterface({
    input: createReadStream(transcriptPath),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (!line.trim()) {
        continue;
      }
      totalLines += 1;
      try {
        JSON.parse(line);
      } catch {
        malformedLines += 1;
      }
    }
  } finally {
    lines.close();
  }

  return { status: 'ok', totalLines, malformedLines };
}

/**
 * Whether an empty page needs the integrity probe to be trusted.
 *
 * A page with readable rows is already proof the source was read. Only an empty
 * page from an existing file is ambiguous: it is either a legitimately empty
 * transcript (zero bytes / no parseable rows) or a source whose lines could not
 * be parsed. Probing only here keeps the reading path from re-parsing every
 * transcript on every page request.
 */
export function needsTranscriptSourceIntegrityProbe(
  messageCount: number,
  file: TranscriptSourceFileProbe,
): boolean {
  return messageCount === 0 && file.status === 'present';
}

/** Whether the source changed between the two snapshots. */
function sourceChanged(
  before: TranscriptSourceSnapshot,
  after: TranscriptSourceSnapshot,
): boolean {
  if (before === null || after === null) {
    return before !== after;
  }
  return before.transcriptPath !== after.transcriptPath
    || before.mtimeMs !== after.mtimeMs
    || before.size !== after.size
    || before.ino !== after.ino;
}

/**
 * Produces the availability contract for one real page read.
 *
 * Order matters and is stated by the resolver: a run in flight, an unsupported
 * provider, a failed read, a source that moved under the page, then the file
 * states. A malformed line makes the read a failure even when other rows were
 * readable — the rows stay on the page, and the failure is stated beside them.
 */
export function classifyTranscriptSourceRead(
  observation: TranscriptSourceReadObservation,
): TranscriptSourceAvailability {
  const { identity, capability, running, messageCount, file, integrity, before, after } = observation;

  const read: TranscriptSourceReadProbe =
    integrity.status === 'ok' && integrity.malformedLines > 0
      ? {
        status: 'failed',
        code: 'malformed-line',
        detail: `${integrity.malformedLines} of ${integrity.totalLines} transcript lines are not valid JSON`,
      }
      : { status: 'ok', messageCount };

  return resolveTranscriptSourceAvailability({
    identity,
    capability,
    file,
    read,
    running,
    stale: sourceChanged(before, after),
  });
}

/**
 * Observes one source for a page read, with the real probes by default.
 *
 * `loadPage` runs between the two snapshots, so a source that changes while the
 * page is being assembled is observed. Everything is injectable so a
 * deterministic harness can place a change inside that window without racing a
 * real writer.
 */
export async function readTranscriptSourceForPage<T extends { total: number }>(input: {
  identity: TranscriptSourceIdentity;
  capability: 'present' | 'missing';
  running: boolean;
  loadPage: () => Promise<T>;
  snapshotSource?: (path: string | null) => Promise<TranscriptSourceSnapshot>;
  probeFile?: (path: string | null) => Promise<TranscriptSourceFileProbe>;
  probeIntegrity?: (path: string | null) => Promise<TranscriptSourceIntegrity>;
}): Promise<{ page: T; sourceAvailability: TranscriptSourceAvailability }> {
  const snapshot = input.snapshotSource ?? snapshotTranscriptSource;
  const probeFile = input.probeFile ?? probeTranscriptSourceFile;
  const probeIntegrity = input.probeIntegrity ?? probeTranscriptSourceIntegrity;
  const transcriptPath = input.identity.fileBacked ? input.identity.transcriptPath : null;

  const before = await snapshot(transcriptPath);
  const page = await input.loadPage();
  const after = await snapshot(transcriptPath);
  const file = input.identity.fileBacked
    ? await probeFile(transcriptPath)
    : ({ status: 'not-probed' } as TranscriptSourceFileProbe);
  const integrity = needsTranscriptSourceIntegrityProbe(page.total, file)
    ? await probeIntegrity(transcriptPath)
    : ({ status: 'skipped' } as TranscriptSourceIntegrity);

  const sourceAvailability = classifyTranscriptSourceRead({
    identity: input.identity,
    capability: input.capability,
    running: input.running,
    messageCount: page.total,
    file,
    integrity,
    before,
    after,
  });

  return { page, sourceAvailability };
}
