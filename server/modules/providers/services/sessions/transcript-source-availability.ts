/**
 * The transcript source-availability contract.
 *
 * A transcript read must say WHICH source it read, and whether that source was
 * actually available. Before this contract the read composition collapsed every
 * failure mode into `messages: []`: a provider whose JSONL file was missing, a
 * file the process could not read, a provider parser that threw, and a session
 * whose first turn had not written a row yet all looked identical to a session
 * that legitimately has an empty transcript. A client could not tell "there is
 * nothing here" from "we could not look".
 *
 * The vocabulary is closed and stable so a client can switch on it:
 *   `available` (read succeeded, empty is real), `loading` (a run is in flight
 *   with no row yet), `partial` (a run is in flight, rows may still arrive),
 *   `stale` (the reading predates the current source), `missing` (the source
 *   does not exist), `unavailable` (it exists but cannot be read, or the provider
 *   has no transcript capability), `unknown` (state not determinable).
 *
 * `readErrors` carries the stable error categories beside the state. The
 * contract stores only source identity and read errors — never a copy of the
 * transcript, which stays with the provider reader. This module is a leaf: node
 * builtins only, so the verification script can evaluate it without the graph.
 */

import { constants as fsConstants } from 'node:fs';
import fsp from 'node:fs/promises';

import type { FetchHistoryResult } from '@/shared/types.js';

/** The closed source-state vocabulary. Order is documentation, not precedence. */
export const TRANSCRIPT_SOURCE_STATES = [
  'available',
  'loading',
  'partial',
  'stale',
  'missing',
  'unavailable',
  'unknown',
] as const;

export type TranscriptSourceState = (typeof TRANSCRIPT_SOURCE_STATES)[number];

/** The closed error-category vocabulary carried beside a non-available state. */
export const TRANSCRIPT_SOURCE_ERROR_CATEGORIES = [
  'transcript-not-bound',
  'provider-capability-missing',
  'transcript-missing',
  'transcript-unreadable',
  'transcript-parse-failed',
  'transcript-stale',
  'transcript-state-unknown',
] as const;

export type TranscriptSourceErrorCategory = (typeof TRANSCRIPT_SOURCE_ERROR_CATEGORIES)[number];

/** Where the transcript came from — identity only, never its bytes. */
export type TranscriptSourceIdentity = {
  provider: string;
  providerSessionId: string | null;
  transcriptPath: string | null;
  /** Whether this provider's reader parses `transcriptPath` itself. */
  fileBacked: boolean;
};

/** One reason the reading is not `available`, in the closed category set. */
export type TranscriptSourceReadError = {
  category: TranscriptSourceErrorCategory;
  /** The short stable code inside the category (an errno, a sub-reason). */
  code: string;
  /** Human-readable detail; never consumed structurally. */
  detail: string;
};

/** The contract a transcript read exposes beside its message page. */
export type TranscriptSourceAvailability = {
  state: TranscriptSourceState;
  identity: TranscriptSourceIdentity;
  readErrors: TranscriptSourceReadError[];
  /**
   * True only when an empty `messages` list is trustworthy: `state === 'available'`
   * AND a read actually ran and returned zero rows. Every other state leaves this
   * false, so an empty page can never be mistaken for a missing/unreadable source.
   */
  emptyIsAuthoritative: boolean;
};

/** A history page returned beside its source-availability contract. */
export type SessionHistoryRead = FetchHistoryResult & {
  sourceAvailability: TranscriptSourceAvailability;
};

/** The filesystem observation for a file-backed source. */
export type TranscriptSourceFileProbe =
  | { status: 'present' }
  | { status: 'absent'; code: string }
  | { status: 'unreadable'; code: string }
  | { status: 'not-file'; code: string }
  | { status: 'not-probed' };

/** The outcome of the reader's own history load. */
export type TranscriptSourceReadProbe =
  | { status: 'not-attempted' }
  | { status: 'ok'; messageCount: number }
  | { status: 'failed'; code: string; detail: string };

/** Everything the pure resolver reads. Every field is a fact, not a guess. */
export type TranscriptSourceReading = {
  identity: TranscriptSourceIdentity;
  /** Whether the provider exposes a transcript-history capability at all. */
  capability: 'present' | 'missing';
  file: TranscriptSourceFileProbe;
  read: TranscriptSourceReadProbe;
  /** A run is in flight for the session, so the source may still grow. */
  running: boolean;
  /** The served reading is known to predate the current source. */
  stale?: boolean;
};

function availability(
  reading: TranscriptSourceReading,
  state: TranscriptSourceState,
  readErrors: TranscriptSourceReadError[] = [],
): TranscriptSourceAvailability {
  return {
    state,
    identity: reading.identity,
    readErrors,
    emptyIsAuthoritative:
      state === 'available' && reading.read.status === 'ok' && reading.read.messageCount === 0,
  };
}

/**
 * Classifies one source reading into the contract.
 *
 * Precedence is deliberate and total: the first matching rule wins, so a single
 * reading maps to exactly one state and one error set. `stale` outranks the
 * loading/partial branches because data known to be behind the source must never
 * be presented as a fresh or merely-growing reading.
 */
export function resolveTranscriptSourceAvailability(
  reading: TranscriptSourceReading,
): TranscriptSourceAvailability {
  const { identity, capability, file, read, running, stale } = reading;

  // No source bound yet — "unknown", not "the provider cannot read a transcript".
  if (identity.providerSessionId === null) {
    return availability(reading, 'unknown', [{
      category: 'transcript-not-bound',
      code: 'not-bound',
      detail: 'the app session has no provider session bound yet',
    }]);
  }

  if (capability === 'missing') {
    return availability(reading, 'unavailable', [{
      category: 'provider-capability-missing',
      code: 'capability-missing',
      detail: `provider "${identity.provider}" exposes no transcript history capability`,
    }]);
  }

  if (read.status === 'failed') {
    return availability(reading, 'unavailable', [{
      category: 'transcript-parse-failed',
      code: read.code,
      detail: read.detail,
    }]);
  }

  if (stale === true) {
    return availability(reading, 'stale', [{
      category: 'transcript-stale',
      code: 'source-stale',
      detail: 'the returned reading predates the current source',
    }]);
  }

  if (identity.fileBacked) {
    if (file.status === 'absent') {
      if (running) {
        return availability(reading, 'loading');
      }
      return availability(reading, 'missing', [{
        category: 'transcript-missing',
        code: file.code,
        detail: `transcript source "${identity.transcriptPath ?? ''}" does not exist`,
      }]);
    }
    if (file.status === 'unreadable' || file.status === 'not-file') {
      return availability(reading, 'unavailable', [{
        category: 'transcript-unreadable',
        code: file.code,
        detail: `transcript source "${identity.transcriptPath ?? ''}" cannot be read`,
      }]);
    }
    if (file.status === 'not-probed' && read.status === 'not-attempted') {
      return availability(reading, 'unknown', [{
        category: 'transcript-state-unknown',
        code: 'not-probed',
        detail: 'the file-backed source was neither probed nor read',
      }]);
    }
  }

  if (read.status === 'ok') {
    if (running && read.messageCount === 0) {
      return availability(reading, 'loading');
    }
    if (running) {
      return availability(reading, 'partial');
    }
    return availability(reading, 'available');
  }

  return availability(reading, 'unknown', [{
    category: 'transcript-state-unknown',
    code: 'no-read',
    detail: 'the source state could not be determined from the reading',
  }]);
}

/**
 * Observes a file-backed transcript source on disk.
 *
 * `stat` answers "does it exist and is it a file"; `access(R_OK)` answers "can
 * this process read it" (a stat on a mode-000 file still succeeds). A missing
 * directory in the path is the same fact as a missing file, so `ENOTDIR` folds
 * into `absent` rather than surfacing as an unreadable source.
 */
export async function probeTranscriptSourceFile(
  transcriptPath: string | null,
): Promise<TranscriptSourceFileProbe> {
  if (!transcriptPath) {
    return { status: 'not-probed' };
  }

  let stat;
  try {
    stat = await fsp.stat(transcriptPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'EUNKNOWN';
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { status: 'absent', code };
    }
    return { status: 'unreadable', code };
  }

  if (!stat.isFile()) {
    return { status: 'not-file', code: 'EISDIR' };
  }

  try {
    await fsp.access(transcriptPath, fsConstants.R_OK);
  } catch (error) {
    return { status: 'unreadable', code: (error as NodeJS.ErrnoException).code ?? 'EACCES' };
  }

  return { status: 'present' };
}
