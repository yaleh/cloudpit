import type { QuayGanttInterval } from '@/shared/types';
import { QUAY_UNKNOWN_STATE } from '@/shared/constants';
import { PLOT_LEFT, PLOT_WIDTH_INNER } from '@/modules/quay/chartGeometry';

/**
 * Pixel-column density for a long Loop pulse window.
 *
 * Above 24 h the data contract stays one interval per run (quay keeps publishing the same
 * document); only the RENDERER changes. A 30-day window can hold thousands of runs, and drawing
 * one rect each would put sub-pixel marks on the plot and a DOM node per run. Instead every run
 * is folded into the pixel column it starts in, per lane, and each occupied column is drawn
 * once. The plot is `PLOT_WIDTH_INNER` pixels wide in its viewBox, so the DOM is bounded by
 * `PLOT_WIDTH_INNER * lanes` — an upper bound that holds for any window and any run count.
 *
 * The fold never invents data: a column's title states how many runs it merged and the span
 * they cover, and the dominant state is chosen by run count (ties broken by severity) so a
 * column of mostly-failed runs cannot be coloured as a success by one later `completed` run.
 */

/** The state an interval is keyed by: the in-flight phase, else the terminal state. */
export function ganttIntervalState(interval: QuayGanttInterval): string {
  return interval.phase ?? interval.finalState ?? QUAY_UNKNOWN_STATE;
}

/** Ties between equally frequent states resolve towards the one a reader must not miss. */
const STATE_TIE_PRIORITY = [
  'failed',
  'timed-out',
  'killed',
  'exited-not-landed',
  'completed',
  'landed',
  'fan-in',
  'awaiting-land',
  'implementing',
];

function tiePriority(state: string): number {
  const index = STATE_TIE_PRIORITY.indexOf(state);
  return index === -1 ? STATE_TIE_PRIORITY.length : index;
}

/** One drawn column: every run that starts in the same pixel column of one lane. */
export type GanttDensityBar = {
  laneIndex: number;
  /** The pixel column inside the plot (0 … columns-1). */
  column: number;
  /** `x` in the shared viewBox. */
  x: number;
  /** The rect's width in the shared viewBox. */
  width: number;
  /** The state most of the column's runs are in (ties by severity). */
  state: string;
  runCount: number;
  /** The first start and last end among the column's runs, clamped to the window. */
  startMs: number;
  endMs: number;
};

/** Human-readable duration, matching the per-interval tooltip's vocabulary. */
export function formatGanttDuration(startMs: number, endMs: number): string {
  const seconds = Math.max(0, Math.round((endMs - startMs) / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ${seconds % 60}s`;
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** The tooltip one merged column states: how many runs, the state, the span they cover. */
export function ganttDensityTitle(bar: GanttDensityBar): string {
  const runs = `${bar.runCount} run${bar.runCount === 1 ? '' : 's'}`;
  return `${runs} · ${bar.state} · ${formatGanttDuration(bar.startMs, bar.endMs)} · `
    + `${new Date(bar.startMs).toISOString()} → ${new Date(bar.endMs).toISOString()}`;
}

/**
 * Folds `lanes` into pixel columns over `[windowStartMs, nowMs]`.
 *
 * Clamping is the same rule the per-interval renderer uses: a run that began before the window
 * starts at its left edge, and nothing is drawn past `now`. An interval entirely outside the
 * window contributes nothing.
 */
export function pixelColumnBars(
  lanes: readonly (readonly QuayGanttInterval[])[],
  windowStartMs: number,
  nowMs: number,
  columns: number = PLOT_WIDTH_INNER,
): GanttDensityBar[] {
  const spanMs = nowMs - windowStartMs;
  if (spanMs <= 0 || columns <= 0) {
    return [];
  }

  const bars: GanttDensityBar[] = [];
  lanes.forEach((lane, laneIndex) => {
    const byColumn = new Map<number, {
      runCount: number;
      startMs: number;
      endMs: number;
      states: Map<string, number>;
    }>();

    for (const interval of lane) {
      const startMs = Math.max(interval.startMs, windowStartMs);
      const endMs = Math.min(interval.endMs, nowMs);
      if (endMs < startMs) {
        continue;
      }
      const column = Math.min(
        columns - 1,
        Math.max(0, Math.floor(((startMs - windowStartMs) / spanMs) * columns)),
      );
      const bucket = byColumn.get(column);
      if (bucket === undefined) {
        byColumn.set(column, {
          runCount: 1,
          startMs,
          endMs,
          states: new Map([[ganttIntervalState(interval), 1]]),
        });
        continue;
      }
      bucket.runCount += 1;
      bucket.startMs = Math.min(bucket.startMs, startMs);
      bucket.endMs = Math.max(bucket.endMs, endMs);
      const state = ganttIntervalState(interval);
      bucket.states.set(state, (bucket.states.get(state) ?? 0) + 1);
    }

    for (const [column, bucket] of byColumn) {
      let dominant = '';
      let dominantCount = -1;
      for (const [state, count] of bucket.states) {
        if (count > dominantCount || (count === dominantCount && tiePriority(state) < tiePriority(dominant))) {
          dominant = state;
          dominantCount = count;
        }
      }
      bars.push({
        laneIndex,
        column,
        x: PLOT_LEFT + column,
        width: 1,
        state: dominant,
        runCount: bucket.runCount,
        startMs: bucket.startMs,
        endMs: bucket.endMs,
      });
    }
  });

  return bars;
}
