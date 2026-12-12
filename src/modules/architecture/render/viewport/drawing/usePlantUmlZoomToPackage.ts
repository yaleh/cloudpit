/**
 * The "tap a package" zoom gesture's geometry. Extracted from `PlantUmlGraph.tsx`
 * by the architecture viewport god-package split (task
 * `gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout`):
 * it zooms and scrolls a drawn SVG, so it belongs beside the other drawing
 * readings rather than in the renderer's React body.
 */
import { useCallback, type RefObject } from 'react';

import type { GraphLayoutPipeline } from '@/modules/architecture/layout/drawing/graphLayoutPipeline';
import type { GraphViewportController, GraphZoom } from '@/modules/architecture/layout/drawing/graphViewportController';
import {
  centeredScrollForDrawingRect,
  clampZoomScale,
  measureViewportSize,
  MIN_READABLE_ZOOM_SCALE,
  MIN_ZOOM_SCALE,
  type SvgFitPlacement,
  type SvgViewportSize,
} from '@/modules/architecture/layout/engine/svgViewport';
import { drawnPackageFrame } from '@/modules/architecture/layout/drawing/graphDom';

type ZoomToPackageOptions = {
  readonly hostRef: RefObject<HTMLDivElement | null>;
  readonly viewportController: GraphViewportController;
  readonly layoutPipeline: GraphLayoutPipeline;
  readonly applyPlacement: (drawing: SVGSVGElement | null, placement: SvgFitPlacement | null) => void;
  readonly applyZoom: (next: GraphZoom) => boolean;
  readonly controllerZoom: () => GraphZoom;
  readonly drawingOrigin: () => { x: number; y: number };
};

/**
 * Zoom the viewport onto one drawn package frame and centre it.
 *
 * Occurrences: the overview hint's "tap a package" gesture while the whole
 * graph is too small to read. The target scale is the one that makes the
 * frame fill most of the content box, lifted to the readable floor so the
 * gesture always lands on text a reader can use; the offsets come from the
 * drawing's own user units, so the frame is centred without waiting for a
 * layout pass. A package the drawing has no frame for is a no-op.
 */
export function usePlantUmlZoomToPackage({
  hostRef,
  viewportController,
  layoutPipeline,
  applyPlacement,
  applyZoom,
  controllerZoom,
  drawingOrigin,
}: ZoomToPackageOptions): (packageId: string) => void {
  return useCallback((packageId: string): void => {
    const host = hostRef.current;
    const viewport = viewportController.viewport();
    if (host === null || viewport === null) return;
    const frame = drawnPackageFrame(host, packageId);
    const box: SvgViewportSize | null = measureViewportSize(host);
    if (frame === null || box === null) return;
    const multiplier = Math.min(
      (box.width * 0.9) / frame.width,
      (box.height * 0.9) / frame.height,
    );
    if (layoutPipeline.getSnapshot().semanticCapture !== null) {
      // The frame's attributes are already in the CURRENT map's screen units,
      // so the multiplier is relative to the scale on screen. The new scale is
      // solved by the same engine as Fit (its floor-font rule keeps every label
      // readable), and the geometry is rewritten now rather than 200 ms later.
      const current = layoutPipeline.getSnapshot().appliedLayout?.scale ?? controllerZoom().scale;
      const solved = clampZoomScale(Math.max(current * multiplier, MIN_ZOOM_SCALE));
      applyZoom({ scale: solved, fit: 'manual' });
      layoutPipeline.requestPackageCenter(packageId);
      layoutPipeline.applySemantic({ fit: false, scale: solved });
      viewportController.setPackageFocus(packageId);
      return;
    }
    const scale = clampZoomScale(Math.max(multiplier, MIN_READABLE_ZOOM_SCALE));
    const applied = viewport.zoomTo(scale);
    applyZoom({ scale: applied, fit: 'manual' });
    // The fit placement pins explicit margins; a zoomed package is centred by
    // the scroll offsets below instead, so hand the drawing back to `auto`.
    applyPlacement(host.querySelector('svg'), null);
    const origin = drawingOrigin();
    const offsets = centeredScrollForDrawingRect(box, {
      left: frame.x - origin.x,
      top: frame.y - origin.y,
      width: frame.width,
      height: frame.height,
    }, applied);
    host.scrollLeft = offsets.left;
    host.scrollTop = offsets.top;
    viewportController.setPackageFocus(packageId);
  }, [applyPlacement, applyZoom, controllerZoom, drawingOrigin, hostRef, layoutPipeline, viewportController]);
}
