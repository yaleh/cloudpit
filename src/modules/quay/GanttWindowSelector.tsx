import { cn } from '@/shared/utils';
import {
  QUAY_GANTT_HISTORY_WINDOW_HOURS,
  QUAY_GANTT_LIVE_WINDOW_HOURS,
  ganttWindowLabel,
} from '@/modules/quay/gantt/ganttWindow';

/**
 * The Loop pulse window control, shared by the Quay tab card and the title bar's popover.
 *
 * Two shapes, one vocabulary:
 * - a fine pointer gets two segmented chip groups ("Live" 1h…24h ｜ "History" 7d/30d), so the
 *   long ranges are visibly a different kind of reading rather than a seventh equal button;
 * - a phone gets a native `<select>` with the same two `<optgroup>`s, which is what a touch
 *   target of 44 px and an OS picker need.
 *
 * The component owns no state: the window is the host's (persisted per project), and the
 * selector only reports a requested value.
 */

type GanttWindowSelectorProps = {
  /** The window the host requested, in hours; marks the active chip / `<option>`. */
  windowHours: number;
  /** The windows to offer. Passed in so the card's exported set drives the control. */
  windows: readonly number[];
  onWindowChange: (hours: number) => void;
  /** An unreadable lane set leaves the control visible but inert, pointing at the reason. */
  disabled?: boolean;
  /** True below 768 px: render the native select instead of the chip groups. */
  isMobile?: boolean;
};

function WindowChip({
  hours,
  active,
  disabled,
  onSelect,
}: {
  hours: number;
  active: boolean;
  disabled: boolean;
  onSelect: (hours: number) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(hours)}
      disabled={disabled}
      aria-pressed={active}
      className={cn(
        // 44 px is the touch target the phone layout needs; keeping the same height on a fine
        // pointer costs little and makes the two shapes one control, not two sizes of one.
        'inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded px-2 text-[11px] font-medium md:min-h-0 md:min-w-0 md:px-1.5 md:py-0.5 md:text-[10px]',
        'disabled:cursor-not-allowed disabled:opacity-50',
        active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-accent',
      )}
      data-testid={`quay-gantt-window-${hours}`}
      data-window-hours={hours}
    >
      {ganttWindowLabel(hours)}
    </button>
  );
}

export default function GanttWindowSelector({
  windowHours,
  windows,
  onWindowChange,
  disabled = false,
  isMobile = false,
}: GanttWindowSelectorProps) {
  const live = windows.filter((hours) => (QUAY_GANTT_LIVE_WINDOW_HOURS as readonly number[]).includes(hours));
  const history = windows.filter((hours) => (QUAY_GANTT_HISTORY_WINDOW_HOURS as readonly number[]).includes(hours));

  if (isMobile) {
    return (
      <div className="flex items-center gap-2" data-testid="quay-gantt-windows">
        <select
          data-testid="quay-gantt-window-select"
          aria-label="Loop pulse window"
          value={String(windowHours)}
          disabled={disabled}
          onChange={(event) => onWindowChange(Number(event.target.value))}
          className="min-h-[44px] rounded-md border border-border/60 bg-background px-2 text-xs text-foreground disabled:cursor-not-allowed disabled:opacity-50"
        >
          <optgroup label="Live">
            {live.map((hours) => (
              <option key={hours} value={hours} data-testid={`quay-gantt-window-option-${hours}`}>
                {ganttWindowLabel(hours)}
              </option>
            ))}
          </optgroup>
          <optgroup label="History">
            {history.map((hours) => (
              <option key={hours} value={hours} data-testid={`quay-gantt-window-option-${hours}`}>
                {ganttWindowLabel(hours)}
              </option>
            ))}
          </optgroup>
        </select>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="quay-gantt-windows">
      <span
        className="flex flex-wrap items-center gap-1"
        data-testid="quay-gantt-window-group-live"
        aria-label="Live windows"
      >
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Live</span>
        {live.map((hours) => (
          <WindowChip
            key={hours}
            hours={hours}
            active={hours === windowHours}
            disabled={disabled}
            onSelect={onWindowChange}
          />
        ))}
      </span>
      <span aria-hidden="true" className="px-0.5 text-[10px] text-border">|</span>
      <span
        className="flex flex-wrap items-center gap-1"
        data-testid="quay-gantt-window-group-history"
        aria-label="History windows"
      >
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground">History</span>
        {history.map((hours) => (
          <WindowChip
            key={hours}
            hours={hours}
            active={hours === windowHours}
            disabled={disabled}
            onSelect={onWindowChange}
          />
        ))}
      </span>
    </div>
  );
}
