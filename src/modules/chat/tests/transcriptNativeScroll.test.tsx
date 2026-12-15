import assert from 'node:assert/strict';

import { act, render, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useTranscriptScrollController } from '@/modules/chat-session';
import LazyMessageRow from '@/modules/chat/transcript/LazyMessageRow';
import type { LazyRowObserver } from '@/modules/chat-transcript';

/**
 * Native-first scroll ownership.
 *
 * The controller used to disable the browser's own anchoring on the first
 * trusted input and then correct the pane itself on every resize, so ordinary
 * reading bounced whenever a lazy row above the viewport re-measured. The
 * behaviour these cases pin is the boundary the criteria name: a plain gesture
 * and an ordinary row-height change are the browser's; only an explicit
 * operation (a captured reading position, an older-page prepend) takes the pane
 * back, and it hands it back to native anchoring once it has settled.
 */

/** A pane whose content height, viewport height and offset the spec drives. */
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
    },
  });

  return {
    element: element as HTMLDivElement,
    writes,
    get bottom() {
      return height - viewport;
    },
    get scrollTop() {
      return top;
    },
    /** Grows the content the way a taller row above the viewport does. */
    grow: (delta: number) => {
      height += delta;
    },
    /** Moves the viewport the way a gesture does. */
    scrollTo: (next: number) => {
      top = next;
    },
  };
}

/** Stands in for the browser's ResizeObserver; the spec emits its notification by hand. */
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

/** A row anchor whose pane-relative coordinate the fixture can move. */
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
    prepend: (delta: number) => {
      contentTop += delta;
    },
  };
}

function renderController(initialTranscript: unknown[] = []) {
  const scrollHandler = vi.fn();
  const requestOlderPage = vi.fn();
  const scrollHandlerRef = { current: scrollHandler };
  const requestOlderPageRef = { current: requestOlderPage };
  const view = renderHook(
    ({ transcript }: { transcript: unknown[] }) => useTranscriptScrollController({
      isActive: true,
      transcript,
      isLoadingSessionMessages: false,
      isFirstOpenFillActive: false,
      isPageLoadInFlight: () => false,
      hasOlderPage: false,
      paginationBusy: false,
      sessionKey: 'project-1:session-a',
      scrollHandlerRef,
      requestOlderPageRef,
    }),
    { initialProps: { transcript: initialTranscript } },
  );
  return { ...view, scrollHandler, requestOlderPage };
}

beforeEach(() => {
  FakeResizeObserver.latest = null;
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('native-first viewport', () => {
  beforeEach(() => {
    pendingFrames = [];
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pendingFrames.push(callback);
      return pendingFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    // The controller consults the browser's observer; the spec drives the
    // notification by hand, so it must be the stub, not jsdom's absence.
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    FakeResizeObserver.latest = null;
    localStorage.clear();
  });

  /** Attaches the pane and the content column the follow observes. */
  function attachPane(
    controller: ReturnType<typeof useTranscriptScrollController>,
    container: ReturnType<typeof createResizableContainer>,
  ) {
    result(controller, container.element);
    const content = document.createElement('div');
    act(() => {
      controller.contentRef(content);
    });
    return FakeResizeObserver.latest!;
  }

  function result(controller: ReturnType<typeof useTranscriptScrollController>, pane: HTMLDivElement) {
    controller.containerRef.current = pane;
  }

  it('leaves an ordinary gesture and an ordinary row re-measurement to native anchoring', () => {
    const { result: controller } = renderController([{ id: 'row-0' }]);
    const container = createResizableContainer(5000, 500);
    const anchor = addSemanticAnchor(container.element, 'row-0', 0);
    const observer = attachPane(controller.current, container);
    document.body.appendChild(container.element);

    try {
      // Drain the first-open settle so its frames cannot be read as the resize.
      for (let frame = 0; frame < 6; frame += 1) {
        act(() => {
          runFrames();
        });
      }
      container.writes.length = 0;

      // The reader wheels up into the middle of a fully loaded transcript.
      act(() => {
        container.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });
      container.scrollTo(container.bottom - 400);
      const gestureTop = container.scrollTop;
      act(() => {
        container.element.dispatchEvent(new Event('scroll'));
      });
      expect(controller.current.isUserScrolledUp).toBe(true);

      // A row above the viewport re-measures — the browser's own anchoring has
      // already moved the offset, and the app must not write over that pan.
      container.grow(314);
      anchor.prepend(314);
      container.scrollTo(container.scrollTop);
      act(() => {
        observer.emit();
      });
      act(() => {
        runFrames();
      });

      assert.deepEqual(
        container.writes,
        [],
        `ordinary reading and ordinary re-measurement must cost no application write; got ${JSON.stringify(container.writes)}`,
      );
      expect(
        container.element.style.overflowAnchor,
        'a plain gesture must hand the pane back to native anchoring',
      ).not.toBe('none');
      expect(
        container.scrollTop,
        'the app must leave the offset exactly where the gesture and the browser pan put it',
      ).toBe(gestureTop);
    } finally {
      container.element.remove();
    }
  });

  it('takes the pane back for a captured reading position, then hands it to native anchoring', () => {
    const { result: controller, rerender } = renderController([{ id: 'row-0' }]);
    const container = createResizableContainer(5000, 500);
    const anchor = addSemanticAnchor(container.element, 'row-0', 0);
    attachPane(controller.current, container);

    for (let frame = 0; frame < 6; frame += 1) {
      act(() => {
        runFrames();
      });
    }
    container.writes.length = 0;

    // The older-page read captures the reading position before the fetch, so the
    // operation owns the pane while the prepended rows commit.
    const captured = controller.current.captureReadingPosition(container.element, 'prefetch');
    assert.ok(captured, 'the pane has to yield a reading position');
    controller.current.armRestore(captured);

    container.grow(400);
    anchor.prepend(400);
    act(() => {
      rerender({ transcript: [{ id: 'row-0' }, { id: 'older-row' }] });
    });

    assert.deepEqual(
      container.writes,
      [4900],
      `the prepend restore must hold the captured row; got ${JSON.stringify(container.writes)}`,
    );
    expect(
      container.element.style.overflowAnchor,
      'while the operation owns the pane native anchoring stays off',
    ).toBe('none');

    // Its placement settles: the pane returns to native anchoring.
    for (let frame = 0; frame < 8; frame += 1) {
      act(() => {
        runFrames();
      });
    }
    expect(
      container.element.style.overflowAnchor,
      'a settled operation must restore native anchoring',
    ).not.toBe('none');
  });

  it('does not write the bottom when a settled operation is followed by ordinary growth', () => {
    const { result: controller, rerender } = renderController([{ id: 'row-0' }]);
    const container = createResizableContainer(5000, 500);
    const anchor = addSemanticAnchor(container.element, 'row-0', 0);
    const observer = attachPane(controller.current, container);

    for (let frame = 0; frame < 6; frame += 1) {
      act(() => {
        runFrames();
      });
    }
    container.writes.length = 0;

    const captured = controller.current.captureReadingPosition(container.element, 'prefetch');
    assert.ok(captured);
    controller.current.armRestore(captured);
    container.grow(400);
    anchor.prepend(400);
    act(() => {
      rerender({ transcript: [{ id: 'row-0' }, { id: 'older-row' }] });
    });
    for (let frame = 0; frame < 8; frame += 1) {
      act(() => {
        runFrames();
      });
    }
    container.writes.length = 0;

    // Once the operation has settled, growth below the anchor is the browser's.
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
      `a settled operation must not keep correcting; got ${JSON.stringify(container.writes)}`,
    );
  });
});

/**
 * The row measurement latch: a confirmed row whose real layout changes must
 * keep its recorded height current, so a later unmount stands its placeholder
 * in at the height the content really is instead of jumping from a stale one.
 */
describe('LazyMessageRow measurement latch', () => {
  type ObserverHarness = {
    lazyRows: LazyRowObserver;
    fire: (element: Element, isNearViewport: boolean) => void;
    observed: Element[];
  };

  function createObserverHarness(): ObserverHarness {
    const callbacks = new Map<Element, (isNearViewport: boolean) => void>();
    const observed: Element[] = [];
    const lazyRows: LazyRowObserver = {
      observe: (element, onNearViewportChange) => {
        callbacks.set(element, onNearViewportChange);
        observed.push(element);
        return () => {
          callbacks.delete(element);
        };
      },
    };
    return {
      lazyRows,
      observed,
      fire: (element, isNearViewport) => {
        callbacks.get(element)?.(isNearViewport);
      },
    };
  }

  function Harness({
    lazyRows,
    initiallyNearViewport,
    estimatedHeightPerMessage,
    messageCount,
  }: {
    lazyRows: LazyRowObserver;
    initiallyNearViewport: boolean;
    estimatedHeightPerMessage?: number;
    messageCount?: number;
  }) {
    return (
      <div>
        <LazyMessageRow
          lazyRows={lazyRows}
          timestamp="2026-01-01T00:00:00.000Z"
          initiallyNearViewport={initiallyNearViewport}
          estimatedHeightPerMessage={estimatedHeightPerMessage}
          messageCount={messageCount}
        >
          <span data-testid="row-content">expensive content</span>
        </LazyMessageRow>
      </div>
    );
  }

  it('keeps the placeholder latch on the real height after confirmation', async () => {
    const harness = createObserverHarness();
    const { queryByTestId } = render(
      <Harness
        lazyRows={harness.lazyRows}
        initiallyNearViewport
        estimatedHeightPerMessage={71}
        messageCount={1}
      />,
    );
    const wrapper = harness.observed[0] as HTMLElement;
    const child = queryByTestId('row-content') as HTMLElement;

    // The row's real layout is 240px, not the 71px estimate it stood in at.
    Object.defineProperty(child, 'offsetHeight', { value: 240, configurable: true });
    Object.defineProperty(wrapper, 'offsetHeight', { value: 240, configurable: true });
    await waitFor(() => {
      expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-confirmed-layout');
    });

    // The real layout then changes in place — a reply streams, a segment
    // collapses — while the row stays mounted and confirmed.
    Object.defineProperty(child, 'offsetHeight', { value: 180, configurable: true });
    Object.defineProperty(wrapper, 'offsetHeight', { value: 180, configurable: true });
    act(() => {
      FakeResizeObserver.latest!.emit();
    });

    // Leaving stands the placeholder in at the current real height, not the
    // stale 240px one.
    act(() => {
      harness.fire(wrapper, false);
    });
    expect(queryByTestId('row-content')).toBeNull();
    expect(wrapper.style.height).toBe('180px');

    // Re-entering holds that height until the mounted subtree confirms; it does
    // not jump back to 240.
    act(() => {
      harness.fire(wrapper, true);
    });
    expect(queryByTestId('row-content')).not.toBeNull();
    expect(wrapper.style.height).toBe('180px');

    const remounted = queryByTestId('row-content') as HTMLElement;
    Object.defineProperty(remounted, 'offsetHeight', { value: 180, configurable: true });
    Object.defineProperty(wrapper, 'offsetHeight', { value: 180, configurable: true });
    await waitFor(() => {
      expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-confirmed-layout');
    });
    expect(wrapper.style.height).toBe('');
  });

  it('sizes a collapsed work segment placeholder by the height it really rendered at', async () => {
    const harness = createObserverHarness();
    const { queryByTestId } = render(
      <Harness
        lazyRows={harness.lazyRows}
        initiallyNearViewport
        estimatedHeightPerMessage={71}
        messageCount={1}
      />,
    );
    const wrapper = harness.observed[0] as HTMLElement;
    const child = queryByTestId('row-content') as HTMLElement;

    // The collapsed segment draws one compact header, 35px tall — not the 71px
    // estimate a placeholder would otherwise stand in at.
    Object.defineProperty(child, 'offsetHeight', { value: 35, configurable: true });
    Object.defineProperty(wrapper, 'offsetHeight', { value: 35, configurable: true });
    await waitFor(() => {
      expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-confirmed-layout');
    });

    act(() => {
      harness.fire(wrapper, false);
    });
    expect(queryByTestId('row-content')).toBeNull();
    expect(
      wrapper.style.height,
      'the placeholder must stand in at the height the segment really rendered at',
    ).toBe('35px');
  });
});
