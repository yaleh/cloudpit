import assert from 'node:assert/strict';

import { test } from 'vitest';

import { OLDER_MESSAGES_PAGE_SIZE, OLDER_PAGE_TOP_EDGE_PX, planOlderPageTopEdge, resolveTranscriptScrollDirection, SESSION_MESSAGES_PAGE_SIZE } from '@/modules/chat-session';

// The direction contract and the page sizes. The trigger itself is pinned by
// `transcriptTopEdgeOlderPagePolicy.test.ts`: this file's old "two screens early"
// assertions were removed together with the `OLDER_PAGE_PREFETCH_VIEWPORTS`
// behavior contract they described, and replaced by the loaded-window top-edge
// policy (a page is asked for only when an upward gesture arrives at the top).

test('the trigger is the loaded window top edge, not a distance measured in screens', () => {
  assert.equal(
    planOlderPageTopEdge({ scrollTop: OLDER_PAGE_TOP_EDGE_PX, armedAtScrollTop: null }),
    'trigger',
    'a report exactly at the edge is a reach for older rows',
  );
  assert.equal(
    planOlderPageTopEdge({ scrollTop: OLDER_PAGE_TOP_EDGE_PX + 1, armedAtScrollTop: null }),
    'release',
    'one pixel above the edge is mid-window, not a read',
  );
  // The same offset answers the same regardless of pane height: this is what the
  // two-screen band changed, and what the top-edge policy pins back down.
  assert.equal(planOlderPageTopEdge({ scrollTop: 900, armedAtScrollTop: null }), 'release');
});

test('a fetch already armed is held until the restore moves the viewport back down', () => {
  const armedAt = 1_600;
  assert.equal(
    planOlderPageTopEdge({ scrollTop: armedAt, armedAtScrollTop: armedAt }),
    'hold',
  );
  assert.equal(
    planOlderPageTopEdge({ scrollTop: armedAt - 400, armedAtScrollTop: armedAt }),
    'hold',
  );
  // The prepend's restore adds the prepended height, so the viewport comes to rest
  // *below* where the fetch was armed — that is the release, and the next gesture
  // up asks again once it reaches the edge.
  assert.equal(
    planOlderPageTopEdge({ scrollTop: armedAt + 3_000, armedAtScrollTop: armedAt }),
    'release',
  );
});

test('an older page is at least the criterion floor and leaves the latest page alone', () => {
  assert.ok(
    OLDER_MESSAGES_PAGE_SIZE >= 50,
    `the older-page size must be at least 50, was ${OLDER_MESSAGES_PAGE_SIZE}`,
  );
  assert.equal(
    SESSION_MESSAGES_PAGE_SIZE,
    20,
    'the latest/first page keeps its own size; AC-110 pins the first screen to it',
  );
});

// One direction contract for every input the pane can reach older history with.
// The signs differ per source — a wheel-up is a negative delta while a finger
// dragged down is a positive translation — so the contract, not each listener,
// is what decides. A downward gesture is `newer` by construction and therefore
// can never request an older page merely because the pane sits near the top.

test('a wheel up is older intent and a wheel down is newer', () => {
  assert.equal(resolveTranscriptScrollDirection({ source: 'wheel', deltaY: -120 }), 'older');
  assert.equal(resolveTranscriptScrollDirection({ source: 'wheel', deltaY: 120 }), 'newer');
  assert.equal(resolveTranscriptScrollDirection({ source: 'wheel', deltaY: 0 }), 'none');
});

test('a finger dragged down pulls older content in, so it is older intent', () => {
  assert.equal(resolveTranscriptScrollDirection({ source: 'touch', deltaY: 60 }), 'older');
  assert.equal(resolveTranscriptScrollDirection({ source: 'touch', deltaY: -60 }), 'newer');
  assert.equal(resolveTranscriptScrollDirection({ source: 'touch', deltaY: 0 }), 'none');
});

test('PageUp and ArrowUp are older intent, PageDown and ArrowDown newer', () => {
  for (const key of ['PageUp', 'ArrowUp', 'Home']) {
    assert.equal(resolveTranscriptScrollDirection({ source: 'key', key }), 'older', key);
  }
  for (const key of ['PageDown', 'ArrowDown', 'End', ' ']) {
    assert.equal(resolveTranscriptScrollDirection({ source: 'key', key }), 'newer', key);
  }
  assert.equal(resolveTranscriptScrollDirection({ source: 'key', key: 'a' }), 'none');
});

test('a scrollbar movement is judged by the offset its report carries', () => {
  assert.equal(
    resolveTranscriptScrollDirection({ source: 'scroll', previousTop: 900, nextTop: 700 }),
    'older',
  );
  assert.equal(
    resolveTranscriptScrollDirection({ source: 'scroll', previousTop: 700, nextTop: 900 }),
    'newer',
  );
  // Within the tolerance is the browser's own sub-pixel drift, not a gesture.
  assert.equal(
    resolveTranscriptScrollDirection({ source: 'scroll', previousTop: 900, nextTop: 899.5, tolerancePx: 1 }),
    'none',
  );
});
