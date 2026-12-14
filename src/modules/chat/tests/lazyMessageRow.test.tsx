import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { useRef } from 'react';
import { act, render, waitFor } from '@testing-library/react';

import { nextPxPerMessage, useLazyRowObserver } from '@/modules/chat-transcript';
import LazyMessageRow, {
  ROW_LAYOUT_STATE_ATTRIBUTE,
  rowMeasurementIsTrusted,
} from '@/modules/chat/transcript/LazyMessageRow';

/**
 * Drivable IntersectionObserver stand-in: jsdom has none, so these tests
 * install one and fire its callback by hand to walk a row through the
 * near-viewport / far-away transitions.
 */
class StubIntersectionObserver {
  static instances: StubIntersectionObserver[] = [];

  callback: IntersectionObserverCallback;
  observed: Element[] = [];

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    StubIntersectionObserver.instances.push(this);
  }

  observe(element: Element): void {
    this.observed.push(element);
  }

  unobserve(element: Element): void {
    this.observed = this.observed.filter((observed) => observed !== element);
  }

  disconnect(): void {
    this.observed = [];
  }
}

function fireIntersection(
  observer: StubIntersectionObserver,
  target: Element,
  isIntersecting: boolean,
  rect: { width: number; height: number } = { width: 100, height: 40 },
): void {
  act(() => {
    observer.callback(
      [{ target, isIntersecting, boundingClientRect: rect } as IntersectionObserverEntry],
      observer as unknown as IntersectionObserver,
    );
  });
}

function Harness({
  initiallyNearViewport,
  estimatedHeightPerMessage,
  messageCount,
}: {
  initiallyNearViewport: boolean;
  estimatedHeightPerMessage?: number;
  messageCount?: number;
}) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const lazyRows = useLazyRowObserver(scrollContainerRef);
  return (
    <div ref={scrollContainerRef}>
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

afterEach(() => {
  StubIntersectionObserver.instances = [];
  vi.unstubAllGlobals();
});

describe('LazyMessageRow', () => {
  it('starts far rows as an addressable placeholder instead of mounting content', () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);

    const { container, queryByTestId } = render(<Harness initiallyNearViewport={false} />);

    expect(queryByTestId('row-content')).toBeNull();
    const wrapper = container.querySelector('[data-message-timestamp="2026-01-01T00:00:00.000Z"]');
    expect(wrapper).not.toBeNull();
    // With no estimate in hand the placeholder falls back to the flat constant.
    expect((wrapper as HTMLElement).style.height).toBe('100px');
  });

  it('sizes a never-measured placeholder by the transcript estimate instead of the flat constant', () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);

    const { container } = render(
      <Harness initiallyNearViewport={false} estimatedHeightPerMessage={250} messageCount={1} />,
    );

    const wrapper = container.querySelector('[data-message-timestamp="2026-01-01T00:00:00.000Z"]') as HTMLElement;
    // One 250px message stands in at 250px, not the flat 100px that made a tall
    // conversation's first centring land 150px short of the row's real height.
    expect(wrapper.style.height).toBe('250px');
  });

  it('scales the estimate by the messages a collapsed row stands for', () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);

    const { container } = render(
      <Harness initiallyNearViewport={false} estimatedHeightPerMessage={120} messageCount={4} />,
    );

    const wrapper = container.querySelector('[data-message-timestamp="2026-01-01T00:00:00.000Z"]') as HTMLElement;
    expect(wrapper.style.height).toBe('480px');
  });

  it('prefers a measured height over the estimate once the row has been measured', () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);

    const { queryByTestId, container } = render(
      <Harness initiallyNearViewport estimatedHeightPerMessage={250} />,
    );
    expect(queryByTestId('row-content')).not.toBeNull();

    const observer = StubIntersectionObserver.instances[0];
    const wrapper = observer.observed[0] as HTMLElement;
    Object.defineProperty(wrapper, 'offsetHeight', { value: 412, configurable: true });

    fireIntersection(observer, wrapper, false);

    expect(queryByTestId('row-content')).toBeNull();
    expect((container.querySelector('[data-message-timestamp]') as HTMLElement).style.height).toBe('412px');
  });

  it('falls back to the flat constant when the estimate is not usable', () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);

    const { container } = render(
      <Harness initiallyNearViewport={false} estimatedHeightPerMessage={0} messageCount={3} />,
    );

    const wrapper = container.querySelector('[data-message-timestamp="2026-01-01T00:00:00.000Z"]') as HTMLElement;
    expect(wrapper.style.height).toBe('100px');
  });

  it('unmounts to a placeholder of the measured height and remounts when near again', async () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);

    const { queryByTestId } = render(<Harness initiallyNearViewport />);
    expect(queryByTestId('row-content')).not.toBeNull();

    const observer = StubIntersectionObserver.instances[0];
    const wrapper = observer.observed[0] as HTMLElement;
    const content = queryByTestId('row-content') as HTMLElement;
    Object.defineProperty(content, 'offsetHeight', { value: 123, configurable: true });
    Object.defineProperty(wrapper, 'offsetHeight', { value: 123, configurable: true });
    await waitFor(() => {
      expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-confirmed-layout');
    });

    fireIntersection(observer, wrapper, false);
    expect(queryByTestId('row-content')).toBeNull();
    expect(wrapper.style.height).toBe('123px');

    // Re-entering mounts the content, but the wrapper keeps the last trusted
    // height until the mounted subtree's own layout is confirmed — a fresh
    // `content-visibility: auto` box is not a measurement.
    fireIntersection(observer, wrapper, true);
    expect(queryByTestId('row-content')).not.toBeNull();
    // Re-entry creates a fresh content node; give it the real height the layout
    // would report once the mounted subtree is laid out.
    Object.defineProperty(queryByTestId('row-content') as HTMLElement, 'offsetHeight', {
      value: 123,
      configurable: true,
    });
    expect(wrapper.style.height).toBe('123px');
    expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-pending-layout');
    expect(wrapper.hasAttribute('data-row-measured')).toBe(false);

    await waitFor(() => {
      expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-confirmed-layout');
    });
    expect(wrapper.style.height).toBe('');
  });

  it('never publishes a skipped intrinsic height as a measurement or feeds it to the estimator', async () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);

    const { queryByTestId } = render(<Harness initiallyNearViewport />);
    const observer = StubIntersectionObserver.instances[0];
    const wrapper = observer.observed[0] as HTMLElement;
    const content = queryByTestId('row-content') as HTMLElement;

    // Establish the row's real height while its layout is confirmed.
    Object.defineProperty(content, 'offsetHeight', { value: 500, configurable: true });
    Object.defineProperty(wrapper, 'offsetHeight', { value: 500, configurable: true });
    await waitFor(() => {
      expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-confirmed-layout');
    });
    expect(wrapper.getAttribute('data-row-measured')).toBe('true');

    // Leaving records that real height and the placeholder is a measurement.
    fireIntersection(observer, wrapper, false);
    expect(wrapper.getAttribute('data-row-layout-state')).toBe('measured-placeholder');
    expect(wrapper.style.height).toBe('500px');
    expect(rowMeasurementIsTrusted(wrapper)).toBe(true);
    const trustedPlaceholder = { messages: 1, measured: rowMeasurementIsTrusted(wrapper), height: 500 };
    expect(nextPxPerMessage(258, [trustedPlaceholder])).toBeCloseTo(258 + 0.25 * (500 - 258), 6);

    // Re-entering with the subtree still at the stylesheet's 240px intrinsic fallback.
    fireIntersection(observer, wrapper, true);
    const remounted = queryByTestId('row-content') as HTMLElement;
    expect(remounted).not.toBeNull();
    Object.defineProperty(remounted, 'offsetHeight', { value: 240, configurable: true });
    expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-pending-layout');
    expect(wrapper.hasAttribute('data-row-measured')).toBe(false);
    expect(wrapper.style.height).toBe('500px');

    // The skipped box is not a measured sample: the running average must not move toward it.
    const skippedReading = { messages: 1, measured: rowMeasurementIsTrusted(wrapper), height: 240 };
    expect(skippedReading.measured).toBe(false);
    expect(nextPxPerMessage(258, [skippedReading])).toBe(258);

    // Only the real layout's confirmation replaces the cached height.
    Object.defineProperty(remounted, 'offsetHeight', { value: 500, configurable: true });
    await waitFor(() => {
      expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-confirmed-layout');
    });
    expect(rowMeasurementIsTrusted(wrapper)).toBe(true);
    expect(wrapper.style.height).toBe('');
  });

  it('confirms a visible subtree whose real height equals its intrinsic fallback', async () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);
    vi.stubGlobal('getComputedStyle', () => ({ containIntrinsicSize: '240px' }));

    const { container, queryByTestId } = render(<Harness initiallyNearViewport />);
    const wrapper = container.querySelector('[data-message-timestamp]') as HTMLElement;
    const child = queryByTestId('row-content') as HTMLElement;
    Object.defineProperty(child, 'offsetHeight', { value: 240, configurable: true });
    Object.defineProperty(child, 'checkVisibility', { value: () => true, configurable: true });

    await waitFor(() => {
      expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-confirmed-layout');
    });
    expect(rowMeasurementIsTrusted(wrapper)).toBe(true);
    expect(wrapper.style.height).toBe('');
  });

  it('accepts a confirmed real layout that is shorter than the last known height', async () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);

    const { queryByTestId } = render(<Harness initiallyNearViewport />);
    const observer = StubIntersectionObserver.instances[0];
    const wrapper = observer.observed[0] as HTMLElement;

    // Establish a tall layout first (the row was expanded), then leave.
    Object.defineProperty(queryByTestId('row-content') as HTMLElement, 'offsetHeight', { value: 500, configurable: true });
    Object.defineProperty(wrapper, 'offsetHeight', { value: 500, configurable: true });
    await waitFor(() => {
      expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-confirmed-layout');
    });
    fireIntersection(observer, wrapper, false);
    expect(wrapper.style.height).toBe('500px');

    // The same row comes back collapsed to a 35px header. A visible subtree's
    // height is real even when it is shorter; holding 500px would leave a blank
    // block under the collapsed row.
    fireIntersection(observer, wrapper, true);
    const content = queryByTestId('row-content') as HTMLElement;
    Object.defineProperty(content, 'offsetHeight', { value: 35, configurable: true });
    Object.defineProperty(wrapper, 'offsetHeight', { value: 35, configurable: true });
    await waitFor(() => {
      expect(wrapper.getAttribute('data-row-layout-state')).toBe('mounted-confirmed-layout');
    });
    expect(wrapper.style.height).toBe('');
    expect(rowMeasurementIsTrusted(wrapper)).toBe(true);
  });

  it('does not record the estimate as a measurement when the row leaves before layout is confirmed', () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);

    const { queryByTestId } = render(
      <Harness initiallyNearViewport estimatedHeightPerMessage={250} messageCount={1} />,
    );
    const observer = StubIntersectionObserver.instances[0];
    const wrapper = observer.observed[0] as HTMLElement;
    // The mounted content has no real layout yet (offsetHeight 0), and the
    // wrapper is still standing in at the 250px estimate.
    Object.defineProperty(wrapper, 'offsetHeight', { value: 250, configurable: true });
    expect(queryByTestId('row-content')).not.toBeNull();

    fireIntersection(observer, wrapper, false);

    // The estimate must stay an estimate: recording it as a trusted height is
    // what made a later, genuinely shorter layout get rejected forever.
    expect(wrapper.getAttribute('data-row-layout-state')).toBe('unmeasured-estimate');
    expect(rowMeasurementIsTrusted(wrapper)).toBe(false);
    expect(wrapper.style.height).toBe('250px');
  });

  it('distinguishes an estimate placeholder from a measured placeholder for the height model', () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);

    const { container } = render(
      <Harness initiallyNearViewport={false} estimatedHeightPerMessage={250} messageCount={1} />,
    );
    const wrapper = container.querySelector('[data-message-timestamp]') as HTMLElement;
    Object.defineProperty(wrapper, 'offsetHeight', { value: 250, configurable: true });

    expect(wrapper.getAttribute(ROW_LAYOUT_STATE_ATTRIBUTE)).toBe('unmeasured-estimate');
    expect(rowMeasurementIsTrusted(wrapper)).toBe(false);
    // An estimate placeholder is not a measured sample; the model keeps its previous value.
    const estimate = { messages: 1, measured: rowMeasurementIsTrusted(wrapper), height: wrapper.offsetHeight };
    expect(nextPxPerMessage(258, [estimate])).toBe(258);
  });

  it('ignores the zero-rect non-intersections a hidden tab reports', () => {
    vi.stubGlobal('IntersectionObserver', StubIntersectionObserver);

    const { queryByTestId } = render(<Harness initiallyNearViewport />);
    const observer = StubIntersectionObserver.instances[0];
    const wrapper = observer.observed[0] as HTMLElement;

    fireIntersection(observer, wrapper, false, { width: 0, height: 0 });

    expect(queryByTestId('row-content')).not.toBeNull();
  });

  it('keeps every row mounted where IntersectionObserver does not exist', () => {
    const { queryByTestId } = render(<Harness initiallyNearViewport={false} />);

    expect(queryByTestId('row-content')).not.toBeNull();
    expect(StubIntersectionObserver.instances).toHaveLength(0);
  });
});
