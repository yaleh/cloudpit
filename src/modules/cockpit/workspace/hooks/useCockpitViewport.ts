import { useEffect, useState } from 'react';

/**
 * The fleet tile grid's column count at a viewport width.
 *
 * It MIRRORS the classes on the grid in `CockpitStage` (`grid-cols-1 sm:grid-cols-2
 * xl:grid-cols-3`). The hub snaps focus over the `pos` the display reports and the server has
 * no DOM to measure, so the display must report the grid it actually drew — a contract where
 * every tile sits in column 1 is what made → a no-op and ↓ a linear "next tile".
 */
const FLEET_GRID_BREAKPOINTS = [
  { minWidth: 1280, columns: 3 },
  { minWidth: 640, columns: 2 },
] as const;

export function fleetGridColumns(viewportWidth: number): number {
  for (const breakpoint of FLEET_GRID_BREAKPOINTS) {
    if (viewportWidth >= breakpoint.minWidth) return breakpoint.columns;
  }
  return 1;
}

/** The viewport width, or 0 where there is no window (a non-browser render pass). */
export function currentViewportWidth(): number {
  return typeof window === 'undefined' ? 0 : window.innerWidth;
}

/**
 * The window's width, tracked so the display reports the SAME grid it draws: the tile grid
 * changes columns at `sm`/`xl`, and the hub's arrow snapping reads the reported `pos`.
 *
 * One resize listener for the whole page; the grid contract is derived from this reading.
 */
export function useViewportWidth(): number {
  const [viewportWidth, setViewportWidth] = useState<number>(currentViewportWidth);

  useEffect(() => {
    const handleResize = () => setViewportWidth(currentViewportWidth());
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  return viewportWidth;
}
