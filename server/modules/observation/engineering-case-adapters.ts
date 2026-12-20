/**
 * Engineering case SOURCE ADAPTERS (GOAL-073 / AC-555).
 *
 * A case is a structured projection of one engineering source (observed session digest,
 * `knowledge_facts` reading, Quay task/goal, GOAL-061 replayable snapshot). The adapters are
 * PURE and DETERMINISTIC and copy an explicit field list per source, so only the projection —
 * never a transcript payload — can reach the case store. `sourceFingerprint` is a canonical
 * hash of projection + revision, never of the observation time.
 *
 * SOURCE-LOSS RULE: `read-error`/`readErrors` or an `unknown` fact field -> `unknown` (the
 * caller must not advance the cursor); `missing` -> `stale`; `verified` only with evidence
 * refs. An unreadable source can never manufacture a `verified` conclusion.
 */
import { createHash } from 'node:crypto';

import { isRecord } from '@/shared/utils.js';

import type {
  EngineeringCase, EngineeringCaseDraft, EngineeringCaseEvidenceRef, EngineeringCaseKind,
  EngineeringCaseSourceKind, EngineeringCaseSummary,
} from './core/index.js';

/** Whether the source could be read when the snapshot was taken. */
export type EngineeringCaseSourceAvailability = 'available' | 'missing' | 'read-error';

/** One knowledge-fact field reading, reduced to the two shapes a case index needs. */
export type EngineeringCaseFactReading =
  | { state: 'evidence'; source: string; sourceRef: string; observedAt: number }
  | { state: 'unknown'; reason: string };

/** One source read failure, carried through instead of being swallowed. */
export type EngineeringCaseReadError = { source: string; message: string };

/** The structured snapshot every adapter builds from (`summary` is already a projection). */
export type EngineeringCaseSourceSnapshot = {
  source: { kind: EngineeringCaseSourceKind; ref: string };
  kind: EngineeringCaseKind;
  title: string;
  revision: string;
  observedAt: number;
  summary: EngineeringCaseSummary;
  evidenceRefs?: EngineeringCaseEvidenceRef[];
  facts?: Record<string, EngineeringCaseFactReading>;
  readErrors?: EngineeringCaseReadError[];
  availability?: EngineeringCaseSourceAvailability;
};

/** Per-source field lists; a field not named here is never projected into a case summary. */
export const SUMMARY_PROJECTION_FIELDS = {
  observation: ['activity', 'changedFiles', 'commands', 'tests', 'turnCount', 'askingYou'],
  knowledgeFact: ['kind', 'source', 'fields', 'unknownFields', 'readErrorSources'],
  quayTask: ['taskId', 'status', 'labels', 'goalAc'],
  quayGoal: ['goalId', 'status'],
  replayableSnapshot: ['snapshotHash', 'taskCount', 'window'],
} as const;

/** Recursively sorts object keys so a hash never depends on insertion order. */
function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (!isRecord(value)) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) sorted[key] = sortValue(value[key]);
  return sorted;
}

/** Canonical JSON: stable across key insertion order, so two equal snapshots hash equal. */
export function canonicalCaseJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

/** Copies only `fields` off a source record; an unlisted key (e.g. `conclusion`) never lands. */
function project(source: Record<string, unknown>, fields: readonly string[]): EngineeringCaseSummary {
  const projection: EngineeringCaseSummary = {};
  for (const field of fields) if (source[field] !== undefined) projection[field] = source[field];
  return projection;
}

/** SHA-256 over the structured projection, address and revision; observation time is excluded. */
export function fingerprintEngineeringCaseSource(snapshot: EngineeringCaseSourceSnapshot): string {
  // Only each fact's STATE (and an unknown's reason) is content; its observation time is not, so
  // re-observing an unchanged reading keeps the fingerprint.
  const facts = Object.fromEntries(
    Object.entries(snapshot.facts ?? {}).map(([field, reading]) => [field, reading.state === 'unknown' ? { state: 'unknown', reason: reading.reason } : { state: 'evidence' }]),
  );
  const hashInput = {
    source: snapshot.source, kind: snapshot.kind, title: snapshot.title,
    revision: snapshot.revision, summary: snapshot.summary,
    evidenceRefs: snapshot.evidenceRefs ?? [], facts,
  };
  return `sha256:${createHash('sha256').update(canonicalCaseJson(hashInput), 'utf8').digest('hex')}`;
}

/** The state rule shared by every adapter; `verified` is reachable only from clean evidence. */
function deriveState(snapshot: EngineeringCaseSourceSnapshot): { state: EngineeringCaseDraft['state']; reason?: string } {
  const readErrors = snapshot.readErrors ?? [];
  if (snapshot.availability === 'read-error' || readErrors.length > 0) {
    const detail = readErrors.map((error) => `${error.source}: ${error.message}`).join('; ');
    return { state: 'unknown', reason: `source read failed${detail === '' ? '' : ` (${detail})`}` };
  }
  const unknownFields = Object.entries(snapshot.facts ?? {})
    .filter(([, reading]) => reading.state === 'unknown').map(([field]) => field).sort();
  if (unknownFields.length > 0) {
    return { state: 'unknown', reason: `unreadable fact field${unknownFields.length === 1 ? '' : 's'}: ${unknownFields.join(', ')}` };
  }
  if (snapshot.availability === 'missing') {
    return { state: 'stale', reason: 'source is no longer available; the stored facts are the last known reading' };
  }
  return { state: (snapshot.evidenceRefs ?? []).length > 0 ? 'verified' : 'candidate' };
}

/** Adapts one structured snapshot into the frozen case draft. Pure and deterministic. */
export function adaptEngineeringCaseSource(snapshot: EngineeringCaseSourceSnapshot): EngineeringCaseDraft {
  const { state, reason } = deriveState(snapshot);
  const fingerprint = fingerprintEngineeringCaseSource(snapshot);
  const evidenceRefs = snapshot.evidenceRefs ?? [];
  if (state === 'verified' && evidenceRefs.length === 0) {
    throw new Error('a verified engineering case must carry at least one evidence ref');
  }
  const draft: EngineeringCaseDraft = {
    kind: snapshot.kind, title: snapshot.title, state, summary: snapshot.summary,
    sourceRefs: [{ kind: snapshot.source.kind, ref: snapshot.source.ref, revision: snapshot.revision, fingerprint }],
    sourceRevision: snapshot.revision, sourceFingerprint: fingerprint,
    observedAt: snapshot.observedAt, evidenceRefs,
  };
  if (reason !== undefined) draft.reason = reason;
  return draft;
}

/** A source snapshot as the observation store hands it back (structural `ObservedObject`). */
export type ObservedObjectSnapshot = {
  uri: string;
  title: string;
  status: { state: 'ok' | 'attention' | 'red' | 'unevaluated'; reason?: string };
  digest: Record<string, unknown>;
  revision: number;
  updatedAt: number;
};

/** Adapts one observed session digest; the digest's `conclusion` excerpt is deliberately excluded. */
export function adaptObservedObject(object: ObservedObjectSnapshot): EngineeringCaseDraft {
  const status = object.status.state;
  const kind: EngineeringCaseKind =
    status === 'ok' ? 'verified_solution' : status === 'red' ? 'failed_experiment' : 'engineering_decision';
  const facts: Record<string, EngineeringCaseFactReading> = {};
  if (status === 'unevaluated') facts.digest = { state: 'unknown', reason: object.status.reason ?? 'the observation is unevaluated' };
  return adaptEngineeringCaseSource({
    source: { kind: 'observation', ref: object.uri }, kind, title: object.title,
    revision: `observation:${object.revision}`, observedAt: object.updatedAt,
    summary: project(object.digest, SUMMARY_PROJECTION_FIELDS.observation),
    evidenceRefs: status === 'ok' ? [{ kind: 'observation', ref: object.uri }] : [],
    facts, availability: 'available',
  });
}

/** A `knowledge_facts` reading, reduced to its structured fields and read errors. */
export type KnowledgeFactSnapshot = {
  kind: string;
  source: string;
  sourceRef: string;
  observedAt: number;
  fields: Record<string, EngineeringCaseFactReading>;
  readErrors?: EngineeringCaseReadError[];
};

/** Adapts one versioned knowledge fact; an unknown field or read error makes the case `unknown`. */
export function adaptKnowledgeFact(fact: KnowledgeFactSnapshot): EngineeringCaseDraft {
  const unknownFields = Object.entries(fact.fields)
    .filter(([, reading]) => reading.state === 'unknown').map(([field]) => field).sort();
  const evidenceRefs: EngineeringCaseEvidenceRef[] = Object.values(fact.fields)
    .filter((reading): reading is Extract<EngineeringCaseFactReading, { state: 'evidence' }> => reading.state === 'evidence')
    .map((reading) => ({ kind: 'evidence', ref: `${reading.source}#${reading.sourceRef}` }));
  return adaptEngineeringCaseSource({
    source: { kind: 'knowledge-fact', ref: fact.sourceRef }, kind: 'engineering_decision',
    title: `knowledge fact: ${fact.kind}`, revision: `knowledge-fact:${fact.observedAt}`, observedAt: fact.observedAt,
    summary: {
      kind: fact.kind, source: fact.source,
      fields: Object.fromEntries(Object.entries(fact.fields).map(([field, reading]) => [field, reading.state])),
      unknownFields, readErrorSources: (fact.readErrors ?? []).map((error) => error.source).sort(),
    },
    evidenceRefs, facts: fact.fields, readErrors: fact.readErrors, availability: 'available',
  });
}

/** A Quay task, as the store's frontmatter projects it. */
export type QuayTaskSnapshot = {
  id: string;
  title: string;
  status: string;
  labels?: string[];
  goalAc?: string | null;
  updatedAt: number;
};

/** Adapts one Quay task: a landed task is a verified solution, a parked one a failed experiment. */
export function adaptQuayTask(task: QuayTaskSnapshot): EngineeringCaseDraft {
  const landed = task.status === 'done';
  const parked = task.status === 'needs-human' || task.status === 'blocked' || task.status === 'exited-not-landed';
  return adaptEngineeringCaseSource({
    source: { kind: 'quay-task', ref: task.id },
    kind: landed ? 'verified_solution' : parked ? 'failed_experiment' : 'engineering_decision',
    title: task.title, revision: `task:${task.status}:${task.updatedAt}`, observedAt: task.updatedAt,
    summary: { taskId: task.id, status: task.status, labels: [...(task.labels ?? [])].sort(), goalAc: task.goalAc ?? null },
    evidenceRefs: landed ? [{ kind: 'task', ref: task.id }] : [], availability: 'available',
  });
}

/** A Quay goal, as its frontmatter projects it. */
export type QuayGoalSnapshot = { id: string; title: string; status: string; updatedAt: number };

/** Adapts one Quay goal; an achieved goal is a verified engineering decision. */
export function adaptQuayGoal(goal: QuayGoalSnapshot): EngineeringCaseDraft {
  return adaptEngineeringCaseSource({
    source: { kind: 'goal', ref: goal.id }, kind: 'engineering_decision',
    title: goal.title, revision: `goal:${goal.status}:${goal.updatedAt}`, observedAt: goal.updatedAt,
    summary: { goalId: goal.id, status: goal.status },
    evidenceRefs: goal.status === 'achieved' ? [{ kind: 'goal', ref: goal.id }] : [], availability: 'available',
  });
}

/** A GOAL-061 replayable snapshot, addressed by its own content hash. */
export type ReplayableSnapshot = {
  snapshotHash: string;
  observedAt: number;
  taskCount: number;
  window?: { from?: string; to?: string };
  readErrors?: EngineeringCaseReadError[];
};

/** Adapts a replayable snapshot: the hash is the fingerprint, so replay is byte-stable. */
export function adaptReplayableSnapshot(snapshot: ReplayableSnapshot): EngineeringCaseDraft {
  return adaptEngineeringCaseSource({
    source: { kind: 'evidence', ref: snapshot.snapshotHash }, kind: 'engineering_decision',
    title: 'GOAL-061 replayable task-history snapshot',
    revision: `replayable:${snapshot.snapshotHash}`, observedAt: snapshot.observedAt,
    summary: { snapshotHash: snapshot.snapshotHash, taskCount: snapshot.taskCount, window: snapshot.window ?? null },
    evidenceRefs: [{ kind: 'evidence', ref: snapshot.snapshotHash }],
    readErrors: snapshot.readErrors, availability: 'available',
  });
}

/**
 * Re-issues a known case as `stale` (source deleted) or `unknown` (source unreadable), keeping
 * every structured fact and evidence ref already stored. Identity is unchanged, so the store
 * updates the same row instead of inventing a new case.
 */
export function adaptSourceLoss(prior: EngineeringCase, availability: 'missing' | 'read-error'): EngineeringCaseDraft {
  return {
    kind: prior.kind, title: prior.title, state: availability === 'missing' ? 'stale' : 'unknown',
    summary: prior.summary, sourceRefs: prior.sourceRefs, sourceRevision: prior.sourceRevision,
    sourceFingerprint: prior.sourceFingerprint, observedAt: prior.observedAt, evidenceRefs: prior.evidenceRefs,
    reason: availability === 'missing'
      ? 'source is no longer available; the stored facts are the last known reading'
      : 'source could not be read; the stored facts are the last known reading',
  };
}
