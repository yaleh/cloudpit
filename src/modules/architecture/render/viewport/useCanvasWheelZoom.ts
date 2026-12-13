/**
 * The canvas wheel listener: a wheel turn zooms around the pointer, whether or
 * not Ctrl/Cmd is held (a trackpad pinch arrives as a ctrlKey wheel). Extracted
 * from `PlantUmlGraph.tsx` by the architecture viewport god-package split (task
 * `gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout`);
 * it is an interaction listener, so it stays in `viewport/`.
 */
import { useEffect, type RefObject } from 'react';

import type { GraphViewportController } from '@/modules/architecture/layout/drawing/graphViewportController';

type WheelZoomOptions = {
  readonly hostRef: RefObject<HTMLDivElement | null>;
  readonly viewportController: GraphViewportController;
};

/**
 * The canvas is the wheel's ONLY consumer: a wheel outside the canvas — the
 * toolbar, the chat behind it — never reaches this listener, so scrolling the
 * page elsewhere is untouched.
 */
export function useCanvasWheelZoom({ hostRef, viewportController }: WheelZoomOptions): void {
  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;

    const onWheel = (event: WheelEvent): void => {
      if (viewportController.viewport() === null) return;
      // The drawing never scrolls under the wheel any more; the zoom below is
      // the whole response, so the browser's own scroll/page zoom must not run.
      event.preventDefault();
      // deltaMode 1 is lines and 2 is pages; normalise so a mouse wheel and a
      // trackpad zoom at comparable rates.
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const factor = Math.exp(-event.deltaY * unit * 0.0015);
      viewportController.zoomBy(factor, { clientX: event.clientX, clientY: event.clientY });
    };

    // `passive: false` is needed because a passive wheel listener may not call
    // preventDefault — without it the browser's own page zoom would also fire.
    host.addEventListener('wheel', onWheel, { passive: false });
    return () => host.removeEventListener('wheel', onWheel);
  }, [hostRef, viewportController]);
}
