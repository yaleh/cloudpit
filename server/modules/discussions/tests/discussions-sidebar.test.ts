/**
 * Discussion sidebar containment criterion (AC-477).
 *
 * Every leg drives the real server module (`../discussion-sidebar.ts`) over rows
 * shaped like the repository's session rows and records shaped like the discussion
 * store's. What is pinned here:
 *
 *   (a) a discussion is hidden from the ordinary stream until it is opened;
 *   (b) each mainline adds at most ONE collapsed collection, whatever its anchors;
 *   (c) openInMain / returnToLane are idempotent and return the same array on repeat;
 *   (d) an opened discussion appears exactly once, marked read-only, without moving
 *       an ordinary row or changing the ordinary total;
 *   (e) returnToLane retains the record and its history; open/return never touch
 *       readOnly or the active/ended state;
 *   (f) ordinary ordering is newest-first and unaffected by discussion rows;
 *   (g) pagination and counts are computed over ordinary sessions alone — hundreds
 *       of discussions cannot displace them;
 *   (h) negative control: a frontend-only filter (backend still returns the
 *       discussion) trips the containment invariant;
 *   (i) negative control: a return that deletes history trips the retention invariant;
 *   (j) unknown ids and malformed page requests are no-ops / normalised, not throws.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/discussions/tests/discussions-sidebar.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_SESSION_PAGE_LIMIT,
  discussionSessionIds,
  isDiscussionSession,
  listDiscussionsForSource,
  listRegularSessions,
  openInMain,
  resolveDiscussionSidebar,
  returnToLane,
  setSidebarVisible,
  type DiscussionSidebarRecord,
} from '../discussion-sidebar.js';

type Row = { id: string; updatedAt: number; name: string };

function session(id: string, updatedAt: number): Row {
  return { id, updatedAt, name: id };
}

type RecordInput = {
  id: string;
  sourceSessionId: string;
  anchorId: string;
  sessionId: string;
  readOnly?: boolean;
  active?: boolean;
  sidebarVisible?: boolean;
  updatedAt?: number;
};

function discussion(input: RecordInput): DiscussionSidebarRecord {
  return {
    id: input.id,
    sourceSessionId: input.sourceSessionId,
    anchorId: input.anchorId,
    sessionId: input.sessionId,
    readOnly: input.readOnly ?? true,
    active: input.active ?? true,
    sidebarVisible: input.sidebarVisible ?? false,
    updatedAt: input.updatedAt ?? 0,
  };
}

/** Every id the backend would return as a regular session item (ordinary + opened). */
function regularSessionIds<T extends Row>(
  view: ReturnType<typeof resolveDiscussionSidebar<T>>,
): string[] {
  return [
    ...view.ordinary.sessions.map((row) => row.id),
    ...view.openedDiscussions.map((item) => item.sessionId),
  ];
}

function assertNoHiddenDiscussions(violations: readonly string[]): void {
  assert.deepEqual(
    violations,
    [],
    `a hidden discussion leaked into the backend session list: ${violations.join(', ')}`,
  );
}

function assertHistoryRetained(violations: readonly string[]): void {
  assert.deepEqual(violations, [], `a discussion's history was deleted: ${violations.join(', ')}`);
}

/** The containment invariant, run against a production-shaped reading and a bad arm. */
function containmentViolations(
  regularIds: readonly string[],
  records: readonly DiscussionSidebarRecord[],
): string[] {
  const hidden = new Set(records.filter((record) => !record.sidebarVisible).map((record) => record.sessionId));
  return regularIds.filter((id) => hidden.has(id));
}

/** The retention invariant: a record that should still exist must still exist. */
function retentionViolations(records: readonly DiscussionSidebarRecord[], discussionId: string): string[] {
  return records.some((record) => record.id === discussionId)
    ? []
    : [`record ${discussionId} is gone`];
}

test('(a) a discussion is hidden from the ordinary stream until it is opened', () => {
  const sessions = [session('main-1', 300), session('disc-1', 200), session('main-2', 100), session('disc-2', 50)];
  const records = [
    discussion({ id: 'r-1', sourceSessionId: 'main-1', anchorId: 'a-1', sessionId: 'disc-1', updatedAt: 200 }),
    discussion({ id: 'r-2', sourceSessionId: 'main-2', anchorId: 'a-2', sessionId: 'disc-2', updatedAt: 50 }),
  ];

  const view = resolveDiscussionSidebar(sessions, records);

  assert.deepEqual(view.ordinary.sessions.map((row) => row.id), ['main-1', 'main-2'], 'only ordinary sessions');
  assert.equal(view.ordinary.total, 2);
  assert.deepEqual(view.openedDiscussions, [], 'nothing is opened by default');
  assert.equal(view.counts.ordinarySessions, 2);
  assert.equal(view.counts.discussions, 2);
  assert.equal(view.counts.openedDiscussions, 0);
  assert.deepEqual(
    [...discussionSessionIds(records)].sort(),
    ['disc-1', 'disc-2'],
    'the module knows both discussion sessions',
  );
  assert.equal(isDiscussionSession('disc-1', records), true);
  assert.equal(isDiscussionSession('main-1', records), false);
});

test('(b) one collapsible collection per mainline, whatever the anchors or discussion count', () => {
  const sessions = [
    session('main-a', 900),
    session('disc-a1', 800),
    session('disc-a2', 700),
    session('disc-a3', 600),
    session('main-b', 500),
    session('disc-b1', 400),
  ];
  const records = [
    discussion({ id: 'r-a1', sourceSessionId: 'main-a', anchorId: 'anchor-1', sessionId: 'disc-a1', updatedAt: 800 }),
    discussion({ id: 'r-a2', sourceSessionId: 'main-a', anchorId: 'anchor-1', sessionId: 'disc-a2', updatedAt: 700 }),
    discussion({ id: 'r-a3', sourceSessionId: 'main-a', anchorId: 'anchor-2', sessionId: 'disc-a3', updatedAt: 600 }),
    discussion({ id: 'r-b1', sourceSessionId: 'main-b', anchorId: 'anchor-3', sessionId: 'disc-b1', updatedAt: 400 }),
  ];

  const view = resolveDiscussionSidebar(sessions, records);

  assert.equal(view.collections.length, 2, 'exactly one collection per mainline');
  const mainA = view.collections.find((collection) => collection.sourceSessionId === 'main-a');
  assert.ok(mainA, 'main-a has a collection');
  assert.equal(mainA.collapsed, true, 'the collection starts collapsed');
  assert.deepEqual(mainA.anchors, ['anchor-1', 'anchor-2'], 'distinct anchors, newest first');
  assert.deepEqual(
    mainA.discussions.map((item) => item.discussionId),
    ['r-a1', 'r-a2', 'r-a3'],
    'every discussion of the mainline, including two that share an anchor',
  );
  assert.equal(mainA.discussions.length, 3);
});

test('(c) openInMain / returnToLane are idempotent and repeat returns the same array', () => {
  const records = [
    discussion({ id: 'r-1', sourceSessionId: 'main-1', anchorId: 'a-1', sessionId: 'disc-1', updatedAt: 10 }),
  ];

  const opened = openInMain(records, 'r-1');
  assert.equal(opened.changed, true);
  assert.equal(opened.records[0]?.sidebarVisible, true);

  const openedAgain = openInMain(opened.records, 'r-1');
  assert.equal(openedAgain.changed, false, 'opening an already-open discussion is a no-op');
  assert.strictEqual(openedAgain.records, opened.records, 'the repeat does not rebuild the records');
  assert.deepEqual(openedAgain.records, opened.records);

  const returned = returnToLane(openedAgain.records, 'r-1');
  assert.equal(returned.changed, true);
  assert.equal(returned.records[0]?.sidebarVisible, false);

  const returnedAgain = returnToLane(returned.records, 'r-1');
  assert.equal(returnedAgain.changed, false);
  assert.strictEqual(returnedAgain.records, returned.records, 'the repeat does not rebuild the records');
  assert.deepEqual(returnedAgain.records, records, 'open then return round-trips the record');
});

test('(d) an opened discussion appears exactly once, read-only, without crowding the ordinary page', () => {
  const sessions = [session('main-1', 300), session('disc-1', 200), session('main-2', 100)];
  const records = [
    discussion({ id: 'r-1', sourceSessionId: 'main-1', anchorId: 'a-1', sessionId: 'disc-1', updatedAt: 200 }),
  ];
  const before = resolveDiscussionSidebar(sessions, records);

  const view = resolveDiscussionSidebar(sessions, openInMain(records, 'r-1').records, { offset: 0, limit: 10 });

  assert.deepEqual(view.ordinary.sessions, before.ordinary.sessions, 'the ordinary page is unchanged');
  assert.equal(view.ordinary.total, before.ordinary.total);
  assert.equal(view.counts.ordinarySessions, before.counts.ordinarySessions);

  assert.equal(view.openedDiscussions.length, 1);
  const item = view.openedDiscussions[0];
  assert.ok(item);
  assert.equal(item.discussionId, 'r-1');
  assert.equal(item.sessionId, 'disc-1');
  assert.equal(item.readOnly, true, 'the opened item carries the read-only marker');
  assert.equal(view.counts.openedDiscussions, 1);

  const occurrences = regularSessionIds(view).filter((id) => id === 'disc-1');
  assert.equal(occurrences.length, 1, 'the discussion appears exactly once across ordinary + opened');
});

test('(e) returnToLane keeps the record and history; open/return never touch readOnly or active', () => {
  const recordWithHistory = {
    ...discussion({ id: 'r-1', sourceSessionId: 'main-1', anchorId: 'a-1', sessionId: 'disc-1', updatedAt: 10 }),
    history: ['msg-1', 'msg-2'],
    endedAt: 1234,
  } satisfies DiscussionSidebarRecord & { history: string[]; endedAt: number };
  const records: readonly DiscussionSidebarRecord[] = [recordWithHistory];

  const opened = openInMain(records, 'r-1');
  const openedRecord = opened.records[0] as (DiscussionSidebarRecord & { history: string[]; endedAt: number });
  assert.deepEqual(openedRecord.history, ['msg-1', 'msg-2'], 'opening keeps the history');
  assert.equal(openedRecord.endedAt, 1234, 'opening keeps the ended timestamp');
  assert.equal(openedRecord.readOnly, true);
  assert.equal(openedRecord.active, true);

  const returned = returnToLane(opened.records, 'r-1');
  const returnedRecord = returned.records[0] as (DiscussionSidebarRecord & { history: string[]; endedAt: number });
  assert.deepEqual(returnedRecord.history, ['msg-1', 'msg-2'], 'returning keeps the history');
  assert.equal(returnedRecord.readOnly, true, 'returning does not grant write access');
  assert.equal(returnedRecord.active, true, 'returning does not end the discussion');
  assert.equal(returned.records.length, 1, 'the record is retained, not deleted');

  assert.deepEqual(
    listDiscussionsForSource(returned.records, 'main-1').map((item) => item.discussionId),
    ['r-1'],
    'the history view still lists the returned discussion',
  );
  const view = resolveDiscussionSidebar([session('main-1', 300), session('disc-1', 200)], returned.records);
  assert.equal(view.collections.length, 1);
  assert.deepEqual(view.collections[0]?.discussions.map((item) => item.discussionId), ['r-1']);
});

test('(e2) ended/active is decoupled from sidebar visibility', () => {
  const sessions = [session('main-1', 300), session('disc-live', 200), session('disc-ended', 100)];
  const records = [
    discussion({ id: 'r-live', sourceSessionId: 'main-1', anchorId: 'a-1', sessionId: 'disc-live', updatedAt: 200 }),
    discussion({
      id: 'r-ended',
      sourceSessionId: 'main-1',
      anchorId: 'a-2',
      sessionId: 'disc-ended',
      active: false,
      sidebarVisible: true,
      updatedAt: 100,
    }),
  ];

  const view = resolveDiscussionSidebar(sessions, records);
  assert.deepEqual(
    view.openedDiscussions.map((item) => item.discussionId),
    ['r-ended'],
    'an ended discussion stays visible where it already was',
  );
  assert.equal(view.openedDiscussions[0]?.active, false);

  const endedThenOpened = openInMain(records, 'r-ended');
  assert.equal(endedThenOpened.changed, false, 'already open');
  const endedClosed = returnToLane(records, 'r-ended');
  assert.equal(endedClosed.records.find((record) => record.id === 'r-ended')?.active, false, 'closing keeps it ended');
  assert.equal(endedClosed.records.find((record) => record.id === 'r-ended')?.sidebarVisible, false);

  const openedLive = openInMain(records, 'r-live');
  assert.equal(openedLive.records.find((record) => record.id === 'r-live')?.active, true, 'opening does not resume');
});

test('(f) ordinary ordering is newest-first, deterministic on ties, and unaffected by discussion rows', () => {
  const ordinary = [session('s-mid', 200), session('s-new', 300), session('s-old', 100), session('s-tie', 200)];
  const records = [
    discussion({ id: 'r-1', sourceSessionId: 's-mid', anchorId: 'a-1', sessionId: 'disc-1', updatedAt: 900 }),
  ];
  const plain = listRegularSessions(ordinary, []);
  const withDiscussions = listRegularSessions([...ordinary, session('disc-1', 900)], records);

  assert.deepEqual(plain.map((row) => row.id), ['s-new', 's-mid', 's-tie', 's-old']);
  assert.deepEqual(withDiscussions.map((row) => row.id), plain.map((row) => row.id), 'discussion rows do not reorder');
});

test('(g) hundreds of discussions never displace ordinary pagination or counts', () => {
  const ordinary = Array.from({ length: 40 }, (_, index) => session(`s-${index}`, 10_000 - index));
  const discussionRows = Array.from({ length: 200 }, (_, index) => session(`disc-${index}`, 50_000 + index));
  const records = Array.from({ length: 200 }, (_, index) =>
    discussion({
      id: `r-${index}`,
      sourceSessionId: 'main',
      anchorId: `anchor-${index % 7}`,
      sessionId: `disc-${index}`,
      active: index % 3 !== 0,
      sidebarVisible: index % 2 === 0,
      updatedAt: 50_000 + index,
    }),
  );

  const control = resolveDiscussionSidebar(ordinary, [], { offset: 0, limit: 10 });
  const crowded = resolveDiscussionSidebar([...ordinary, ...discussionRows], records, { offset: 0, limit: 10 });

  assert.deepEqual(crowded.ordinary.sessions, control.ordinary.sessions, 'page 1 is the same 10 ordinary sessions');
  assert.deepEqual(crowded.ordinary.sessions.map((row) => row.id), ordinary.slice(0, 10).map((row) => row.id));
  assert.equal(crowded.ordinary.total, control.ordinary.total);
  assert.equal(crowded.ordinary.total, 40);
  assert.equal(crowded.counts.ordinarySessions, 40);
  assert.equal(crowded.counts.discussions, 200);
  assert.equal(crowded.counts.openedDiscussions, 100);
  assert.equal(crowded.ordinary.nextOffset, 10);
  assert.equal(crowded.ordinary.hasMore, true);

  assert.equal(crowded.collections.length, 1, 'all 200 discussions belong to one mainline collection');

  const lastPage = resolveDiscussionSidebar([...ordinary, ...discussionRows], records, { offset: 30, limit: 10 });
  assert.deepEqual(lastPage.ordinary.sessions.map((row) => row.id), ordinary.slice(30, 40).map((row) => row.id));
  assert.equal(lastPage.ordinary.hasMore, false);
  assert.equal(lastPage.ordinary.nextOffset, null);

  for (const offset of [0, 10, 20, 30]) {
    const page = resolveDiscussionSidebar([...ordinary, ...discussionRows], records, { offset, limit: 10 });
    assert.equal(
      page.ordinary.sessions.some((row) => row.id.startsWith('disc-')),
      false,
      `no discussion row on ordinary page offset=${offset}`,
    );
  }

  const extraRecords = Array.from({ length: 200 }, (_, index) =>
    discussion({
      id: `r-extra-${index}`,
      sourceSessionId: 'main',
      anchorId: `anchor-${index % 5}`,
      sessionId: `disc-extra-${index}`,
      sidebarVisible: true,
      updatedAt: 60_000 + index,
    }),
  );
  const extraRows = Array.from({ length: 200 }, (_, index) => session(`disc-extra-${index}`, 60_000 + index));
  const doubled = resolveDiscussionSidebar(
    [...ordinary, ...discussionRows, ...extraRows],
    [...records, ...extraRecords],
    { offset: 0, limit: 10 },
  );
  assert.deepEqual(doubled.ordinary.sessions, control.ordinary.sessions, 'more discussions still do not move ordinary page 1');
  assert.equal(doubled.ordinary.total, 40, 'the ordinary total is invariant');
  assert.equal(doubled.counts.discussions, 400);
});

test('(h) negative control: frontend-only filtering leaves the discussion in the backend list', () => {
  const sessions = [session('main-1', 300), session('disc-1', 200), session('main-2', 100)];
  const records = [
    discussion({ id: 'r-1', sourceSessionId: 'main-1', anchorId: 'a-1', sessionId: 'disc-1', updatedAt: 200 }),
  ];
  const view = resolveDiscussionSidebar(sessions, records);

  const queryLayerViolations = containmentViolations(regularSessionIds(view), records);
  assertNoHiddenDiscussions(queryLayerViolations);

  // The bad arm: the backend returns every row and the frontend hides the
  // discussion after the fact. The same invariant must reject it.
  const frontendOnlyBackendList = sessions.map((row) => row.id);
  const frontendOnlyViolations = containmentViolations(frontendOnlyBackendList, records);
  assert.notDeepEqual(frontendOnlyViolations, [], 'the bad arm must actually leak');
  assert.throws(
    () => assertNoHiddenDiscussions(frontendOnlyViolations),
    /leaked into the backend session list/,
    'the containment invariant is what reds this arm',
  );

  console.log(
    `[ac3-arm-a] frontend-only violations=${JSON.stringify(frontendOnlyViolations)} (non-empty ⇒ red); ` +
      `query-layer violations=${JSON.stringify(queryLayerViolations)} (empty ⇒ green)`,
  );
});

test('(i) negative control: a return that deletes history trips the retention invariant', () => {
  const records = [
    discussion({ id: 'r-1', sourceSessionId: 'main-1', anchorId: 'a-1', sessionId: 'disc-1', updatedAt: 10 }),
  ];
  const returned = returnToLane(records, 'r-1');
  const realViolations = retentionViolations(returned.records, 'r-1');
  assertHistoryRetained(realViolations);

  // The bad arm: returning the discussion removes the record (history lost).
  const destructiveReturn = (rows: readonly DiscussionSidebarRecord[], id: string) =>
    rows.filter((record) => record.id !== id);
  const destructiveViolations = retentionViolations(destructiveReturn(returned.records, 'r-1'), 'r-1');
  assert.notDeepEqual(destructiveViolations, [], 'the bad arm must actually delete');
  assert.throws(
    () => assertHistoryRetained(destructiveViolations),
    /history was deleted/,
    'the retention invariant is what reds this arm',
  );

  console.log(
    `[ac3-arm-b] destructive-return violations=${JSON.stringify(destructiveViolations)} (non-empty ⇒ red); ` +
      `real-return violations=${JSON.stringify(realViolations)} (empty ⇒ green)`,
  );
});

test('(j) unknown ids are no-ops and malformed page requests are normalised', () => {
  const records = [
    discussion({ id: 'r-1', sourceSessionId: 'main-1', anchorId: 'a-1', sessionId: 'disc-1', updatedAt: 10 }),
  ];
  const unknownOpen = openInMain(records, 'does-not-exist');
  assert.equal(unknownOpen.changed, false);
  assert.strictEqual(unknownOpen.records, records);
  const unknownReturn = returnToLane(records, 'does-not-exist');
  assert.equal(unknownReturn.changed, false);
  assert.strictEqual(unknownReturn.records, records);

  const explicit = setSidebarVisible(records, 'r-1', true);
  assert.equal(explicit.changed, true);
  assert.equal(explicit.records[0]?.sidebarVisible, true);

  const sessions = [session('s-1', 10), session('s-2', 20)];
  const negative = resolveDiscussionSidebar(sessions, [], { offset: -5, limit: 0 });
  assert.equal(negative.ordinary.offset, 0);
  assert.equal(negative.ordinary.limit, DEFAULT_SESSION_PAGE_LIMIT);
  assert.equal(negative.ordinary.sessions.length, 2);

  const fractional = resolveDiscussionSidebar(sessions, [], { offset: 1.9, limit: 1.1 });
  assert.equal(fractional.ordinary.offset, 1);
  assert.equal(fractional.ordinary.limit, 1);
  assert.equal(fractional.ordinary.sessions.length, 1);
});
