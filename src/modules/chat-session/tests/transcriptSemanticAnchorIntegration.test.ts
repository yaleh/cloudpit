import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useTranscriptScrollController } from '@/modules/chat-session/scroll/useTranscriptScrollController';
import {
  captureTranscriptSemanticAnchor,
  resolveTranscriptSemanticAnchor,
} from '@/modules/chat-session/scroll/transcriptSemanticAnchor';
import {
  UNRESOLVED_ANCHOR_WAIT_FRAMES,
} from '@/modules/chat-session/scroll/transcriptRestoreAnchor';

/**
 * Semantic-anchor integration contract (GOAL-069 / AC-545).
 *
 * The pane is held by one canonical identity — a stable projected row id, or a
 * WorkSegment member id resolved through the CURRENT member-to-group mapping —
 * at one pane-relative coordinate. The cases below drive every non-explicit
 * change the contract names (prepend, late row geometry, WorkSegment regroup,
 * lazy remount, tab reactivation, session takeover, stale completion) and the
 * two authorization facts they depend on:
 *
 *   - a data commit may be valid for the session slot while the viewport token
 *     that captured the old reading position is stale, and then the rows apply
 *     but the pane is not moved;
 *   - an anchor that never renders is reported as a bounded residual, never
 *     silently called a successful restore.
 */

let pendingFrames: FrameRequestCallback[] = [];

function runFrames(count = Infinity) {
  let ran = 0;
  while (pendingFrames.length > 0 && ran < count) {
    const frames = pendingFrames;
    pendingFrames = [];
    for (const frame of frames) {
      frame(0);
      ran += 1;
    }
  }
}

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type PaneFixture = {
  pane: HTMLDivElement;
  writes: number[];
  grow: (delta: number) => void;
  scrollTo: (next: number) => void;
  get scrollTop(): number;
  get bottom(): number;
};

/** A pane whose height, viewport and offset the cases drive, with the content column the policy reads. */
function createPane(scrollHeight = 5000, clientHeight = 500): PaneFixture {
  const pane = document.createElement('div');
  const content = document.createElement('div');
  content.dataset.transcriptContent = '';
  pane.append(content);
  let height = scrollHeight;
  let viewport = clientHeight;
  let top = scrollHeight - clientHeight;
  const writes: number[] = [];

  Object.defineProperties(pane, {
    scrollHeight: { configurable: true, get: () => height },
    clientHeight: { configurable: true, get: () => viewport },
    scrollTop: {
      configurable: true,
      get: () => top,
      set: (next: number) => {
        top = next;
        writes.push(next);
      },
    },
  });
  pane.getBoundingClientRect = () => ({ top: 0, bottom: viewport, height: viewport }) as DOMRect;

  return {
    pane,
    writes,
    grow: (delta) => {
      height += delta;
    },
    scrollTo: (next) => {
      top = next;
    },
    get scrollTop() {
      return top;
    },
    get bottom() {
      return height - viewport;
    },
  };
}

type RowFixture = {
  wrapper: HTMLDivElement;
  setTop: (top: number) => void;
  move: (delta: number) => void;
  remove: () => void;
  remount: () => void;
};

/**
 * A permanent row wrapper whose pane-relative coordinate follows the pane's
 * offset, exactly like a real row does: the wrapper knows where it sits in the
 * content, and the browser computes the viewport coordinate from scrollTop.
 */
function addRow(
  pane: HTMLDivElement,
  options: {
    viewportId?: string;
    members?: string[];
    top: number;
    height?: number;
    timestamp?: string;
  },
): RowFixture {
  const height = options.height ?? 80;
  const paneElement = pane as HTMLDivElement & { scrollTop: number };
  let contentTop = options.top + paneElement.scrollTop;
  const wrapper = document.createElement('div');
  if (options.viewportId) wrapper.dataset.transcriptViewportId = options.viewportId;
  if (options.members) wrapper.dataset.transcriptAnchorMembers = JSON.stringify(options.members);
  wrapper.dataset.messageTimestamp = options.timestamp ?? '2026-01-01T00:00:00.000Z';
  wrapper.getBoundingClientRect = () => {
    const top = contentTop - paneElement.scrollTop;
    return { top, bottom: top + height, height } as DOMRect;
  };

  let parent: HTMLDivElement | null = pane;
  pane.append(wrapper);

  return {
    wrapper,
    setTop: (top) => {
      contentTop = top + paneElement.scrollTop;
    },
    move: (delta) => {
      contentTop += delta;
    },
    remove: () => {
      wrapper.remove();
      parent = null;
    },
    remount: () => {
      if (parent) return;
      parent = pane;
      pane.append(wrapper);
    },
  };
}

type HarnessProps = {
  rows: unknown[];
  isActive: boolean;
  sessionKey: string;
};

/** A page read in flight owns the viewport until it commits; cases toggle this. */
let pageLoadInFlight = false;

function renderController(initial: HarnessProps) {
  const scrollHandlerRef = { current: vi.fn() };
  const requestOlderPageRef = { current: vi.fn() };
  const view = renderHook(
    ({ rows, isActive, sessionKey }: HarnessProps) => useTranscriptScrollController({
      isActive,
      transcript: rows,
      isLoadingSessionMessages: false,
      isFirstOpenFillActive: false,
      isPageLoadInFlight: () => pageLoadInFlight,
      hasOlderPage: false,
      paginationBusy: false,
      sessionKey,
      scrollHandlerRef,
      requestOlderPageRef,
    }),
    { initialProps: initial },
  );
  return { ...view, scrollHandlerRef, requestOlderPageRef };
}

/** Attaches the pane to the controller and drains the first-open settle so its writes are not the case's. */
function mountPane(
  controller: ReturnType<typeof renderController>['result'],
  fixture: PaneFixture,
) {
  document.body.appendChild(fixture.pane);
  controller.current.containerRef.current = fixture.pane;
  for (let frame = 0; frame < 6; frame += 1) {
    act(() => {
      runFrames();
    });
  }
  fixture.writes.length = 0;
}

function scrollReport(pane: HTMLDivElement) {
  pane.dispatchEvent(new Event('scroll'));
}

beforeEach(() => {
  pendingFrames = [];
  pageLoadInFlight = false;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    pendingFrames.push(callback);
    return pendingFrames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('prepend and late row geometry', () => {
  it('keeps the captured row at its pane-relative coordinate through a prepend and a later measurement', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'row-0' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1400);
    const row = addRow(fixture.pane, { viewportId: 'row:message:0', top: 50 });
    scrollReport(fixture.pane);

    const captured = result.current.captureReadingPosition(fixture.pane, 'prefetch');
    assert.ok(captured, 'the pane has to yield a reading position');
    assert.deepEqual(captured.semanticAnchor, { kind: 'message', identity: 'row:message:0', offset: 50 });
    result.current.armRestore(captured);
    fixture.writes.length = 0;

    // The older page commits 300px above the reader; the captured wrapper moves
    // down by the same amount until the restore puts it back.
    fixture.grow(300);
    row.move(300);
    act(() => {
      rerender({ rows: [{ id: 'older' }, { id: 'row-0' }], isActive: true, sessionKey: 'project-1:session-a' });
    });
    expect(fixture.writes, 'the prepend restore must hold the row at the captured coordinate').toEqual([1700]);

    // A row above finishes measuring a frame later. The same permanent wrapper
    // is the geometry reference, so the late growth is corrected, not ignored.
    fixture.writes.length = 0;
    fixture.grow(120);
    row.move(120);
    act(() => {
      runFrames();
    });
    expect(
      fixture.writes.every((write) => Math.abs(write - 1820) <= 1),
      `the late geometry must be corrected to the same wrapper coordinate; wrote ${JSON.stringify(fixture.writes)}`,
    ).toBe(true);
    expect(row.wrapper.getBoundingClientRect().top).toBe(50);
  });

  it('keeps the older-page operation authoritative while its read is in flight', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'row-0' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1400);
    const row = addRow(fixture.pane, { viewportId: 'row:message:0', top: 50 });

    // The automatic (top-edge) older-page path captures the operation's anchor
    // without arming a control restore; the operation is the only placement.
    const captured = result.current.captureReadingPosition(fixture.pane, 'prefetch');
    assert.ok(captured?.operationAuthorization, 'the read must carry an operation authorization');
    const authorization = captured!.operationAuthorization!;
    pageLoadInFlight = true;
    fixture.writes.length = 0;

    // A slow response: commits while the read is in flight must not let the
    // correction window settle to native, or the delayed prepend commit gets no
    // placement (native anchoring does not compensate a re-keyed window).
    act(() => {
      rerender({ rows: [{ id: 'row-0' }], isActive: true, sessionKey: 'project-1:session-a' });
    });
    act(() => {
      runFrames(6);
    });
    expect(
      result.current.isOperationViewportCurrent(authorization),
      'a read in flight must keep its operation authoritative',
    ).toBe(true);

    // The page lands; the commit places the captured row, then settles to
    // native anchoring so later row re-measurement costs no write.
    pageLoadInFlight = false;
    fixture.grow(300);
    row.move(300);
    act(() => {
      rerender({ rows: [{ id: 'older' }, { id: 'row-0' }], isActive: true, sessionKey: 'project-1:session-a' });
    });
    act(() => {
      runFrames();
    });
    expect(fixture.writes, 'the landing commit must place the captured row').toEqual([1700]);
    expect(row.wrapper.getBoundingClientRect().top).toBe(50);
    expect(
      result.current.isOperationViewportCurrent(authorization),
      'the landed operation must settle to native after placing',
    ).toBe(false);
  });

  it('resolves the same timestamp through the projected identity, not the timestamp', () => {
    const fixture = createPane();
    document.body.appendChild(fixture.pane);
    fixture.scrollTo(1000);
    const first = addRow(fixture.pane, { viewportId: 'row:message:0', top: -40 });
    addRow(fixture.pane, { viewportId: 'row:message:1', top: 90, timestamp: '2026-01-01T00:00:00.000Z' });

    const anchor = captureTranscriptSemanticAnchor(fixture.pane);
    assert.deepEqual(anchor, { kind: 'message', identity: 'row:message:0', offset: -40 });

    // The row above left the window: the anchored identity now sits at 20px. A
    // timestamp-keyed resolver would have picked the identical-timestamp sibling.
    first.remove();
    const second = addRow(fixture.pane, { viewportId: 'row:message:0', top: 20 });
    const resolution = resolveTranscriptSemanticAnchor(fixture.pane, anchor!);
    assert.equal(resolution.status, 'resolved');
    assert.equal(resolution.status === 'resolved' ? resolution.element : null, second.wrapper);
  });
});

describe('WorkSegment regroup', () => {
  it('keeps a stable member identity when its group re-forms around it', () => {
    const fixture = createPane();
    document.body.appendChild(fixture.pane);
    fixture.scrollTo(1200);
    const original = addRow(fixture.pane, {
      members: ['seg:assistant:0', 'seg:assistant:1'],
      top: 40,
    });
    addRow(fixture.pane, { members: ['seg:assistant:2'], top: 300 });

    const anchor = captureTranscriptSemanticAnchor(fixture.pane);
    assert.deepEqual(anchor, { kind: 'work-segment-header', identity: 'seg:assistant:0', offset: 40 });

    // Regroup: the anchored first member is the only one left in its old group
    // and the old second member joins a group below. The identity still maps to
    // the current group holding it; the permanent wrapper is its geometry.
    original.wrapper.dataset.transcriptAnchorMembers = JSON.stringify(['seg:assistant:0']);
    const regrouped = addRow(fixture.pane, {
      members: ['seg:assistant:1', 'seg:assistant:2'],
      top: 220,
    });
    const resolution = resolveTranscriptSemanticAnchor(fixture.pane, anchor!);
    assert.equal(resolution.status, 'resolved');
    assert.equal(resolution.status === 'resolved' ? resolution.element : null, original.wrapper);

    // The member that moved to the new group resolves to the new wrapper, so a
    // captured offset there replays against that group's current geometry.
    const moved = resolveTranscriptSemanticAnchor(fixture.pane, {
      kind: 'work-segment-header',
      identity: 'seg:assistant:1',
      offset: 0,
    });
    assert.equal(moved.status, 'resolved');
    assert.equal(moved.status === 'resolved' ? moved.element : null, regrouped.wrapper);
  });

  it('corrects a restructured group to the captured pane coordinate', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'segment' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1300);
    const group = addRow(fixture.pane, {
      members: ['seg:assistant:0', 'seg:assistant:1'],
      top: 60,
    });
    scrollReport(fixture.pane);
    fixture.writes.length = 0;

    const captured = result.current.captureReadingPosition(fixture.pane, 'prefetch');
    assert.ok(captured);
    result.current.armRestore(captured);

    // A regroup mounts the anchored group 180px higher: its previous members
    // split off, the new wrapper is at a different content coordinate.
    fixture.grow(180);
    group.move(180);
    act(() => {
      rerender({ rows: [{ id: 'segment-2' }, { id: 'segment' }], isActive: true, sessionKey: 'project-1:session-a' });
    });

    expect(fixture.writes, 'the regrouped group must be held at its captured 60px coordinate').toEqual([1480]);
    expect(group.wrapper.getBoundingClientRect().top).toBe(60);
  });
});

describe('lazy remount and actionable geometry', () => {
  it('keeps the permanent wrapper as the anchor across a content remount', () => {
    const fixture = createPane();
    document.body.appendChild(fixture.pane);
    fixture.scrollTo(900);
    const row = addRow(fixture.pane, { viewportId: 'row:message:0', top: 30, height: 120 });
    const anchor = captureTranscriptSemanticAnchor(fixture.pane);
    assert.deepEqual(anchor, { kind: 'message', identity: 'row:message:0', offset: 30 });

    // The lazy row unmounts its real content and remounts it taller. The wrapper
    // holds the trusted height, and the identity survives both transitions.
    row.setTop(30);
    const resolution = resolveTranscriptSemanticAnchor(fixture.pane, anchor!);
    assert.equal(resolution.status, 'resolved');
    expect(resolution.status === 'resolved' ? resolution.element : null).toBe(row.wrapper);
  });
});

describe('tab reactivation', () => {
  it('restores the reading anchor at its pane coordinate after hidden geometry changed', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'row-0' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1400);
    const row = addRow(fixture.pane, { viewportId: 'row:message:0', top: 50 });
    // A real gesture takes the pane into ordinary reading, which is native-owned.
    act(() => {
      fixture.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true }));
      scrollReport(fixture.pane);
    });
    expect(result.current.isUserScrolledUp).toBe(true);
    fixture.writes.length = 0;

    // The tab is hidden and a box above the reader shrinks. Nothing reports a
    // scroll while hidden, so the browser has no pointer to restore.
    act(() => {
      rerender({ rows: [{ id: 'row-0' }], isActive: false, sessionKey: 'project-1:session-a' });
    });
    fixture.grow(-200);
    row.move(-200);

    // Re-activation restores the semantic anchor, not the stale raw offset.
    act(() => {
      rerender({ rows: [{ id: 'row-0' }], isActive: true, sessionKey: 'project-1:session-a' });
      runFrames();
    });

    expect(
      fixture.writes.some((write) => Math.abs(write - 1200) <= 1),
      `re-entry must move the pane back to the captured row; wrote ${JSON.stringify(fixture.writes)}`,
    ).toBe(true);
    expect(row.wrapper.getBoundingClientRect().top).toBe(50);
  });

  it('leaves an unchanged re-entry alone (negative control)', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'row-0' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1400);
    addRow(fixture.pane, { viewportId: 'row:message:0', top: 50 });
    act(() => {
      fixture.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true }));
      scrollReport(fixture.pane);
    });
    fixture.writes.length = 0;

    act(() => {
      rerender({ rows: [{ id: 'row-0' }], isActive: false, sessionKey: 'project-1:session-a' });
    });
    act(() => {
      rerender({ rows: [{ id: 'row-0' }], isActive: true, sessionKey: 'project-1:session-a' });
      runFrames();
    });

    assert.deepEqual(
      fixture.writes,
      [],
      `an unchanged re-entry must cost no write; wrote ${JSON.stringify(fixture.writes)}`,
    );
  });

  it('keeps the anchor captured while visible when the Chat view is hidden in the same commit', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'row-0' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1400);
    const row = addRow(fixture.pane, { viewportId: 'row:message:0', top: 50 });
    // A real gesture takes the pane into ordinary reading, and its scroll report
    // records the reading anchor while the pane still has layout.
    act(() => {
      fixture.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true }));
      scrollReport(fixture.pane);
    });
    fixture.writes.length = 0;

    // `WorkspaceMain` applies `display:none` to the Chat view in the same commit
    // that flips `isActive` false, so every rect is zero by the time the
    // controller's layout effect captures. Zeroed rects tie-sort to the
    // loaded-window top; the anchor captured while visible must survive instead.
    const visiblePaneRect = fixture.pane.getBoundingClientRect.bind(fixture.pane);
    const visibleRowRect = row.wrapper.getBoundingClientRect.bind(row.wrapper);
    const zeroRect = () => ({ top: 0, bottom: 0, height: 0, width: 0 }) as DOMRect;
    fixture.pane.getBoundingClientRect = zeroRect;
    row.wrapper.getBoundingClientRect = zeroRect;
    act(() => {
      rerender({ rows: [{ id: 'row-0' }], isActive: false, sessionKey: 'project-1:session-a' });
    });
    // Hidden-tab layout changes with no scroll report.
    fixture.grow(-200);
    row.move(-200);
    fixture.pane.getBoundingClientRect = visiblePaneRect;
    row.wrapper.getBoundingClientRect = visibleRowRect;

    act(() => {
      rerender({ rows: [{ id: 'row-0' }], isActive: true, sessionKey: 'project-1:session-a' });
      runFrames();
    });

    expect(
      fixture.writes.some((write) => Math.abs(write - 1200) <= 1),
      `re-entry must restore the row captured while visible; wrote ${JSON.stringify(fixture.writes)}`,
    ).toBe(true);
    expect(row.wrapper.getBoundingClientRect().top).toBe(50);
  });
});

describe('session takeover', () => {
  it('does not replay a restore captured in the previous session', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'row-0' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1500);
    addRow(fixture.pane, { viewportId: 'row:message:0', top: 40 });
    scrollReport(fixture.pane);

    const captured = result.current.captureReadingPosition(fixture.pane, 'prefetch');
    assert.ok(captured?.operationAuthorization);
    assert.equal(result.current.isOperationViewportCurrent(captured.operationAuthorization), true);
    result.current.armRestore(captured);
    fixture.writes.length = 0;

    // The session is replaced before its older page lands.
    act(() => {
      rerender({ rows: [{ id: 'row-b' }], isActive: true, sessionKey: 'project-1:session-b' });
    });
    assert.equal(
      result.current.isOperationDataCurrent(captured!.operationAuthorization!),
      false,
      'a session takeover invalidates the data authorization of the old operation',
    );
    assert.equal(
      result.current.isOperationViewportCurrent(captured!.operationAuthorization!),
      false,
      'and must not leave the old viewport token authorized',
    );
    assert.deepEqual(
      fixture.writes,
      [],
      `the stale session-A anchor must not move session B; wrote ${JSON.stringify(fixture.writes)}`,
    );
  });
});

describe('stale completion: data commit versus viewport correction', () => {
  it('applies valid data but suppresses the restore once input took the viewport', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'row-0' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1500);
    const row = addRow(fixture.pane, { viewportId: 'row:message:0', top: 40 });
    scrollReport(fixture.pane);

    const captured = result.current.captureReadingPosition(fixture.pane, 'prefetch');
    assert.ok(captured?.operationAuthorization);
    result.current.armRestore(captured);
    assert.equal(
      result.current.isOperationDataCurrent(captured!.operationAuthorization!),
      true,
      'the page belongs to this session before the gesture',
    );
    fixture.writes.length = 0;

    // A later trusted wheel takes the viewport. The older page that arrives
    // afterwards is still valid data for the same session.
    act(() => {
      fixture.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -160, bubbles: true }));
      scrollReport(fixture.pane);
    });
    expect(
      result.current.isOperationDataCurrent(captured!.operationAuthorization!),
      'the same-session data commit remains authorized',
    ).toBe(true);
    expect(
      result.current.isOperationViewportCurrent(captured!.operationAuthorization!),
      'the viewport token is stale after newer input',
    ).toBe(false);

    fixture.grow(300);
    row.move(300);
    act(() => {
      // The older row really commits to the transcript.
      rerender({ rows: [{ id: 'older' }, { id: 'row-0' }], isActive: true, sessionKey: 'project-1:session-a' });
      runFrames();
    });
    expect(
      fixture.pane.querySelectorAll('[data-transcript-viewport-id]').length,
       'the valid data commit stays in the transcript',
    ).toBe(1);
    assert.deepEqual(
      fixture.writes,
      [],
      `a stale viewport token must not restore the old position; wrote ${JSON.stringify(fixture.writes)}`,
    );
  });

  it('does restore when nothing newer took the viewport (positive control)', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'row-0' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1500);
    const row = addRow(fixture.pane, { viewportId: 'row:message:0', top: 40 });
    scrollReport(fixture.pane);

    const captured = result.current.captureReadingPosition(fixture.pane, 'prefetch');
    assert.ok(captured);
    result.current.armRestore(captured);
    fixture.writes.length = 0;

    fixture.grow(300);
    row.move(300);
    act(() => {
      rerender({ rows: [{ id: 'older' }, { id: 'row-0' }], isActive: true, sessionKey: 'project-1:session-a' });
    });

    expect(
      fixture.writes.some((write) => Math.abs(write - 1800) <= 1),
      `an authorized viewport token must restore; wrote ${JSON.stringify(fixture.writes)}`,
    ).toBe(true);
  });
});

describe('unresolved anchor residual', () => {
  it('waits a bounded number of commits for a temporarily absent row', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'row-0' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1500);
    const row = addRow(fixture.pane, { viewportId: 'row:message:0', top: 40 });
    scrollReport(fixture.pane);

    const captured = result.current.captureReadingPosition(fixture.pane, 'prefetch');
    assert.ok(captured);
    result.current.armRestore(captured);
    fixture.writes.length = 0;

    // The data commit swaps the whole row list: the anchored wrapper is not in
    // the DOM on this commit and appears one frame later, after the rows above
    // it settled at their real heights.
    row.remove();
    act(() => {
      rerender({ rows: [{ id: 'older' }], isActive: true, sessionKey: 'project-1:session-a' });
    });
    act(() => {
      runFrames(1);
    });
    row.move(220);
    row.remount();
    act(() => {
      runFrames();
    });

    expect(
      fixture.writes.some((write) => Math.abs(write - 1720) <= 1),
      `the restore must wait for the late row and then hold its coordinate; wrote ${JSON.stringify(fixture.writes)}`,
    ).toBe(true);
    expect(row.wrapper.getBoundingClientRect().top).toBe(40);
    expect(fixture.pane.dataset.transcriptAnchorResidual).toBeUndefined();
  });

  it('reports a bounded residual instead of claiming a successful restore', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'row-0' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1500);
    const row = addRow(fixture.pane, { viewportId: 'row:message:0', top: 40 });
    scrollReport(fixture.pane);

    const captured = result.current.captureReadingPosition(fixture.pane, 'prefetch');
    assert.ok(captured);
    result.current.armRestore(captured);
    fixture.writes.length = 0;

    row.remove();
    act(() => {
      rerender({ rows: [{ id: 'older' }], isActive: true, sessionKey: 'project-1:session-a' });
    });
    act(() => {
      runFrames(UNRESOLVED_ANCHOR_WAIT_FRAMES + 2);
    });

    assert.deepEqual(
      fixture.writes,
      [],
      `an anchor that never renders must not be called a successful restore; wrote ${JSON.stringify(fixture.writes)}`,
    );
    const residual = fixture.pane.dataset.transcriptAnchorResidual;
    assert.ok(residual, 'the unresolved anchor has to be recorded as a bounded residual');
    const parsed = JSON.parse(residual) as { identity: string; kind: string; framesWaited: number };
    assert.equal(parsed.identity, 'row:message:0');
    assert.equal(parsed.kind, 'message');
    assert.ok(parsed.framesWaited <= UNRESOLVED_ANCHOR_WAIT_FRAMES);
  });

  it('does not record a residual when newer input cancels the restore (stale, not unresolved)', () => {
    const fixture = createPane();
    const { result, rerender } = renderController({
      rows: [{ id: 'row-0' }],
      isActive: true,
      sessionKey: 'project-1:session-a',
    });
    mountPane(result, fixture);
    fixture.scrollTo(1500);
    addRow(fixture.pane, { viewportId: 'row:message:0', top: 40 });
    scrollReport(fixture.pane);

    const captured = result.current.captureReadingPosition(fixture.pane, 'prefetch');
    assert.ok(captured);
    result.current.armRestore(captured);
    fixture.writes.length = 0;

    act(() => {
      fixture.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true }));
      scrollReport(fixture.pane);
    });
    act(() => {
      rerender({ rows: [{ id: 'older' }], isActive: true, sessionKey: 'project-1:session-a' });
      runFrames(UNRESOLVED_ANCHOR_WAIT_FRAMES + 2);
    });

    assert.equal(
      fixture.pane.dataset.transcriptAnchorResidual,
      undefined,
      'a takeover is a stale operation, not an unresolved anchor',
    );
    assert.deepEqual(fixture.writes, []);
  });
});
