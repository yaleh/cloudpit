import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { act, renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NormalizedMessage, Project, ProjectSession } from '@/shared/types';
import { OLDER_MESSAGES_PAGE_SIZE, OLDER_PAGE_TOP_EDGE_PX, useTranscriptScrollController } from '@/modules/chat-session';
import { createControllerRuntime } from '@/shared/hooks/hookRuntime';
import { useController } from '@/shared/hooks/useController';

/**
 * The transcript's scroll position used to be written from five places
 * coordinated by refs and timers rather than by one owner. The behaviour cases
 * below drive the session hook; the last block drives the controller that now
 * owns the viewport directly, so the ownership itself — not only its outcomes —
 * is what is asserted.
 */

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      sessionTokenUsage: () => Promise.resolve({ ok: false, json: async () => ({}) }),
    },
  },
}));

const SESSION_A = 'session-a';
const SESSION_B = 'session-b';

const project: Project = {
  projectId: 'project-1',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  isStarred: false,
};

const buildMessage = (index: number, timestamp: string): NormalizedMessage => ({
  id: `m-${index}`,
  kind: 'text',
  role: index % 2 === 0 ? 'user' : 'assistant',
  provider: 'claude',
  sessionId: SESSION_A,
  content: `message ${index}`,
  timestamp,
} as NormalizedMessage);

/**
 * jsdom has no layout, so scrollHeight/clientHeight are always 0 and assigning
 * scrollTop emits nothing. These are the exact reads the scroll code makes.
 */
function createContainer(scrollHeight: number, clientHeight: number) {
  const element = document.createElement('div');
  const writes: number[] = [];
  let scrollTop = scrollHeight - clientHeight;

  Object.defineProperty(element, 'scrollHeight', { get: () => scrollHeight });
  Object.defineProperty(element, 'clientHeight', { get: () => clientHeight });
  Object.defineProperty(element, 'scrollTop', {
    get: () => scrollTop,
    set: (next: number) => {
      scrollTop = next;
      writes.push(next);
    },
  });

  return { element: element as HTMLDivElement, writes, scrollHeight };
}

/**
 * The same container, but with geometry that can change: the content-growth
 * follow is entirely about what happened between two layouts, so a fixture
 * whose scrollHeight is fixed could only ever observe the trivial case.
 */
function createResizableContainer(scrollHeight: number, clientHeight: number) {
  const element = document.createElement('div');
  const writes: number[] = [];
  let height = scrollHeight;
  let viewport = clientHeight;
  let top = scrollHeight - clientHeight;

  Object.defineProperty(element, 'scrollHeight', { get: () => height });
  Object.defineProperty(element, 'clientHeight', { get: () => viewport });
  Object.defineProperty(element, 'scrollTop', {
    get: () => top,
    set: (next: number) => {
      top = next;
      writes.push(next);
      (globalThis as unknown as { __scrollWriteStack?: string }).__scrollWriteStack = new Error().stack;
    },
  });

  return {
    element: element as HTMLDivElement,
    writes,
    /** The offset a pinned viewport sits at. */
    get bottom() {
      return height - viewport;
    },
    get scrollTop() {
      return top;
    },
    /** Grows the content the way a taller last row does — no row is added. */
    grow: (delta: number) => {
      height += delta;
    },
    /**
     * Shrinks the content the way a row above the viewport collapsing does. The
     * browser answers that by moving the offset itself, which is why the caller
     * follows it with `scrollTo` rather than letting the fixture do it.
     */
    shrink: (delta: number) => {
      height -= delta;
    },
    /**
     * Shrinks the pane itself — a software keyboard, a growing composer. Only the
     * container's box moves: the content keeps the height it had, and a pane that
     * got shorter needs no clamp, so the browser raises no `scroll` for it either.
     */
    shrinkPane: (delta: number) => {
      viewport -= delta;
    },
    /** Moves the viewport the way a gesture does. */
    scrollTo: (next: number) => {
      top = next;
    },
  };
}

/**
 * Stands in for the browser's ResizeObserver, which jsdom does not ship. The
 * spec drives it directly: `emit` is the notification the browser sends once
 * layout has settled after a change.
 */
class FakeResizeObserver {
  static latest: FakeResizeObserver | null = null;
  readonly observed: Element[] = [];
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.latest = this;
  }

  observe(target: Element) {
    this.observed.push(target);
  }

  unobserve() {}

  disconnect() {
    this.observed.length = 0;
  }

  emit() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

/** Animation frames the follow deferred its write to; the spec runs them by hand. */
let pendingFrames: FrameRequestCallback[] = [];

function runFrames() {
  const frames = pendingFrames;
  pendingFrames = [];
  for (const frame of frames) {
    frame(0);
  }
}

function addSemanticAnchor(element: HTMLElement, identity: string, initialTop: number) {
  let contentTop = initialTop + ((element as HTMLDivElement).scrollTop || 0);
  const wrapper = document.createElement('div');
  wrapper.dataset.transcriptViewportId = identity;
  wrapper.getBoundingClientRect = () => {
    const top = contentTop - ((element as HTMLDivElement).scrollTop || 0);
    return { top, bottom: top + 40, height: 40 } as DOMRect;
  };
  element.append(wrapper);
  return {
    element: wrapper,
    prepend: (delta: number) => { contentTop += delta; },
  };
}

function attachContentRef(
  ref: unknown,
  node: HTMLDivElement | null,
) {
  (ref as (target: HTMLDivElement | null) => void)(node);
}

function createStore(
  messagesBySession: Map<string, NormalizedMessage[]>,
  /** What the server says about the transcript's pagination, when a case needs an older page. */
  page: { hasMore?: boolean; prependCount?: number } = {},
) {
  // A hydrated slot, so the session-loading effect takes its early return
  // instead of re-fetching on every render.
  const slotFor = (sessionId: string) => ({
    fetchedAt: 1,
    status: 'idle' as const,
    total: messagesBySession.get(sessionId)?.length ?? 0,
    hasMore: page.hasMore ?? false,
    offset: messagesBySession.get(sessionId)?.length ?? 0,
  });

  return {
    fetchFromServer: vi.fn(async (sessionId: string) => slotFor(sessionId)),
    fetchMore: vi.fn(async (sessionId: string) => ({
      slot: slotFor(sessionId),
      prependedCount: page.prependCount ?? 0,
    })),
    appendRealtime: vi.fn(),
    refreshLatestFromServer: vi.fn(async (sessionId: string) => ({
      slot: slotFor(sessionId),
      applied: true,
      changed: false,
      deferred: false,
    })),
    setActiveSession: vi.fn(),
    isStale: vi.fn(() => false),
    updateStreaming: vi.fn(),
    finalizeStreaming: vi.fn(),
    getMessages: vi.fn((sessionId: string) => messagesBySession.get(sessionId) ?? []),
    getSessionSlot: vi.fn((sessionId: string) => slotFor(sessionId)),
    getTurnInterrupted: vi.fn(() => null),
  };
}

async function renderChatSessionState(options: {
  session: ProjectSession;
  store: ReturnType<typeof createStore>;
}) {
  const { useChatSessionState } = await import('@/modules/chat-session');

  return renderHook(
    ({ session }: { session: ProjectSession }) =>
      useChatSessionState({
        isActive: true,
        selectedProject: project,
        selectedSession: session,
        ws: null,
        sendMessage: vi.fn(),
        resetStreamingState: vi.fn(),
        statusCheckSentAtRef: { current: new Map() },
        lastSeqRef: { current: new Map() },
        sessionStore: options.store as never,
      }),
    { initialProps: { session: options.session } },
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  // The initial-scroll effect is a separate writer that re-scrolls to the
  // bottom every animation frame until the height settles. It would satisfy an
  // assertion meant for the deferred timer, so it is silenced here — these
  // tests are about which writer wins, and it is not one of the two.
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

describe('deferred scroll-to-bottom', () => {
  it('does not yank the view back down when the user scrolls up inside the delay', async () => {
    const messages = new Map<string, NormalizedMessage[]>([
      [SESSION_A, [buildMessage(0, '2026-01-01T00:00:00.000Z')]],
    ]);
    const store = createStore(messages);
    const { result, rerender } = await renderChatSessionState({
      session: { id: SESSION_A } as ProjectSession,
      store,
    });

    const container = createContainer(5000, 500);
    (result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = container.element;

    // A new row lands while the user is at the bottom: a scroll is armed for +50ms.
    messages.set(SESSION_A, [
      ...messages.get(SESSION_A)!,
      buildMessage(1, '2026-01-01T00:00:01.000Z'),
    ]);
    act(() => {
      rerender({ session: { id: SESSION_A } as ProjectSession });
    });

    // ...and the user drags upward before it fires.
    act(() => {
      result.current.setIsUserScrolledUp(true);
    });
    container.writes.length = 0;

    act(() => {
      vi.advanceTimersByTime(200);
    });

    assert.deepEqual(
      container.writes,
      [],
      `a scroll armed before the user scrolled up must not fire afterwards; got ${JSON.stringify(container.writes)}`,
    );
  });

  it('does not implicitly move to bottom when a new row arrives', async () => {
    const messages = new Map<string, NormalizedMessage[]>([
      [SESSION_A, [buildMessage(0, '2026-01-01T00:00:00.000Z')]],
    ]);
    const store = createStore(messages);
    const { result, rerender } = await renderChatSessionState({
      session: { id: SESSION_A } as ProjectSession,
      store,
    });

    const container = createContainer(5000, 500);
    (result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = container.element;

    messages.set(SESSION_A, [
      ...messages.get(SESSION_A)!,
      buildMessage(1, '2026-01-01T00:00:01.000Z'),
    ]);
    act(() => {
      rerender({ session: { id: SESSION_A } as ProjectSession });
    });
    container.writes.length = 0;

    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(container.writes).toEqual([]);
  });

  /**
   * The deferred half of the same bug, and the one the intent state cannot see.
   *
   * A scroll key moves the pane as its default action and the browser reports
   * the `scroll` a frame or more later, so a placement armed a moment earlier —
   * the composer's post-send pin is the one this exists for — still reads "the
   * user is following" at fire time, over a pane the user has already taken.
   * That write is the pull-back the criterion forbids, and it lands inside the
   * window a small gesture is asserting itself in. The offset the app itself
   * placed last is what survives the gap.
   */
  it('does not restore an implicit bottom placement before or after a pending scroll report', async () => {
    const messages = new Map<string, NormalizedMessage[]>([
      [SESSION_A, [buildMessage(0, '2026-01-01T00:00:00.000Z')]],
    ]);
    const store = createStore(messages);
    const { result } = await renderChatSessionState({
      session: { id: SESSION_A } as ProjectSession,
      store,
    });

    const container = createContainer(5000, 500);
    (result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = container.element;

    // Establish the last app-placed position, then clear its write trace. The
    // deferred helper may repeat only while the user has not moved away.
    container.element.scrollTop = 4000;
    container.writes.length = 0;
    act(() => {
      result.current.scrollToBottom();
    });
    assert.deepEqual(container.writes, [4500], 'the initial placement establishes the baseline');

    container.writes.length = 0;
    act(() => {
      result.current.scrollToBottom();
    });
    assert.deepEqual(container.writes, [], 'repeating a settled placement is a no-op');

    // Now the pane moves up — as a key's default action does — and no `scroll`
    // has been delivered for it yet, so the mirrored intent still reads
    // "following" over a viewport that is no longer where the app put it. The
    // fixture has one counter for both, so the window opens after the movement:
    // in the browser this is the pane's own, and no JS write at all.
    container.element.scrollTop = container.scrollHeight - container.element.clientHeight - 30;
    assert.equal(
      result.current.isUserScrolledUp,
      false,
      'premise: the movement has not been reported yet, so the intent has not moved',
    );
    container.writes.length = 0;

    act(() => {
      result.current.scrollToBottom();
    });

    assert.deepEqual(
      container.writes,
      [],
      `a placement must not fire over a pane that has moved up since the app placed it; got ${JSON.stringify(container.writes)}`,
    );
  });

  /**
   * The clamp the browser makes when a turn settles is not the gesture the
   * offset guard exists to refuse. A settle shrinks the content — or grows the
   * pane — by a couple of pixels, and the browser clamps the offset down to that
   * new bottom, a `scroll` nobody caused. `lastPlacedTopRef` does not follow the
   * clamp, so the offset reads as "moved up" by exactly the few pixels the clamp
   * took — and the next send's placement was refused over a viewport that was
   * still at the bottom, leaving the new row and the whole reply below the fold.
   */
  it('does not interpret a browser clamp as an explicit latest request', async () => {
    const messages = new Map<string, NormalizedMessage[]>([
      [SESSION_A, [buildMessage(0, '2026-01-01T00:00:00.000Z')]],
    ]);
    const store = createStore(messages);
    const { result } = await renderChatSessionState({
      session: { id: SESSION_A } as ProjectSession,
      store,
    });

    const container = createContainer(5000, 500);
    (result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = container.element;

    // The app puts the pane on the bottom and takes note of where that landed.
    act(() => {
      result.current.scrollToBottom();
    });
    container.writes.length = 0;

    // The browser clamps the offset to the new bottom the settle left — the
    // viewport is at the bottom, a couple of pixels below what the app recorded.
    container.element.scrollTop = container.element.scrollHeight - container.element.clientHeight;
    container.writes.length = 0;

    act(() => {
      result.current.scrollToBottom();
    });

    assert.deepEqual(container.writes, [], 'a clamp is layout, not a request to take the latest anchor');
  });
});

describe('content-growth follow', () => {
  beforeEach(() => {
    pendingFrames = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pendingFrames.push(callback);
      return pendingFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    FakeResizeObserver.latest = null;
  });

  /**
   * Renders the hook over a resizable container, attaches the content column to
   * the follow and settles the baseline layout, returning the parts a case
   * drives. The container is never scrollable in jsdom, so the geometry the
   * follow reads is the one the fixture declares.
   */
  async function mountFollow(scrollHeight = 5000, clientHeight = 500) {
    const session = { id: SESSION_A } as ProjectSession;
    const messages = new Map([[SESSION_A, [buildMessage(0, '2026-01-01T00:00:00.000Z')]]]);
    const store = createStore(messages);
    const { result, rerender } = await renderChatSessionState({ session, store });

    const container = createResizableContainer(scrollHeight, clientHeight);
    const anchor = addSemanticAnchor(container.element, 'reading-anchor', 0);
    const content = document.createElement('div');
    // The order React really commits in, which is the one the wiring has to
    // survive: the content column is the pane's child, so its ref callback runs
    // while the pane's ref is still null — and that callback's identity never
    // changes, so it is never called a second time to pick the pane up. The
    // render below is what runs the layout effect that points the observer at it.
    act(() => {
      attachContentRef(result.current.scrollContentRef, content);
    });
    (result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = container.element;
    act(() => {
      rerender({ session });
    });

    const observer = FakeResizeObserver.latest;
    assert.ok(observer, 'attaching the content column must install a ResizeObserver');
    assert.deepEqual(
      observer.observed,
      [content, container.element],
      'the content column and the pane it scrolls in are both watched',
    );

    // The session-open scroll is a writer of its own, and the render above is what
    // lets it start over a pane that is by now attached: it re-scrolls every
    // animation frame until the height stops changing, then stops. Drained here,
    // because its writes would otherwise land in the windows below and be read as
    // the follow reacting to growth.
    for (let frame = 0; frame < 8; frame += 1) {
      act(() => {
        runFrames();
      });
    }
    // A pane with nowhere to scroll is held at one offset whatever a writer asks
    // for. The fixture assigns rather than clamps, so the clamp is applied here.
    container.scrollTo(Math.min(container.scrollTop, container.bottom));
    container.writes.length = 0;
    act(() => {
      runFrames();
    });
    assert.deepEqual(
      container.writes,
      [],
      'the session-open scroll must be finished before the window below opens',
    );

    // The baseline: the follow judges a resize against the layout before it, so
    // the attach-time layout has to be delivered once before anything is asked.
    act(() => {
      observer.emit();
    });
    act(() => {
      runFrames();
    });
    container.writes.length = 0;

    /**
     * Commits a render in which the transcript grew, the way a streaming row
     * does.
     *
     * A row is appended to the store, so the list the hook derives takes a new
     * identity — which is the *only* thing that re-runs the layout effect that
     * answers growth this component committed itself. That identity is the whole
     * point of doing it through the store: `getMessages` hands the hook whatever
     * array the map holds, so re-reading the same array back would leave
     * `chatMessages` the same value, the effect would never run, and a case
     * written that way would pass without ever reaching the code it means to
     * test.
     */
    const commitGrownRow = () => {
      const existing = messages.get(SESSION_A)!;
      messages.set(SESSION_A, [
        ...existing,
        buildMessage(existing.length, '2026-01-01T00:00:01.000Z'),
      ]);
      act(() => {
        rerender({ session });
      });
    };

    return { result, rerender, store, messages, container, observer, session, anchor, commitGrownRow };
  }

  it('keeps the semantic reading anchor fixed when the last row grows in place', async () => {
    const { container, observer, anchor } = await mountFollow();

    // No store flush and no new row: the row already on screen is simply taller,
    // which is invisible to every row-count-driven scroll writer.
    container.grow(400);
    act(() => {
      observer.emit();
    });
    act(() => {
      runFrames();
    });

    assert.deepEqual(container.writes, [], 'growth below the anchor must not move to bottom');
    assert.equal(anchor.element.getBoundingClientRect().top - container.element.getBoundingClientRect().top, 0);
  });

  it('keeps the semantic anchor through a new row and its later measured height', async () => {
    const { container, observer, anchor, commitGrownRow } = await mountFollow();

    // A whole row arrives, and its first layout is not its own height: a message
    // the pane has not drawn yet is laid out at the intrinsic-size box the
    // stylesheet gives it, so what the column measures in the commit the row
    // appears in is that box. The commit answers the box — a row that has not been
    // measured cannot be followed to — which places the viewport on a bottom the
    // row is about to grow out of.
    container.grow(240);
    commitGrownRow();
    act(() => {
      runFrames();
    });
    assert.deepEqual(container.writes, [], 'a new row is not an implicit latest command');
    assert.equal(anchor.element.getBoundingClientRect().top - container.element.getBoundingClientRect().top, 0);

    // The browser then lays the row out for real, with no new row to announce it:
    // the row is already in the list, so the only thing that reports the growth is
    // the column's own resize. A follow driven by rows appearing stops here, a
    // whole row short — the reader is left looking at a box rather than at the
    // line that arrived.
    container.grow(900);
    act(() => {
      observer.emit();
    });
    act(() => {
      runFrames();
    });

    assert.deepEqual(container.writes, [], 'late row measurement must not replace the semantic anchor');
    assert.equal(anchor.element.getBoundingClientRect().top - container.element.getBoundingClientRect().top, 0);
  });

  it('leaves the viewport where a gesture put it', async () => {
    const { container, observer } = await mountFollow();
    // The intent listener is on the window, so the pane has to be a node the
    // wheel can reach it through — the gesture is what marks the drift as the
    // user's, not the bare offset.
    document.body.appendChild(container.element);
    try {
      // The user wheels away from the bottom; the follow must read that as drift
      // the user owns, not as a gap it is free to close.
      act(() => {
        container.element.dispatchEvent(new Event('wheel'));
      });
      container.scrollTo(container.bottom - 300);
      act(() => {
        observer.emit();
      });
      act(() => {
        runFrames();
      });
      container.writes.length = 0;

      container.grow(400);
      act(() => {
        observer.emit();
      });
      act(() => {
        runFrames();
      });

      assert.deepEqual(
        container.writes,
        [],
        `growth must open the gap a scrolled-away viewport is holding; got ${JSON.stringify(container.writes)}`,
      );
    } finally {
      container.element.remove();
    }
  });

  it('corrects a browser anchoring nudge back to the semantic coordinate', async () => {
    const { container, observer, anchor } = await mountFollow();

    // The browser's own scroll anchoring (no input in front of it) moves the
    // offset a few pixels below the recorded bottom. That drift is not the user
    // leaving, and the growth that follows must still be pinned.
    const baselineBottom = container.bottom;
    container.scrollTo(baselineBottom - 4);
    container.writes.length = 0;

    container.grow(400);
    act(() => {
      observer.emit();
    });
    act(() => {
      runFrames();
    });

    assert.deepEqual(container.writes, [baselineBottom], 'one semantic correction should undo the 4px browser nudge');
    assert.equal(anchor.element.getBoundingClientRect().top - container.element.getBoundingClientRect().top, 0);
  });

  it('does not re-pin over a trusted gesture that lands before the correction frame', async () => {
    const { container, observer } = await mountFollow();
    document.body.appendChild(container.element);

    container.grow(400);
    act(() => {
      observer.emit();
    });

    // The frame between the resize and the correction is exactly the window a
    // trusted wheel can land in, and taking the viewport back there has to win.
    act(() => {
      container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -30, bubbles: true }));
    });
    container.scrollTo(container.scrollTop - 30);
    act(() => {
      container.element.dispatchEvent(new Event('scroll'));
      runFrames();
    });

    assert.deepEqual(
      container.writes,
      [],
      `a scroll-up inside the deferred window must survive; got ${JSON.stringify(container.writes)}`,
    );
    container.element.remove();
  });

  /** The shape of the browser's own scroll: the offset moves, nothing was touched. */
  const dispatchScroll = (container: HTMLElement) => {
    container.dispatchEvent(new Event('scroll'));
  };

  it('does not read a scroll with no input behind it as leaving the bottom', async () => {
    const { result, container, observer, anchor } = await mountFollow();
    // The listeners that attribute a scroll are on the window, so the pane has to
    // be a node the event can reach them through.
    document.body.appendChild(container.element);
    try {
      // The transcript has a scroll history behind it by now (the gestures that
      // brought the viewport to the bottom), so the offset the shrink is about to
      // change is one an implementation could already have recorded. Without this
      // the case below could only tell a source-based reading apart from one that
      // compares against a baseline it has never seen — and the difference this
      // test exists for is the source.
      act(() => {
        dispatchScroll(container.element);
      });
      // A row above the viewport collapses. The browser holds the visible content
      // still by moving the offset up by the same amount — the offset decreases,
      // exactly as it does under a wheel-up, with nobody touching the page.
      container.shrink(300);
      anchor.prepend(-300);
      container.scrollTo(container.bottom);
      act(() => {
        observer.emit();
      });
      act(() => {
        runFrames();
      });
      const intentReadings: boolean[] = [];
      act(() => {
        dispatchScroll(container.element);
      });
      intentReadings.push(result.current.isUserScrolledUp);

      // Growth below the visible anchor is not a reason to change the reading
      // position, even though no real input preceded either layout change.
      container.writes.length = 0;
      container.grow(480);
      act(() => {
        observer.emit();
      });
      act(() => {
        runFrames();
      });
      intentReadings.push(result.current.isUserScrolledUp);

      assert.deepEqual(
        intentReadings,
        [false, false],
        'a scroll the page received no input for must never raise the scroll-to-bottom state',
      );
      assert.deepEqual(container.writes, [], 'same-coordinate browser anchoring needs no JS bottom follow');
      assert.equal(anchor.element.getBoundingClientRect().top - container.element.getBoundingClientRect().top, 0);
    } finally {
      container.element.remove();
    }
  });

  it('still reads a wheel as the user leaving the bottom', async () => {
    const { result, container } = await mountFollow();
    document.body.appendChild(container.element);
    try {
      // The same offset change as above, and the same event — the input in front
      // of it is the only difference between them.
      act(() => {
        container.element.dispatchEvent(new Event('wheel'));
      });
      container.scrollTo(container.bottom - 300);
      act(() => {
        dispatchScroll(container.element);
      });

      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'a wheel that carries the viewport away from the bottom is the user leaving it',
      );
    } finally {
      container.element.remove();
    }
  });

  /**
   * The distinction the criterion turns on: intent is a *direction*, not a distance.
   *
   * A wheel of thirty pixels leaves the viewport inside the 50px band the pane's
   * "is it at the bottom?" question answers yes to, so an implementation that
   * decided by distance would keep following — and the next growth would then be
   * pinned over the user, which is the pull-back this case exists for. What the
   * report still carries on its own is the way the offset moved.
   */
  it('reads a small upward wheel as the user leaving, however near the bottom it lands', async () => {
    const { result, container, observer } = await mountFollow();
    document.body.appendChild(container.element);
    try {
      act(() => {
        container.element.dispatchEvent(new Event('wheel'));
      });
      container.scrollTo(container.bottom - 30);
      act(() => {
        dispatchScroll(container.element);
      });

      // The premise, stated so a run cannot pass without meeting it: the viewport
      // really did stay inside the band a distance rule reads as "at the bottom".
      assert.ok(
        container.bottom - container.scrollTop < 50,
        'the fixture must leave the viewport inside the band a distance rule calls pinned',
      );
      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'a gesture that moved the viewport up must detach it however small the movement',
      );

      // And the consequence the criterion is about: the growth that follows opens
      // the gap the user is holding instead of closing it.
      container.writes.length = 0;
      container.grow(480);
      act(() => {
        observer.emit();
      });
      act(() => {
        runFrames();
      });
      assert.deepEqual(
        container.writes,
        [],
        `growth must open the gap the user is holding, not close it; got ${JSON.stringify(container.writes)}`,
      );
    } finally {
      container.element.remove();
    }
  });

  /**
   * The other way the same viewport is moved, and the one input a wheel-and-touch
   * rule cannot see: the browser scrolls the focused pane itself and reports a
   * `scroll` with no wheel and no touch anywhere on the page, so only the key in
   * front of the report says whose movement it was.
   */
  it('reads a keyboard scroll as the user leaving, with no wheel or touch behind it', async () => {
    const { result, container } = await mountFollow();
    document.body.appendChild(container.element);
    try {
      act(() => {
        container.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }));
      });
      container.scrollTo(container.bottom - 400);
      act(() => {
        dispatchScroll(container.element);
      });

      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'a scroll key that moved the pane is the user leaving the bottom, exactly as a wheel is',
      );
    } finally {
      container.element.remove();
    }
  });

  /**
   * The frame a scroll key spends before the browser reports it.
   *
   * A key moves a pane as its *default action*, and that movement is animated,
   * so the `scroll` carrying it arrives a frame or more after the press. Over
   * that frame the app has seen the input while the pane's offset still reads as
   * "nobody touched it" — which is precisely the window a commit landing in it
   * can pin over. Dispatching the key is that window exactly: jsdom moves no
   * offset and raises no `scroll`, so the case holds the app at the instant the
   * report is owed rather than at the instant it arrives.
   */
  const pressScrollKey = (container: HTMLElement, key: string) => {
    container.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  };

  it('does not pin a growth over a scroll key the browser has not reported yet', async () => {
    const { result, container, commitGrownRow } = await mountFollow();
    // The listeners that attribute a scroll — and the key handler this turns on
    // — are on the window, so the pane has to be a node the event can reach
    // them through.
    document.body.appendChild(container.element);
    try {
      // The row grew in the commit that is about to land, and the user pressed
      // PageUp in the frame before it.
      container.grow(400);
      act(() => {
        pressScrollKey(container.element, 'PageUp');
      });

      // The premise, read before the commit so it cannot be the commit that
      // produced it: the intent is taken at the input, not at the report.
      const intentAtInput = result.current.isUserScrolledUp;

      container.writes.length = 0;
      commitGrownRow();
      const writes = [...container.writes];

      // Both readings in one assertion, so a red run reports the whole frame —
      // the intent still on "follow" *and* the offset the pin put back over the
      // key — rather than stopping at whichever half it happens to name first.
      assert.deepEqual(
        { intentAtInput, writes },
        { intentAtInput: true, writes: [] },
        `an up key must detach the pane in the task it landed in, and the growth that commits before the browser reports the scroll must open the gap it is holding; got ${JSON.stringify({ intentAtInput, writes })}`,
      );
    } finally {
      container.element.remove();
    }
  });

  /**
   * The control for the case above, and the reason it cannot be satisfied by an
   * inert implementation: with no key pressed the very same commit has to reach
   * the pin and land on the bottom. Without this, "no writes" would be equally
   * true of a follow that had simply stopped working.
   */
  it('keeps the same anchor when a new row arrives without scroll input', async () => {
    const { container, anchor, commitGrownRow } = await mountFollow();

    container.grow(400);
    container.writes.length = 0;
    commitGrownRow();

    assert.deepEqual(container.writes, [], 'a newly committed row cannot silently replace the active anchor');
    assert.equal(anchor.element.getBoundingClientRect().top - container.element.getBoundingClientRect().top, 0);
  });

  /**
   * The other half of the rule: only a key that asks for *older* content
   * detaches. A key that asks for the bottom is the user returning to it, and
   * detaching on one would leave the follow dead until some later input came
   * back to undo it.
   */
  it('does not detach on a scroll key that asks for the bottom', async () => {
    const { result, container } = await mountFollow();
    document.body.appendChild(container.element);
    try {
      const readings: boolean[] = [];
      for (const key of ['ArrowDown', 'PageDown', 'End']) {
        act(() => {
          pressScrollKey(container.element, key);
        });
        readings.push(result.current.isUserScrolledUp);
      }

      assert.deepEqual(
        readings,
        [false, false, false],
        `ArrowDown, PageDown and End ask for the bottom and must leave the follow alone; got ${JSON.stringify(readings)}`,
      );
    } finally {
      container.element.remove();
    }
  });

  /**
   * The pane's own box getting shorter — a software keyboard, a growing composer,
   * the activity indicator's padding toggle — is the other side of the same
   * question. Nothing about the content changes, so the content column's own
   * observer has nothing to report; and a pane that got shorter needs no clamp,
   * so the browser raises no `scroll` for it either. The only evidence is the
   * container's box, and the only thing that can say whether to follow is the
   * user's intent: by the time any observer runs, the gap the shrink opened is
   * already there, and judging "is the viewport at the bottom?" against it would
   * answer no for exactly the case this exists for.
   */
  it('preserves the semantic anchor when the pane gets shorter', async () => {
    const { container, observer, anchor } = await mountFollow();

    // The content keeps the box it had; only the container moves.
    container.shrinkPane(300);
    act(() => {
      observer.emit();
    });
    act(() => {
      runFrames();
    });

    assert.deepEqual(container.writes, [], 'resizing a pane must not request the latest anchor');
    assert.equal(anchor.element.getBoundingClientRect().top - container.element.getBoundingClientRect().top, 0);
  });

  it('leaves a pane that gets shorter alone while the user is away from the bottom', async () => {
    const { result, container, observer } = await mountFollow();
    document.body.appendChild(container.element);
    try {
      // The user wheels away, and the pane reports it: the intent the shrink
      // below has to be judged against.
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });
      container.scrollTo(container.bottom - 300);
      act(() => {
        dispatchScroll(container.element);
      });
      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'a wheel that carries the viewport away from the bottom is the user leaving it',
      );
      container.writes.length = 0;

      container.shrinkPane(300);
      act(() => {
        observer.emit();
      });
      act(() => {
        runFrames();
      });

      assert.deepEqual(
        container.writes,
        [],
        `a shrink must open the gap the user is holding, not close it; got ${JSON.stringify(container.writes)}`,
      );
      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'and must not re-attach the follow behind the user\'s back',
      );
    } finally {
      container.element.remove();
    }
  });

  /**
   * The first screen a chat opens on is often shorter than the pane, so it has no
   * scrollbar at all: the offset never moves and no `scroll` is ever raised. A
   * wheel up there is still the user reaching for older messages, and the prepend
   * that answers it ends with a restore whose anchor offset cannot be kept — the
   * clamp puts the viewport on the bottom, where a user who scrolled there would
   * sit. So neither the offset nor the `scroll` report the restore's own write
   * raises can say who wants the viewport there; the only thing left to go on is
   * that the newest thing that happened was the user's gesture.
   */
  it('keeps a prepend the wheel asked for out of the follow\'s hands', async () => {
    /** What the older page adds above the viewport, in CSS pixels. */
    const PREPENDED_PX = 1041;
    /** What the row that grows afterwards adds, in CSS pixels. */
    const GROWTH_PX = 480;

    const messages = new Map<string, NormalizedMessage[]>([
      [SESSION_A, [buildMessage(0, '2026-01-01T00:00:00.000Z')]],
    ]);
    const store = createStore(messages, { hasMore: true, prependCount: 1 });
    const { result, rerender } = await renderChatSessionState({
      session: { id: SESSION_A } as ProjectSession,
      store,
    });
    // The pane the criterion names: exactly as tall as its content, so there is no
    // offset to move and nothing for a wheel to report.
    const container = createResizableContainer(5776, 5776);
    const semanticAnchor = addSemanticAnchor(container.element, 'row-0', 0);
    (result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = container.element;

    const content = document.createElement('div');
    act(() => {
      attachContentRef(result.current.scrollContentRef, content);
    });
    const observer = FakeResizeObserver.latest;
    assert.ok(observer, 'attaching the content column must install a ResizeObserver');
    // The baseline layout, delivered once before anything is asked.
    act(() => {
      observer.emit();
    });
    // The session load reports whether an older page exists from a resolved
    // promise, and the wheel below is only a request for one if it does. It is
    // also the rerender that lets the session-open scroll below see the container
    // that was attached a moment ago.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    // The session-open scroll to the bottom re-scrolls every animation frame
    // until the height stops changing, so it is not a growth-driven writer at
    // all — but its frames are on the same queue as the follow's, so left armed
    // they would land in the window below and be read as the follow reacting to
    // growth. Run it to completion here. A pane exactly as tall as its content
    // has no offset to place and the first-open contract withholds the clamped
    // write, so the drain witnesses completion by no write landing afterwards
    // rather than by a write of its own.
    for (let frame = 0; frame < 6; frame += 1) {
      act(() => {
        runFrames();
      });
    }
    container.writes.length = 0;
    act(() => {
      runFrames();
    });
    assert.deepEqual(
      container.writes,
      [],
      'the session-open scroll must be finished before the window below opens',
    );
    // A pane exactly as tall as its content has one offset the browser will hold
    // it at, whatever a writer asks for. The fixture assigns rather than clamps,
    // so the clamp is applied here — as it is after the restore below.
    container.scrollTo(Math.min(container.scrollTop, container.bottom));
    assert.equal(
      container.scrollTop,
      0,
      'the first screen has to be sitting at the top, or the gesture below is not reaching for an older page',
    );
    assert.equal(
      container.element.scrollHeight,
      container.element.clientHeight,
      'the fixture has to be a first screen with no scrollbar',
    );
    container.writes.length = 0;

    // The listeners that attribute a scroll are on the window, so the pane has to
    // be a node the event can reach them through.
    document.body.appendChild(container.element);
    try {
      assert.equal(
        result.current.hasMoreMessages,
        true,
        'the fixture has to have an older page for the wheel to ask for',
      );

      // The gesture, through the entry the app really reads it from: a wheel aimed
      // at the pane. A pane with nothing to scroll raises no scroll behind it, so
      // the wheel is the whole evidence.
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });
      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'a wheel up over a first screen with nothing to scroll is still the user leaving the bottom',
      );

      // The prepend, through the pane's own scroll entry. The
      // restore state is captured synchronously inside the call and the fetch
      // resolves later, so the older page lands in between — the browser's own
      // ordering: capture → older page on screen → restore. Those rows are also
      // what drives the restore: it runs off the transcript growing, so a fixture
      // whose store never grew would be waiting for an effect that never re-runs.
      const pending = result.current.handleScroll();
      container.grow(PREPENDED_PX);
      semanticAnchor.prepend(PREPENDED_PX);
      messages.set(SESSION_A, [
        buildMessage(2, '2025-12-31T23:59:59.000Z'),
        ...messages.get(SESSION_A)!,
      ]);
      await act(async () => {
        await pending;
      });

      // The restore the prepend ends with. A pane that had no scrollable height
      // cannot keep the anchor's offset, so the write lands on the bottom; the
      // browser's clamp is not a write and is applied here as the fixture's own
      // step.
      assert.deepEqual(
        container.writes,
        [container.bottom],
        `the restore must land on the bottom of the pane it could not scroll; got ${JSON.stringify(container.writes)}`,
      );
      container.scrollTo(Math.min(container.scrollTop, container.bottom));

      // (a) The report that write raises. It came from the app placing the
      // viewport, and the pane it came from could not have been scrolled by the
      // user — reading it as intent is what hands the viewport back to the follow.
      act(() => {
        dispatchScroll(container.element);
      });
      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'the restore\'s own scroll report must not hand the viewport back to the follow',
      );

      // (b) The growth that follows. A row that gets taller in place, with no new
      // row and no store flush behind it.
      container.writes.length = 0;
      container.grow(GROWTH_PX);
      act(() => {
        observer.emit();
      });
      // Every deferred writer gets its chance: the follow's frame, and the delay a
      // row-triggered scroll is armed on.
      act(() => {
        runFrames();
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      assert.deepEqual(
        container.writes,
        [],
        `growth in place under a transcript the wheel took over must not move it; got ${JSON.stringify(container.writes)} stack=${(globalThis as unknown as { __scrollWriteStack?: string }).__scrollWriteStack}`,
      );

      // ...and the shape a real arrival takes: a new row in the store. A new row
      // is the one growth a row-count-driven writer would act on.
      messages.set(SESSION_A, [
        ...messages.get(SESSION_A)!,
        buildMessage(1, '2026-01-01T00:00:01.000Z'),
      ]);
      await act(async () => {
        rerender({ session: { id: SESSION_A } as ProjectSession });
      });
      act(() => {
        runFrames();
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      assert.deepEqual(
        container.writes,
        [],
        `a row the wheel's prepend did not ask for must not pull the viewport down; got ${JSON.stringify(container.writes)}`,
      );
      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'and must not re-attach the follow behind the user\'s back',
      );
    } finally {
      container.element.remove();
    }
  });

  /**
   * A smooth wheel's first step is often under a pixel. The report it raises is
   * inside the tolerance the direction comparison uses, so the report cannot
   * say "the user moved up" — and the near-bottom branch used to read the same
   * report as "still following", handing the viewport back to the follow over a
   * gesture that had already started. The wheel is taken at the input, and the
   * report that lands after it must not undo that claim.
   */
  it('keeps the pane detached through a sub-pixel first report', async () => {
    const { result, container, observer, commitGrownRow } = await mountFollow();
    document.body.appendChild(container.element);
    try {
      const atBottom = container.scrollTop;
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -0.5, bubbles: true }));
      });
      container.scrollTo(atBottom - 0.5);
      act(() => {
        dispatchScroll(container.element);
      });

      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'a sub-pixel wheel-up is still the user leaving the bottom',
      );

      // Every writer that could pull the viewport back is given its chance: the
      // growth the gesture's own arrival commits, the observer's report of it,
      // and the deferred placement a new row arms.
      container.writes.length = 0;
      container.grow(480);
      commitGrownRow();
      act(() => {
        observer.emit();
      });
      act(() => {
        runFrames();
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });

      assert.deepEqual(
        container.writes,
        [],
        `no deferred writer may pull a sub-pixel gesture back to the bottom; got ${JSON.stringify(container.writes)}`,
      );
      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'and no report may re-attach the follow behind the gesture',
      );
    } finally {
      container.element.remove();
    }
  });

  /**
   * The direction control for the case above: the same report path, moving the
   * other way. Without this, "no writes" would be equally true of a follow that
   * had simply stopped answering a report.
   */
  it('re-attaches when a report really moves down to the bottom', async () => {
    const { result, container } = await mountFollow();
    document.body.appendChild(container.element);
    try {
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });
      container.scrollTo(container.bottom - 400);
      act(() => {
        dispatchScroll(container.element);
      });
      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'premise: the wheel-up took the pane',
      );

      // A wheel down and the report that carries it to the bottom.
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true }));
      });
      container.scrollTo(container.bottom - 20);
      act(() => {
        dispatchScroll(container.element);
      });

      assert.equal(
        result.current.isUserScrolledUp,
        false,
        'a real downward move that reaches the bottom is the user returning',
      );
    } finally {
      container.element.remove();
    }
  });

  /**
   * A long conversation whose pages are all loaded has no older page to fetch,
   * but it still has somewhere to scroll — and the wheel up is still the user
   * going there. The older-page condition alone read that gesture as following
   * and left the follow in charge of the next growth.
   */
  it('detaches on a wheel up over a scrollable pane with no older page left', async () => {
    const { result, container } = await mountFollow();
    document.body.appendChild(container.element);
    try {
      assert.equal(
        result.current.hasMoreMessages,
        false,
        'premise: there is no older page left to fetch',
      );
      assert.ok(
        container.element.scrollHeight > container.element.clientHeight,
        'premise: the pane can still scroll',
      );

      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });

      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'a wheel up must detach whenever the pane can scroll, even with no page to fetch',
      );
    } finally {
      container.element.remove();
    }
  });

  /**
   * A write that moves the offset nowhere raises no `scroll`, so it must not
   * leave an echo behind. The stale echo would be consumed by the next report —
   * the user's own, from a gesture already in flight — and the direction that
   * report carries would never be read.
   */
  it('does not let a no-op write swallow the next report the user caused', async () => {
    const { result, container } = await mountFollow();
    document.body.appendChild(container.element);
    try {
      // The pane reports the offset the app's next placement targets.
      container.scrollTo(container.bottom);
      act(() => {
        dispatchScroll(container.element);
      });

      // A drag begins: the gesture window opens, no direction yet.
      act(() => {
        container.element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });

      // The app places the viewport exactly where it already is — a write with
      // no report behind it.
      act(() => {
        result.current.scrollToBottom();
      });
      container.writes.length = 0;

      // The drag's own report, moving the viewport up off the bottom.
      container.scrollTo(container.element.scrollHeight - 1000);
      act(() => {
        dispatchScroll(container.element);
      });

      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'the drag\'s report must be read, not consumed by an echo a no-op write left behind',
      );
    } finally {
      container.element.remove();
    }
  });
});

/**
 * The settle that re-seats the viewport while a freshly opened transcript's lazy
 * content reflows. It is the app placing the viewport, and a reader who takes
 * the pane in the meantime has made the newer claim: every later frame that
 * wrote the bottom back would be the app overriding a gesture it had already
 * seen.
 */
describe('initial settle ownership', () => {
  beforeEach(() => {
    pendingFrames = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pendingFrames.push(callback);
      return pendingFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
  });

  it('stops re-seating the bottom once the reader scrolls up', async () => {
    const session = { id: SESSION_A } as ProjectSession;
    const messages = new Map([[SESSION_A, [buildMessage(0, '2026-01-01T00:00:00.000Z')]]]);
    const store = createStore(messages);
    const { result } = await renderChatSessionState({ session, store });

    const container = createResizableContainer(5000, 500);
    (result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = container.element;

    // Let the first page load settle, so the initial scroll starts over the
    // pane that was attached a moment ago.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // The settle writes the bottom only when the pane is away from it: a pane
    // already seated at its only offset has nothing to place (the first-open
    // contract), so the fixture starts the viewport above it.
    container.scrollTo(0);

    // The premise: the settle is running and its first frame writes the bottom.
    act(() => {
      runFrames();
    });
    assert.ok(
      container.writes.length > 0
        && container.writes[container.writes.length - 1] === container.bottom,
      `the initial settle has to be running before the gesture below can stop it; wrote ${JSON.stringify(container.writes)}`,
    );
    container.writes.length = 0;

    document.body.appendChild(container.element);
    try {
      // The reader takes the pane while the content is still reflowing.
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });
      container.scrollTo(container.bottom - 300);
      act(() => {
        container.element.dispatchEvent(new Event('scroll'));
      });
      assert.equal(
        result.current.isUserScrolledUp,
        true,
        'premise: the gesture detached the pane',
      );
      container.writes.length = 0;

      // Every frame that was still armed for the settle.
      act(() => {
        runFrames();
      });
      act(() => {
        runFrames();
      });

      assert.deepEqual(
        container.writes,
        [],
        `the settle must not write the bottom back after the reader took the pane; got ${JSON.stringify(container.writes)}`,
      );
      assert.equal(
        container.scrollTop,
        container.bottom - 300,
        'the viewport must stay where the gesture put it',
      );
    } finally {
      container.element.remove();
    }
  });
});

/**
 * The first-open lifecycle, where an un-hydrated transcript and a re-entered
 * hydrated one are different: a cold open commits an empty transcript before its
 * first page lands (and the pane can stay too short to scroll after that page),
 * so the bottom placement has to stay owed until the rows are really laid out,
 * while a hydrated session re-entered later must keep its reading position.
 *
 * Driven through the controller directly, with the pane attached before the
 * first passive effect runs — the same order React gives the real component.
 */
describe('first open geometry settle', () => {
  beforeEach(() => {
    pendingFrames = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pendingFrames.push(callback);
      return pendingFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    FakeResizeObserver.latest = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  type FirstOpenProps = {
    transcript: unknown[];
    isLoadingSessionMessages: boolean;
    isActive: boolean;
  };

  function renderFirstOpen(
    container: ReturnType<typeof createResizableContainer>,
    initial: FirstOpenProps,
  ) {
    const scrollHandlerRef = { current: vi.fn() };
    const requestOlderPageRef = { current: vi.fn() };
    return renderHook(
      ({ transcript, isLoadingSessionMessages, isActive }: FirstOpenProps) => {
        const controller = useTranscriptScrollController({
          isActive,
          transcript,
          isLoadingSessionMessages,
          isFirstOpenFillActive: false,
          isPageLoadInFlight: () => false,
          hasOlderPage: false,
          paginationBusy: false,
          sessionKey: 'project-1:session-a',
          scrollHandlerRef,
          requestOlderPageRef,
        });
        // The pane and the content column are in the commit before any passive
        // effect runs, exactly as ChatMessagesPane's refs are.
        useLayoutEffect(() => {
          controller.containerRef.current = container.element;
        });
        useLayoutEffect(() => {
          controller.contentRef(container.element);
        }, []);
        return controller;
      },
      { initialProps: initial },
    );
  }

  it('keeps an un-hydrated first open owed through the empty commit and places the bottom when the first page lands', () => {
    const container = createResizableContainer(360, 500);
    const { rerender } = renderFirstOpen(container, {
      transcript: [],
      isLoadingSessionMessages: false,
      isActive: true,
    });

    // The cold open's first commit: the session hook has not asked for the first
    // page yet, so the transcript is empty. The settle must stay owed rather than
    // being consumed here, or the arriving page is never placed.
    act(() => {
      runFrames();
    });
    expect(container.writes).toEqual([]);

    // The first page lands while the pane is still shorter than its viewport —
    // the fixture the criterion names — and is still not the whole screen. A
    // short pane is already at its only offset, so the settle must not issue a
    // clamped bottom write; it stays owed and places the bottom once the pane can
    // actually scroll.
    container.grow(140);
    rerender({ transcript: [{ id: 'row-0' }], isLoadingSessionMessages: false, isActive: true });
    act(() => {
      runFrames();
    });
    expect(
      container.writes,
      'a short first screen must not receive a clamped bottom write',
    ).toEqual([]);

    // Late geometry: the rows' real heights arrive after the first placement.
    container.grow(2400);
    act(() => {
      runFrames();
    });
    act(() => {
      runFrames();
    });
    act(() => {
      runFrames();
    });

    assert.equal(
      container.writes[container.writes.length - 1],
      container.bottom,
      `the settle must end on the last grown bottom; writes were ${JSON.stringify(container.writes)}`,
    );

    // The settle is over: no further initialization writes.
    container.writes.length = 0;
    act(() => {
      runFrames();
    });
    assert.deepEqual(
      container.writes,
      [],
      `no initialization write may land after the settle completed; got ${JSON.stringify(container.writes)}`,
    );
  });

  it('does not finish while the first screen is still growing, and stops only after two unchanged frames', () => {
    const container = createResizableContainer(360, 500);
    renderFirstOpen(container, {
      transcript: [{ id: 'row-0' }],
      isLoadingSessionMessages: false,
      isActive: true,
    });

    act(() => {
      runFrames();
    });
    container.grow(1000);
    act(() => {
      runFrames();
    });
    act(() => {
      runFrames();
    });

    // One unchanged frame is not a settled first screen: this growth must still
    // be placed, which is only true if the settle did not already finish.
    container.grow(1000);
    act(() => {
      runFrames();
    });
    assert.equal(
      container.writes[container.writes.length - 1],
      container.bottom,
      `a growth after a single unchanged frame must be placed; writes were ${JSON.stringify(container.writes)}`,
    );

    act(() => {
      runFrames();
    });
    act(() => {
      runFrames();
    });
    container.writes.length = 0;
    act(() => {
      runFrames();
    });
    assert.deepEqual(
      container.writes,
      [],
      `two unchanged frames end the settle; got ${JSON.stringify(container.writes)}`,
    );
  });

  it('yields to an armed restore instead of writing the bottom over it', () => {
    const container = createResizableContainer(5000, 500);
    const { result } = renderFirstOpen(container, {
      transcript: [{ id: 'row-0' }],
      isLoadingSessionMessages: false,
      isActive: true,
    });

    act(() => {
      result.current.armRestore({ semanticAnchor: null, capturedInputSequence: 0 });
    });
    act(() => {
      runFrames();
    });

    assert.deepEqual(
      container.writes,
      [],
      `an armed restore owns the viewport; the settle wrote ${JSON.stringify(container.writes)}`,
    );
  });

  it('preserves a hydrated session semantic anchor on re-entry instead of restoring a stale raw offset', () => {
    const container = createResizableContainer(5000, 500);
    addSemanticAnchor(container.element, 'row-0', 100);
    document.body.appendChild(container.element);
    try {
      const { rerender } = renderFirstOpen(container, {
        transcript: [{ id: 'row-0' }],
        isLoadingSessionMessages: false,
        isActive: true,
      });
      // Let the first-open settle finish so re-entry cannot be confused with it.
      for (let frame = 0; frame < 6; frame += 1) {
        act(() => {
          runFrames();
        });
      }
      container.writes.length = 0;

      // The reader scrolls up and the gesture is read by the real listener.
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true }));
      });
      container.scrollTo(1400);
      act(() => {
        container.element.dispatchEvent(new Event('scroll'));
      });
      // A render mirrors the offset the re-activation restores.
      rerender({ transcript: [{ id: 'row-0' }], isLoadingSessionMessages: false, isActive: true });
      // Leave the view, then come back to the same hydrated session.
      rerender({ transcript: [{ id: 'row-0' }], isLoadingSessionMessages: false, isActive: false });
      container.writes.length = 0;
      rerender({ transcript: [{ id: 'row-0' }], isLoadingSessionMessages: false, isActive: true });

      assert.deepEqual(
        container.writes,
        [],
        `re-entry must leave the already-stable semantic anchor at its coordinate; wrote ${JSON.stringify(container.writes)}`,
      );
    } finally {
      container.element.remove();
    }
  });
});

describe('search jump ownership', () => {
  it('does not follow the user into the next session', { timeout: 20_000 }, async () => {
    const messages = new Map<string, NormalizedMessage[]>([
      [SESSION_A, [buildMessage(0, '2026-01-01T00:00:00.000Z')]],
      [SESSION_B, [buildMessage(1, '2026-01-01T00:00:05.000Z')]],
    ]);
    const store = createStore(messages);
    const searchSession = {
      id: SESSION_A,
      __searchTargetSnippet: 'message 0',
      __searchTargetTimestamp: '2026-01-01T00:00:00.000Z',
    } as unknown as ProjectSession;

    const { result, rerender } = await renderChatSessionState({ session: searchSession, store });

    const container = createContainer(5000, 500);
    // The row session B renders. The jump requested against session A resolves
    // by timestamp, and on its last retry it accepts the nearest row it can
    // find — which, after the switch, is this one.
    const sessionBRow = document.createElement('div');
    sessionBRow.setAttribute('data-message-timestamp', '2026-01-01T00:00:05.000Z');
    container.element.appendChild(sessionBRow);

    (result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = container.element;
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    // Let the jump arm and start retrying.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    // The user gives up waiting and opens a different session.
    await act(async () => {
      rerender({ session: { id: SESSION_B } as ProjectSession });
    });

    // Let the whole retry budget elapse (20 retries, 150ms apart).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3400);
    });

    assert.equal(
      scrollIntoView.mock.calls.length,
      0,
      'a jump requested in the previous session must not scroll the new one',
    );
    assert.equal(
      container.element.querySelectorAll('.search-highlight-flash').length,
      0,
      'and must not flash the search highlight on one of its rows',
    );
  });
});

/**
 * The controller as the transcript's only scroll writer, driven without the
 * session hook: restore and jump placement through its own channel, the detach
 * it settles, and the listeners/observer it owns for its lifetime.
 */
describe('transcript scroll controller ownership', () => {
  beforeEach(() => {
    pendingFrames = [];
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pendingFrames.push(callback);
      return pendingFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    FakeResizeObserver.latest = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function renderController(
    initialTranscript: unknown[] = [],
    options: { hasOlderPage?: boolean; requestOlderPage?: () => void | Promise<void> } = {},
  ) {
    const scrollHandler = vi.fn();
    const requestOlderPage = vi.fn(options.requestOlderPage ?? (() => undefined));
    // Stable ref objects, as the production hook's own `useRef`s are: inline
    // literals change identity every render and would re-install the controller's
    // listeners, which is not a shape the app has.
    const scrollHandlerRef = { current: scrollHandler };
    const requestOlderPageRef = { current: requestOlderPage };
    const view = renderHook(
      ({ transcript }: { transcript: unknown[] }) => useTranscriptScrollController({
        isActive: true,
        transcript,
        isLoadingSessionMessages: false,
        isFirstOpenFillActive: false,
        isPageLoadInFlight: () => false,
        hasOlderPage: options.hasOlderPage ?? false,
        paginationBusy: false,
        sessionKey: 'project-1:session-a',
        scrollHandlerRef,
        requestOlderPageRef,
      }),
      { initialProps: { transcript: initialTranscript } },
    );
    return { ...view, scrollHandler, requestOlderPage };
  }

  it('applies a captured reading position through its own single write channel', async () => {
    const { result, rerender } = renderController([{ id: 'row-0' }]);
    const container = createResizableContainer(5000, 500);
    const anchor = addSemanticAnchor(container.element, 'row-0', 0);
    result.current.containerRef.current = container.element;

    // Let the session-open settle finish so its frames cannot be read as the
    // restore.
    for (let frame = 0; frame < 6; frame += 1) {
      act(() => {
        runFrames();
      });
    }
    container.writes.length = 0;

    const captured = result.current.captureReadingPosition();
    assert.ok(captured, 'the pane has to yield a reading position');
    result.current.armRestore(captured);

    // The older page adds 400px above the reader. Its semantic row moves down
    // by the same amount until the restore keeps its pane-relative coordinate.
    container.grow(400);
    anchor.prepend(400);
    act(() => {
      rerender({ transcript: [{ id: 'row-0' }, { id: 'older-row' }] });
    });

    expect(container.writes).toEqual([5000 - 500 + 400]);
  });

  it('applies an armed restore on the next commit even when the transcript length did not change', () => {
    const { result, rerender } = renderController([{ id: 'row-0' }]);
    const container = createResizableContainer(5000, 500);
    const anchor = addSemanticAnchor(container.element, 'row-0', 0);
    result.current.containerRef.current = container.element;

    // Let the session-open settle finish, then start from a quiet pane.
    for (let frame = 0; frame < 6; frame += 1) {
      act(() => {
        runFrames();
      });
    }
    container.writes.length = 0;

    const captured = result.current.captureReadingPosition();
    assert.ok(captured, 'the pane has to yield a reading position');

    // The older page's rows already reached the store in a flush of their own,
    // so the commit after the read arms the restore changes only pagination
    // state — the transcript is the same length it was. The restore still has
    // to be applied: it cannot wait for a length change that already happened.
    result.current.armRestore(captured);
    container.grow(400);
    anchor.prepend(400);
    rerender({ transcript: [{ id: 'row-0' }] });

    assert.deepEqual(
      container.writes,
      [4900],
      `the restore must apply on the commit that follows the read; wrote ${JSON.stringify(container.writes)}`,
    );
  });

  it('lets an explicit bottom command replace the semantic anchor with the tail', () => {
    const { result } = renderController([{ id: 'row-0' }]);
    const container = createContainer(5000, 500);
    result.current.containerRef.current = container.element;
    container.element.scrollTop = 3000;
    container.writes.length = 0;

    act(() => {
      result.current.placeAtBottom();
    });

    expect(container.writes).toEqual([4500]);
  });

  it('places a jump target through the single writer and settles the detach itself', async () => {
    const { result } = renderController();
    const container = createContainer(5000, 500);
    const target = document.createElement('div');
    target.setAttribute('data-message-anchor-id', 'anchor-1');
    target.getBoundingClientRect = () => ({ top: -1000 } as DOMRect);
    container.element.appendChild(target);
    result.current.containerRef.current = container.element;
    container.writes.length = 0;

    act(() => {
      result.current.beginJump();
      result.current.placeJump('anchor-1', () => true);
    });
    act(() => {
      runFrames();
    });

    // The target is above the visible window, so centring it moves the pane
    // away from the initial bottom. The jump settles the intent as detached.
    expect(container.writes).toEqual([3250]);
    expect(result.current.isUserScrolledUp).toBe(true);
    expect(result.current.isReaderDetached()).toBe(true);
    expect(target.classList.contains('search-highlight-flash')).toBe(true);
    expect(result.current.isJumpActive()).toBe(true);
  });

  it('takes a wheel-up over the pane as the reader detaching, and ignores a bare scroll', () => {
    const { result } = renderController();
    const container = createResizableContainer(5000, 500);
    document.body.appendChild(container.element);
    try {
      result.current.containerRef.current = container.element;

      // The browser's own scroll: no input in front of it, so no intent.
      act(() => {
        container.element.dispatchEvent(new Event('scroll'));
      });
      expect(result.current.isUserScrolledUp).toBe(false);

      // A wheel up aimed at the pane is the user reaching for older content.
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });
      expect(result.current.isUserScrolledUp).toBe(true);

      // And the guarded placement refuses to pull the pane back afterwards.
      container.scrollTo(container.bottom - 300);
      container.writes.length = 0;
      act(() => {
        result.current.scrollToBottom();
      });
      expect(container.writes).toEqual([]);
    } finally {
      container.element.remove();
    }
  });

  it('marks the app\'s own placement as programmatic so it cannot start an older-page read', () => {
    const { result, scrollHandler } = renderController([{ id: 'row-0' }]);
    const container = createResizableContainer(3000, 500);
    result.current.containerRef.current = container.element;
    container.writes.length = 0;

    // A placement the app makes itself (the initial settle's own write is the
    // shape): the report it raises must reach the session layer flagged as
    // programmatic, where a proximity prefetch is refused.
    act(() => {
      result.current.placeAtBottom();
    });
    act(() => {
      void result.current.handleScroll();
    });
    expect(scrollHandler).toHaveBeenCalledTimes(1);
    expect(
      scrollHandler.mock.calls[0][2],
      'the app\'s placement must be forwarded as programmatic',
    ).toBe(true);
  });

  it('marks a wheel-driven report as real input, not programmatic', () => {
    const { result, scrollHandler } = renderController([{ id: 'row-0' }]);
    const container = createResizableContainer(3000, 500);
    document.body.appendChild(container.element);
    try {
      result.current.containerRef.current = container.element;

      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });
      container.scrollTo(container.bottom - 400);
      act(() => {
        void result.current.handleScroll();
      });

      expect(scrollHandler).toHaveBeenCalledTimes(1);
      expect(
        scrollHandler.mock.calls[0][2],
        'a gesture report must still be able to prefetch older history',
      ).toBe(false);
    } finally {
      container.element.remove();
    }
  });

  it('owns its listeners and observer for exactly its lifetime', () => {
    const { result, unmount } = renderController();
    const content = document.createElement('div');
    act(() => {
      result.current.contentRef(content);
    });
    const observer = FakeResizeObserver.latest;
    assert.ok(observer, 'the content column installs an observer');
    expect(observer.observed).toEqual([content]);

    const removed: string[] = [];
    const removeListener = window.removeEventListener.bind(window);
    const spy = vi.spyOn(window, 'removeEventListener').mockImplementation((type, ...rest) => {
      removed.push(type);
      return removeListener(type, ...rest as [EventListenerOrEventListenerObject, boolean | EventListenerOptions | undefined]);
    });
    try {
      unmount();
    } finally {
      spy.mockRestore();
    }
    expect(removed).toContain('wheel');
    expect(removed).toContain('scroll');
    expect(removed).toContain('keydown');

    // The ref callback's null call is the observer tear-down.
    act(() => {
      result.current.contentRef(null);
    });
    expect(observer.observed).toEqual([]);
  });
});

/**
 * Every input that can carry direction, driven through the controller's real
 * listeners. The shared contract is what decides "older"; the dispatcher those
 * listeners call is the session layer's one guarded entry.
 */
describe('direction intent over the real listeners', () => {
  beforeEach(() => {
    pendingFrames = [];
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pendingFrames.push(callback);
      return pendingFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    FakeResizeObserver.latest = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function renderController(
    initialTranscript: unknown[] = [],
    options: { hasOlderPage?: boolean; requestOlderPage?: () => void | Promise<void> } = {},
  ) {
    const scrollHandler = vi.fn();
    const requestOlderPage = vi.fn(options.requestOlderPage ?? (() => undefined));
    // Stable ref objects, as the production hook's own `useRef`s are: inline
    // literals change identity every render and would re-install the controller's
    // listeners, which is not a shape the app has.
    const scrollHandlerRef = { current: scrollHandler };
    const requestOlderPageRef = { current: requestOlderPage };
    const view = renderHook(
      ({ transcript }: { transcript: unknown[] }) => useTranscriptScrollController({
        isActive: true,
        transcript,
        isLoadingSessionMessages: false,
        isFirstOpenFillActive: false,
        isPageLoadInFlight: () => false,
        hasOlderPage: options.hasOlderPage ?? false,
        paginationBusy: false,
        sessionKey: 'project-1:session-a',
        scrollHandlerRef,
        requestOlderPageRef,
      }),
      { initialProps: { transcript: initialTranscript } },
    );
    return { ...view, scrollHandler, requestOlderPage };
  }

  const wheel = (element: HTMLElement, deltaY: number) => {
    element.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true }));
  };
  const touch = (element: HTMLElement, type: 'touchstart' | 'touchmove', clientY: number) => {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, 'touches', { value: [{ clientY }] });
    Object.defineProperty(event, 'changedTouches', { value: [{ clientY }] });
    element.dispatchEvent(event);
  };
  const key = (element: HTMLElement, name: string) => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  };

  it('asks for an older page on an upward wheel when the first page cannot scroll, and not on a downward one', () => {
    const { result, requestOlderPage } = renderController([], { hasOlderPage: true });
    // Exactly as tall as its content: no overflow, so the browser will raise no
    // `scroll` report for a gesture to trigger the proximity prefetch with.
    const container = createResizableContainer(500, 500);
    document.body.appendChild(container.element);
    try {
      result.current.containerRef.current = container.element;

      act(() => {
        wheel(container.element, 120);
      });
      expect(requestOlderPage, 'a downward gesture at the top asks for nothing older').not.toHaveBeenCalled();
      expect(result.current.isUserScrolledUp).toBe(false);

      act(() => {
        wheel(container.element, -120);
      });
      expect(requestOlderPage).toHaveBeenCalledTimes(1);
      expect(
        result.current.isUserScrolledUp,
        'a wheel up over a first screen with nothing to scroll is still the reader leaving the bottom',
      ).toBe(true);
    } finally {
      container.element.remove();
    }
  });

  it('reads a touch drag and the scroll keys through the same direction contract', () => {
    const { result, requestOlderPage } = renderController([], { hasOlderPage: true });
    const container = createResizableContainer(500, 500);
    document.body.appendChild(container.element);
    try {
      result.current.containerRef.current = container.element;

      // A finger dragged down pulls older content into the viewport.
      act(() => {
        touch(container.element, 'touchstart', 200);
        touch(container.element, 'touchmove', 260);
      });
      expect(requestOlderPage).toHaveBeenCalledTimes(1);

      // Dragged up is the tail direction: no older page.
      act(() => {
        vi.advanceTimersByTime(250);
      });
      act(() => {
        touch(container.element, 'touchstart', 260);
        touch(container.element, 'touchmove', 200);
      });
      expect(requestOlderPage).toHaveBeenCalledTimes(1);

      requestOlderPage.mockClear();
      act(() => {
        vi.advanceTimersByTime(250);
      });
      act(() => {
        key(container.element, 'PageUp');
      });
      expect(requestOlderPage).toHaveBeenCalledTimes(1);
      act(() => {
        vi.advanceTimersByTime(250);
      });
      act(() => {
        key(container.element, 'ArrowUp');
      });
      expect(requestOlderPage).toHaveBeenCalledTimes(2);
      act(() => {
        vi.advanceTimersByTime(250);
      });
      act(() => {
        key(container.element, 'ArrowDown');
      });
      expect(requestOlderPage, 'a down key is not older intent').toHaveBeenCalledTimes(2);
    } finally {
      container.element.remove();
    }
  });

  it('reads scrollbar movement from the offset its report carries', () => {
    const { result, requestOlderPage } = renderController([], { hasOlderPage: true });
    const container = createResizableContainer(5000, 500);
    document.body.appendChild(container.element);
    try {
      result.current.containerRef.current = container.element;
      // A bare report with no gesture open only re-seats the direction baseline.
      act(() => {
        container.element.dispatchEvent(new Event('scroll', { bubbles: true }));
      });

      // The press is the evidence that a scrollbar drag is a gesture; the report
      // it lets through carries the direction — and arrives at the loaded window's
      // top edge, where a reach for older rows belongs.
      act(() => {
        container.element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        container.scrollTo(OLDER_PAGE_TOP_EDGE_PX);
        container.element.dispatchEvent(new Event('scroll', { bubbles: true }));
      });

      expect(requestOlderPage).toHaveBeenCalledTimes(1);
      expect(result.current.isUserScrolledUp).toBe(true);
    } finally {
      container.element.remove();
    }
  });

  it('never lets a wheel up deep in a long transcript ask for a page', () => {
    const { result, requestOlderPage } = renderController([], { hasOlderPage: true });
    // 4500/500: far below the loaded window's top edge (120px). The auto-load no
    // longer arms two screens early, so this gesture must not jump the gun.
    const container = createResizableContainer(5000, 500);
    document.body.appendChild(container.element);
    try {
      result.current.containerRef.current = container.element;
      act(() => {
        wheel(container.element, -120);
      });
      expect(
        requestOlderPage,
        'mid-window the reader has not reached the edge; the intent must not ask',
      ).not.toHaveBeenCalled();
      expect(result.current.isUserScrolledUp, 'the reader is still leaving the bottom').toBe(true);
    } finally {
      container.element.remove();
    }
  });

  it('asks for at most one older page per gesture, and a new gesture may ask again', () => {
    const { result, requestOlderPage } = renderController([], { hasOlderPage: true });
    const container = createResizableContainer(500, 500);
    document.body.appendChild(container.element);
    try {
      result.current.containerRef.current = container.element;
      act(() => {
        wheel(container.element, -120);
        wheel(container.element, -120);
      });
      expect(requestOlderPage, 'one reach for older rows is one page').toHaveBeenCalledTimes(1);

      // The gesture window ends; a fresh one is a fresh request.
      act(() => {
        vi.advanceTimersByTime(250);
      });
      act(() => {
        wheel(container.element, -120);
      });
      expect(requestOlderPage).toHaveBeenCalledTimes(2);
    } finally {
      container.element.remove();
    }
  });

  it('never classifies the programmatic anchor restore as user intent', () => {
    const { result, rerender, requestOlderPage } = renderController([{ id: 'row-0' }], { hasOlderPage: true });
    const container = createResizableContainer(5000, 500);
    document.body.appendChild(container.element);
    try {
      result.current.containerRef.current = container.element;
      // Let the session-open settle finish; its frames are the app's writes.
      for (let frame = 0; frame < 6; frame += 1) {
        act(() => {
          runFrames();
        });
      }

      const captured = result.current.captureReadingPosition();
      assert.ok(captured, 'the pane has to yield a reading position');
      result.current.armRestore(captured);
      container.grow(400);
      act(() => {
        rerender({ transcript: [{ id: 'row-0' }, { id: 'older-row' }] });
      });
      // The report the app's own write raises is not input either.
      act(() => {
        container.element.dispatchEvent(new Event('scroll', { bubbles: true }));
      });

      expect(
        requestOlderPage,
        'the prepend restore is the app placing the viewport, not a reader gesture',
      ).not.toHaveBeenCalled();
    } finally {
      container.element.remove();
    }
  });
});

/**
 * The session layer's one older-page dispatcher, as the direction intent and the
 * proximity prefetch both enter it. A gesture and a prefetch contending for the
 * same arrival must produce one request, not two.
 */
describe('shared older-page dispatcher', () => {
  async function mountWithOlderPage(fetchMoreOverride?: () => Promise<unknown>) {
    const messages = new Map<string, NormalizedMessage[]>([
      [SESSION_A, [buildMessage(0, '2026-01-01T00:00:00.000Z')]],
    ]);
    const store = createStore(messages, { hasMore: true, prependCount: 1 });
    if (fetchMoreOverride) {
      (store as unknown as { fetchMore: ReturnType<typeof vi.fn> }).fetchMore = vi.fn(fetchMoreOverride);
    }
    const view = await renderChatSessionState({
      session: { id: SESSION_A } as ProjectSession,
      store,
    });
    // The first page reports whether an older page exists from a resolved
    // promise; the dispatcher gates on that reading.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const container = createResizableContainer(500, 500);
    document.body.appendChild(container.element);
    (view.result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = container.element;
    return { ...view, store, container };
  }

  it('loads one page on an upward gesture over a short first page, and none on a downward one', async () => {
    const { store, container } = await mountWithOlderPage();
    try {
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(store.fetchMore, 'downward intent must not ask for older history').not.toHaveBeenCalled();

      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(store.fetchMore).toHaveBeenCalledTimes(1);
      expect((store.fetchMore.mock.calls[0] as unknown[])[1]).toMatchObject({ limit: OLDER_MESSAGES_PAGE_SIZE });
    } finally {
      container.element.remove();
    }
  });

  it('cannot issue a second request while one page is already in flight', async () => {
    let release: (value: unknown) => void = () => undefined;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const { store, container } = await mountWithOlderPage(() => pending);
    try {
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      // The gesture continues while the first page is still travelling.
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(store.fetchMore).toHaveBeenCalledTimes(1);

      release({
        slot: { fetchedAt: 1, status: 'idle', total: 2, hasMore: true, offset: 2 },
        prependedCount: 1,
      });
      await act(async () => {
        await pending;
      });
    } finally {
      container.element.remove();
    }
  });
});

/**
 * The boundary the refactor has to keep: the controller is the scroll writer and
 * never touches the session store; the session hook keeps the store and the
 * pagination reads, but no `scrollTop` write of its own.
 */
describe('viewport ownership boundary', () => {
  const readModule = (relative: string) =>
    readFileSync(new URL(relative, import.meta.url), 'utf8');

  it('keeps the store out of the controller and every scrollTop write in it', () => {
    const controller = readModule('../../chat-session/scroll/transcriptScrollController.ts');
    const session = readModule('../../chat-session/hooks/chatSessionController.ts');

    expect(controller).not.toMatch(/useSessionStore|sessionStore|loadWindowAround|fetchMore/);
    expect(controller).toMatch(/container\.scrollTop = requested;/);
    expect(session).toMatch(/sessionStore\.fetchMore/);
    expect(session).not.toMatch(/\.scrollTop\s*=/);
  });
});

/**
 * The phase the React-free runtime owes its owners: a layout effect runs after
 * React has mutated the DOM and before the browser paints.
 *
 * `useController` hands the owner its inputs during React's *render*
 * (`setInputs`), where the DOM is still the previous commit's. An owner layout
 * effect flushed there reads the layout it rendered against rather than the one
 * its commit produced — which is exactly how the transcript's growth follow lost
 * a frame: it read the old `scrollHeight`, judged the pane already pinned, and
 * the ResizeObserver's next-frame fallback was the only writer left.
 */
describe('react-free owner effect phase', () => {
  it('runs a layout effect against the DOM its commit mutated, not the pre-commit layout', () => {
    const readings: string[] = [];
    // A value that only changes at commit, the way React writes the DOM: if the
    // runtime flushes during render, it can only ever read the previous commit.
    const committed = { current: 'pre-commit' };
    const create = (inputs: { step: number }) =>
      createControllerRuntime(
        (hooks, args) => {
          hooks.useLayoutEffect(() => {
            readings.push(committed.current);
          }, [args.step]);
          return args.step;
        },
        inputs,
      );

    const view = renderHook(
      ({ step }: { step: number }) => {
        // The commit's own mutation: after React wrote the tree, before paint.
        useLayoutEffect(() => {
          committed.current = `commit-${step}`;
        });
        return useController(create, { step });
      },
      { initialProps: { step: 0 } },
    );

    expect(readings, 'the mount pass must see its own commit').toEqual(['commit-0']);

    readings.length = 0;
    act(() => {
      view.rerender({ step: 1 });
    });

    expect(
      readings,
      'a layout effect flushed during render reads the previous commit; it must read the DOM its own commit produced',
    ).toEqual(['commit-1']);
  });
});

describe('fresh attached-latest short first screen fill', () => {
  beforeEach(() => {
    pendingFrames = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pendingFrames.push(callback);
      return pendingFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /**
   * A store whose first page is held by a deferred promise, so the pane can be
   * in the viewport ref before the fill is triggered. The held window is the
   * newest 20 rows of a 200-row session; each older page prepends 50 rows and
   * grows the pane the way the drawn rows would.
   */
  function createFirstPageDeferredStore(onPage: () => void) {
    let hydrated = false;
    let start = 180;
    let rows: NormalizedMessage[] = [];
    const firstPage = (() => {
      let resolve!: (value: unknown) => void;
      const promise = new Promise((resolver) => { resolve = resolver; });
      return { promise, resolve };
    })();
    const slot = () => ({
      fetchedAt: hydrated ? 1 : undefined,
      status: 'idle' as const,
      total: 200,
      hasMore: true,
      offset: 200 - start,
      startIndex: start,
      endIndex: 200,
      attached: true,
    });

    const store = {
      fetchFromServer: vi.fn(() => firstPage.promise),
      fetchMore: vi.fn(async () => {
        const from = Math.max(0, start - OLDER_MESSAGES_PAGE_SIZE);
        const prependedCount = start - from;
        rows = [
          ...Array.from({ length: prependedCount }, (_, index) => buildMessage(from + index, new Date(2026, 0, 1, 0, 0, from + index).toISOString())),
          ...rows,
        ];
        start = from;
        onPage();
        return { slot: slot(), prependedCount };
      }),
      appendRealtime: vi.fn(),
      refreshLatestFromServer: vi.fn(async () => ({ slot: slot(), applied: true, changed: false, deferred: false })),
      setActiveSession: vi.fn(),
      isStale: vi.fn(() => false),
      updateStreaming: vi.fn(),
      finalizeStreaming: vi.fn(),
      getMessages: vi.fn(() => rows),
      getSessionSlot: vi.fn(() => slot()),
      getTurnInterrupted: vi.fn(() => null),
    };

    const landFirstPage = () => {
      hydrated = true;
      rows = Array.from({ length: 20 }, (_, index) => buildMessage(180 + index, new Date(2026, 0, 1, 0, 0, 180 + index).toISOString()));
      firstPage.resolve(slot());
    };

    return { store, landFirstPage };
  }

  it('reads older pages until the short first screen overflows and leaves the viewport at the bottom', async () => {
    const pane = createResizableContainer(400, 900);
    pane.scrollTo(0);
    const { store, landFirstPage } = createFirstPageDeferredStore(() => pane.grow(3000));

    const rendered = await renderChatSessionState({
      session: { id: SESSION_A } as ProjectSession,
      store: store as unknown as ReturnType<typeof createStore>,
    });
    (rendered.result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = pane.element;

    landFirstPage();
    await act(async () => { await Promise.resolve(); });
    for (let index = 0; index < 30; index += 1) {
      await act(async () => {
        runFrames();
        await Promise.resolve();
      });
    }

    assert.equal(store.fetchMore.mock.calls.length, 1, 'one older page overflows the short first screen');
    assert.equal(
      pane.element.scrollTop,
      pane.bottom,
      'the prepended page must leave the fresh open on the latest-tail bottom anchor',
    );
  });
});
