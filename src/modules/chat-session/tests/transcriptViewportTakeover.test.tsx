import { act, renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useTranscriptScrollController } from '@/modules/chat-session/scroll/useTranscriptScrollController';

const pendingFrames: FrameRequestCallback[] = [];

function makePane() {
  const pane = document.createElement('div');
  const row = document.createElement('div');
  row.className = 'chat-message';
  row.setAttribute('data-message-timestamp', '2026-10-01T12:00:00.000Z');
  row.setAttribute('data-transcript-viewport-id', 'row:message:0');
  let rowTop = 150;
  let scrollTop = 500;
  let scrollHeight = 2000;
  const writes: number[] = [];
  Object.defineProperties(pane, {
    scrollTop: { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = Math.max(0, Math.min(value, scrollHeight - 500)); writes.push(value); } },
    scrollHeight: { configurable: true, get: () => scrollHeight },
    clientHeight: { configurable: true, get: () => 500 },
  });
  pane.getBoundingClientRect = () => ({ top: 100, bottom: 600, height: 500 }) as DOMRect;
  row.getBoundingClientRect = () => ({ top: rowTop, bottom: rowTop + 100, height: 100 }) as DOMRect;
  pane.append(row);
  return {
    pane,
    row,
    writes,
    setRowTop: (value: number) => { rowTop = value; },
    setScrollTop: (value: number) => { scrollTop = value; },
    grow: (value: number) => { scrollHeight += value; },
  };
}

function renderController(transcript: unknown[]) {
  const scrollHandlerRef = { current: vi.fn() };
  const requestOlderPageRef = { current: vi.fn() };
  return renderHook(({ rows }: { rows: unknown[] }) => useTranscriptScrollController({
    isActive: true,
    transcript: rows,
    isLoadingSessionMessages: false,
    isFirstOpenFillActive: false,
    isPageLoadInFlight: () => false,
    hasOlderPage: false,
    paginationBusy: false,
    sessionKey: 'project:session',
    scrollHandlerRef,
    requestOlderPageRef,
  }), { initialProps: { rows: transcript } });
}

describe('stale transcript restore takeover', () => {
  beforeEach(() => {
    pendingFrames.length = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pendingFrames.push(callback);
      return pendingFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('does not apply a captured prepend restore after a later trusted user scroll', () => {
    const fixture = makePane();
    document.body.appendChild(fixture.pane);
    const { result, rerender } = renderController([{ id: 'row' }]);
    result.current.containerRef.current = fixture.pane;
    fixture.pane.dispatchEvent(new Event('scroll'));
    const captured = result.current.captureReadingPosition();
    expect(captured?.capturedInputSequence).toBe(0);
    expect(captured?.semanticAnchor).toEqual({
      kind: 'message',
      identity: 'row:message:0',
      offset: 50,
    });

    result.current.armRestore(captured);
    fixture.grow(300);
    fixture.setRowTop(320);
    fixture.setScrollTop(220);
    act(() => {
      fixture.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -140, bubbles: true }));
      fixture.pane.dispatchEvent(new Event('scroll'));
    });
    expect(result.current.isUserScrolledUp).toBe(true);
    fixture.writes.length = 0;

    rerender({ rows: [{ id: 'row' }, { id: 'older' }] });

    expect(fixture.writes, 'the old async restore must not overwrite the position chosen by newer input').toEqual([]);
    fixture.pane.remove();
  });
});

/**
 * A fresh session open whose transcript is still empty: the pane has nothing to
 * scroll, and the first row arrives later, by wire.
 *
 * The AC-108 fixture is exactly this shape, so it is the shape the first-open
 * fill settles on before a single row exists. The settle must leave the
 * viewport at its tail: the row that then streams in belongs to the follow, and
 * the frame it first appears on has to be pinned in its own commit.
 */
describe('empty first-open fill settles at the tail', () => {
  beforeEach(() => {
    pendingFrames.length = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pendingFrames.push(callback);
      return pendingFrames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  });

  afterEach(() => vi.unstubAllGlobals());

  function makeEmptyPane() {
    const pane = document.createElement('div');
    let scrollTop = 0;
    let scrollHeight = 500;
    const writes: number[] = [];
    Object.defineProperties(pane, {
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = Math.max(0, Math.min(value, scrollHeight - 500));
          writes.push(value);
        },
      },
      scrollHeight: { configurable: true, get: () => scrollHeight },
      clientHeight: { configurable: true, get: () => 500 },
    });
    pane.getBoundingClientRect = () => ({ top: 100, bottom: 600, height: 500 }) as DOMRect;
    return {
      pane,
      writes,
      streamFirstRow: (identity: string, height: number) => {
        const row = document.createElement('div');
        row.className = 'chat-message assistant';
        row.dataset.transcriptViewportId = identity;
        row.setAttribute('data-message-timestamp', '2026-10-01T12:00:00.000Z');
        row.getBoundingClientRect = () => ({ top: 100, bottom: 100 + height, height }) as DOMRect;
        pane.appendChild(row);
        scrollHeight += height;
        return row;
      },
    };
  }

  type FirstOpenProps = { rows: unknown[]; isFirstOpenFillActive: boolean };

  function renderFirstOpen(pane: HTMLDivElement, initial: FirstOpenProps) {
    const scrollHandlerRef = { current: vi.fn() };
    const requestOlderPageRef = { current: vi.fn() };
    return renderHook((props: FirstOpenProps) => {
      const controller = useTranscriptScrollController({
        isActive: true,
        transcript: props.rows,
        isLoadingSessionMessages: false,
        isFirstOpenFillActive: props.isFirstOpenFillActive,
        isPageLoadInFlight: () => false,
        hasOlderPage: false,
        paginationBusy: false,
        sessionKey: 'project:session',
        scrollHandlerRef,
        requestOlderPageRef,
      });
      // The pane and its content column are in the commit before any passive
      // effect runs, exactly as ChatMessagesPane attaches them.
      useLayoutEffect(() => {
        controller.containerRef.current = pane;
      });
      useLayoutEffect(() => {
        controller.contentRef(pane);
      }, []);
      return controller;
    }, { initialProps: initial });
  }

  it('pins the first streamed row in the commit it appears in', () => {
    const fixture = makeEmptyPane();
    document.body.appendChild(fixture.pane);
    const { result, rerender } = renderFirstOpen(fixture.pane, {
      rows: [],
      isFirstOpenFillActive: true,
    });

    // The bounded fill owns the first open, then stands down on the still-empty
    // pane — the exact order the real session layer drives.
    act(() => {
      result.current.beginSessionOpen();
    });
    rerender({ rows: [], isFirstOpenFillActive: false });
    act(() => {
      result.current.finishSessionOpen();
    });
    expect(fixture.writes, 'an empty pane has no bottom placement to make').toEqual([]);

    // The reply's first row streams in: one row, taller than nothing, committed
    // while the pane sits at the only offset its empty scrollport had.
    act(() => {
      fixture.streamFirstRow('row:message:0', 172);
      rerender({ rows: [{ id: 'row' }], isFirstOpenFillActive: false });
    });

    expect(
      fixture.writes,
      'the row that streams in after an empty first open must be pinned at the bottom; the settle left the viewport inert instead',
    ).toEqual([172]);
    fixture.pane.remove();
  });
});
