import type { QuayGanttLanes, QuayGanttUnavailableReason } from '@/shared/types';
import {
  QUAY_DEFAULT_STATE_TEXT_CLASS,
  QUAY_STATE_TEXT_CLASSES,
} from '@/shared/constants';
import {
  LOOP_PULSE_AXIS_Y,
  LOOP_PULSE_BAR_HEIGHT,
  LOOP_PULSE_LANE_HEIGHT,
  LOOP_PULSE_LANES,
  LOOP_PULSE_PLOT_HEIGHT,
  LOOP_PULSE_TOP,
  MIN_BAR_WIDTH,
  PAD,
  PLOT_LEFT,
  PLOT_WIDTH,
  PLOT_WIDTH_INNER,
} from '@/modules/quay/chartGeometry';
import GanttWindowSelector from '@/modules/quay/GanttWindowSelector';
import { ganttDensityTitle, formatGanttDuration, ganttIntervalState, pixelColumnBars } from '@/modules/quay/ganttDensity';
import {
  DEFAULT_QUAY_GANTT_WINDOW_HOURS,
  QUAY_GANTT_WINDOW_HOURS,
  formatGanttAxisTick,
  ganttAxisTickMs,
  ganttEmptyWindowText,
  ganttWindowRange,
  isLongGanttWindow,
} from '@/modules/quay/gantt/ganttWindow';

/**
 * How many lane guide lines to draw. Fixed at quay's own `FIXED_GANTT_LANES`, and
 * deliberately NOT derived from `lanes.length`: the guide lines are the card's visual
 * contract ("this board has five lanes"), so a quiet board must still show five empty
 * lanes rather than collapsing to however many happen to be occupied.
 */
export const GANTT_LANES = LOOP_PULSE_LANES;

// The bar is drawn in the shared `PLOT_WIDTH`-wide coordinate space (`chartGeometry`) and
// scaled uniformly by CSS (`w-full h-auto`), matching quay's own renderer. Unlike `TimelineBar`
// the SVG is NOT stretched with `preserveAspectRatio="none"`: this card carries axis labels and
// an overflow badge as real text, and non-uniform scaling would distort them.

/**
 * The windows the dashboard offers, in hours. The single source is `ganttWindow.ts`; this
 * export keeps the card's own name for callers and for the selector, so the negative-control
 * arm (restating the old four-value list here) still reds the seven-window assertion.
 */
export const GANTT_WINDOW_HOURS = QUAY_GANTT_WINDOW_HOURS;

function stateClass(state: string): string {
  return QUAY_STATE_TEXT_CLASSES[state] ?? QUAY_DEFAULT_STATE_TEXT_CLASS;
}

type LoopPulseGanttProps = {
  /**
   * quay's packed lane set, or `null` when there is no reading (the installed plugin predates
   * the `lanes` verb, or the verb failed). A `null` reading still renders the card — including
   * its window selector, disabled, and a stated reason — because an unavailable chart must not
   * take the control that owns its window down with it.
   */
  gantt: QuayGanttLanes | null;
  /**
   * The window the host requested, in hours. Only consulted when `gantt` is null: a lane set
   * carries its own reading window, but an unavailable one carries nothing to mark the active
   * button with, so the requested window is shown instead.
   */
  windowHours?: number;
  /**
   * Reports a requested window change. Omitted when the host cannot honour one yet — in
   * that case the selector is not rendered at all, rather than rendered inert: a control
   * that visibly does nothing is worse than no control.
   */
  onWindowChange?: (hours: number) => void;
  /** True while the host is re-reading the lanes for a newly requested window. */
  refreshing?: boolean;
  /**
   * Why there is no lane reading, when there is none. Three distinct reasons are rendered
   * differently: an un-upgraded plugin (no `lanes` verb) and one that silently clamps a wide
   * window are both normal states, while a failed read is a fault — the reader acts differently
   * on each. Absent/unknown renders a neutral fallback rather than claiming a specific cause.
   */
  unavailableReason?: QuayGanttUnavailableReason | null;
  /** True below 768 px: the selector becomes a native `<select>` with optgroups. */
  isMobile?: boolean;
};

/**
 * The reason shown when the card has no lane reading to plot, keyed by WHY the reading is
 * missing. The sentences must differ: "the plugin is old", "the plugin clamps wide windows" and
 * "the read failed" are different facts, and collapsing them into one generic line would tell
 * the reader nothing about whether to upgrade or to retry.
 */
const GANTT_UNAVAILABLE_REASONS: Record<QuayGanttUnavailableReason, string> = {
  'plugin-lacks-lanes-verb': 'the installed quay plugin has no `lanes` verb (it predates the Loop pulse reading).',
  'plugin-lacks-wide-window': 'the installed quay plugin does not support windows beyond 24h — upgrade quay to read 7d/30d.',
  'lanes-read-failed': 'the `lanes` read failed — quay did not return a usable lane document.',
};
/** Used when the host reported a missing reading without a classified reason. */
const GANTT_UNAVAILABLE_FALLBACK = 'quay did not report a packed lane set.';

/**
 * The Loop pulse card: quay's own packed gantt lanes over one time window.
 *
 * This component only *renders* — the interval merge, the time-window filter and the
 * five-lane bin-packing all happen upstream inside quay's `lanes` verb (over quay's own
 * `dashboard-kernel`), and arrive here already packed. Re-deriving lanes here would be a
 * second implementation of the same algorithm, which is exactly what relaying that verb
 * exists to avoid.
 *
 * The window selector is owned by this card but lives OUTSIDE the availability branch: a
 * window change only re-reads these lanes, so the selector must survive the readings it
 * triggers — including the reading that fails.
 */
export default function LoopPulseGantt({
  gantt,
  windowHours,
  onWindowChange,
  refreshing = false,
  unavailableReason = null,
  isMobile = false,
}: LoopPulseGanttProps) {
  const activeWindow = windowHours ?? gantt?.windowHours ?? DEFAULT_QUAY_GANTT_WINDOW_HOURS;
  const unavailable = gantt === null;
  const reasonText = unavailableReason
    ? GANTT_UNAVAILABLE_REASONS[unavailableReason]
    : GANTT_UNAVAILABLE_FALLBACK;

  return (
    <div data-testid="quay-gantt" data-window-hours={activeWindow}>
      {onWindowChange && (
        <div className="mb-1 flex flex-wrap items-center gap-1">
          <GanttWindowSelector
            windowHours={activeWindow}
            windows={GANTT_WINDOW_HOURS}
            onWindowChange={onWindowChange}
            // An unreadable lane set leaves the selector visible but inert: the reader still
            // sees which windows exist and which one is selected, and the disabled state
            // points at the reason below rather than hiding the whole control.
            disabled={unavailable}
            isMobile={isMobile}
          />
          {refreshing && (
            <span className="text-[10px] text-muted-foreground" data-testid="quay-gantt-refreshing">
              refreshing…
            </span>
          )}
        </div>
      )}

      {unavailable ? (
        <p className="text-xs text-muted-foreground" data-testid="quay-gantt-unavailable-reason">
          Loop pulse unavailable — {reasonText}
        </p>
      ) : (
        <GanttPlot gantt={gantt} />
      )}
    </div>
  );
}

/**
 * The plotted chart for a present lane set: five fixed lanes, one bar per interval (or one per
 * occupied pixel column above 24 h), the overflow count and the axis labels. Split out so
 * `LoopPulseGantt`'s selector can render without a lane set (and without the geometry work that
 * assumes one).
 *
 * `overflow` is rendered, never ignored: `packLanes` drops the intervals that had no
 * free lane, so `lanes` alone does not account for the whole window whenever it is
 * non-zero. A renderer that showed only the lanes would lose those runs silently.
 */
function GanttPlot({ gantt }: { gantt: QuayGanttLanes }) {
  const { lanes, overflow, windowHours, nowMs } = gantt;
  const { startMs: windowStartMs, spanMs } = ganttWindowRange(nowMs, windowHours);
  const toX = (timeMs: number): number => PLOT_LEFT + ((timeMs - windowStartMs) / spanMs) * PLOT_WIDTH_INNER;
  const density = isLongGanttWindow(windowHours);

  // Above 24 h the runs stay one-per-interval in the data; only the marks are folded into
  // pixel columns, so the DOM is bounded by PLOT_WIDTH_INNER × lanes regardless of run count.
  const bars = density
    ? pixelColumnBars(lanes, windowStartMs, nowMs).map((bar) => (
        <rect
          key={`${bar.laneIndex}-${bar.column}`}
          x={bar.x}
          y={LOOP_PULSE_TOP + bar.laneIndex * LOOP_PULSE_LANE_HEIGHT}
          width={Math.max(MIN_BAR_WIDTH, bar.width)}
          height={LOOP_PULSE_BAR_HEIGHT}
          rx={1}
          fill="currentColor"
          className={stateClass(bar.state)}
          data-testid="quay-gantt-bar"
          data-state={bar.state}
          data-lane={bar.laneIndex}
          data-run-count={bar.runCount}
        >
          <title>{ganttDensityTitle(bar)}</title>
        </rect>
      ))
    : lanes.flatMap((lane, laneIndex) =>
        lane.map((interval, index) => {
          // Clamp to the window: an in-flight run that started before it still begins at the
          // left edge, and nothing is drawn past `now`.
          const left = toX(Math.max(interval.startMs, windowStartMs));
          const right = toX(Math.min(interval.endMs, nowMs));
          const state = ganttIntervalState(interval);
          return (
            <rect
              key={`${interval.taskId}-${interval.startMs}-${index}`}
              x={left}
              y={LOOP_PULSE_TOP + laneIndex * LOOP_PULSE_LANE_HEIGHT}
              width={Math.max(MIN_BAR_WIDTH, right - left)}
              height={LOOP_PULSE_BAR_HEIGHT}
              rx={2}
              fill="currentColor"
              className={stateClass(state)}
              data-testid="quay-gantt-bar"
              data-state={state}
              data-lane={laneIndex}
            >
              <title>
                {`${interval.taskId} · ${state} · ${formatGanttDuration(interval.startMs, interval.endMs)} · `
                  + `${new Date(interval.startMs).toISOString()} → ${new Date(interval.endMs).toISOString()}`}
              </title>
            </rect>
          );
        }),
      );

  // "Nothing ran" and "every run was crowded out of the lanes" are different readings, and
  // only the first may render the empty line. The badge lives inside the SVG, so the chart
  // must still render for it to show.
  const isEmpty = bars.length === 0 && overflow === 0;
  const ticks = ganttAxisTickMs(windowStartMs, nowMs, windowHours);

  return isEmpty ? (
    <p className="text-xs text-muted-foreground" data-testid="quay-gantt-empty">
      {ganttEmptyWindowText(windowHours)}
    </p>
  ) : (
    <svg
      viewBox={`0 0 ${PLOT_WIDTH} ${LOOP_PULSE_PLOT_HEIGHT}`}
      role="img"
      aria-label={`Loop pulse gantt chart (${GANTT_LANES} fixed lanes)`}
      className="h-auto w-full"
      data-testid="quay-gantt-svg"
      // The reading's window, exposed as machine-readable endpoints so the alignment criterion
      // (and the cockpit) can compare the gantt with the two `TimelineBar`s without parsing
      // clock text. `TimelineBar` publishes the same two attributes.
      data-window-start={windowStartMs}
      data-window-end={nowMs}
    >
      {Array.from({ length: GANTT_LANES }, (_unused, index) => (
        <line
          key={index}
          x1={PLOT_LEFT}
          y1={LOOP_PULSE_TOP + index * LOOP_PULSE_LANE_HEIGHT + LOOP_PULSE_LANE_HEIGHT - 4}
          x2={PLOT_WIDTH - PAD}
          y2={LOOP_PULSE_TOP + index * LOOP_PULSE_LANE_HEIGHT + LOOP_PULSE_LANE_HEIGHT - 4}
          stroke="currentColor"
          className="text-border"
          strokeDasharray="2 2"
          data-testid="quay-gantt-lane"
        />
      ))}

      {bars}

      {overflow > 0 && (
        <text
          x={PLOT_WIDTH - PAD}
          y={LOOP_PULSE_TOP}
          fontSize={9}
          fontWeight={700}
          textAnchor="end"
          fill="currentColor"
          className="text-amber-600"
          data-testid="quay-gantt-overflow"
        >
          {`+${overflow} more`}
        </text>
      )}

      <line x1={PLOT_LEFT} y1={LOOP_PULSE_AXIS_Y} x2={PLOT_WIDTH - PAD} y2={LOOP_PULSE_AXIS_Y} stroke="currentColor" className="text-border" />
      {ticks.map((tick, index) => (
        <text
          key={tick}
          x={density ? toX(tick) : index === 0 ? PLOT_LEFT : PLOT_WIDTH - PAD}
          y={LOOP_PULSE_PLOT_HEIGHT - 1}
          fontSize={9}
          textAnchor={index === 0 ? 'start' : index === ticks.length - 1 ? 'end' : 'middle'}
          fill="currentColor"
          className="text-muted-foreground"
          data-testid="quay-gantt-axis-tick"
        >
          {formatGanttAxisTick(tick, windowHours)}
        </text>
      ))}
    </svg>
  );
}
