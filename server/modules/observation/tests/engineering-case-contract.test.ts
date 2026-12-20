/**
 * AC-554 — the engineering case CONTRACT (GOAL-073).
 *
 * Reads the contract through the OWNER MODULE'S PUBLIC BARREL (`../index.js`), not a deep file,
 * so this criterion proves the shipped surface as well as the behaviour: stable case identity,
 * all five lifecycle states, source revision/fingerprint + evidence requirements, and the
 * negative arm that case storage never mirrors a complete provider transcript.
 *
 * The transcript fixture is the REAL 12-line provider JSONL the digest criterion already uses;
 * its message bodies are never referenced in the assertions' literals — they are read from disk
 * and must fail to appear in any stored case.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createEngineeringCaseStore,
  deriveEngineeringCaseKey,
  ENGINEERING_CASE_KINDS,
  ENGINEERING_CASE_STATES,
  ENGINEERING_CASE_SUMMARY_MAX_CHARS,
  type EngineeringCaseDraft,
  type EngineeringCaseState,
} from '../index.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'session-transcript.jsonl');
const TRANSCRIPT = fs.readFileSync(FIXTURE, 'utf8');
const TRANSCRIPT_LINES = TRANSCRIPT.trim().split('\n');

const TEST_REF = 'server/modules/observation/tests/session-digest.test.ts';

function makeDraft(overrides: Partial<EngineeringCaseDraft> = {}): EngineeringCaseDraft {
  const base: EngineeringCaseDraft = {
    kind: 'verified_solution',
    title: 'digest fixture engineering case',
    state: 'verified',
    summary: { outcome: 'digest write succeeded', deltaCount: 2 },
    sourceRefs: [
      { kind: 'observation', ref: 'cloudpit://session/digest-fixture', revision: 'rev-3' },
      { kind: 'test', ref: TEST_REF, fingerprint: 'sha256:abc12345' },
    ],
    sourceRevision: 'rev-3',
    sourceFingerprint: 'sha256:def67890',
    observedAt: 1_797_000_000_000,
    evidenceRefs: [{ kind: 'test', ref: TEST_REF }],
  };
  return { ...base, ...overrides };
}

/** The contract's one error code; every rejection below must be this controlled 400. */
function throwsInvalid(run: () => unknown, message?: string): void {
  assert.throws(
    run,
    (error: unknown) => error instanceof Error && (error as { code?: string }).code === 'INVALID_ENGINEERING_CASE',
    message,
  );
}

test('stable identity comes from kind + source addresses, never from the mutable summary', () => {
  const draft = makeDraft();
  const key = deriveEngineeringCaseKey(draft);
  const store = createEngineeringCaseStore({ now: () => 1_000 });

  const first = store.ingest(draft);
  assert.equal(first.caseKey, key, 'deriveEngineeringCaseKey must equal the stored identity');

  // Re-summarised, retitled, re-timed, a new source revision and a different state: SAME case.
  const resummarized = store.ingest(
    makeDraft({
      title: 'a different summary of the same work',
      summary: { outcome: 'still the same case', rows: 9 },
      observedAt: 1_798_000_000_000,
      sourceRevision: 'rev-9',
      sourceFingerprint: 'sha256:fedcba98',
      state: 'candidate',
      evidenceRefs: undefined,
    }),
  );
  assert.equal(resummarized.caseKey, key, 'summary/title/state/observedAt/revision must not move identity');
  assert.equal(store.list().length, 1, 'one source identity is one projected case row');

  // Source-ref ORDER does not move identity either.
  const reversed = store.ingest(makeDraft({ sourceRefs: [...draft.sourceRefs].reverse() }));
  assert.equal(reversed.caseKey, key, 'sourceRefs are a set of addresses; order must not change identity');

  // A different source address — and a different kind — is a different case.
  const otherSource = makeDraft({ sourceRefs: [{ kind: 'observation', ref: 'cloudpit://session/other', revision: 'r1' }] });
  assert.notEqual(deriveEngineeringCaseKey(otherSource), key);
  assert.notEqual(deriveEngineeringCaseKey({ kind: 'failed_experiment', sourceRefs: draft.sourceRefs }), key);
  assert.deepEqual([...ENGINEERING_CASE_KINDS], ['verified_solution', 'failed_experiment', 'engineering_decision']);
});

test('all five lifecycle states round-trip; an invalid or unevidenced state is refused', () => {
  const byState: Record<EngineeringCaseState, Partial<EngineeringCaseDraft>> = {
    verified: { evidenceRefs: [{ kind: 'test', ref: TEST_REF }] },
    candidate: { evidenceRefs: [] },
    superseded: { evidenceRefs: [], supersededBy: 'engcase:00000000000000000000000000000000' },
    stale: { evidenceRefs: [], reason: 'source file moved' },
    unknown: { evidenceRefs: [], reason: 'source unreadable' },
  };
  assert.deepEqual([...ENGINEERING_CASE_STATES], ['verified', 'candidate', 'superseded', 'stale', 'unknown']);

  for (const state of ENGINEERING_CASE_STATES) {
    const store = createEngineeringCaseStore({ now: () => 7 });
    const stored = store.ingest(makeDraft({ state, ...byState[state] }));
    assert.equal(stored.state, state, `state ${state} must round-trip`);
    assert.equal(store.get(stored.caseKey)?.state, state, `state ${state} must be readable back`);
  }

  const store = createEngineeringCaseStore();
  throwsInvalid(() => store.ingest(makeDraft({ state: 'done' as EngineeringCaseState })));
  throwsInvalid(() => store.ingest(makeDraft({ state: 'stale', evidenceRefs: [] })), 'stale needs a reason');
  throwsInvalid(() => store.ingest(makeDraft({ state: 'unknown', evidenceRefs: [] })), 'unknown needs a reason');
  throwsInvalid(() => store.ingest(makeDraft({ state: 'superseded', evidenceRefs: [] })), 'superseded needs supersededBy');
});

test('provenance and evidence requirements cannot be bypassed', () => {
  const store = createEngineeringCaseStore();

  // `verified` is the only state that MUST stand on evidence — and it must actually have some.
  throwsInvalid(() => store.ingest(makeDraft({ evidenceRefs: [] })));
  throwsInvalid(() => store.ingest(makeDraft({ evidenceRefs: undefined })));

  // Every case needs at least one re-checkable source address.
  throwsInvalid(() => store.ingest(makeDraft({ sourceRefs: [] })));
  throwsInvalid(() => store.ingest(makeDraft({ sourceRefs: [{ kind: 'observation', ref: 'cloudpit://session/x' }] })));

  // The whole-reading provenance is mandatory and non-empty.
  throwsInvalid(() => store.ingest(makeDraft({ sourceRevision: '   ' })));
  throwsInvalid(() => store.ingest(makeDraft({ sourceFingerprint: '' })));
  throwsInvalid(() => store.ingest(makeDraft({ observedAt: Number.NaN })));
  throwsInvalid(() => store.ingest(makeDraft({ observedAt: 0 })));

  // A non-verified reading may be held without evidence, but then it is not `verified`.
  const candidate = createEngineeringCaseStore().ingest(makeDraft({ state: 'candidate', evidenceRefs: undefined }));
  assert.deepEqual(candidate.evidenceRefs, []);
  assert.notEqual(candidate.state, 'verified');
});

test('case storage never mirrors a complete provider transcript', () => {
  // The fixture is a real provider transcript: every line is a parsed tool/assistant record.
  assert.ok(TRANSCRIPT_LINES.length >= 10, `the transcript fixture must be real, saw ${TRANSCRIPT_LINES.length} lines`);
  for (const line of TRANSCRIPT_LINES) assert.ok(JSON.parse(line) !== null, 'each fixture line must be a real record');
  const markers = [TRANSCRIPT_LINES[0].slice(0, 60), TRANSCRIPT_LINES[TRANSCRIPT_LINES.length - 1].slice(30, 90)];

  const store = createEngineeringCaseStore();

  // Transcript-shaped summary payloads are refused before they can be stored.
  throwsInvalid(() => store.ingest(makeDraft({ summary: { transcript: TRANSCRIPT_LINES } })));
  throwsInvalid(() => store.ingest(makeDraft({ summary: { rawTranscript: TRANSCRIPT } })));
  throwsInvalid(() => store.ingest(makeDraft({ summary: { messages: TRANSCRIPT_LINES.map((line) => JSON.parse(line)) } })));
  throwsInvalid(() => store.ingest(makeDraft({ summary: { excerpt: TRANSCRIPT } }))); // over the string bound
  assert.ok(TRANSCRIPT.length > ENGINEERING_CASE_SUMMARY_MAX_CHARS, 'the fixture must exceed the summary bound');

  // The whole-summary bound is enforced even when every field is individually small.
  const wideSummary: Record<string, string> = {};
  for (let index = 0; index < 20; index += 1) wideSummary[`field_${index}`] = 'x'.repeat(300);
  throwsInvalid(() => store.ingest(makeDraft({ summary: wideSummary })));

  // A WHITELIST store: an extra top-level `transcript`/`messages` on the draft is never copied.
  const draftWithPayload = { ...makeDraft(), transcript: TRANSCRIPT, messages: TRANSCRIPT_LINES };
  const stored = store.ingest(draftWithPayload);
  const serialized = JSON.stringify(stored);
  assert.deepEqual(
    Object.keys(stored).sort(),
    ['caseKey', 'evidenceRefs', 'ingestedAt', 'kind', 'observedAt', 'reason', 'sourceFingerprint', 'sourceRefs', 'sourceRevision', 'state', 'summary', 'supersededBy', 'title'],
    'the stored projection must hold exactly the contract fields',
  );
  for (const marker of markers) assert.ok(!serialized.includes(marker), `stored case must not contain transcript text: ${marker.slice(0, 24)}`);
  assert.ok(serialized.length < TRANSCRIPT.length, 'the projection must be smaller than the transcript it references');

  // A transcript may be REFERENCED by address + fingerprint — that is the sanctioned shape.
  const referenced = createEngineeringCaseStore().ingest(
    makeDraft({
      sourceRefs: [
        { kind: 'transcript', ref: 'session:digest-fixture', fingerprint: 'sha256:abc12345' },
        { kind: 'test', ref: TEST_REF, revision: 'r2' },
      ],
    }),
  );
  assert.ok(JSON.stringify(referenced.sourceRefs).includes('session:digest-fixture'));
  for (const marker of markers) assert.ok(!JSON.stringify(referenced).includes(marker), 'a transcript REFERENCE is not a transcript copy');
});
