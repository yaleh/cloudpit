import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import React, { useState } from 'react';
import { test } from 'vitest';

import type { QuayGanttInterval, QuayGanttLanes } from '@/shared/types';
import { LOOP_PULSE_LANES, MIN_BAR_WIDTH, PLOT_WIDTH_INNER } from '@/modules/quay/chartGeometry';
import LoopPulseGantt, { GANTT_LANES, GANTT_WINDOW_HOURS } from '@/modules/quay/LoopPulseGantt';
import { ganttWindowRange } from '@/modules/quay/gantt/ganttWindow';

/**
 * The gantt card renders quay's *packed* lanes; it does not pack anything itself. These
 * cases therefore drive it with hand-built lane arrays that already look like
 * `packLanes` output, and assert what the card owes a reader: five lanes are always
 * drawn, the overflow count is visible rather than swallowed, every distinct state gets a
 * distinct colour, and each bar states its own run in a tooltip.
 *
 * The packing/merging semantics (greedy lane reuse, window filtering, cross-source dedup)
 * live in quay and are NOT re-tested here — reimplementing them to test them would be the
 * second implementation this card exists to avoid.
 */

const NOW_MS = Date.UTC(2026, 9, 20, 12, 0, 0);
const HOUR_MS = 3_600_000;

/** An interval `hoursAgo` long, ending `hoursAgo` before `now`. */
function interval(
  taskId: string,
  startsHoursAgo: number,
  lastsHours: number,
  state: { phase?: string | null; finalState?: string | null; fanInOutcome?: string | null } = {},
): QuayGanttInterval {
  const startMs = NOW_MS - startsHoursAgo * HOUR_MS;
  return {
    taskId,
    runId: `worker-${taskId}`,
    startMs,
    endMs: startMs + lastsHours * HOUR_MS,
    phase: state.phase ?? null,
    finalState: state.finalState ?? null,
    fanInOutcome: state.fanInOutcome ?? null,
  };
}

const gantt = (lanes: QuayGanttInterval[][], overflow = 0, windowHours = 3): QuayGanttLanes => ({
  windowHours,
  nowMs: NOW_MS,
  lanes,
  overflow,
});

const barsOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-testid="quay-gantt-bar"]'));

/* ── the fixed five-lane contract ─────────────────────────────────────────────── */

test('every state of the gantt draws the full five-lane guide set, even when the board is quiet', () => {
  const { container } = render(<LoopPulseGantt gantt={gantt([[interval('a', 2, 1, { phase: 'implementing' })]])} />);

  // Five guide lines regardless of how many lanes are occupied: the fixed lane count is the
  // card's visual contract, so a one-run window must not collapse to a one-lane chart.
  assert.equal(container.querySelectorAll('[data-testid="quay-gantt-lane"]').length, GANTT_LANES);
  assert.equal(GANTT_LANES, 5);
});

test('a bar carries its lane index, so a lane assignment is a readable fact and not just a y coordinate', () => {
  const { container } = render(
    <LoopPulseGantt
      gantt={gantt([
        [interval('lane-0-task', 2, 1, { phase: 'implementing' })],
        [interval('lane-1-task', 2, 1, { phase: 'fan-in' })],
      ])}
    />,
  );

  const lanes = barsOf(container).map((bar) => bar.getAttribute('data-lane'));
  assert.deepEqual(lanes, ['0', '1']);
});

/* ── overflow is data, not decoration ─────────────────────────────────────────── */

test('overflow is rendered as a visible count instead of being swallowed by the lane cap', () => {
  const { container, getByTestId } = render(<LoopPulseGantt gantt={gantt([[interval('a', 2, 1, { phase: 'implementing' })]], 7)} />);

  // packLanes drops the intervals that had no free lane, so `lanes` alone does not account
  // for the window whenever this is non-zero. Losing that count would silently lose runs.
  assert.equal(getByTestId('quay-gantt-overflow').textContent, '+7 more');
  assert.equal(barsOf(container).length, 1);
});

test('no overflow badge is drawn when nothing overflowed', () => {
  const { queryByTestId } = render(<LoopPulseGantt gantt={gantt([[interval('a', 2, 1, { phase: 'implementing' })]], 0)} />);

  assert.equal(queryByTestId('quay-gantt-overflow'), null);
});

test('a lane set emptied while its overflow survives still reports the dropped runs, never "nothing ran"', () => {
  // The falsifying payload for the whole read: `lanes` says the board is quiet, `overflow`
  // says runs were dropped for want of a free lane. Trusting `lanes` alone renders the empty
  // line — a claim that nothing ran, contradicted by the very same document. The overflow
  // count must win, because it is the only field that still accounts for those runs.
  const { getByTestId, queryByTestId } = render(<LoopPulseGantt gantt={gantt([], 3, 6)} />);

  assert.equal(getByTestId('quay-gantt-overflow').textContent, '+3 more');
  assert.equal(queryByTestId('quay-gantt-empty'), null);
});

/* ── state colouring ──────────────────────────────────────────────────────────── */

test('every distinct state renders a distinct colour class', () => {
  const states: Array<{ phase?: string; finalState?: string }> = [
    { phase: 'implementing' },
    { phase: 'fan-in' },
    { phase: 'awaiting-land' },
    { phase: 'landed' },
    { finalState: 'completed' },
    { finalState: 'failed' },
    { finalState: 'killed' },
    { finalState: 'timed-out' },
    { finalState: 'exited-not-landed' },
  ];

  const { container } = render(
    <LoopPulseGantt
      gantt={gantt([states.map((state, index) => interval(`task-${index}`, 2 - index * 0.1, 0.05, state))])}
    />,
  );

  const rendered = barsOf(container).map((bar) => ({ state: bar.getAttribute('data-state'), cls: bar.getAttribute('class') }));
  assert.equal(rendered.length, states.length);

  // The state vocabulary arrived intact, and no two states collapsed onto one colour —
  // a shared colour would make a failed run indistinguishable from a timed-out one.
  const classes = rendered.map((entry) => entry.cls);
  assert.equal(new Set(classes).size, classes.length, `two states share a colour class: ${JSON.stringify(rendered)}`);
  for (const entry of rendered) {
    assert.ok(entry.cls && entry.cls.length > 0, `state ${entry.state} rendered with no colour class`);
  }
});

test('an interval with neither phase nor final state still renders, under an explicit unknown state', () => {
  // The kernel type allows both sides null. Dropping such an interval would hide a real run.
  const { container } = render(<LoopPulseGantt gantt={gantt([[interval('mystery', 2, 1)]])} />);

  const bar = barsOf(container)[0];
  assert.ok(bar, 'the interval must render');
  assert.equal(bar.getAttribute('data-state'), 'unknown');
});

/* ── tooltips state the run ───────────────────────────────────────────────────── */

test('each bar states its own run in a tooltip: task, state, duration and both endpoints', () => {
  const { container } = render(<LoopPulseGantt gantt={gantt([[interval('gap-some-task', 2, 1, { phase: 'implementing' })]])} />);

  const title = barsOf(container)[0]?.querySelector('title')?.textContent ?? '';
  const startMs = NOW_MS - 2 * HOUR_MS;
  assert.ok(title.includes('gap-some-task'), `tooltip must name the task: ${title}`);
  assert.ok(title.includes('implementing'), `tooltip must state the state: ${title}`);
  assert.ok(title.includes('1h 0m'), `tooltip must state the duration: ${title}`);
  assert.ok(title.includes(new Date(startMs).toISOString()), `tooltip must state the start: ${title}`);
  assert.ok(title.includes(new Date(startMs + HOUR_MS).toISOString()), `tooltip must state the end: ${title}`);
});

/* ── the time window ──────────────────────────────────────────────────────────── */

test('the window selector reports the requested window and marks the active one', () => {
  const requested: number[] = [];
  const { getByTestId } = render(
    <LoopPulseGantt
      gantt={gantt([[interval('a', 2, 1, { phase: 'implementing' })]], 0, 3)}
      onWindowChange={(hours) => requested.push(hours)}
    />,
  );

  assert.equal(getByTestId('quay-gantt-window-3').getAttribute('aria-pressed'), 'true');
  assert.equal(getByTestId('quay-gantt-window-1').getAttribute('aria-pressed'), 'false');

  getByTestId('quay-gantt-window-12').click();
  assert.deepEqual(requested, [12]);
});

test('no window selector is rendered when the host cannot honour a window change', () => {
  // A control that visibly does nothing is worse than no control: the card only offers the
  // selector once a caller can actually re-filter the intervals behind it.
  const { queryByTestId } = render(<LoopPulseGantt gantt={gantt([[interval('a', 2, 1, { phase: 'implementing' })]])} />);

  assert.equal(queryByTestId('quay-gantt-windows'), null);
});

test('with no lane reading the selector stays mounted but inert, under a stated reason', () => {
  // The selector owns the window whose re-read produced (or failed to produce) this reading,
  // so it must survive that reading — even the unreadable one. Rendering it inert keeps the
  // offered windows and the selected one visible; hiding it would drop the control along with
  // the chart. The reason is stated, and it is NOT the empty line: "nothing ran" is a reading
  // this card does not have.
  const requested: number[] = [];
  const { getByTestId, queryByTestId } = render(
    <LoopPulseGantt gantt={null} windowHours={6} onWindowChange={(hours) => requested.push(hours)} />,
  );

  assert.ok(getByTestId('quay-gantt-windows'), 'an unreadable lane set must not take the selector down');

  // Inert: every button is disabled, and a click is not honoured.
  for (const hours of [1, 3, 6, 12]) {
    const button = getByTestId(`quay-gantt-window-${hours}`) as HTMLButtonElement;
    assert.equal(button.disabled, true, `${hours}h must be disabled while there is no reading`);
  }
  (getByTestId('quay-gantt-window-12') as HTMLButtonElement).click();
  assert.deepEqual(requested, [], 'a disabled selector must not report a window change');

  // With no reading to mark the active window, the requested one is shown as selected.
  assert.equal(getByTestId('quay-gantt-window-6').getAttribute('aria-pressed'), 'true');

  assert.match(getByTestId('quay-gantt-unavailable-reason').textContent ?? '', /unavailable/i);
  assert.equal(queryByTestId('quay-gantt-empty'), null);
  assert.equal(queryByTestId('quay-gantt-svg'), null);
});

test('the two ways a lane reading can go missing render two different, non-empty reasons', () => {
  // "The installed plugin has no `lanes` verb" and "the verb ran but its document was
  // unreadable" are different facts — the first calls for an upgrade, the second for a retry.
  // Collapsing them into one sentence would tell the reader nothing about which applies.
  // Each render is queried through its own container: two `render`s in one case share the
  // document, so the shared `document`-scoped queries would find both cards.
  const reasonText = (container: HTMLElement) =>
    container.querySelector('[data-testid="quay-gantt-unavailable-reason"]')?.textContent ?? '';

  const { container: verbContainer } = render(
    <LoopPulseGantt gantt={null} onWindowChange={() => {}} unavailableReason="plugin-lacks-lanes-verb" />,
  );
  const { container: readContainer } = render(
    <LoopPulseGantt gantt={null} onWindowChange={() => {}} unavailableReason="lanes-read-failed" />,
  );

  const upgrade = reasonText(verbContainer);
  const retry = reasonText(readContainer);
  assert.ok(upgrade.length > 0 && retry.length > 0, 'each reason must say something');
  assert.notEqual(upgrade, retry, 'a missing verb and a failed read must not share one sentence');

  // An empty lane set is a NORMAL reading of an idle window, not an unavailability: it must
  // render the window-scoped empty line and must NOT render the unavailable reason.
  const { container: emptyContainer } = render(
    <LoopPulseGantt gantt={gantt([], 0, 3)} onWindowChange={() => {}} unavailableReason="lanes-read-failed" />,
  );
  assert.match(emptyContainer.querySelector('[data-testid="quay-gantt-empty"]')?.textContent ?? '', /No runs/);
  assert.equal(emptyContainer.querySelector('[data-testid="quay-gantt-unavailable-reason"]'), null);
});

/* ── empty vs. unread ─────────────────────────────────────────────────────────── */

test('an empty lane set renders a window-scoped empty line, not a blank chart', () => {
  const { getByTestId, queryByTestId } = render(<LoopPulseGantt gantt={gantt([], 0, 6)} />);

  assert.match(getByTestId('quay-gantt-empty').textContent ?? '', /last 6h/);
  assert.equal(queryByTestId('quay-gantt-svg'), null);
});

/* ── window clamping ──────────────────────────────────────────────────────────── */

test('an interval reaching outside the window is clamped to it rather than drawn off-canvas', () => {
  // A run that started three hours before a 1h window still begins at the left edge; an
  // unclamped x would place the bar outside the viewBox and hide the run entirely.
  const long = interval('long-runner', 10, 10, { phase: 'implementing' });
  const { container } = render(<LoopPulseGantt gantt={gantt([[long]], 0, 1)} />);

  const bar = barsOf(container)[0];
  assert.ok(bar, 'the clamped interval must still render');
  const x = Number(bar.getAttribute('x'));
  assert.ok(x >= 0 && x <= 600, `bar x must stay inside the plot, read ${x}`);
});

/* ── the long-range windows ───────────────────────────────────────────────────── */

test('the selector offers the seven windows in Live and History groups', () => {
  assert.deepEqual([...GANTT_WINDOW_HOURS], [1, 3, 6, 12, 24, 168, 720]);

  const { getByTestId } = render(
    <LoopPulseGantt
      gantt={gantt([[interval('a', 2, 1, { phase: 'implementing' })]], 0, 24)}
      windowHours={24}
      onWindowChange={() => {}}
    />,
  );

  for (const hours of GANTT_WINDOW_HOURS) {
    assert.ok(getByTestId(`quay-gantt-window-${hours}`), `${hours}h must be offered`);
  }
  assert.equal(getByTestId('quay-gantt-window-24').getAttribute('aria-pressed'), 'true');

  // Two visibly separate groups: the live windows end at 24h, the history group is 7d/30d.
  const live = getByTestId('quay-gantt-window-group-live');
  const history = getByTestId('quay-gantt-window-group-history');
  assert.equal(live.querySelectorAll('button').length, 5);
  assert.equal(history.querySelectorAll('button').length, 2);
  assert.equal(getByTestId('quay-gantt-window-168').textContent, '7d');
  assert.equal(getByTestId('quay-gantt-window-720').textContent, '30d');
});

test('below 768px the control is a native select with the same two optgroups, and a change moves data-window-hours', () => {
  function MobileHarness() {
    const [hours, setHours] = useState(3);
    return (
      <LoopPulseGantt
        gantt={gantt([[interval('a', 2, 1, { phase: 'implementing' })]], 0, 3)}
        windowHours={hours}
        onWindowChange={setHours}
        isMobile
      />
    );
  }

  const { getByTestId, queryByTestId } = render(<MobileHarness />);

  // The phone layout is the select, not seven chips: chips at 44px would overflow 390px.
  assert.equal(queryByTestId('quay-gantt-window-3'), null, 'no chip group on a phone');
  const select = getByTestId('quay-gantt-window-select') as HTMLSelectElement;
  assert.equal(select.querySelectorAll('optgroup').length, 2);
  assert.deepEqual(
    Array.from(select.querySelectorAll('option')).map((option) => (option as HTMLOptionElement).value),
    ['1', '3', '6', '12', '24', '168', '720'],
  );
  assert.equal(getByTestId('quay-gantt').getAttribute('data-window-hours'), '3');

  fireEvent.change(select, { target: { value: '720' } });
  assert.equal(getByTestId('quay-gantt').getAttribute('data-window-hours'), '720');
  assert.equal((getByTestId('quay-gantt-window-select') as HTMLSelectElement).value, '720');
});

test('a 30d window folds runs into pixel columns: the DOM is bounded and a merged column states its run count and span', () => {
  // 2,000 runs in one lane, all starting in the same pixel column (identical start): the
  // per-interval renderer would draw 2,000 rects, the density renderer exactly one.
  const many: QuayGanttInterval[] = Array.from({ length: 2_000 }, (_unused, index) => ({
    ...interval('dense', 700, 1, { finalState: index % 2 === 0 ? 'completed' : 'failed' }),
    runId: `worker-${index}`,
  }));
  const { container } = render(<LoopPulseGantt gantt={gantt([many], 0, 720)} />);

  const bars = barsOf(container);
  assert.ok(bars.length >= 1, 'the merged column must render');
  assert.ok(
    bars.length <= PLOT_WIDTH_INNER * GANTT_LANES,
    `DOM must stay within ${PLOT_WIDTH_INNER * GANTT_LANES} bars, read ${bars.length}`,
  );
  assert.equal(bars.length, 1, 'identical starts fold into one column');

  const merged = bars[0] as Element;
  assert.equal(merged.getAttribute('data-run-count'), '2000');
  const title = merged.querySelector('title')?.textContent ?? '';
  assert.ok(title.includes('2000 runs'), `the column must state its run count: ${title}`);
  // Ties between completed/failed are broken towards the state a reader must not miss.
  assert.equal(merged.getAttribute('data-state'), 'failed');
});

test('a ≤24h window still renders one bar per interval', () => {
  const runs = [
    interval('one', 3, 0.5, { finalState: 'completed' }),
    interval('two', 2, 0.5, { finalState: 'failed' }),
    interval('three', 1, 0.5, { phase: 'implementing' }),
  ];
  const { container } = render(<LoopPulseGantt gantt={gantt([runs], 0, 24)} />);

  assert.equal(barsOf(container).length, runs.length);
});

test('a long-window interval reaching outside the window is clamped to the window edges', () => {
  const nowMs = NOW_MS;
  const { startMs: windowStartMs } = ganttWindowRange(nowMs, 720);
  const long: QuayGanttInterval = {
    taskId: 'cross-window',
    runId: 'worker-cross-window',
    startMs: windowStartMs - 5 * HOUR_MS, // began before the 30d window
    endMs: nowMs + 5 * HOUR_MS, // still open past `now`
    phase: 'implementing',
    finalState: null,
    fanInOutcome: null,
  };
  const { container } = render(<LoopPulseGantt gantt={{ windowHours: 720, nowMs, lanes: [[long]], overflow: 0 }} />);

  const bar = barsOf(container)[0];
  assert.ok(bar, 'the clamped interval must still render');
  const x = Number(bar.getAttribute('x'));
  assert.ok(x >= 0 && x <= 600, `bar x must stay inside the plot, read ${x}`);
  const title = bar.querySelector('title')?.textContent ?? '';
  assert.ok(title.includes(new Date(windowStartMs).toISOString()), `the tooltip starts at the window edge: ${title}`);
  assert.ok(title.includes(new Date(nowMs).toISOString()), `the tooltip ends at now: ${title}`);
});

test('the axis switches from clock labels at 24h to date labels at 7d/30d', () => {
  const withBar = (hours: number) =>
    gantt([[interval('a', Math.min(hours, 23), 1, { phase: 'implementing' })]], 0, hours);

  const day = render(<LoopPulseGantt gantt={withBar(24)} />);
  const dayTicks = Array.from(day.container.querySelectorAll('[data-testid="quay-gantt-axis-tick"]'))
    .map((tick) => tick.textContent ?? '');
  assert.equal(dayTicks.length, 2);
  for (const tick of dayTicks) {
    // The locale's own clock label (e.g. `09:00` or `05:00 PM`), never a date.
    assert.match(tick, /^\d{2}:\d{2}(?:\s?[AP]M)?$/, `a 24h tick reads a clock time, got ${tick}`);
  }
  day.unmount();

  for (const hours of [168, 720]) {
    const long = render(<LoopPulseGantt gantt={withBar(hours)} />);
    const ticks = Array.from(long.container.querySelectorAll('[data-testid="quay-gantt-axis-tick"]'))
      .map((tick) => tick.textContent ?? '');
    assert.equal(ticks.length, 4, `${hours}h gets four date ticks`);
    for (const tick of ticks) {
      assert.match(tick, /^\d{1,2}\/\d{1,2}$/, `${hours}h tick reads M/D, got ${tick}`);
    }
    assert.ok(new Set(ticks).size >= 2, `the ${hours}h ticks must be distinguishable dates: ${ticks.join(',')}`);
    long.unmount();
  }
});

test('an empty 30d window says “No runs in the last 30 days”, not “720h”', () => {
  const emptyText = (container: HTMLElement) =>
    container.querySelector('[data-testid="quay-gantt-empty"]')?.textContent ?? '';

  const month = render(<LoopPulseGantt gantt={gantt([], 0, 720)} />);
  assert.equal(emptyText(month.container), 'No runs in the last 30 days.');

  const week = render(<LoopPulseGantt gantt={gantt([], 0, 168)} />);
  assert.equal(emptyText(week.container), 'No runs in the last 7 days.');
});

test('a clamped wide window renders its own upgrade-shaped reason, distinct from a missing verb', () => {
  const reason = (container: HTMLElement) =>
    container.querySelector('[data-testid="quay-gantt-unavailable-reason"]')?.textContent ?? '';

  const wide = render(
    <LoopPulseGantt gantt={null} windowHours={720} onWindowChange={() => {}} unavailableReason="plugin-lacks-wide-window" />,
  );
  const verb = render(
    <LoopPulseGantt gantt={null} windowHours={720} onWindowChange={() => {}} unavailableReason="plugin-lacks-lanes-verb" />,
  );

  assert.match(reason(wide.container), /24h/i);
  assert.notEqual(reason(wide.container), reason(verb.container));
  // The selector survives the failed reading, still marking the requested window.
  const pressed = wide.container
    .querySelector('[data-testid="quay-gantt-window-720"]')
    ?.getAttribute('aria-pressed');
  assert.equal(pressed, 'true');
});

test('the density renderer marks a zero-length run at least one visible pixel wide', () => {
  // A run whose start and end are the same instant still happened; 1 × MIN_BAR_WIDTH keeps it
  // visible rather than dropping it.
  const zero: QuayGanttInterval = {
    taskId: 'instant',
    runId: 'worker-instant',
    startMs: NOW_MS - 24 * HOUR_MS,
    endMs: NOW_MS - 24 * HOUR_MS,
    phase: 'implementing',
    finalState: null,
    fanInOutcome: null,
  };
  const { container } = render(<LoopPulseGantt gantt={{ windowHours: 720, nowMs: NOW_MS, lanes: [[zero]], overflow: 0 }} />);
  const bar = barsOf(container)[0];
  assert.ok(bar);
  assert.ok(Number(bar.getAttribute('width')) >= MIN_BAR_WIDTH);
  assert.equal(Number(bar.getAttribute('data-lane')), 0);
  assert.equal(LOOP_PULSE_LANES, 5);
});
