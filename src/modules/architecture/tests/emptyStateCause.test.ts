import assert from 'node:assert/strict';

import { test } from 'vitest';

import { classifyEmptyStateCause } from '@/modules/architecture/dom/readout/emptyStateCause';
import { ARCHITECTURE_DEFAULT_FILTER } from '@/modules/architecture/dom/readout/elementRelationFilter';

/**
 * The empty state's cause classifier, as a pure function.
 *
 * The load-bearing fixture is the real reading from session
 * `410b3e6b-5316-4796-8cec-60c179a2bbda`: the default element filter removed 107
 * functions (5 of them mentioned by the session), the analysis itself was fine,
 * and the only "unresolved" names were four session-level files unrelated to the
 * kind filter. The old empty state named those files as the reason the canvas was
 * blank, which read as a cache miss. The classifier must say `filter-hidden`, put
 * the hidden-kind reading in `primary`, and keep the four paths in `sessionNote`.
 */
const REAL_SESSION_UNRESOLVED_FILES = [
  'src/modules/i18n/locales/en/chat.json',
  '.worktrees/gap-agy-resident-custom-model-experiment/src/modules/chat/transcript/ProviderSelectionEmptyState.tsx',
  '.worktrees/gap-agy-resident-custom-model-experiment/src/modules/i18n/locales/en/chat.json',
  '.worktrees/.gap-chat-turn-range-assumes-user-row-clientroot-cache/2409230eb3d26bef/src/modules/chat/transcript/ProviderSelectionEmptyState.tsx',
];

/** The real reading, verbatim (drawnEmpty / hasSeeds / granularity / hidden / unresolved). */
const REAL_SESSION_READING = {
  drawnEmpty: true,
  hasSeeds: true,
  granularity: 'entity' as const,
  hidden: {
    byKind: { function: 107 },
    mentionedByKind: { function: 5 },
    byRelation: { call: 54 },
    isolated: 0,
  },
  unresolved: { files: REAL_SESSION_UNRESOLVED_FILES, identifiers: [] as string[] },
};

test('the real default-filter reading is filter-hidden, with the hidden-kind primary', () => {
  const cause = classifyEmptyStateCause(REAL_SESSION_READING);

  assert.equal(cause.kind, 'filter-hidden', 'the hidden functions explain the blank canvas, not the unresolved files');
  assert.equal(
    cause.primary,
    '107 functions (5 mentioned in this session)',
    'primary is the exact hidden-kind reading the readout prints',
  );
  for (const file of REAL_SESSION_UNRESOLVED_FILES) {
    assert.ok(cause.sessionNote.includes(file), `sessionNote must still name ${file}`);
    assert.ok(!(cause.primary ?? '').includes(file), 'the primary cause must not name an unresolved path');
  }
  assert.ok(!cause.sessionNote.includes('analysis cache'), 'the session note is scope-accurate, not a cache-miss claim');
});

test('filter-hidden offers the mentioned and show-all recoveries, but no no-op reset', () => {
  const cause = classifyEmptyStateCause(REAL_SESSION_READING);

  assert.deepEqual(
    cause.actions.map((action) => action.kind),
    ['show-mentioned', 'show-all'],
    'the mention recovery comes first; the default filter makes reset a no-op',
  );
  const mentioned = cause.actions[0];
  assert.equal(mentioned.kind, 'show-mentioned');
  assert.equal(mentioned.kind === 'show-mentioned' ? mentioned.count : -1, 5);
  assert.deepEqual(
    mentioned.kind === 'show-mentioned' ? mentioned.mentionedKinds : [],
    ['function'],
    'the action names exactly the hidden kind the session mentioned',
  );
  assert.equal(
    cause.actions.some((action) => action.kind === 'reset-filters'),
    false,
    'the shipped default filter is already in force: resetting would change nothing',
  );
});

test('an explicit non-default filter adds the reset recovery', () => {
  const cause = classifyEmptyStateCause({
    ...REAL_SESSION_READING,
    filter: { ...ARCHITECTURE_DEFAULT_FILTER, relations: 'call' },
  });
  assert.equal(
    cause.actions.some((action) => action.kind === 'reset-filters'),
    true,
    'a selection that differs from the shipped default is worth resetting',
  );
});

test('nothing hidden but unresolved seeds present falls back to seeds-unresolved', () => {
  const cause = classifyEmptyStateCause({
    drawnEmpty: true,
    hasSeeds: true,
    granularity: 'entity',
    hidden: { byKind: {}, byRelation: {}, isolated: 0 },
    unresolved: { files: REAL_SESSION_UNRESOLVED_FILES, identifiers: [] },
  });
  assert.equal(cause.kind, 'seeds-unresolved');
  assert.ok(!(cause.primary ?? '').includes(REAL_SESSION_UNRESOLVED_FILES[0]), 'paths stay in the session note');
  for (const file of REAL_SESSION_UNRESOLVED_FILES) {
    assert.ok(cause.sessionNote.includes(file), `sessionNote must name ${file}`);
  }
});

test('nothing hidden, no unresolved names, and no seeds is no-seeds', () => {
  const cause = classifyEmptyStateCause({
    drawnEmpty: true,
    hasSeeds: false,
    granularity: 'entity',
    hidden: { byKind: {}, byRelation: {}, isolated: 0 },
    unresolved: { files: [], identifiers: [] },
  });
  assert.equal(cause.kind, 'no-seeds');
  assert.equal(cause.sessionNote, '');
});

test('a relation-only cut is relation-hidden', () => {
  const cause = classifyEmptyStateCause({
    drawnEmpty: true,
    hasSeeds: true,
    granularity: 'entity',
    hidden: { byKind: {}, byRelation: { call: 54 }, isolated: 0 },
    unresolved: { files: [], identifiers: [] },
  });
  assert.equal(cause.kind, 'relation-hidden');
  assert.equal(cause.primary, '54 call relations');
});

test('the file view never prints an entity-kind sentence', () => {
  const cause = classifyEmptyStateCause({
    drawnEmpty: true,
    hasSeeds: true,
    granularity: 'file',
    // A payload that carries a stale kind reading must not be read on the file graph.
    hidden: { byKind: { function: 107 }, mentionedByKind: { function: 5 }, byRelation: {}, isolated: 0 },
    unresolved: { files: [], identifiers: [] },
  });
  assert.notEqual(cause.kind, 'filter-hidden');
  assert.ok(!(cause.primary ?? '').includes('107 functions'), 'a file graph has no element kinds');
  assert.ok(!JSON.stringify(cause).includes('107 functions'));
});

test('an isolated-node cut is isolated-hidden', () => {
  const cause = classifyEmptyStateCause({
    drawnEmpty: true,
    hasSeeds: true,
    granularity: 'file',
    hidden: { byKind: {}, byRelation: {}, isolated: 3 },
    unresolved: { files: [], identifiers: [] },
  });
  assert.equal(cause.kind, 'isolated-hidden');
  assert.equal(cause.primary, '3 isolated nodes');
});
