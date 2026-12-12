/**
 * The PlantUML canvas's DOM geometry readings — the overlay/chrome rectangles a
 * Fit solves against, the corner chrome rectangles it avoids, the drawing's
 * viewBox origin, and the placement writer. Extracted from `PlantUmlGraph.tsx`
 * by the architecture viewport god-package split (task
 * `gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout`):
 * these are measurements over a drawn SVG, never React state, so they live in
 * the `drawing/` leaf beside the navigation and control-arm readings.
 */
import { useCallback, type RefObject } from 'react';

import {
  FULLSCREEN_FIT_ROUNDING_ALLOWANCE_PX,
  forcedFullscreenReservedMargins,
} from '@/modules/architecture/render/viewport/drawing/plantUmlControlArm';
import type { GraphViewportController } from '@/modules/architecture/layout/drawing/graphViewportController';
import {
  solveFitArea,
  type FitAreaRect,
  type FitOverlayRect,
} from '@/modules/architecture/layout/engine/semanticZoomLayout';
import {
  fitPlacementAvoidingCorners,
  measureHostSize,
  measureViewportSize,
  MIN_ZOOM_SCALE,
  type SvgCornerRect,
  type SvgFitPlacement,
  type SvgViewportSize,
} from '@/modules/architecture/layout/engine/svgViewport';

type FitGeometryOptions = {
  readonly hostRef: RefObject<HTMLDivElement | null>;
  readonly viewportController: GraphViewportController;
  readonly fullscreen: boolean;
  readonly topObscuredPx: number;
  readonly bottomObscuredPx: number;
};

export type PlantUmlFitGeometry = {
  /** The chrome rectangles the overlay paints OVER its viewport-sized host. */
  fullscreenOverlays: () => FitOverlayRect[];
  /** The overlay's measured Fit area: the host less its measured chrome. */
  fullscreenFitArea: () => FitAreaRect | null;
  /** The box the overlay's Fit solves against (one pixel inside the area). */
  fullscreenFitBox: () => SvgViewportSize | null;
  /** The reading every Fit/fold/sticky solve measures against. */
  currentFitViewport: (host: HTMLElement) => SvgViewportSize | null;
  /** Publish the box the solve used; the owner ignores an unchanged reading. */
  recordFitViewport: (box: SvgViewportSize | null) => void;
  /** The floating corner chrome rectangles, in the canvas content box coordinates. */
  cornerRects: () => SvgCornerRect[];
  /** The whole-graph fit placement that avoids the floating corner chrome. */
  fitPlacementFor: (natural: SvgViewportSize, box: SvgViewportSize) => SvgFitPlacement;
  /** Apply (or clear) a fit placement through the drawing's own margins. */
  applyPlacement: (drawing: SVGSVGElement | null, placement: SvgFitPlacement | null) => void;
  /** The viewBox origin of the drawing on screen, in user units (usually 0,0). */
  drawingOrigin: () => { x: number; y: number };
};

export function usePlantUmlFitGeometry({
  hostRef,
  viewportController,
  fullscreen,
  topObscuredPx,
  bottomObscuredPx,
}: FitGeometryOptions): PlantUmlFitGeometry {
  /**
   * The chrome rectangles the overlay paints OVER its viewport-sized host, in
   * the host's border-box coordinates.
   *
   * Measured, never assumed: the toolbar/readout band comes from the panel's
   * own measurement (`topObscuredPx`), the drawer band from
   * `bottomObscuredPx`, and the floating corner slot / selection tray from
   * their live `getBoundingClientRect`. An unlaid-out element (jsdom, a hidden
   * tab) reports a zero-area rect and is dropped, so "not measured" can never
   * read as "covers everything".
   */
  const fullscreenOverlays = useCallback((): FitOverlayRect[] => {
    const host = hostRef.current;
    if (host === null) return [];
    const hostRect = host.getBoundingClientRect();
    const originLeft = hostRect.left + host.clientLeft;
    const originTop = hostRect.top + host.clientTop;
    // The SAME reading the solve uses (`measureHostSize`): the client box when
    // the browser has laid it out, else the rect. Using `clientWidth` directly
    // here would build a zero-wide top band in a host that only reports a rect
    // (jsdom), and `solveFitArea` drops zero-area overlays — the chrome would
    // silently vanish from the deduction.
    const hostSize = measureHostSize(host);
    const width = hostSize?.width ?? 0;
    const height = hostSize?.height ?? 0;
    const rects: FitOverlayRect[] = [];
    if (topObscuredPx > 0) {
      rects.push({ left: 0, top: 0, width, height: Math.min(height, topObscuredPx) });
    }
    if (bottomObscuredPx > 0) {
      rects.push({
        left: 0,
        top: Math.max(0, height - bottomObscuredPx),
        width,
        height: Math.min(height, bottomObscuredPx),
      });
    }
    const canvas = host.parentElement;
    if (canvas !== null) {
      // The panel's provenance footer stays in flow at the bottom of the
      // viewport-sized overlay, so it covers the canvas' bottom band unless it
      // is measured here too (the short landscape tier has none).
      const panel = host.closest('[data-architecture-panel]');
      const elements = [
        ...canvas.querySelectorAll('[data-architecture-canvas-overlays] > *'),
        // The tray ROOT is a `pointer-events: none` container covering the
        // whole canvas; only its visible surfaces (the collapsed pill, the
        // expanded panel, the multi-select bar) are chrome.
        ...canvas.querySelectorAll(
          '[data-architecture-tray-pill], [data-architecture-tray-expanded-panel], '
            + '[data-architecture-multiselect-bar]',
        ),
        ...(panel === null
          ? []
          : [
              ...panel.querySelectorAll('[data-architecture-source-footer]'),
              // On the overlay the fine-pointer Inspector is a floating
              // right-hand column (`absolute inset-y-0 right-0`), not an
              // in-flow dock; it covers the drawing exactly like the corner
              // slot does.
              ...panel.querySelectorAll('[data-architecture-fullscreen-dock]'),
            ]),
      ];
      for (const element of elements) {
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        rects.push({
          left: rect.left - originLeft,
          top: rect.top - originTop,
          width: rect.width,
          height: rect.height,
        });
      }
    }
    return rects;
  }, [hostRef, topObscuredPx, bottomObscuredPx]);

  /**
   * The overlay's measured Fit area: the host less its measured chrome. The
   * control-arm lever restores the retired non-fullscreen box instead, so the
   * same reading can be shown landing on its failing side.
   */
  const fullscreenFitArea = useCallback((): FitAreaRect | null => {
    const host = hostRef.current;
    if (host === null) return null;
    const hostSize = measureHostSize(host);
    if (hostSize === null) return null;
    return solveFitArea(hostSize, fullscreenOverlays());
  }, [hostRef, fullscreenOverlays]);

  /**
   * The box the overlay's Fit solves against.
   *
   * One pixel smaller than the measured area: the semantic writer rounds the
   * mapped extent UP to the next CSS pixel (`Math.ceil`), and the solve itself
   * allows half a pixel of float slack, so a drawing solved exactly to the area
   * can paint one pixel over its edge — under the corner slot. The allowance is
   * not a margin: the published `data-architecture-fit-viewport` states this
   * solve box (one pixel inside the measured area), which is what the criterion
   * compares against.
   */
  const fullscreenFitBox = useCallback((): SvgViewportSize | null => {
    const host = hostRef.current;
    if (host === null) return null;
    if (forcedFullscreenReservedMargins()) return viewportController.lastFlowViewport() ?? measureHostSize(host);
    const area = fullscreenFitArea();
    if (area === null) return null;
    return {
      width: Math.max(1, area.width - FULLSCREEN_FIT_ROUNDING_ALLOWANCE_PX),
      height: Math.max(1, area.height - FULLSCREEN_FIT_ROUNDING_ALLOWANCE_PX),
    };
  }, [hostRef, fullscreenFitArea, viewportController]);

  /** The reading every Fit/fold/sticky solve measures against. */
  const currentFitViewport = useCallback((host: HTMLElement): SvgViewportSize | null => {
    if (fullscreen) {
      const box = fullscreenFitBox();
      if (box !== null) return box;
    }
    return measureViewportSize(host);
  }, [fullscreen, fullscreenFitBox]);

  /** Publish the box the solve used; the owner ignores an unchanged reading. */
  const recordFitViewport = useCallback((box: SvgViewportSize | null): void => {
    viewportController.reportFitViewport(box);
  }, [viewportController]);

  /**
   * The floating corner chrome rectangles — the minimap and the zoom cluster —
   * in the canvas content box's coordinates (the box `measureViewportSize`
   * returns: host border box minus its padding). An unlaid-out element (jsdom,
   * a hidden tab) reports a zero-area box and is dropped, so a missing
   * measurement can never be read as "the chrome covers everything".
   */
  const cornerRects = useCallback((): SvgCornerRect[] => {
    const host = hostRef.current;
    const canvas = host?.parentElement ?? null;
    const overlays = canvas?.querySelector<HTMLElement>('[data-architecture-canvas-overlays]') ?? null;
    if (host === null || overlays === null) return [];
    const hostRect = host.getBoundingClientRect();
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(host) : null;
    const paddingLeft = Number.parseFloat(style?.paddingLeft ?? '') || 0;
    const paddingTop = Number.parseFloat(style?.paddingTop ?? '') || 0;
    const originLeft = hostRect.left + paddingLeft;
    const originTop = hostRect.top + paddingTop;
    const rects: SvgCornerRect[] = [];
    for (const child of overlays.children) {
      const rect = child.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      rects.push({
        left: rect.left - originLeft,
        top: rect.top - originTop,
        width: rect.width,
        height: rect.height,
      });
    }
    return rects;
  }, [hostRef]);

  /**
   * The whole-graph fit placement for a CSS-scaled (non-semantic) drawing: the
   * geometric fit, moved off-centre when the floating corner chrome would
   * otherwise cover it. The semantic path never uses a CSS factor, so this is
   * only consulted when no semantic capture exists.
   */
  const fitPlacementFor = useCallback(
    (natural: SvgViewportSize, box: SvgViewportSize): SvgFitPlacement =>
      fitPlacementAvoidingCorners(natural, box, cornerRects(), MIN_ZOOM_SCALE),
    [cornerRects],
  );

  /**
   * Apply a fit placement to the drawing through its own margins. The host is a
   * flex column with `align-items: flex-start`; an explicit left/top margin
   * pins the drawing at the placement's offset, while `margin-bottom: auto`
   * keeps it from being stretched. `null` restores the stylesheet's centring.
   */
  const applyPlacement = useCallback((drawing: SVGSVGElement | null, placement: SvgFitPlacement | null): void => {
    if (drawing === null) return;
    if (placement === null) {
      drawing.style.marginLeft = 'auto';
      drawing.style.marginRight = 'auto';
      drawing.style.marginTop = 'auto';
      drawing.style.marginBottom = 'auto';
      return;
    }
    drawing.style.marginLeft = placement.offsetX > 0 ? `${placement.offsetX}px` : '0';
    drawing.style.marginRight = 'auto';
    drawing.style.marginTop = placement.offsetY > 0 ? `${placement.offsetY}px` : '0';
    drawing.style.marginBottom = 'auto';
  }, []);

  /** The viewBox origin of the drawing on screen, in user units (usually 0,0). */
  const drawingOrigin = useCallback((): { x: number; y: number } => {
    const parts = (hostRef.current?.querySelector('svg')?.getAttribute('viewBox') ?? '')
      .trim().split(/[\s,]+/).map(Number);
    return parts.length === 4 && parts.every(Number.isFinite)
      ? { x: parts[0], y: parts[1] }
      : { x: 0, y: 0 };
  }, [hostRef]);

  return {
    fullscreenOverlays,
    fullscreenFitArea,
    fullscreenFitBox,
    currentFitViewport,
    recordFitViewport,
    cornerRects,
    fitPlacementFor,
    applyPlacement,
    drawingOrigin,
  };
}
