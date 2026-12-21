/**
 * Engineering case INDEX production composition (GOAL-073 production wiring).
 *
 * THE ONE process-wide composition: it builds exactly one index over `<data root>/engineering-cases/`,
 * incrementally ingests the two EXISTING structured surfaces (observed objects / session digests,
 * and the knowledge-application fact source), bounds each pass, contains a throwing source as an
 * `unknown` case plus a log line, and reconciles vanished sources to `stale`/`unknown` while
 * KEEPING their stored facts. It composes `engineering-cases.ts` rather than re-implementing it,
 * copies no transcript payload, and opens no second fact store. Consumers: `server/main.ts` (boot),
 * `tests/engineering-case-composition.test.ts`, and `scripts/verify-engineering-case-composition.mjs`.
 */
import { observationDb, type ObservedObjectRow } from '@/modules/database/index.js';
import type { KnowledgeFactReading } from '@/shared/knowledge-facts.js';

import {
  type EngineeringCaseFactReading, type EngineeringCaseReadError,
  type EngineeringCaseSourceSnapshot, type KnowledgeFactSnapshot, type ObservedObjectSnapshot,
} from './engineering-case-adapters.js';
import {
  createEngineeringCaseIndex, engineeringCaseSourceAddress,
  type EngineeringCaseIndex, type EngineeringCaseIngestOutcome,
} from './engineering-cases.js';

/** Sources one pass may ingest; the remainder rotates into later passes; scheduled-pass period. */
export const ENGINEERING_CASE_INGEST_BATCH_LIMIT = 200;
export const ENGINEERING_CASE_COMPOSITION_INTERVAL_MS = 5 * 60_000;
/** The process-wide cell; a Symbol key keeps two module copies (dev/build) on one instance. */
const SINGLETON_KEY = Symbol.for('cloudpit.engineering-case-composition');

/** The knowledge-application fact surface and a named failing source this composition may see. */
export type EngineeringCaseFactReader = {
  identify(): { observedAt: string };
  read(query: { kind: 'inventory'; limit?: number }): Promise<KnowledgeFactReading | null>;
};
export type EngineeringCaseFaultSource = {
  kind: EngineeringCaseSourceSnapshot['source']['kind'];
  ref: string;
  read(): EngineeringCaseSourceSnapshot;
};
export type EngineeringCaseCompositionDeps = {
  directory?: string;
  now?: () => number;
  /** The observation layer's structured read surface (observed objects, never transcripts). */
  observedObjects?: () => ObservedObjectSnapshot[];
  /** The knowledge-application fact source; absent means that surface is not composed. */
  knowledgeFacts?: EngineeringCaseFactReader;
  /** Injected sources whose failure must be contained, never crash a boot. */
  faults?: EngineeringCaseFaultSource[];
  batchLimit?: number;
  intervalMs?: number;
  log?: (line: string) => void;
};
export type EngineeringCaseCompositionPass = {
  trigger: 'boot' | 'scheduled' | 'manual' | 'rebuild';
  considered: number; ingested: number; skipped: number; failures: number;
  reconciled: string[]; enumerationErrors: string[]; caseCount: number;
};
export type EngineeringCaseComposition = {
  readonly index: EngineeringCaseIndex;
  readonly passes: number;
  readonly running: boolean;
  runPass(trigger?: EngineeringCaseCompositionPass['trigger']): Promise<EngineeringCaseCompositionPass>;
  /** Resets the case store, then re-ingests every source once (a clean rebuild). */
  rebuild(): Promise<EngineeringCaseCompositionPass>;
  start(): void;
  stop(): void;
};
const OBSERVATION_STATES = ['ok', 'attention', 'red', 'unevaluated'] as const;
const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Maps one stored observation row onto the adapter's structured snapshot (no transcript). */
export function observedObjectSnapshot(row: ObservedObjectRow): ObservedObjectSnapshot {
  const state = (OBSERVATION_STATES as readonly string[]).includes(row.statusState)
    ? (row.statusState as ObservedObjectSnapshot['status']['state']) : 'unevaluated';
  let digest: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.digestJson);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) digest = parsed as Record<string, unknown>;
  } catch { /* a corrupt digest is an empty projection, never a thrown read */ }
  return {
    uri: row.uri, title: row.title,
    status: row.statusReason === null ? { state } : { state, reason: row.statusReason },
    digest, revision: row.revision, updatedAt: row.updatedAt,
  };
}

/** Projects one `inventory` fact onto the adapter's snapshot; an unchanged inventory keeps a stable revision (and never appends a duplicate row). */
export function knowledgeInventorySnapshot(reading: KnowledgeFactReading): KnowledgeFactSnapshot | null {
  if (reading.kind !== 'inventory' || reading.items.length === 0) return null;
  let observedAt = 0;
  for (const item of reading.items) {
    const at = item.lastActivity === null ? Number.NaN : Date.parse(item.lastActivity);
    if (Number.isFinite(at)) observedAt = Math.max(observedAt, at);
  }
  const sourceRef = `inventory:${reading.operationId ?? 'unbound'}`;
  const evidence = (): EngineeringCaseFactReading => ({ state: 'evidence', source: 'knowledge-facts', sourceRef, observedAt });
  const fields: Record<string, EngineeringCaseFactReading> = { items: evidence(), total: evidence(), truncated: evidence(), providers: evidence() };
  for (const field of reading.unknown) fields[field] = { state: 'unknown', reason: 'the inventory reading could not establish this field' };
  const readErrors: EngineeringCaseReadError[] = reading.readErrors.map((error) => ({ source: error.source, message: error.message }));
  return { kind: reading.kind, source: 'knowledge-facts', sourceRef, observedAt, fields, readErrors };
}

/** One candidate a bounded pass may ingest, with the revision its cursor is keyed by. */
type Candidate = { source: string; revision: string | null; ingest(): EngineeringCaseIngestOutcome; fault?: EngineeringCaseFaultSource };

/** Builds a composition over `deps.directory`; the caller owns start/stop lifecycle. */
export function createEngineeringCaseComposition(deps: EngineeringCaseCompositionDeps = {}): EngineeringCaseComposition {
  const now = deps.now ?? (() => Date.now());
  const batchLimit = Math.max(1, deps.batchLimit ?? ENGINEERING_CASE_INGEST_BATCH_LIMIT);
  const intervalMs = Math.max(1, deps.intervalMs ?? ENGINEERING_CASE_COMPOSITION_INTERVAL_MS);
  const log = deps.log ?? ((line: string) => console.info(`[engineering-cases] ${line}`));
  const index = createEngineeringCaseIndex({ directory: deps.directory, now });
  const observedObjects = deps.observedObjects ?? (() => observationDb.listObjects().map(observedObjectSnapshot));
  let offset = 0;
  let passes = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  /** The failure path for a named source: an unknown case, a log line, no thrown error. */
  function containFault(fault: EngineeringCaseFaultSource, message: string): void {
    try {
      index.ingest({
        source: { kind: fault.kind, ref: fault.ref },
        kind: 'engineering_decision', title: `${fault.kind}:${fault.ref} (unreadable)`,
        revision: 'fault:unreadable', observedAt: now(), summary: {},
        availability: 'read-error', readErrors: [{ source: `${fault.kind}:${fault.ref}`, message }],
      });
    } catch (error) {
      log(`could not record the failed source ${fault.kind}:${fault.ref}: ${describe(error)}`);
    }
  }

  async function collect(): Promise<{ candidates: Candidate[]; available: string[]; errors: string[] }> {
    const candidates: Candidate[] = [];
    const available: string[] = [];
    const errors: string[] = [];
    try {
      for (const object of observedObjects()) {
        const source = engineeringCaseSourceAddress({ kind: 'observation', ref: object.uri });
        available.push(source);
        candidates.push({ source, revision: `observation:${object.revision}`, ingest: () => index.ingestObservedObject(object) });
      }
    } catch (error) {
      errors.push(`observation: ${describe(error)}`);
    }
    if (deps.knowledgeFacts !== undefined) {
      try {
        const reading = await deps.knowledgeFacts.read({ kind: 'inventory', limit: batchLimit });
        const snapshot = reading === null ? null : knowledgeInventorySnapshot(reading);
        if (snapshot !== null) {
          const source = engineeringCaseSourceAddress({ kind: 'knowledge-fact', ref: snapshot.sourceRef });
          available.push(source);
          candidates.push({ source, revision: `knowledge-fact:${snapshot.observedAt}`, ingest: () => index.ingestKnowledgeFact(snapshot) });
        }
      } catch (error) {
        errors.push(`knowledge-facts: ${describe(error)}`);
      }
    }
    for (const fault of deps.faults ?? []) {
      available.push(engineeringCaseSourceAddress({ kind: fault.kind, ref: fault.ref }));
      candidates.push({ source: engineeringCaseSourceAddress({ kind: fault.kind, ref: fault.ref }), revision: null, fault, ingest: () => index.ingest(fault.read()) });
    }
    // A surface that was not composed is not a source that disappeared: keep its stored cases.
    if (deps.knowledgeFacts === undefined) {
      for (const cursor of index.listCursors()) if (cursor.source.startsWith('knowledge-fact:')) available.push(cursor.source);
    }
    return { candidates, available, errors };
  }

  async function runPass(trigger: EngineeringCaseCompositionPass['trigger'], full = false): Promise<EngineeringCaseCompositionPass> {
    passes += 1;
    if (full) index.rebuild([], 'full');
    const { candidates, available, errors } = await collect();
    for (const error of errors) log(`source enumeration failed: ${error}`);
    const total = candidates.length;
    const take = full ? total : Math.min(batchLimit, total);
    const start = total === 0 ? 0 : offset % total;
    const window = [...candidates.slice(start), ...candidates.slice(0, start)].slice(0, take);
    offset = total === 0 ? 0 : (offset + take) % total;
    let ingested = 0;
    let skipped = 0;
    let failures = 0;
    for (const candidate of window) {
      if (!full && candidate.revision !== null && index.readCursor(candidate.source)?.revision === candidate.revision) {
        skipped += 1;
        continue;
      }
      try {
        const outcome = candidate.ingest();
        if (outcome.readError !== null) {
          failures += 1;
          log(`source failed: ${candidate.source}: ${outcome.readError}`);
        } else if (outcome.skipped || outcome.duplicate) skipped += 1;
        else ingested += 1;
      } catch (error) {
        failures += 1;
        log(`source threw: ${candidate.source}: ${describe(error)}`);
        if (candidate.fault !== undefined) containFault(candidate.fault, describe(error));
      }
    }
    let reconciled: string[] = [];
    if (errors.length === 0) {
      reconciled = index.reconcile(available).staled;
      if (reconciled.length > 0) log(`reconciled ${reconciled.length} vanished source(s): ${reconciled.join(', ')}`);
    }
    const result: EngineeringCaseCompositionPass = {
      trigger, considered: window.length, ingested, skipped, failures, reconciled, enumerationErrors: errors,
      caseCount: index.list().length,
    };
    log(`pass ${passes} (${trigger}) considered=${result.considered} ingested=${ingested} skipped=${skipped} failures=${failures} cases=${result.caseCount}`);
    return result;
  }

  return {
    index,
    get passes() { return passes; },
    get running() { return timer !== null; },
    runPass(trigger = 'manual') { return runPass(trigger); },
    rebuild() { return runPass('rebuild', true); },
    start() {
      if (timer !== null) return;
      void runPass('boot').catch((error: unknown) => log(`boot pass failed: ${describe(error)}`));
      timer = setInterval(() => { void runPass('scheduled').catch((error: unknown) => log(`scheduled pass failed: ${describe(error)}`)); }, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    },
  };
}

type CompositionCell = { composition: EngineeringCaseComposition | null };

/** The process-wide cell, keyed by a registered Symbol so it survives duplicate module copies. */
function processCell(): CompositionCell {
  const globals = globalThis as unknown as Record<symbol, CompositionCell | undefined>;
  const existing = globals[SINGLETON_KEY];
  if (existing !== undefined) return existing;
  const created: CompositionCell = { composition: null };
  globals[SINGLETON_KEY] = created;
  return created;
}

/** Starts THE process-wide composition once; later calls return the same index instance. */
export function startEngineeringCaseComposition(deps: EngineeringCaseCompositionDeps = {}): EngineeringCaseComposition {
  const cell = processCell();
  if (cell.composition !== null) return cell.composition;
  const composition = createEngineeringCaseComposition(deps);
  cell.composition = composition;
  composition.start();
  return composition;
}

/** Stops and forgets the process-wide instance (a criterion's isolated run clears it here). */
export function stopEngineeringCaseComposition(): void {
  const cell = processCell();
  cell.composition?.stop();
  cell.composition = null;
}
