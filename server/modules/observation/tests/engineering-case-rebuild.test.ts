/**
 * AC-555 — engineering case incremental ingest, rebuild parity and source-loss semantics.
 *
 * Drives the PRODUCTION owner (`../engineering-cases.js`) and its deterministic adapters over a
 * real temp directory, and proves: deterministic adapters, duplicate-ingest idempotency,
 * successful-only cursor advancement, full/incremental equivalence, source-loss preservation
 * (known structured facts kept, state stale/unknown, never a verified conclusion from an
 * unreadable source), and durability (a fresh index instance reads the same rows back).
 *
 * The transcript fixture is the REAL 12-line provider JSONL the digest criterion uses; its
 * message bodies must never reach a stored case.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  adaptKnowledgeFact,
  adaptObservedObject,
  adaptQuayGoal,
  adaptQuayTask,
  adaptReplayableSnapshot,
  canonicalCaseJson,
  fingerprintEngineeringCaseSource,
  type EngineeringCaseSourceSnapshot,
} from '../engineering-case-adapters.js';
import { createEngineeringCaseIndex } from '../engineering-cases.js';
import { ENGINEERING_CASE_PERSISTED_FIELDS } from '../engineering-case-store.js';

const FIXED_NOW = 1_797_000_000_000;
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'session-transcript.jsonl');
const TRANSCRIPT_LINES = fs.readFileSync(FIXTURE, 'utf8').trim().split('\n');

const CREATED_DIRECTORIES: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'engcase-rebuild-'));
  CREATED_DIRECTORIES.push(directory);
  return directory;
}

after(() => {
  for (const directory of CREATED_DIRECTORIES) fs.rmSync(directory, { recursive: true, force: true });
});

function makeSnapshot(overrides: Partial<EngineeringCaseSourceSnapshot> = {}): EngineeringCaseSourceSnapshot {
  return {
    source: { kind: 'observation', ref: 'cloudpit://session/rebuild-fixture' },
    kind: 'verified_solution',
    title: 'rebuild fixture case',
    revision: 'observation:1',
    observedAt: FIXED_NOW,
    summary: { activity: 'idle', turnCount: 2 },
    evidenceRefs: [{ kind: 'observation', ref: 'cloudpit://session/rebuild-fixture' }],
    facts: {},
    availability: 'available',
    ...overrides,
  };
}

test('adapters are deterministic and hash the projection, not the observation time', () => {
  const snapshot = makeSnapshot();
  const first = adaptKnowledgeFact({
    kind: 'peer_result', source: 'sessions.db', sourceRef: 'ask#1', observedAt: FIXED_NOW,
    fields: { reply: { state: 'evidence', source: 'transcript', sourceRef: 'a#1', observedAt: FIXED_NOW } },
  });
  const second = adaptKnowledgeFact({
    kind: 'peer_result', source: 'sessions.db', sourceRef: 'ask#1', observedAt: FIXED_NOW,
    fields: { reply: { state: 'evidence', source: 'transcript', sourceRef: 'a#1', observedAt: FIXED_NOW } },
  });
  assert.deepEqual(first, second, 'the same snapshot must adapt to the same draft');
  assert.equal(fingerprintEngineeringCaseSource(makeSnapshot({ summary: { b: 1, a: 2 } })), fingerprintEngineeringCaseSource(makeSnapshot({ summary: { a: 2, b: 1 } })), 'key order must not move the fingerprint');
  assert.notEqual(fingerprintEngineeringCaseSource(snapshot), fingerprintEngineeringCaseSource(makeSnapshot({ revision: 'observation:2' })));
  assert.equal(fingerprintEngineeringCaseSource(snapshot), fingerprintEngineeringCaseSource(makeSnapshot({ observedAt: FIXED_NOW + 1 })), 'observation time must not move the fingerprint');
  assert.equal(canonicalCaseJson({ z: 1, a: { y: 2, x: 3 } }), JSON.stringify({ a: { x: 3, y: 2 }, z: 1 }));
});

test('a real fixture observed object is ingested through the owner and read back without its transcript', () => {
  const conclusion = TRANSCRIPT_LINES[0].slice(0, 200);
  const object = {
    uri: 'cloudpit://session/transcript-fixture',
    title: 'digest turn',
    status: { state: 'ok' as const },
    digest: {
      activity: 'idle', turnCount: 3, changedFiles: ['server/a.ts'], commands: ['npm test'],
      tests: { state: 'evaluated', runner: 'vitest', passed: 5, failed: 0 },
      askingYou: { isAsking: false, question: null, options: [] },
      conclusion: { text: conclusion, truncated: false, tier: 'deterministic', label: '原文摘录' },
    },
    revision: 7,
    updatedAt: FIXED_NOW,
  };
  const draft = adaptObservedObject(object);
  assert.equal(draft.state, 'verified');
  assert.ok(!JSON.stringify(draft).includes(conclusion.slice(0, 40)), 'a case stores structured readings, never the assistant excerpt');
  assert.ok(!('conclusion' in draft.summary), 'the digest conclusion is outside the projection');
  assert.deepEqual(Object.keys(draft.summary).sort(), ['activity', 'askingYou', 'changedFiles', 'commands', 'tests', 'turnCount']);

  // The production owner ingests the real fixture-shaped object and reads it back durably.
  const directory = tempDirectory();
  const index = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW });
  const outcome = index.ingestObservedObject(object);
  assert.equal(outcome.cursorAdvanced, true);
  const reopened = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW + 1 });
  const [stored] = reopened.list();
  assert.equal(stored.state, 'verified');
  assert.ok(!JSON.stringify(stored).includes(conclusion.slice(0, 40)));
  assert.equal(reopened.readCursor('observation:cloudpit://session/transcript-fixture')?.caseKey, stored.caseKey);
});

test('unknown/readError input can only produce unknown, never verified', () => {
  const directory = tempDirectory();
  const index = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW });
  const unreadable = index.ingestKnowledgeFact({
    kind: 'effective_config', source: 'sessions.db', sourceRef: 'session#1', observedAt: FIXED_NOW,
    fields: { effort: { state: 'unknown', reason: 'transcript carries no effort field' } },
    readErrors: [{ source: 'transcript', message: 'EACCES' }],
  });
  assert.equal(unreadable.state, 'unknown');
  assert.notEqual(unreadable.state, 'verified');
  assert.match(String(unreadable.readError), /EACCES/);
  assert.equal(unreadable.cursorAdvanced, false);
  assert.equal(index.readCursor('knowledge-fact:session#1'), null, 'an unreadable source never advances its cursor');

  const unknownFact = adaptKnowledgeFact({
    kind: 'effective_config', source: 'sessions.db', sourceRef: 'session#1', observedAt: FIXED_NOW,
    fields: { effort: { state: 'unknown', reason: 'transcript carries no effort field' } },
    readErrors: [{ source: 'transcript', message: 'EACCES' }],
  });
  assert.equal(unknownFact.state, 'unknown');
  assert.match(String(unknownFact.reason), /EACCES|read failed/);

  const missing = adaptKnowledgeFact({
    kind: 'inventory', source: 'sessions.db', sourceRef: 'session#2', observedAt: FIXED_NOW,
    fields: {}, readErrors: [],
  });
  assert.equal(missing.state, 'candidate', 'a clean reading without evidence is only a candidate');

  assert.equal(adaptQuayTask({ id: 'T-1', title: 'landed', status: 'done', updatedAt: FIXED_NOW }).state, 'verified');
  assert.equal(adaptQuayTask({ id: 'T-2', title: 'parked', status: 'needs-human', updatedAt: FIXED_NOW }).kind, 'failed_experiment');
  assert.equal(adaptQuayGoal({ id: 'G-1', title: 'goal', status: 'achieved', updatedAt: FIXED_NOW }).state, 'verified');
  assert.equal(adaptReplayableSnapshot({ snapshotHash: 'sha256:abc', observedAt: FIXED_NOW, taskCount: 3 }).state, 'verified');
  assert.equal(adaptReplayableSnapshot({ snapshotHash: 'sha256:abc', observedAt: FIXED_NOW, taskCount: 3, readErrors: [{ source: 'store', message: 'unreadable' }] }).state, 'unknown');
});

test('duplicate ingest is idempotent: one row, original ingestedAt, one cursor write', () => {
  const directory = tempDirectory();
  const index = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW });
  const first = index.ingest(makeSnapshot());
  const second = index.ingest(makeSnapshot());

  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(second.caseKey, first.caseKey);
  const [only] = index.list();
  assert.equal(index.list().length, 1);
  assert.equal(only.ingestedAt, FIXED_NOW, 'a duplicate must not re-stamp ingestedAt');
  assert.equal(index.readCursor('observation:cloudpit://session/rebuild-fixture')?.caseKey, first.caseKey);
  assert.equal(fs.readFileSync(path.join(directory, 'cases.jsonl'), 'utf8').trim().split('\n').length, 1, 'a duplicate appends no row');
});

test('cursors advance only for successfully read sources', () => {
  const directory = tempDirectory();
  const index = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW });
  const good = index.ingest(makeSnapshot());
  assert.equal(good.cursorAdvanced, true);
  assert.equal(index.readCursor('observation:cloudpit://session/rebuild-fixture')?.revision, 'observation:1');

  const bad = index.ingest(makeSnapshot({
    source: { kind: 'observation', ref: 'cloudpit://session/unreadable' },
    availability: 'read-error',
    readErrors: [{ source: 'transcript', message: 'EACCES' }],
  }));
  assert.equal(bad.state, 'unknown');
  assert.match(String(bad.readError), /EACCES/);
  assert.equal(bad.cursorAdvanced, false);
  assert.equal(index.readCursor('observation:cloudpit://session/unreadable'), null, 'an unreadable source must not advance its cursor');

  // The unreadable source is re-read (not skipped); the clean one is skipped.
  const rerun = index.ingestAll([
    makeSnapshot(),
    makeSnapshot({ source: { kind: 'observation', ref: 'cloudpit://session/unreadable' }, availability: 'read-error', readErrors: [{ source: 'transcript', message: 'EACCES' }] }),
  ], { incremental: true });
  assert.deepEqual(rerun.outcomes.map((outcome) => outcome.skipped), [true, false]);

  // A new revision of a clean source advances the cursor.
  const advanced = index.ingest(makeSnapshot({ revision: 'observation:2' }));
  assert.equal(advanced.cursorAdvanced, true);
  assert.equal(index.readCursor('observation:cloudpit://session/rebuild-fixture')?.revision, 'observation:2');
});

test('full rebuild and clean incremental rebuild are equivalent; a changed source re-ingests only itself', () => {
  const sources = [
    makeSnapshot(),
    makeSnapshot({ source: { kind: 'quay-task', ref: 'task-a' }, kind: 'verified_solution', revision: 'task:done:1', evidenceRefs: [{ kind: 'task', ref: 'task-a' }] }),
    makeSnapshot({ source: { kind: 'goal', ref: 'GOAL-9' }, kind: 'engineering_decision', revision: 'goal:active:2', evidenceRefs: [{ kind: 'goal', ref: 'GOAL-9' }] }),
  ];
  const full = createEngineeringCaseIndex({ directory: tempDirectory(), now: () => FIXED_NOW });
  const fullSummary = full.rebuild(sources, 'full');
  const incremental = createEngineeringCaseIndex({ directory: tempDirectory(), now: () => FIXED_NOW });
  const cleanSummary = incremental.rebuild(sources, 'incremental');
  assert.deepEqual(incremental.list(), full.list(), 'a clean incremental rebuild equals a full rebuild');
  assert.equal(fullSummary.caseCount, 3);
  assert.equal(cleanSummary.ingested, 3);

  const changed = [sources[0], { ...sources[1], revision: 'task:done:9', summary: { ...sources[1].summary, status: 'done', touches: 4 } }, sources[2]];
  const incrementalChange = incremental.rebuild(changed, 'incremental');
  assert.equal(incrementalChange.skipped, 2, 'only the changed source is re-ingested');
  assert.equal(incrementalChange.ingested, 1);

  const fullAfter = createEngineeringCaseIndex({ directory: tempDirectory(), now: () => FIXED_NOW });
  fullAfter.rebuild(changed, 'full');
  assert.deepEqual(incremental.list(), fullAfter.list(), 'incremental and full rebuild agree after a source changes');
});

test('source loss preserves structured facts and marks the case stale; unreadable input is unknown', () => {
  const directory = tempDirectory();
  const index = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW });
  const keep = makeSnapshot();
  const gone = makeSnapshot({ source: { kind: 'quay-task', ref: 'task-gone' }, kind: 'verified_solution', revision: 'task:done:1', evidenceRefs: [{ kind: 'task', ref: 'task-gone' }] });
  index.rebuild([keep, gone], 'full');
  const prior = index.list().find((entry) => entry.sourceRefs.some((ref) => ref.ref === 'task-gone'));
  assert.ok(prior, 'the fixture case must be stored first');

  const { staled } = index.reconcile(['observation:cloudpit://session/rebuild-fixture']);
  assert.deepEqual(staled, [prior.caseKey]);
  const after = index.get(prior.caseKey);
  assert.ok(after, 'a deleted source keeps its case row');
  assert.equal(after.state, 'stale');
  assert.ok(after.reason && after.reason.length > 0, 'stale must say why');
  assert.deepEqual(after.summary, prior.summary, 'known structured facts survive the source loss');
  assert.deepEqual(after.sourceRefs, prior.sourceRefs);
  assert.deepEqual(after.evidenceRefs, prior.evidenceRefs);
  assert.equal(index.readCursor('quay-task:task-gone'), null, 'a removed source cursor is cleared so a return re-ingests');

  const unreadable = index.ingest(makeSnapshot({
    source: { kind: 'observation', ref: 'cloudpit://session/read-error' },
    availability: 'read-error',
    readErrors: [{ source: 'transcript', message: 'EIO' }],
  }));
  assert.equal(unreadable.state, 'unknown');
  assert.notEqual(unreadable.state, 'verified');
  assert.ok(index.list().every((entry) => entry.state !== 'verified' || !entry.sourceRefs.some((ref) => ref.ref === 'cloudpit://session/read-error')));
});

test('durable rows survive a fresh instance and are independently inspectable', () => {
  const directory = tempDirectory();
  const index = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW });
  index.rebuild([makeSnapshot(), makeSnapshot({ source: { kind: 'goal', ref: 'GOAL-9' }, kind: 'engineering_decision', revision: 'goal:active:2', evidenceRefs: [{ kind: 'goal', ref: 'GOAL-9' }] })], 'full');

  const reopened = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW + 10_000 });
  assert.deepEqual(reopened.list(), index.list(), 'a fresh index reads the same durable rows');
  assert.deepEqual(reopened.listCursors(), index.listCursors());

  const rows = fs.readFileSync(path.join(directory, 'cases.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), [...ENGINEERING_CASE_PERSISTED_FIELDS].sort(), 'a persisted row is exactly the case projection');
  const cursors = JSON.parse(fs.readFileSync(path.join(directory, 'cursor.json'), 'utf8')) as { version: number; cursors: unknown[] };
  assert.equal(cursors.version, 1);
  assert.equal(cursors.cursors.length, 2);
});

test('a transcript payload is refused and never reaches storage', () => {
  const directory = tempDirectory();
  const index = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW });
  const outcome = index.ingest(makeSnapshot({ summary: { transcript: TRANSCRIPT_LINES } }));
  assert.ok(outcome.readError, 'a transcript-shaped summary must be refused');
  assert.equal(index.list().length, 0, 'a refused payload never becomes a case');
  const raw = fs.existsSync(path.join(directory, 'cases.jsonl')) ? fs.readFileSync(path.join(directory, 'cases.jsonl'), 'utf8') : '';
  assert.ok(!raw.includes(TRANSCRIPT_LINES[0].slice(0, 40)), 'the transcript body never reaches the case file');
});
