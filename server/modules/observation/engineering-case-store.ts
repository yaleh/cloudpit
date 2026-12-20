/**
 * Durable engineering case STORE and ingest CURSOR (GOAL-073 / AC-555).
 *
 * Cases are persisted as APPEND-ONLY JSONL (`cases.jsonl`) and cursors as one atomically
 * rewritten JSON document (`cursor.json`) under a caller-injected directory. Every row is
 * exactly the frozen `EngineeringCase` projection — the persisted field list is exported so the
 * no-transcript-copy criterion can assert it — and a fresh store instance over the same
 * directory reads both back, which is what makes the rows "durable and independently
 * inspectable".
 *
 * IDEMPOTENT INGEST: re-ingesting an unchanged projection returns the stored row and appends
 * nothing (its original `ingestedAt` survives). A changed revision/payload appends a new row;
 * reads resolve the latest row per `caseKey`.
 *
 * CURSOR DISCIPLINE: the store never advances a cursor on its own. `advanceCursor` is called by
 * the ingest orchestrator only after the case write committed AND the source was read
 * successfully, so a read error cannot skip a source on the next incremental pass.
 *
 * Consumers: `server/modules/observation/engineering-cases.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';

import { defaultCloudpitDataRoot } from '@/shared/data-root.js';
import { AppError, isRecord } from '@/shared/utils.js';

import { canonicalCaseJson } from './engineering-case-adapters.js';
import { createEngineeringCaseStore } from './core/index.js';
import type { EngineeringCase, EngineeringCaseDraft } from './core/index.js';

/** The exact fields persisted per case row: the contract projection, nothing else. */
export const ENGINEERING_CASE_PERSISTED_FIELDS = [
  'caseKey', 'kind', 'title', 'state', 'summary', 'sourceRefs', 'sourceRevision',
  'sourceFingerprint', 'observedAt', 'evidenceRefs', 'reason', 'supersededBy', 'ingestedAt',
] as const;

/** One source's last successful ingest reading. */
export type EngineeringCaseCursor = {
  source: string;
  caseKey: string;
  revision: string;
  fingerprint: string;
  updatedAt: number;
};

/** What one ingest call reports back. */
export type EngineeringCaseIngestResult = { case: EngineeringCase; duplicate: boolean };

/** The durable store's surface, as the ingest orchestrator and criteria see it. */
export type DurableEngineeringCaseStore = {
  ingest(draft: EngineeringCaseDraft): EngineeringCaseIngestResult;
  get(caseKey: string): EngineeringCase | null;
  list(): EngineeringCase[];
  /** The last case whose source address matches `kind:ref`, or null. */
  findBySource(source: string): EngineeringCase | null;
  readCursor(source: string): EngineeringCaseCursor | null;
  listCursors(): EngineeringCaseCursor[];
  /** Called ONLY after a successful source read + committed case write. */
  advanceCursor(cursor: EngineeringCaseCursor): void;
  clearCursor(source: string): boolean;
  reset(): void;
  stats(): { directory: string; caseFile: string; cursorFile: string; cases: number; cursors: number };
};

export type DurableEngineeringCaseStoreDeps = { directory?: string; now?: () => number };

function storeError(message: string): AppError {
  return new AppError(message, { code: 'INVALID_ENGINEERING_CASE_STORE', statusCode: 500 });
}

function isEngineeringCaseRow(value: unknown): value is EngineeringCase {
  if (!isRecord(value)) return false;
  return (
    typeof value.caseKey === 'string' && typeof value.kind === 'string' && typeof value.title === 'string' &&
    typeof value.state === 'string' && isRecord(value.summary) && Array.isArray(value.sourceRefs) &&
    typeof value.sourceRevision === 'string' && typeof value.sourceFingerprint === 'string' &&
    typeof value.observedAt === 'number' && Array.isArray(value.evidenceRefs) &&
    (value.reason === null || typeof value.reason === 'string') &&
    (value.supersededBy === null || typeof value.supersededBy === 'string') &&
    typeof value.ingestedAt === 'number'
  );
}

function isCursorRow(value: unknown): value is EngineeringCaseCursor {
  return (
    isRecord(value) && typeof value.source === 'string' && typeof value.caseKey === 'string' &&
    typeof value.revision === 'string' && typeof value.fingerprint === 'string' &&
    typeof value.updatedAt === 'number'
  );
}

function readJsonLines(file: string): unknown[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    try {
      return JSON.parse(line) as unknown;
    } catch (error) {
      throw storeError(`corrupt engineering case row in ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

function readCursorFile(file: string): EngineeringCaseCursor[] {
  if (!fs.existsSync(file)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    throw storeError(`corrupt engineering case cursor file ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.cursors) || !parsed.cursors.every(isCursorRow)) {
    throw storeError(`corrupt engineering case cursor file ${file}: expected { version, cursors }`);
  }
  return parsed.cursors;
}

/** The projection without `ingestedAt` — what "the same reading" means for idempotency. */
function projectionJson(value: EngineeringCase): string {
  const { ingestedAt: _ingestedAt, ...projection } = value;
  return canonicalCaseJson(projection);
}

/** Builds the durable store over `deps.directory` (default: the local Cloudpit data root). */
export function createDurableEngineeringCaseStore(deps: DurableEngineeringCaseStoreDeps = {}): DurableEngineeringCaseStore {
  const now = deps.now ?? (() => Date.now());
  const directory = deps.directory ?? path.join(defaultCloudpitDataRoot(), 'engineering-cases');
  const caseFile = path.join(directory, 'cases.jsonl');
  const cursorFile = path.join(directory, 'cursor.json');
  fs.mkdirSync(directory, { recursive: true });

  const cases = new Map<string, EngineeringCase>();
  const cursors = new Map<string, EngineeringCaseCursor>();
  for (const row of readJsonLines(caseFile)) {
    if (!isEngineeringCaseRow(row)) throw storeError(`corrupt engineering case row in ${caseFile}`);
    cases.set(row.caseKey, row);
  }
  for (const cursor of readCursorFile(cursorFile)) cursors.set(cursor.source, cursor);

  function persistCursors(): void {
    const sorted = [...cursors.values()].sort((left, right) => left.source.localeCompare(right.source));
    const temp = `${cursorFile}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify({ version: 1, cursors: sorted }, null, 2)}\n`);
    fs.renameSync(temp, cursorFile);
  }

  return {
    ingest(draft) {
      // A fresh contract store is the validator/normalizer: it computes the caseKey, enforces
      // the state/evidence rules and copies only the whitelisted projection.
      const normalized = createEngineeringCaseStore({ now }).ingest(draft);
      const existing = cases.get(normalized.caseKey);
      if (existing !== undefined && projectionJson(existing) === projectionJson(normalized)) {
        return { case: existing, duplicate: true };
      }
      fs.appendFileSync(caseFile, `${JSON.stringify(normalized)}\n`);
      cases.set(normalized.caseKey, normalized);
      return { case: normalized, duplicate: false };
    },
    get(caseKey) {
      return cases.get(caseKey) ?? null;
    },
    list() {
      return [...cases.values()].sort((left, right) => left.caseKey.localeCompare(right.caseKey));
    },
    findBySource(source) {
      for (const entry of cases.values()) {
        if (entry.sourceRefs.some((ref) => `${ref.kind}:${ref.ref}` === source)) return entry;
      }
      return null;
    },
    readCursor(source) {
      return cursors.get(source) ?? null;
    },
    listCursors() {
      return [...cursors.values()].sort((left, right) => left.source.localeCompare(right.source));
    },
    advanceCursor(cursor) {
      cursors.set(cursor.source, cursor);
      persistCursors();
    },
    clearCursor(source) {
      const removed = cursors.delete(source);
      if (removed) persistCursors();
      return removed;
    },
    reset() {
      cases.clear();
      cursors.clear();
      for (const file of [caseFile, cursorFile]) fs.rmSync(file, { force: true });
    },
    stats() {
      return { directory, caseFile, cursorFile, cases: cases.size, cursors: cursors.size };
    },
  };
}
