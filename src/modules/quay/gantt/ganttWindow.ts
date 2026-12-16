/**
 * The Loop pulse window vocabulary — the ONE closed set the Quay tab card, the title bar's
 * pulse trigger and the popover all offer — plus the range, axis and empty-state wording that
 * depend on how wide the selected window is.
 *
 * The set used to be restated as a literal in `LoopPulseGantt`, `useQuayStatus` and
 * `useSessionPulse`; three copies is how the tab and the popover would drift into offering
 * different windows. They import this declaration instead, and the server's own closed set
 * (`server/modules/quay/read/quay-read-verbs.ts`) carries the same seven values.
 */

/** The closed window set, in hours. Live windows first, then the long history ranges. */
export const QUAY_GANTT_WINDOW_HOURS = [1, 3, 6, 12, 24, 168, 720] as const;

/** The windows the segmented "Live" group offers: one day or less. */
export const QUAY_GANTT_LIVE_WINDOW_HOURS = [1, 3, 6, 12, 24] as const;

/** The windows the segmented "History" group offers: seven and thirty days. */
export const QUAY_GANTT_HISTORY_WINDOW_HOURS = [168, 720] as const;

/** The window a project with no persisted choice shows. */
export const DEFAULT_QUAY_GANTT_WINDOW_HOURS = 3;

/** One hour in milliseconds — the unit every window here is counted in. */
export const HOUR_MS = 3_600_000;

/**
 * Coerces a persisted/requested window to one the card offers, falling back to the default.
 * Anything else — a `5` written into localStorage, an old URL param, a non-number — reads as
 * "not a window I offer" rather than being honoured, so a malformed value can never widen the
 * read. `allowed` is passed only by the negative-control arm in the tests; production callers
 * use the shared set.
 */
export function normalizeGanttWindowHours(
  value: unknown,
  allowed: readonly number[] = QUAY_GANTT_WINDOW_HOURS,
): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) {
    return DEFAULT_QUAY_GANTT_WINDOW_HOURS;
  }
  return allowed.includes(parsed) ? parsed : DEFAULT_QUAY_GANTT_WINDOW_HOURS;
}

/** The rolling window `[now - hours, now]` a reading covers. */
export function ganttWindowRange(nowMs: number, windowHours: number): { startMs: number; endMs: number; spanMs: number } {
  const spanMs = windowHours * HOUR_MS;
  return { startMs: nowMs - spanMs, endMs: nowMs, spanMs };
}

/**
 * True when the window is wider than a day — the point where one bar per interval would put
 * hundreds of sub-pixel marks in a 592-wide plot and the renderer must merge by pixel column.
 */
export function isLongGanttWindow(windowHours: number): boolean {
  return windowHours > 24;
}

/**
 * `HH:MM` for a live window; `M/D` for a multi-day one, where clock time would repeat. The
 * clock form is the same locale reading `TimelineBar` prints, so two charts over one window
 * label the same instant identically.
 */
export function formatGanttAxisTick(epochMs: number, windowHours: number): string {
  const date = new Date(epochMs);
  if (!isLongGanttWindow(windowHours)) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

/**
 * The axis label positions for one window. A live window gets its two endpoints; a long one
 * gets four ticks so a 7d/30d span shows recognisably different dates rather than one repeated
 * "start…now" pair.
 */
export function ganttAxisTickMs(windowStartMs: number, windowEndMs: number, windowHours: number): number[] {
  if (!isLongGanttWindow(windowHours)) {
    return [windowStartMs, windowEndMs];
  }
  const spanMs = windowEndMs - windowStartMs;
  return [0, 1 / 3, 2 / 3, 1].map((fraction) => windowStartMs + fraction * spanMs);
}

/** The label one window offers: hours up to a day, days for 7d/30d. */
export function ganttWindowLabel(hours: number): string {
  if (hours > 24 && hours % 24 === 0) {
    return `${hours / 24}d`;
  }
  return `${hours}h`;
}

/** The empty-window sentence: day units for the long ranges, hours for the live ones. */
export function ganttEmptyWindowText(windowHours: number): string {
  if (windowHours === 720) {
    return 'No runs in the last 30 days.';
  }
  if (windowHours === 168) {
    return 'No runs in the last 7 days.';
  }
  return `No runs in the last ${windowHours}h.`;
}
