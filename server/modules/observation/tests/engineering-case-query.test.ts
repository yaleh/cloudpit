/**
 * AC-556 — engineering case READ-ONLY QUERY over the committed retrieval fixture.
 *
 * Reads through the OWNER MODULE'S PUBLIC BARREL (`../index.js`), not a deep file: the shipped
 * index factory and query surface. The fixture's real structured sources are ingested through
 * the production case index, then the criterion proves
 *
 *   · read-only: a query never touches the stored rows, the case file or the cursors;
 *   · exact/prefix/substring text plus kind/status/task/goal/commit/source-revision/source
 *     filters across verified solutions, failed experiments and engineering decisions;
 *   · provenance readback: every hit carries the stored sourceRefs/evidenceRefs and the CURRENT
 *     availability of each source;
 *   · fail-closed verification: an unknown/read-error or source-lost case can never be verified;
 *   · stable ordering: the same query is byte-equal over a shuffled input order.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createEngineeringCaseIndex,
  ENGINEERING_CASE_QUERY_MODES,
  queryEngineeringCases,
  type EngineeringCaseQuery,
} from '../index.js';
import type { EngineeringCaseSourceSnapshot } from '../engineering-case-adapters.js';

const FIXED_NOW = 1_797_000_000_000;
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'engineering-cases.json');
const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as { sources: EngineeringCaseSourceSnapshot[] };
const CREATED: string[] = [];

after(() => {
  for (const directory of CREATED) fs.rmSync(directory, { recursive: true, force: true });
});

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'engcase-query-'));
  CREATED.push(directory);
  return directory;
}

/** The fixture ingested through the production index, plus the raw files for the read-only arm. */
function makeIndex(): { directory: string; index: ReturnType<typeof createEngineeringCaseIndex> } {
  const directory = tempDirectory();
  const index = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW });
  index.ingestAll(fixture.sources);
  return { directory, index };
}

/** The addresses a hit's sources point at. */
function sourcesOf(hit: { sourceRefs: Array<{ kind: string; ref: string }> }): string[] {
  return hit.sourceRefs.map((source) => `${source.kind}:${source.ref}`);
}

test('the fixture is ingested through the production index and every kind is representable', () => {
  const { index } = makeIndex();
  const cases = index.list();
  assert.equal(cases.length, fixture.sources.length, 'every fixture source becomes exactly one case');
  assert.deepEqual([...new Set(cases.map((entry) => entry.kind))].sort(), ['engineering_decision', 'failed_experiment', 'verified_solution']);
  const unreadable = index.query({ text: 'unreadable transcript', mode: 'substring' });
  assert.equal(unreadable.length, 1);
  assert.equal(unreadable[0].state, 'unknown', 'a read-error source is stored as unknown');
});

test('exact, prefix and substring text modes are deterministic', () => {
  const { index } = makeIndex();
  assert.deepEqual([...ENGINEERING_CASE_QUERY_MODES], ['exact', 'prefix', 'substring']);

  const substring = index.query({ text: 'durable command receipt', mode: 'substring', kind: 'verified_solution' });
  assert.deepEqual(substring.map(sourcesOf), [['quay-task:gap-durable-command-receipt']]);

  const prefix = index.query({ text: 'Transcript browsing', mode: 'prefix', kind: 'verified_solution' });
  assert.deepEqual(prefix.map(sourcesOf), [['observation:cloudpit://session/transcript-fixture']]);
  assert.deepEqual(index.query({ text: 'browsing acceptance', mode: 'prefix' }), [], 'a prefix must anchor at the start');

  const exact = index.query({ text: 'Transcript source access regression', mode: 'exact', kind: 'verified_solution' });
  assert.deepEqual(exact.map(sourcesOf), [['quay-task:gap-transcript-source-access']]);
  assert.deepEqual(index.query({ text: 'Transcript source access', mode: 'exact' }), [], 'exact means the whole title/value');

  // The default mode is substring; the same text yields the same hit (a filter only adds score).
  assert.deepEqual(index.query({ text: 'durable command receipt' }).map((hit) => hit.caseKey), substring.map((hit) => hit.caseKey));
});

test('structured filters cover kind/status/task/goal/commit/sourceRevision/source', () => {
  const { index } = makeIndex();
  const find = (query: EngineeringCaseQuery) => index.query(query).map(sourcesOf).flat().sort();

  assert.deepEqual(find({ kind: 'failed_experiment' }), [
    'quay-task:gap-case-query-large-ui', 'quay-task:gap-embedding-case-index', 'quay-task:gap-voice-validation-scoring',
  ]);
  assert.deepEqual(find({ kind: 'failed_experiment', status: 'candidate' }), [
    'quay-task:gap-case-query-large-ui', 'quay-task:gap-embedding-case-index', 'quay-task:gap-voice-validation-scoring',
  ]);
  assert.deepEqual(find({ task: 'gap-embedding-case-index' }), ['quay-task:gap-embedding-case-index']);
  // A goal reverse-looks into both a goal source and the case whose EVIDENCE names it.
  assert.deepEqual(find({ goal: 'GOAL-073' }), ['goal:GOAL-073', 'knowledge-fact:sessions.db#ask#1']);
  assert.deepEqual(find({ goal: 'AC-556' }), ['quay-task:gap-case-query-large-ui', 'quay-task:gap-embedding-case-index']);
  // A commit reverse-looks into the commit source, the evidence ref and the summary value.
  assert.deepEqual(find({ commit: 'bd89496fa' }), ['commit:bd89496fa', 'knowledge-fact:sessions.db#ask#1']);
  assert.deepEqual(find({ sourceRevision: 'observation:3' }), ['observation:cloudpit://session/transcript-fixture']);
  assert.deepEqual(find({ source: 'observation:cloudpit://session/unreadable' }), ['observation:cloudpit://session/unreadable']);
  assert.deepEqual(find({ sourceKind: 'commit' }), ['commit:bd89496fa']);
  // Filters are a conjunction: contradictory ones return nothing rather than widening.
  assert.deepEqual(find({ kind: 'failed_experiment', status: 'verified' }), []);
  // A limit truncates the stable order rather than changing it.
  const full = index.query({ kind: 'failed_experiment' });
  assert.deepEqual(index.query({ kind: 'failed_experiment', limit: 2 }).map((hit) => hit.caseKey), full.slice(0, 2).map((hit) => hit.caseKey));
});

test('every hit returns provenance, evidence and the current source availability', () => {
  const { index } = makeIndex();
  const [taskHit] = index.query({ task: 'gap-durable-command-receipt' });
  const stored = index.get(taskHit.caseKey);
  assert.ok(stored, 'a hit must resolve to a stored case');
  assert.deepEqual(taskHit.sourceRefs, stored.sourceRefs, 'the hit echoes the stored source refs');
  assert.deepEqual(taskHit.evidenceRefs, stored.evidenceRefs, 'the hit echoes the stored evidence refs');
  assert.ok(taskHit.evidenceRefs.length > 0, 'a verified hit carries real evidence');
  assert.deepEqual(taskHit.sourceAvailability, [{
    kind: 'quay-task', ref: 'gap-durable-command-receipt',
    address: 'quay-task:gap-durable-command-receipt', availability: 'available',
  }]);
  assert.equal(taskHit.verification, 'verified');
  assert.equal(taskHit.verificationReason, null);

  const [traceHit] = index.query({ commit: 'bd89496fa' }).filter((hit) => hit.sourceRefs.some((source) => source.kind === 'knowledge-fact'));
  assert.deepEqual(traceHit.sourceAvailability.map((source) => source.address), ['knowledge-fact:sessions.db#ask#1']);
  assert.deepEqual(
    traceHit.evidenceRefs.map((evidence) => `${evidence.kind}:${evidence.ref}`).sort(),
    ['commit:bd89496fa', 'goal:GOAL-073', 'observation:cloudpit://session/transcript-fixture', 'test:server/modules/observation/tests/engineering-case-query.test.ts'],
  );
});

test('source errors fail closed: unknown or source-lost cases can never be verified', () => {
  const { index } = makeIndex();

  const [unknown] = index.query({ text: 'unreadable transcript', mode: 'substring' });
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.verification, 'unverified', 'an unreadable source must not produce a verified conclusion');
  assert.match(String(unknown.verificationReason), /unknown|read/i);
  assert.ok(unknown.sourceAvailability.every((source) => source.availability !== 'available'));

  // A verified case whose source is then removed is reconciled to stale and loses its claim.
  const verified = index.query({ task: 'gap-transcript-source-access' })[0];
  assert.equal(verified.verification, 'verified');
  const available = index.listCursors().map((cursor) => cursor.source).filter((source) => source !== 'quay-task:gap-transcript-source-access');
  index.reconcile(available);
  const [stale] = index.query({ task: 'gap-transcript-source-access' });
  assert.equal(stale.state, 'stale');
  assert.equal(stale.verification, 'unverified');
  assert.match(String(stale.verificationReason), /stale|missing/);
  assert.deepEqual(stale.sourceAvailability, [{
    kind: 'quay-task', ref: 'gap-transcript-source-access',
    address: 'quay-task:gap-transcript-source-access', availability: 'missing',
  }]);

  // Directly: a verified case whose source has no successful read on record is still unverified.
  const durable = index.get(index.query({ task: 'gap-durable-command-receipt' })[0].caseKey);
  assert.ok(durable, 'the durable-receipt case must be stored');
  assert.equal(durable.state, 'verified');
  const [isolated] = queryEngineeringCases([durable], { task: 'gap-durable-command-receipt' }, { availableSources: [] });
  assert.equal(isolated.verification, 'unverified', 'no read-success cursor means the source is not available');
  assert.match(String(isolated.verificationReason), /unknown/);
});

test('a query is read-only: rows, case file and cursors are unchanged', () => {
  const { directory, index } = makeIndex();
  const before = {
    rows: JSON.stringify(index.list()),
    cursors: JSON.stringify(index.listCursors()),
    cases: fs.readFileSync(path.join(directory, 'cases.jsonl'), 'utf8'),
    cursor: fs.readFileSync(path.join(directory, 'cursor.json'), 'utf8'),
  };
  for (const query of [
    { text: 'case index', mode: 'substring' as const },
    { kind: 'failed_experiment' as const },
    { goal: 'GOAL-073' },
    { commit: 'bd89496fa' },
  ]) {
    index.query(query);
    queryEngineeringCases(index.list(), query, { availableSources: index.listCursors().map((cursor) => cursor.source) });
  }
  assert.equal(JSON.stringify(index.list()), before.rows);
  assert.equal(JSON.stringify(index.listCursors()), before.cursors);
  assert.equal(fs.readFileSync(path.join(directory, 'cases.jsonl'), 'utf8'), before.cases);
  assert.equal(fs.readFileSync(path.join(directory, 'cursor.json'), 'utf8'), before.cursor);
});

test('ordering is stable: a query is byte-equal over a shuffled input order', () => {
  const { index } = makeIndex();
  const rows = index.list();
  const reversed = [...rows].reverse();
  const available = index.listCursors().map((cursor) => cursor.source);

  for (const query of [
    { text: 'case', mode: 'substring' as const },
    { kind: 'verified_solution' as const },
    { status: 'candidate' as const },
  ]) {
    const forward = queryEngineeringCases(rows, query, { availableSources: available });
    const backward = queryEngineeringCases(reversed, query, { availableSources: available });
    assert.deepEqual(backward, forward, `shuffled input must not move the ${JSON.stringify(query)} order`);
  }
  assert.deepEqual(index.query({ kind: 'verified_solution' }), index.query({ kind: 'verified_solution' }));

  // The documented order is score desc, then caseKey asc within an equal score.
  const hits = index.query({ kind: 'verified_solution' });
  for (let index2 = 1; index2 < hits.length; index2 += 1) {
    const [previous, current] = [hits[index2 - 1], hits[index2]];
    assert.ok(previous.score >= current.score, 'score must not rise down the list');
    if (previous.score === current.score && previous.verification === current.verification && previous.state === current.state) {
      assert.ok(previous.caseKey < current.caseKey, 'ties must be broken by caseKey ascending');
    }
  }
});

test('invalid query input is refused rather than silently widened', () => {
  const { index } = makeIndex();
  assert.throws(() => queryEngineeringCases(index.list(), { mode: 'fuzzy' as never }), /mode/);
  assert.throws(() => queryEngineeringCases(index.list(), { kind: 'not-a-kind' as never }), /kind/);
  assert.throws(() => queryEngineeringCases(index.list(), { status: 'done' as never }), /status/);
  assert.throws(() => queryEngineeringCases(index.list(), { limit: 0 }), /limit/);
});
