/**
 * Engineering case INDEX — ingest, incremental rebuild and source-loss reconciliation
 * (GOAL-073 / AC-555).
 *
 * The production owner that composes the deterministic adapters (`engineering-case-adapters.ts`)
 * with the durable store (`engineering-case-store.ts`):
 *
 *   · `ingest`/`ingestDraft` write the case projection and — ONLY when the read was clean and
 *     the write committed — advance that source's cursor;
 *   · `ingestObservedObject`/`ingestKnowledgeFact` adapt the typed observation/knowledge-fact
 *     sources the goal names, so a real fixture is ingested through this owner (never a
 *     transcript copy);
 *   · `ingestAll`/`rebuild` implement full vs incremental parity: an incremental pass skips a
 *     source whose revision+fingerprint already match its cursor, so the resulting case set is
 *     equal to a clean full rebuild over the same sources;
 *   · `reconcile` preserves the stored structured facts of a deleted source but marks the case
 *     `stale` (deleted) or `unknown` (unreadable), and clears its cursor so a reappearing source
 *     is re-ingested. A source that cannot be read never yields a `verified` conclusion.
 *
 * Consumers: `server/modules/observation/tests/engineering-case-rebuild.test.ts` and
 * `scripts/verify-engineering-case-no-transcript-copy.mjs`.
 */
import {
  adaptEngineeringCaseSource,
  adaptKnowledgeFact,
  adaptObservedObject,
  adaptSourceLoss,
  fingerprintEngineeringCaseSource,
  type EngineeringCaseSourceSnapshot,
  type KnowledgeFactSnapshot,
  type ObservedObjectSnapshot,
} from './engineering-case-adapters.js';
import {
  createDurableEngineeringCaseStore,
  type DurableEngineeringCaseStore,
  type EngineeringCaseCursor,
} from './engineering-case-store.js';
import {
  queryEngineeringCases,
  type EngineeringCaseQuery,
  type EngineeringCaseQueryHit,
} from './engineering-case-query.js';
import type { EngineeringCase, EngineeringCaseDraft, EngineeringCaseState } from './core/index.js';

/** What one source ingest reports back. */
export type EngineeringCaseIngestOutcome = {
  source: string;
  caseKey: string | null;
  state: EngineeringCaseState | null;
  duplicate: boolean;
  skipped: boolean;
  cursorAdvanced: boolean;
  readError: string | null;
};

/** One ingest pass, aggregated. */
export type EngineeringCaseIngestSummary = {
  mode: 'ingest' | 'full' | 'incremental';
  considered: number;
  ingested: number;
  duplicates: number;
  skipped: number;
  readErrors: number;
  caseCount: number;
  outcomes: EngineeringCaseIngestOutcome[];
};

/** The index's write/read surface. */
export type EngineeringCaseIndex = {
  ingest(snapshot: EngineeringCaseSourceSnapshot, options?: { incremental?: boolean }): EngineeringCaseIngestOutcome;
  ingestDraft(draft: EngineeringCaseDraft, options?: { readable?: boolean; readError?: string | null }): EngineeringCaseIngestOutcome;
  ingestObservedObject(object: ObservedObjectSnapshot): EngineeringCaseIngestOutcome;
  ingestKnowledgeFact(fact: KnowledgeFactSnapshot): EngineeringCaseIngestOutcome;
  ingestAll(snapshots: EngineeringCaseSourceSnapshot[], options?: { incremental?: boolean }): EngineeringCaseIngestSummary;
  rebuild(snapshots: EngineeringCaseSourceSnapshot[], mode: 'full' | 'incremental'): EngineeringCaseIngestSummary;
  /** Marks cases whose source is absent from `availableSources` stale/unknown. */
  reconcile(availableSources: string[]): { staled: string[] };
  /** Read-only structured query; availability comes from the index's own read-success cursors. */
  query(query?: EngineeringCaseQuery): EngineeringCaseQueryHit[];
  get(caseKey: string): EngineeringCase | null;
  list(): EngineeringCase[];
  readCursor(source: string): EngineeringCaseCursor | null;
  listCursors(): EngineeringCaseCursor[];
  stats(): ReturnType<DurableEngineeringCaseStore['stats']>;
};

export type EngineeringCaseIndexDeps = { directory?: string; now?: () => number };

/** The address a source is cursored by. */
export function engineeringCaseSourceAddress(source: { kind: string; ref: string }): string {
  return `${source.kind}:${source.ref}`;
}

/** A source counts as "successfully read" only when nothing about it is unknown or failed. */
function isSourceReadable(snapshot: EngineeringCaseSourceSnapshot): boolean {
  const availability = snapshot.availability ?? 'available';
  if (availability !== 'available') return false;
  if ((snapshot.readErrors ?? []).length > 0) return false;
  return Object.values(snapshot.facts ?? {}).every((reading) => reading.state === 'evidence');
}

/** The reason a snapshot could not be read, or null when it was read cleanly. */
function readFailureReason(snapshot: EngineeringCaseSourceSnapshot): string | null {
  const errors = snapshot.readErrors ?? [];
  if (errors.length > 0) return errors.map((error) => `${error.source}: ${error.message}`).join('; ');
  const availability = snapshot.availability ?? 'available';
  if (availability === 'read-error') return 'source could not be read';
  if (availability === 'missing') return 'source is missing';
  return null;
}

function summarize(mode: EngineeringCaseIngestSummary['mode'], outcomes: EngineeringCaseIngestOutcome[], caseCount: number): EngineeringCaseIngestSummary {
  return {
    mode,
    considered: outcomes.length,
    ingested: outcomes.filter((outcome) => !outcome.skipped && !outcome.duplicate && outcome.readError === null).length,
    duplicates: outcomes.filter((outcome) => outcome.duplicate && !outcome.skipped).length,
    skipped: outcomes.filter((outcome) => outcome.skipped).length,
    readErrors: outcomes.filter((outcome) => outcome.readError !== null && !outcome.skipped).length,
    caseCount,
    outcomes,
  };
}

/** Builds the index over `deps.directory` (default: the local Cloudpit data root). */
export function createEngineeringCaseIndex(deps: EngineeringCaseIndexDeps = {}): EngineeringCaseIndex {
  const now = deps.now ?? (() => Date.now());
  const store = createDurableEngineeringCaseStore({ directory: deps.directory, now });

  /** The failure path: keep the last known structured facts, mark unknown, never advance. */
  function handleFailure(source: string, error: unknown): EngineeringCaseIngestOutcome {
    const message = error instanceof Error ? error.message : String(error);
    const prior = store.findBySource(source);
    if (prior !== null) store.ingest(adaptSourceLoss(prior, 'read-error'));
    return {
      source, caseKey: prior?.caseKey ?? null, state: prior === null ? null : 'unknown',
      duplicate: false, skipped: false, cursorAdvanced: false, readError: message,
    };
  }

  function ingestDraft(draft: EngineeringCaseDraft, options: { readable?: boolean; readError?: string | null } = {}): EngineeringCaseIngestOutcome {
    const sourceRef = draft.sourceRefs[0];
    const source = engineeringCaseSourceAddress({ kind: sourceRef.kind, ref: sourceRef.ref });
    try {
      const { case: stored, duplicate } = store.ingest(draft);
      // Successful-only cursor advancement: an unreadable source may still record an `unknown`
      // case, but its cursor must stay put so the next incremental pass re-reads it.
      const cursorAdvanced = !duplicate && options.readable !== false;
      if (cursorAdvanced) {
        store.advanceCursor({ source, caseKey: stored.caseKey, revision: draft.sourceRevision, fingerprint: stored.sourceFingerprint, updatedAt: now() });
      }
      return { source, caseKey: stored.caseKey, state: stored.state, duplicate, skipped: false, cursorAdvanced, readError: options.readError ?? null };
    } catch (error) {
      return handleFailure(source, error);
    }
  }

  function ingest(snapshot: EngineeringCaseSourceSnapshot, options: { incremental?: boolean } = {}): EngineeringCaseIngestOutcome {
    const source = engineeringCaseSourceAddress(snapshot.source);
    if (options.incremental === true) {
      const cursor = store.readCursor(source);
      const fingerprint = fingerprintEngineeringCaseSource(snapshot);
      if (cursor !== null && cursor.revision === snapshot.revision && cursor.fingerprint === fingerprint) {
        return { source, caseKey: cursor.caseKey, state: store.get(cursor.caseKey)?.state ?? null, duplicate: true, skipped: true, cursorAdvanced: false, readError: null };
      }
    }
    try {
      return ingestDraft(adaptEngineeringCaseSource(snapshot), { readable: isSourceReadable(snapshot), readError: readFailureReason(snapshot) });
    } catch (error) {
      return handleFailure(source, error);
    }
  }

  function ingestAll(snapshots: EngineeringCaseSourceSnapshot[], options: { incremental?: boolean } = {}): EngineeringCaseIngestSummary {
    const outcomes = snapshots.map((snapshot) => ingest(snapshot, options));
    return summarize(options.incremental === true ? 'incremental' : 'ingest', outcomes, store.list().length);
  }

  return {
    ingest,
    ingestDraft,
    ingestObservedObject(object) {
      const unevaluated = object.status.state === 'unevaluated';
      return ingestDraft(adaptObservedObject(object), { readable: !unevaluated, readError: unevaluated ? object.status.reason ?? 'the observation is unevaluated' : null });
    },
    ingestKnowledgeFact(fact) {
      const failures = (fact.readErrors ?? []).map((error) => `${error.source}: ${error.message}`).join('; ');
      const readable = (fact.readErrors ?? []).length === 0 && Object.values(fact.fields).every((reading) => reading.state === 'evidence');
      return ingestDraft(adaptKnowledgeFact(fact), { readable, readError: failures === '' ? null : failures });
    },
    ingestAll,
    rebuild(snapshots, mode) {
      if (mode === 'full') store.reset();
      return { ...ingestAll(snapshots, { incremental: mode === 'incremental' }), mode };
    },
    reconcile(availableSources) {
      const available = new Set(availableSources);
      const staled: string[] = [];
      for (const cursor of store.listCursors()) {
        if (available.has(cursor.source)) continue;
        const prior = store.get(cursor.caseKey);
        if (prior !== null) {
          store.ingest(adaptSourceLoss(prior, 'missing'));
          staled.push(prior.caseKey);
        }
        store.clearCursor(cursor.source);
      }
      return { staled };
    },
    query(query = {}) {
      return queryEngineeringCases(store.list(), query, {
        availableSources: store.listCursors().map((cursor) => cursor.source),
      });
    },
    get(caseKey) {
      return store.get(caseKey);
    },
    list() {
      return store.list();
    },
    readCursor(source) {
      return store.readCursor(source);
    },
    listCursors() {
      return store.listCursors();
    },
    stats() {
      return store.stats();
    },
  };
}
