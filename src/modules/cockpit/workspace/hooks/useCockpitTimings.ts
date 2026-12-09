import { useCallback, useEffect, useRef, useState } from 'react';
import type { Location } from 'react-router-dom';

import type { CockpitTiming } from '@/modules/cockpit/contract/cockpitView';

/** A view change whose intent → first-frame latency is still being measured. */
type PendingTiming = {
  source: CockpitTiming['source'];
  input: string;
  startedAt: number;
};

/**
 * The instant this module loaded. The initial `url` latency reading is measured from here
 * rather than from a render-time `performance.now()`: a module-level read is not a render
 * impurity, and module evaluation still precedes the page's first committed frame.
 */
const PAGE_LOADED_AT = performance.now();

/**
 * The intent → first-frame latency measurements the scenario runner reads off the root.
 *
 * A measurement, not cockpit state: every view change opens a window (armed by the input that
 * caused it) and the first committed frame after it closes that window. `recordPendingTiming`
 * arms the window; the `viewKey` effect consumes it exactly once.
 */
export function useCockpitTimings({
  view,
  pendingSend,
  location,
}: {
  view: { type: string; project?: string };
  pendingSend: unknown;
  location: Location;
}) {
  const [timings, setTimings] = useState<CockpitTiming[]>([]);
  // The change whose first committed render has not been observed yet; consumed by the effect
  // below exactly once, so a latency is recorded once per real view change.
  const pendingTimingRef = useRef<PendingTiming | null>(null);
  // The address the page opened on. A ref, not a reactive read: the mount-only effect below
  // must record the ORIGINAL URL, not whichever one a later view change navigated to.
  const initialUrlRef = useRef<string>(`${location.pathname}${location.search}`);

  /** Arm the window for a view change: `source` says what caused it, `input` what was typed/clicked. */
  const recordPendingTiming = useCallback((source: CockpitTiming['source'], input: string) => {
    pendingTimingRef.current = { source, input, startedAt: performance.now() };
  }, []);

  // One reading for the initial URL-driven mount: how long the first stage took to appear.
  useEffect(() => {
    const ms = performance.now() - PAGE_LOADED_AT;
    setTimings([{ source: 'url', input: initialUrlRef.current, ms }]);
  }, []);

  // An unmatched phrase is not a view change: drop the pending measurement rather than
  // attributing it to whichever view change happens next.
  useEffect(() => {
    if (pendingSend !== null) pendingTimingRef.current = null;
  }, [pendingSend]);

  const viewKey = view.type === 'board' ? `board:${view.project}` : view.type;
  useEffect(() => {
    const pending = pendingTimingRef.current;
    if (pending === null) return;
    pendingTimingRef.current = null;
    const ms = performance.now() - pending.startedAt;
    setTimings((previous) => [...previous, { source: pending.source, input: pending.input, ms }]);
  }, [viewKey]);

  return { timings, recordPendingTiming };
}
