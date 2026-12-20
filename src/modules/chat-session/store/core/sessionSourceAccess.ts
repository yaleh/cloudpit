/**
 * The browser half of the transcript source-availability contract.
 *
 * The server already returns `sourceAvailability` beside every history page
 * (AC-551/AC-552): a closed `state`, the source `identity` and the
 * `readErrors` that made a page non-`available`. This module turns that reading
 * into what a transcript pane actually needs to draw, and owns the page-apply
 * rules GOAL-069 already relies on:
 *
 *   · an empty page is a success ONLY when the source was read and is genuinely
 *     empty (`available` + `emptyIsAuthoritative`) — a missing / unreadable /
 *     stale source is never drawn as an empty transcript;
 *   · a non-available reading PRESERVES the rows already on screen, so the
 *     semantic anchor the viewport restored is not carried out from under the
 *     reader by a failed refresh;
 *   · only the newest request chain applies, so a stale in-flight response
 *     cannot mutate the active page;
 *   · recovery is an EXPLICIT retry that opens a new chain, and a reload /
 *     reactivation re-read never duplicates a message id (rows are merged by
 *     id, the transcript's React key).
 *
 * It stores no transcript copy: a caller's on-screen `rows` are the one page
 * the pane already drew, and the reading itself keeps only identity + error
 * categories. It has NO runtime imports (types are erased) so the server-side
 * observation harness (`transcript-source-access-regression.test.ts`) can
 * evaluate the SAME module the workspace store wires in, rather than a model of
 * it.
 */
import type { NormalizedMessage } from '@/shared/types';

/** The closed phase vocabulary the pane switches on. Mirrors the server states. */
export const TRANSCRIPT_SOURCE_ACCESS_PHASES = [
  'available',
  'loading',
  'partial',
  'stale',
  'missing',
  'unavailable',
  'unknown',
] as const;

export type TranscriptSourceAccessPhase = (typeof TRANSCRIPT_SOURCE_ACCESS_PHASES)[number];

/** The wire shape of one page's `sourceAvailability` (structural, server-owned). */
export type TranscriptSourceAvailabilityLike = {
  state: string;
  identity: {
    provider: string;
    providerSessionId: string | null;
    transcriptPath: string | null;
    fileBacked: boolean;
  };
  readErrors: ReadonlyArray<{ category: string; code: string; detail?: string }>;
  emptyIsAuthoritative: boolean;
};

/** What a transcript pane needs to draw for one source reading. */
export type TranscriptSourceAccessReading = {
  phase: TranscriptSourceAccessPhase;
  identity: TranscriptSourceAvailabilityLike['identity'];
  /** The stable error categories carried beside a non-available phase. */
  errorCategories: string[];
  /** True only for a genuinely empty, actually-read source. */
  isSuccessfulEmpty: boolean;
  /** The rows already on screen must survive this reading. */
  preserveRows: boolean;
  /** An explicit retry can reopen the source. */
  canRetry: boolean;
  /** True when the server did not send a contract (page arrived from an older server). */
  legacy: boolean;
};

const PHASE_SET = new Set<string>(TRANSCRIPT_SOURCE_ACCESS_PHASES);

const UNKNOWN_IDENTITY: TranscriptSourceAvailabilityLike['identity'] = {
  provider: 'unknown',
  providerSessionId: null,
  transcriptPath: null,
  fileBacked: false,
};

function normalizePhase(state: string): TranscriptSourceAccessPhase {
  return PHASE_SET.has(state) ? (state as TranscriptSourceAccessPhase) : 'unknown';
}

/**
 * Classifies one page's source availability for the pane.
 *
 * A page with no `sourceAvailability` predates the contract; it is `legacy`
 * and may still be applied (its rows came from a real read), but it can never
 * be a successful empty — there is no evidence the source was actually read.
 */
export function readTranscriptSourceAccess(
  availability: TranscriptSourceAvailabilityLike | null | undefined,
): TranscriptSourceAccessReading {
  if (!availability) {
    return {
      phase: 'unknown',
      identity: UNKNOWN_IDENTITY,
      errorCategories: [],
      isSuccessfulEmpty: false,
      preserveRows: false,
      canRetry: false,
      legacy: true,
    };
  }
  const phase = normalizePhase(availability.state);
  return {
    phase,
    identity: availability.identity,
    errorCategories: availability.readErrors.map((error) => error.category),
    isSuccessfulEmpty: phase === 'available' && availability.emptyIsAuthoritative === true,
    preserveRows: phase !== 'available' && phase !== 'partial',
    canRetry: phase === 'missing' || phase === 'unavailable' || phase === 'stale',
    legacy: false,
  };
}

/** Keeps the first row for each id — the persisted id is the transcript's identity. */
export function dedupeRowsById<T extends { id: string }>(rows: ReadonlyArray<T>): T[] {
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const row of rows) {
    if (typeof row.id !== 'string' || seen.has(row.id)) continue;
    seen.add(row.id);
    kept.push(row);
  }
  return kept;
}

/**
 * Merges a freshly re-read page over the rows already on screen.
 *
 * The incoming persisted page is the record, so it comes first; rows already on
 * screen that the new window does not contain are appended, so a reload never
 * drops the anchored evidence, and no id is drawn twice. This is what makes a
 * restored source safe to merge instead of replacing a live row with its own
 * persisted copy.
 */
export function mergeSourceAccessRows<T extends { id: string }>(
  previous: ReadonlyArray<T>,
  incoming: ReadonlyArray<T>,
): T[] {
  return dedupeRowsById([...incoming, ...previous]);
}

/** One history page as the pane receives it (rows + their source reading). */
export type TranscriptSourcePageInput = {
  messages: ReadonlyArray<NormalizedMessage>;
  sourceAvailability?: TranscriptSourceAvailabilityLike | null;
};

/** The outcome of offering one page to the pane. */
export type TranscriptSourceApplication = {
  applied: boolean;
  reason: 'applied' | 'applied-empty' | 'stale-chain' | 'not-available';
  reading: TranscriptSourceAccessReading;
  /** The rows to keep on screen after this page — the anchor's evidence. */
  rows: NormalizedMessage[];
  chain: number;
};

/** The pane's reading + the rows it must keep, keyed by session. */
export type TranscriptSourceEntry = {
  reading: TranscriptSourceAccessReading;
  rows: NormalizedMessage[];
};

export type TranscriptSourceAccessLedger = {
  /** Opens a new request chain (first open / explicit retry). */
  begin(sessionId: string): number;
  /** A reload / reactivation: a new chain that keeps the rows until it lands. */
  reload(sessionId: string): number;
  currentChain(sessionId: string): number | null;
  get(sessionId: string): TranscriptSourceEntry | null;
  /** Offers one page; the rows it returns are the ones to draw. */
  accept(sessionId: string, chain: number, page: TranscriptSourcePageInput): TranscriptSourceApplication;
};

/**
 * The browser store's source-access ledger.
 *
 * Request chains are per session and strictly monotonic, so a response read
 * under an older chain is refused even though its file never changed; a
 * non-available reading updates what the pane reports while leaving its rows
 * exactly as they were.
 */
export function createTranscriptSourceAccessLedger(): TranscriptSourceAccessLedger {
  let sequence = 0;
  const currentChain = new Map<string, number>();
  const entries = new Map<string, TranscriptSourceEntry>();

  const openChain = (sessionId: string): number => {
    sequence += 1;
    currentChain.set(sessionId, sequence);
    return sequence;
  };

  return {
    begin: openChain,
    reload: openChain,
    currentChain: (sessionId) => currentChain.get(sessionId) ?? null,
    get: (sessionId) => {
      const entry = entries.get(sessionId);
      return entry ? { reading: entry.reading, rows: entry.rows } : null;
    },
    accept(sessionId, chain, page) {
      const existing = entries.get(sessionId) ?? null;
      const reading = readTranscriptSourceAccess(page.sourceAvailability ?? null);

      // Only the newest chain may touch the pane; a superseded response is
      // stale even when its own source identity still matches.
      if (chain !== (currentChain.get(sessionId) ?? null)) {
        return {
          applied: false,
          reason: 'stale-chain',
          reading: existing?.reading ?? reading,
          rows: existing?.rows ?? [],
          chain,
        };
      }

      const apply = reading.legacy || reading.phase === 'available' || reading.phase === 'partial';
      if (!apply) {
        // Keep the rows on screen (the semantic anchor) and only report the
        // source state — this is what stops a missing refresh erasing evidence.
        const rows = existing?.rows ?? [];
        entries.set(sessionId, { reading, rows });
        return { applied: false, reason: 'not-available', reading, rows, chain };
      }

      const rows = mergeSourceAccessRows(existing?.rows ?? [], page.messages);
      entries.set(sessionId, { reading, rows });
      return {
        applied: true,
        reason: rows.length === 0 && reading.isSuccessfulEmpty ? 'applied-empty' : 'applied',
        reading,
        rows,
        chain,
      };
    },
  };
}
