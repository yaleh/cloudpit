/**
 * Discussion records & lifecycle criterion.
 *
 * The discussion lane's durable identity and state are driven over the REAL file store in a
 * temporary directory; nothing here stubs persistence, because "the record is still readable
 * after ending" is exactly what the DoD asks for. The legs cover:
 *
 *   (a) one main line with several anchors, and several discussions on one anchor, each
 *       distinguishable by id/anchor/fork session;
 *   (b) persistence — a fresh store over the same directory reads the same records;
 *   (c) end changes only the active state (history/read-only/visibility untouched) and
 *       continue resumes the SAME discussion context;
 *   (d) open/return change only visibility, are reversible and idempotent, and are decoupled
 *       from the lifecycle;
 *   (e) negative controls — an end implemented as deletion, and a return that clears the
 *       read-only identity, each red the invariant the positive arm passes. Both arms are
 *       recorded as diagnostics.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/discussions/tests/discussions-records-lifecycle.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import {
  continueDiscussion,
  endDiscussion,
  openInMain,
  returnToLane,
} from '../discussion-lifecycle.js';
import {
  createFileDiscussionRecordStore,
  type DiscussionRecord,
  type DiscussionRecordStore,
} from '../discussion-records.js';

const MAIN_A = 'main-session-a';
const MAIN_B = 'main-session-b';
const ANCHOR_1 = 'anchor-message-1';
const ANCHOR_2 = 'anchor-message-2';

function makeDirectory(t: TestContext): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'discussion-records-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Positive arm of the negative controls: the properties that must hold for a real record. */
function assertHistoryPreserved(store: DiscussionRecordStore, seeded: DiscussionRecord): void {
  const record = store.get(seeded.id);
  assert.ok(
    record,
    `the discussion ${seeded.id} must still be readable after ending; ending is a state change, not a deletion`,
  );
  assert.equal(record.sourceSessionId, seeded.sourceSessionId, 'the source session is unchanged');
  assert.equal(record.anchorId, seeded.anchorId, 'the original anchor is unchanged');
  assert.equal(record.forkSessionId, seeded.forkSessionId, 'the discussion session is unchanged');
  assert.equal(record.createdAt, seeded.createdAt, 'the record history is unchanged');
  assert.equal(record.readOnly, true, 'the discussion must stay read-only through every lifecycle change');
  assert.equal(record.lifecycle, 'ended');
  assert.ok(record.endedAt, 'an ended discussion records when it ended');
}

function assertReadOnlyPreserved(store: DiscussionRecordStore, seeded: DiscussionRecord): void {
  const record = store.get(seeded.id);
  assert.ok(record, 'returning to the lane must not delete the discussion');
  assert.equal(record.readOnly, true, 'opening/returning must not change the read-only identity');
  assert.equal(record.lifecycle, seeded.lifecycle, 'visibility changes must not touch the lifecycle');
  assert.equal(record.sourceSessionId, seeded.sourceSessionId, 'the source session is unchanged');
  assert.equal(record.anchorId, seeded.anchorId, 'the original anchor is unchanged');
  assert.equal(record.forkSessionId, seeded.forkSessionId, 'the discussion session is unchanged');
}

/**
 * A store wrapper that models "the bad implementation of end deleted the record": after
 * `deleteRecord`, every read hides the id. The real store is untouched underneath, so the
 * wrapper only exists to prove the invariant is not vacuous.
 */
function deletingStore(store: DiscussionRecordStore): {
  store: DiscussionRecordStore;
  deleteRecord: (id: string) => void;
} {
  const deleted = new Set<string>();
  return {
    store: {
      create: (input) => store.create(input),
      get: (id) => (deleted.has(id) ? undefined : store.get(id)),
      listBySourceSession: (id) => store.listBySourceSession(id).filter((record) => !deleted.has(record.id)),
      listByAnchor: (sessionId, anchorId) =>
        store.listByAnchor(sessionId, anchorId).filter((record) => !deleted.has(record.id)),
      listAll: () => store.listAll().filter((record) => !deleted.has(record.id)),
      patchState: (id, patch) => store.patchState(id, patch),
    },
    deleteRecord: (id) => {
      deleted.add(id);
    },
  };
}

type WideReadOnly = Omit<DiscussionRecord, 'readOnly'> & { readOnly: boolean };

/**
 * A store wrapper that models "the bad implementation of return cleared read-only": after
 * `dropReadOnly`, reads of that record report `readOnly: false`. `DiscussionRecord` is
 * assignable to the wider shape, so the assertion below is a narrowing, not an `any` escape.
 */
function readOnlyDroppingStore(store: DiscussionRecordStore): {
  store: DiscussionRecordStore;
  dropReadOnly: (id: string) => void;
} {
  const dropped = new Set<string>();
  const widen = (record: DiscussionRecord): DiscussionRecord => {
    if (!dropped.has(record.id)) return record;
    const lying: WideReadOnly = { ...record, readOnly: false };
    return lying as DiscussionRecord;
  };
  return {
    store: {
      create: (input) => store.create(input),
      get: (id) => {
        const record = store.get(id);
        return record === undefined ? undefined : widen(record);
      },
      listBySourceSession: (id) => store.listBySourceSession(id).map(widen),
      listByAnchor: (sessionId, anchorId) => store.listByAnchor(sessionId, anchorId).map(widen),
      listAll: () => store.listAll().map(widen),
      patchState: (id, patch) => widen(store.patchState(id, patch)),
    },
    dropReadOnly: (id) => {
      dropped.add(id);
    },
  };
}

test('AC2: one main line carries several anchors and several discussions per anchor, each distinguishable', (t) => {
  const store = createFileDiscussionRecordStore({ directory: makeDirectory(t) });

  const firstOnAnchorOne = store.create({
    sourceSessionId: MAIN_A,
    anchorId: ANCHOR_1,
    forkSessionId: 'fork-a',
    id: 'disc-a',
  });
  const onAnchorTwo = store.create({
    sourceSessionId: MAIN_A,
    anchorId: ANCHOR_2,
    forkSessionId: 'fork-b',
    id: 'disc-b',
  });
  const secondOnAnchorOne = store.create({
    sourceSessionId: MAIN_A,
    anchorId: ANCHOR_1,
    forkSessionId: 'fork-c',
    id: 'disc-c',
  });
  const otherMainLine = store.create({
    sourceSessionId: MAIN_B,
    anchorId: ANCHOR_1,
    forkSessionId: 'fork-d',
    id: 'disc-d',
  });

  assert.equal(
    new Set([firstOnAnchorOne.id, onAnchorTwo.id, secondOnAnchorOne.id, otherMainLine.id]).size,
    4,
    'each discussion has its own id',
  );
  assert.deepEqual(
    store.listBySourceSession(MAIN_A).map((record) => record.id),
    ['disc-a', 'disc-b', 'disc-c'],
    'the main line lists all three of its discussions',
  );
  assert.deepEqual(
    store.listByAnchor(MAIN_A, ANCHOR_1).map((record) => record.id),
    ['disc-a', 'disc-c'],
    'one anchor carries two discussions that do not overwrite each other',
  );
  assert.deepEqual(
    store.listByAnchor(MAIN_A, ANCHOR_2).map((record) => record.id),
    ['disc-b'],
    'a second anchor is separate from the first',
  );
  assert.deepEqual(
    store.listByAnchor(MAIN_B, ANCHOR_1).map((record) => record.id),
    ['disc-d'],
    'the same anchor id under another source session is a different lane',
  );

  const record = store.get(firstOnAnchorOne.id);
  assert.ok(record);
  assert.equal(record.sourceSessionId, MAIN_A);
  assert.equal(record.anchorId, ANCHOR_1);
  assert.equal(record.forkSessionId, 'fork-a');
  assert.equal(record.readOnly, true);
  assert.equal(record.lifecycle, 'active');
  assert.equal(record.endedAt, null);
  assert.equal(record.sidebarVisible, false, 'discussions start hidden in the sidebar');
});

test('DoD: records persist and read back from a fresh store instance', (t) => {
  const directory = makeDirectory(t);
  const first = createFileDiscussionRecordStore({ directory });
  const ended = first.create({ sourceSessionId: MAIN_A, anchorId: ANCHOR_1, forkSessionId: 'fork-a', id: 'disc-a' });
  const opened = first.create({ sourceSessionId: MAIN_B, anchorId: ANCHOR_2, forkSessionId: 'fork-b', id: 'disc-b' });

  endDiscussion(first, ended.id, { now: () => '2026-11-29T01:00:00.000Z' });
  openInMain(first, opened.id);

  const reopened = createFileDiscussionRecordStore({ directory });
  assert.deepEqual(reopened.listAll(), first.listAll(), 'the reopened store reads the same records');
  assert.equal(reopened.get(ended.id)?.lifecycle, 'ended');
  assert.equal(reopened.get(ended.id)?.endedAt, '2026-11-29T01:00:00.000Z');
  assert.equal(reopened.get(opened.id)?.sidebarVisible, true);
});

test('AC2 lifecycle: ending changes only the active state (history stays), continuing resumes the same context', (t) => {
  const directory = makeDirectory(t);
  const store = createFileDiscussionRecordStore({ directory });
  const subject = store.create({ sourceSessionId: MAIN_A, anchorId: ANCHOR_1, forkSessionId: 'fork-a', id: 'disc-a' });
  const sibling = store.create({ sourceSessionId: MAIN_A, anchorId: ANCHOR_2, forkSessionId: 'fork-b', id: 'disc-b' });

  const ended = endDiscussion(store, subject.id, { now: () => '2026-11-29T12:00:00.000Z' });
  assert.equal(ended.lifecycle, 'ended');
  assert.equal(ended.endedAt, '2026-11-29T12:00:00.000Z');
  assert.equal(ended.sourceSessionId, subject.sourceSessionId);
  assert.equal(ended.anchorId, subject.anchorId);
  assert.equal(ended.forkSessionId, subject.forkSessionId);
  assert.equal(ended.createdAt, subject.createdAt);
  assert.equal(ended.readOnly, true, 'ending does not make the discussion writable');
  assert.equal(ended.sidebarVisible, false, 'ending does not change sidebar visibility');

  // The history is still there: the record is readable and still listed under its anchor.
  assert.ok(store.get(subject.id), 'an ended discussion remains readable');
  assert.deepEqual(store.listByAnchor(MAIN_A, ANCHOR_1).map((record) => record.id), ['disc-a']);
  // A different discussion is untouched.
  assert.equal(store.get(sibling.id)?.lifecycle, 'active');

  // Idempotent: a second end keeps the first end time.
  const endedAgain = endDiscussion(store, subject.id, { now: () => '2026-11-30T00:00:00.000Z' });
  assert.equal(endedAgain.endedAt, '2026-11-29T12:00:00.000Z');

  // Ended state survives a restart.
  assert.equal(createFileDiscussionRecordStore({ directory }).get(subject.id)?.lifecycle, 'ended');

  const continued = continueDiscussion(store, subject.id);
  assert.equal(continued.lifecycle, 'active');
  assert.equal(continued.endedAt, null, 'continuing clears the ended marker');
  assert.equal(continued.id, subject.id, 'continuing reuses the same discussion');
  assert.equal(continued.sourceSessionId, MAIN_A);
  assert.equal(continued.anchorId, ANCHOR_1);
  assert.equal(continued.forkSessionId, 'fork-a', 'continuing resumes the original discussion session');
  assert.equal(continued.readOnly, true);

  // Idempotent double continue.
  assert.equal(continueDiscussion(store, subject.id).lifecycle, 'active');
  const afterContinue = createFileDiscussionRecordStore({ directory }).get(subject.id);
  assert.equal(afterContinue?.lifecycle, 'active');
  assert.equal(afterContinue?.endedAt, null);
});

test('AC2 visibility: open/return are reversible, idempotent and decoupled from lifecycle and read-only', (t) => {
  const directory = makeDirectory(t);
  const store = createFileDiscussionRecordStore({ directory });
  const subject = store.create({ sourceSessionId: MAIN_A, anchorId: ANCHOR_1, forkSessionId: 'fork-c', id: 'disc-c' });
  assert.equal(subject.sidebarVisible, false, 'a new discussion is hidden by default');

  const opened = openInMain(store, subject.id);
  assert.equal(opened.sidebarVisible, true);
  assert.equal(opened.lifecycle, 'active', 'opening does not change the lifecycle');
  assert.equal(opened.readOnly, true);
  assert.equal(
    store.listBySourceSession(MAIN_A).filter((record) => record.id === subject.id).length,
    1,
    'opening shows the existing record; it does not duplicate it',
  );
  assert.equal(openInMain(store, subject.id).sidebarVisible, true, 'opening twice is idempotent');

  // Ending while open changes only the lifecycle: visibility is independent of active state.
  const endedWhileOpen = endDiscussion(store, subject.id, { now: () => '2026-11-29T13:00:00.000Z' });
  assert.equal(endedWhileOpen.lifecycle, 'ended');
  assert.equal(endedWhileOpen.sidebarVisible, true);
  assert.equal(endedWhileOpen.readOnly, true);

  const returned = returnToLane(store, subject.id);
  assert.equal(returned.sidebarVisible, false);
  assert.equal(returned.lifecycle, 'ended', 'returning does not change the lifecycle');
  assert.equal(returned.readOnly, true, 'returning does not change the read-only identity');
  assert.ok(store.get(subject.id), 'returning does not delete the discussion');
  assert.equal(returnToLane(store, subject.id).sidebarVisible, false, 'returning twice is idempotent');

  // Continuing a returned discussion leaves it hidden but active.
  const continued = continueDiscussion(store, subject.id);
  assert.equal(continued.lifecycle, 'active');
  assert.equal(continued.sidebarVisible, false);

  const reopened = createFileDiscussionRecordStore({ directory }).get(subject.id);
  assert.equal(reopened?.lifecycle, 'active');
  assert.equal(reopened?.sidebarVisible, false);
});

test('AC3 negative control: implementing end as deletion reds the history-preservation invariant', (t) => {
  // Positive arm: the real end keeps the record readable, read-only and addressable.
  const real = createFileDiscussionRecordStore({ directory: makeDirectory(t) });
  const positive = real.create({ sourceSessionId: MAIN_A, anchorId: ANCHOR_1, forkSessionId: 'fork-p', id: 'disc-p' });
  endDiscussion(real, positive.id, { now: () => '2026-11-29T14:00:00.000Z' });
  assert.doesNotThrow(() => assertHistoryPreserved(real, positive), 'positive arm: a real end preserves history');
  t.diagnostic('positive arm: endDiscussion keeps the record readable, read-only and anchored');

  // Negative arm: the same invariant, evaluated over the deleting implementation, must red.
  const mutantReal = createFileDiscussionRecordStore({ directory: makeDirectory(t) });
  const doomed = mutantReal.create({ sourceSessionId: MAIN_A, anchorId: ANCHOR_2, forkSessionId: 'fork-d', id: 'disc-d' });
  const mutant = deletingStore(mutantReal);
  endDiscussion(mutantReal, doomed.id, { now: () => '2026-11-29T14:00:00.000Z' });
  mutant.deleteRecord(doomed.id);
  assert.throws(
    () => assertHistoryPreserved(mutant.store, doomed),
    /must still be readable/,
    'the negative control must be red: an end implemented as deletion loses the history',
  );
  t.diagnostic('negative arm: an end implemented as deletion fails the same invariant');
});

test('AC3 negative control: a return that clears read-only reds the read-only invariant', (t) => {
  // Positive arm: the real open/return leave read-only, lifecycle and anchors intact.
  const real = createFileDiscussionRecordStore({ directory: makeDirectory(t) });
  const positive = real.create({ sourceSessionId: MAIN_A, anchorId: ANCHOR_1, forkSessionId: 'fork-q', id: 'disc-q' });
  openInMain(real, positive.id);
  returnToLane(real, positive.id);
  assert.doesNotThrow(() => assertReadOnlyPreserved(real, positive), 'positive arm: return keeps read-only');
  t.diagnostic('positive arm: openInMain/returnToLane keep read-only, lifecycle and anchors');

  // Negative arm: the same invariant, evaluated over the read-only-dropping implementation, must red.
  const mutantReal = createFileDiscussionRecordStore({ directory: makeDirectory(t) });
  const doomed = mutantReal.create({ sourceSessionId: MAIN_A, anchorId: ANCHOR_2, forkSessionId: 'fork-r', id: 'disc-r' });
  const mutant = readOnlyDroppingStore(mutantReal);
  openInMain(mutantReal, doomed.id);
  returnToLane(mutantReal, doomed.id);
  mutant.dropReadOnly(doomed.id);
  assert.throws(
    () => assertReadOnlyPreserved(mutant.store, doomed),
    /read-only/,
    'the negative control must be red: a return that clears read-only is not allowed',
  );
  t.diagnostic('negative arm: a return that clears read-only fails the same invariant');
});
