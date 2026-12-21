/**
 * GOAL-073 production wiring — the engineering case index composition.
 *
 * Drives the PRODUCTION composition (`../engineering-case-composition.js`) over a temp data root:
 * one process-wide index instance, incremental ingest of a real observed object and a real
 * knowledge-application fact, unchanged-pass skipping, a bounded pass window, contained source
 * failure (unknown case + log line, never a thrown boot), source-loss reconcile without deleting
 * the case, clean-rebuild parity, and the no-transcript-copy rule.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import type { ObservedObjectSnapshot } from '../engineering-case-adapters.js';
import {
  createEngineeringCaseComposition,
  startEngineeringCaseComposition,
  stopEngineeringCaseComposition,
  type EngineeringCaseCompositionPass,
  type EngineeringCaseFactReader,
} from '../engineering-case-composition.js';

const FIXED_NOW = 1_797_000_000_000;
/** A payload the digest carries but a case must never store: the adapter projects fields only. */
const TRANSCRIPT_MARKER = 'TRANSCRIPT-BODY-SHOULD-NEVER-REACH-A-CASE-9f3a';

const CREATED_DIRECTORIES: string[] = [];
function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'engcase-composition-'));
  CREATED_DIRECTORIES.push(directory);
  return directory;
}
after(() => {
  stopEngineeringCaseComposition();
  for (const directory of CREATED_DIRECTORIES) fs.rmSync(directory, { recursive: true, force: true });
});

function observedObject(revision = 3, uri = 'cloudpit://session/engineering-case-composition'): ObservedObjectSnapshot {
  return {
    uri,
    title: 'digest turn',
    status: { state: 'ok' },
    digest: {
      activity: 'idle', turnCount: 2, changedFiles: ['server/a.ts'], commands: ['npm test'],
      tests: { state: 'evaluated', runner: 'vitest', passed: 4, failed: 0 },
      askingYou: { isAsking: false, question: null, options: [] },
      // Outside the adapter's projection: a case stores structured readings, not this excerpt.
      conclusion: { text: `${TRANSCRIPT_MARKER} assistant words`, truncated: false, tier: 'deterministic' },
    },
    revision,
    updatedAt: FIXED_NOW,
  };
}

/** A real knowledge-application `inventory` reading over one session row. */
function knowledgeFacts(items = 1): EngineeringCaseFactReader {
  return {
    identify: () => ({ observedAt: new Date(FIXED_NOW).toISOString() }),
    read: async () => ({
      kind: 'inventory',
      operationId: 'inventory-op-1',
      scope: { projectId: null, provider: null, limit: 20, offset: 0, filtersApplied: [] },
      items: Array.from({ length: items }, (_, index) => ({
        sessionId: `sess-${index}`,
        provider: 'claude',
        providerSessionId: null,
        projectId: null,
        lifecycle: { stored: 'resident', live: true },
        lastActivity: new Date(FIXED_NOW).toISOString(),
      })),
      total: items,
      truncated: false,
      providers: ['claude'],
      unknown: [],
      readErrors: [],
    }),
  };
}

test('the production composition starts exactly one process-wide index instance', () => {
  const first = startEngineeringCaseComposition({ directory: tempDirectory(), now: () => FIXED_NOW, log: () => {} });
  try {
    const second = startEngineeringCaseComposition({ directory: tempDirectory(), now: () => FIXED_NOW + 1, log: () => {} });
    assert.equal(second, first, 'a second boot call returns the same composition');
    assert.equal(second.index, first.index, 'there is exactly one index instance');
    assert.equal(first.running, true);
  } finally {
    stopEngineeringCaseComposition();
  }
  assert.equal(startEngineeringCaseComposition({ directory: tempDirectory(), now: () => FIXED_NOW, log: () => {} }) === first, false, 'a stopped instance is forgotten');
  stopEngineeringCaseComposition();
});

test('a real observed object and a real knowledge fact ingest incrementally, then unchanged passes skip', async () => {
  const directory = tempDirectory();
  const composition = createEngineeringCaseComposition({
    directory, now: () => FIXED_NOW, observedObjects: () => [observedObject()], knowledgeFacts: knowledgeFacts(2), log: () => {},
  });

  const first = await composition.runPass('manual');
  assert.equal(first.ingested, 2, 'one observed object and one knowledge fact are ingested');
  assert.equal(first.skipped, 0);
  assert.equal(first.failures, 0);
  assert.equal(composition.index.list().length, 2);

  const observationCase = composition.index.list().find((entry) => entry.sourceRefs.some((ref) => ref.kind === 'observation'));
  assert.ok(observationCase, 'the observed object produced a case');
  assert.equal(observationCase.state, 'verified', 'a clean, evidenced observation is verified');
  assert.deepEqual(Object.keys(observationCase.summary).sort(), ['activity', 'askingYou', 'changedFiles', 'commands', 'tests', 'turnCount']);
  const factCase = composition.index.list().find((entry) => entry.sourceRefs.some((ref) => ref.kind === 'knowledge-fact'));
  assert.ok(factCase, 'the knowledge fact produced a case');
  assert.equal(factCase.state, 'verified');
  assert.equal(factCase.summary.kind, 'inventory');

  const second = await composition.runPass('manual');
  assert.equal(second.ingested, 0, 'an unchanged source is not re-ingested');
  assert.equal(second.skipped, 2, 'both unchanged sources are skipped');

  const raw = fs.readFileSync(path.join(directory, 'cases.jsonl'), 'utf8');
  assert.equal(raw.trim().split('\n').length, 2, 'a skipped pass appends no row');
  assert.ok(!raw.includes(TRANSCRIPT_MARKER.slice(0, 32)), 'the transcript payload never reaches the case file');
  assert.ok(!raw.includes('conclusion'), 'the digest conclusion excerpt is outside the stored projection');
});

test('a vanished source is reconciled to stale without deleting its case', async () => {
  const directory = tempDirectory();
  const observed: ObservedObjectSnapshot[] = [observedObject()];
  const composition = createEngineeringCaseComposition({
    directory, now: () => FIXED_NOW, observedObjects: () => observed, knowledgeFacts: knowledgeFacts(), log: () => {},
  });
  await composition.runPass('manual');
  const prior = composition.index.list().find((entry) => entry.sourceRefs.some((ref) => ref.kind === 'observation'));
  assert.ok(prior);

  observed.length = 0; // the source disappears between passes
  const pass = await composition.runPass('manual');
  assert.deepEqual(pass.reconciled, [prior.caseKey]);
  const afterRemoval = composition.index.get(prior.caseKey);
  assert.ok(afterRemoval, 'a vanished source keeps its case row');
  assert.equal(afterRemoval.state, 'stale');
  assert.ok(afterRemoval.reason && afterRemoval.reason.length > 0, 'stale must say why');
  assert.deepEqual(afterRemoval.summary, prior.summary, 'the stored structured facts survive the source loss');
  assert.equal(composition.index.readCursor('observation:cloudpit://session/engineering-case-composition'), null);
  assert.equal(composition.index.list().find((entry) => entry.sourceRefs.some((ref) => ref.kind === 'knowledge-fact'))?.state, 'verified', 'the still-present source is not staled');
});

test('a pass is bounded and later passes rotate in the remaining sources', async () => {
  const directory = tempDirectory();
  const observed = [observedObject(1, 'cloudpit://session/one'), observedObject(2, 'cloudpit://session/two')];
  const composition = createEngineeringCaseComposition({
    directory, now: () => FIXED_NOW, observedObjects: () => observed, batchLimit: 1, log: () => {},
  });
  const first = await composition.runPass('manual');
  assert.equal(first.considered, 1, 'one pass ingests at most the batch limit');
  assert.equal(first.ingested, 1);
  const second = await composition.runPass('manual');
  assert.equal(second.considered, 1);
  assert.equal(second.ingested, 1);
  assert.equal(composition.index.list().length, 2, 'the rotation reaches the deferred source');
});

test('a throwing source is contained: an unknown case and a log line, never a thrown pass', async () => {
  const directory = tempDirectory();
  const logs: string[] = [];
  const composition = createEngineeringCaseComposition({
    directory, now: () => FIXED_NOW, observedObjects: () => [], log: (line) => logs.push(line),
    faults: [{ kind: 'quay-task', ref: 'throwing-source', read() { throw new Error('probe read failed'); } }],
  });
  let pass: EngineeringCaseCompositionPass | undefined;
  await assert.doesNotReject(async () => { pass = await composition.runPass('manual'); });
  assert.equal(pass?.failures, 1);
  assert.ok(logs.some((line) => line.includes('source threw') && line.includes('quay-task:throwing-source')), 'the failure is logged');
  const [stored] = composition.index.list();
  assert.equal(stored.state, 'unknown', 'a throwing source leaves an unknown case');
  assert.equal(stored.reason?.includes('probe read failed'), true);
});

test('a clean rebuild over the same sources equals the incremental state', async () => {
  const directory = tempDirectory();
  const composition = createEngineeringCaseComposition({
    directory, now: () => FIXED_NOW, observedObjects: () => [observedObject()], knowledgeFacts: knowledgeFacts(), log: () => {},
  });
  await composition.runPass('manual');
  const incremental = composition.index.list();
  const rebuild = await composition.rebuild();
  assert.equal(rebuild.ingested, 2);
  assert.deepEqual(composition.index.list(), incremental, 'a full rebuild reproduces the incremental case set');
});
