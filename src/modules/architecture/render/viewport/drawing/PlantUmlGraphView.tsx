/**
 * The PlantUML canvas's render tree: the data-attributed wrapper, the header /
 * compact chrome slots, the drawing host and its overlay layer. Extracted from
 * `PlantUmlGraph.tsx` by the architecture viewport god-package split (task
 * `gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout`).
 * This component owns no interaction state — the renderer hands it the readings
 * and callbacks its already-owned controllers produced.
 */
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MutableRefObject,
  ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import type { ArchitectureDetailReading, ArchitectureNodeIdShape, ArchitectureRendererProps } from '@/modules/architecture/dom/rendererContract';
import { CANVAS_UNSELECTABLE_STYLE, HIGHLIGHT_STYLE } from '@/modules/architecture/dom/graphStyles';
import { overlayLayoutDefect } from '@/modules/architecture/dom/readout/bottomSlotLayout';
import type { GraphSelectionController, GraphSelectionSnapshot } from '@/modules/architecture/dom/interaction/graphSelectionController';
import type { GraphLayoutSnapshot } from '@/modules/architecture/layout/drawing/graphLayoutPipeline';
import type { GraphZoom } from '@/modules/architecture/layout/drawing/graphViewportController';
import type { SvgViewportSize } from '@/modules/architecture/layout/engine/svgViewport';
import type { ArchitectureDiagramView } from '@/modules/architecture/layout/plantuml/archguardToPlantUml';
import { PORTRAIT_CONTROL_BAND_PX } from '@/modules/architecture/hooks/useTouchLayout';
import { SEMANTIC_MIN_FONT_MOBILE_PX, SEMANTIC_MIN_FONT_PX } from '@/modules/architecture/dom/planning/semanticZoomPlan';
import {
  PlantUmlGraphCompactControls,
  PlantUmlGraphHeaderControls,
} from '@/modules/architecture/render/viewport/drawing/PlantUmlGraphChrome';
import {
  PlantUmlCanvasOverlays,
  PlantUmlCornerChrome,
} from '@/modules/architecture/render/viewport/drawing/PlantUmlGraphOverlays';
import { DIFF_HIGHLIGHT_STYLE, navigationDomId } from '@/modules/architecture/render/viewport/drawing/plantUmlNavigation';

type DrawnReading = { readonly view: ArchitectureDiagramView; readonly nodes: number; readonly edges: number } | null;

type MarqueeRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

export type PlantUmlGraphViewProps = {
  readonly hostRef: MutableRefObject<HTMLDivElement | null>;
  readonly view: ArchitectureDiagramView;
  readonly setView: (view: ArchitectureDiagramView) => void;
  readonly idShape: ArchitectureNodeIdShape;
  readonly graph: ArchitectureRendererProps['graph'];
  readonly drawn: DrawnReading;
  readonly failure: string | null;
  readonly layoutMs: number | null;
  readonly detailReading?: ArchitectureDetailReading;
  readonly zoom: GraphZoom;
  readonly displayScale: number;
  readonly fitViewportReading: SvgViewportSize | null;
  readonly layoutSnapshot: GraphLayoutSnapshot;
  readonly selectionSnapshot: GraphSelectionSnapshot;
  readonly selectionController: GraphSelectionController;
  readonly marquee: MarqueeRect | null;
  readonly pinnedSet: ReadonlySet<string>;
  readonly collapsedNotice: boolean;
  readonly showOverviewHint: boolean;
  readonly overviewHintText: string | null;
  readonly packageFocus: string | null;
  readonly fullscreen: boolean;
  readonly fullscreenInsets: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number } | null;
  readonly bottomObscuredPx: number;
  readonly topObscuredPx: number;
  readonly touchUi: boolean;
  readonly shortTouch: boolean;
  readonly portraitPhone: boolean;
  readonly portraitControlsOverlay: boolean;
  readonly compactToolbar: boolean;
  readonly canvasHeaderSlot: HTMLElement | null;
  readonly compactToolbarSlot: HTMLElement | null;
  readonly touchTargetStyle: CSSProperties | undefined;
  readonly canDrill: boolean;
  readonly minimap: ReactNode;
  readonly onCanvasKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  readonly onCanvasFocus: () => void;
  readonly onCanvasBlur: () => void;
  readonly onFit: () => void;
  readonly onZoomStep: (factor: number) => void;
  readonly onDrill: () => void;
  readonly onExplosion: () => void;
  readonly onExpandCluster: () => void;
  readonly onCollapseCluster: () => void;
  readonly onExport?: () => void;
  readonly onPinNode?: (node: ArchitectureRendererProps['graph']['nodes'][number]) => void;
  readonly onUnpinNode?: (node: ArchitectureRendererProps['graph']['nodes'][number]) => void;
  readonly onRemoveNode?: (node: ArchitectureRendererProps['graph']['nodes'][number]) => void;
  readonly onHideRelation?: (edge: ArchitectureRendererProps['graph']['edges'][number]) => void;
  readonly onSoloNode?: (node: ArchitectureRendererProps['graph']['nodes'][number]) => void;
  readonly onPutNodeInChat?: (node: ArchitectureRendererProps['graph']['nodes'][number]) => void;
};

/**
 * Renders one architecture neighbourhood's canvas: the header tier, the host the
 * SVG is injected into, and the overlays painted above it.
 */
export function PlantUmlGraphView({
  hostRef,
  view,
  setView,
  idShape,
  graph,
  drawn,
  failure,
  layoutMs,
  detailReading,
  zoom,
  displayScale,
  fitViewportReading,
  layoutSnapshot,
  selectionSnapshot,
  selectionController,
  marquee,
  pinnedSet,
  collapsedNotice,
  showOverviewHint,
  overviewHintText,
  packageFocus,
  fullscreen,
  fullscreenInsets,
  bottomObscuredPx,
  topObscuredPx,
  touchUi,
  shortTouch,
  portraitPhone,
  portraitControlsOverlay,
  compactToolbar,
  canvasHeaderSlot,
  compactToolbarSlot,
  touchTargetStyle,
  canDrill,
  minimap,
  onCanvasKeyDown,
  onCanvasFocus,
  onCanvasBlur,
  onFit,
  onZoomStep,
  onDrill,
  onExplosion,
  onExpandCluster,
  onCollapseCluster,
  onExport,
  onPinNode,
  onUnpinNode,
  onRemoveNode,
  onHideRelation,
  onSoloNode,
  onPutNodeInChat,
}: PlantUmlGraphViewProps) {
  const { t } = useTranslation();

  /**
   * The bottom band the portrait phone keeps clear for its corner controls.
   * Zero on every other tier (and for the DEV arm that restores the pre-task
   * floating controls), so the existing fit is unchanged there.
   */
  const portraitControlBandPx = portraitPhone && !portraitControlsOverlay && !shortTouch
    ? PORTRAIT_CONTROL_BAND_PX
    : 0;
  /** The portrait cluster's shipped form is the one 44px button. */
  const portraitClusterCollapsed = portraitPhone && !layoutSnapshot.clusterExpanded && !portraitControlsOverlay;
  /** The DEV control arm's second reading; `null` in the shipped build. */
  const duplicateReadout = overlayLayoutDefect() === 'duplicate-readout';

  const headerControls = (
    <PlantUmlGraphHeaderControls
      view={view}
      setView={setView}
      idShape={idShape}
      displayScale={displayScale}
      layoutDirection={layoutSnapshot.layoutDirection}
      layoutDirectionReason={layoutSnapshot.layoutDirectionReason}
      touchUi={touchUi}
      compactToolbar={compactToolbar}
      touchTargetStyle={touchTargetStyle}
      canDrill={canDrill}
      onDrill={onDrill}
      onExplosion={onExplosion}
      graph={graph}
    />
  );

  const cornerChrome = (
    <PlantUmlCornerChrome
      displayScale={displayScale}
      zoomFit={zoom.fit}
      readoutInCluster={compactToolbar}
      duplicateReadout={duplicateReadout}
      lodDepth={layoutSnapshot.lodDepth}
      touchUi={touchUi}
      shortTouch={shortTouch}
      portraitPhone={portraitPhone}
      portraitClusterCollapsed={portraitClusterCollapsed}
      onZoomStep={onZoomStep}
      onFit={onFit}
      onExpandCluster={onExpandCluster}
      onCollapseCluster={onCollapseCluster}
      minimap={minimap}
    />
  );

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-architecture-plantuml-graph="true"
      data-architecture-view={view.kind}
      data-architecture-hops={view.kind === 'neighborhood' ? view.hops : undefined}
      data-architecture-visible-nodes={drawn?.view === view ? drawn.nodes : 0}
      data-architecture-visible-edges={drawn?.view === view ? drawn.edges : 0}
      // `fit`/`custom` keeps the panel's existing vocabulary: `auto` is the
      // sticky fit that follows the canvas, `manual` is a scale the reader set.
      data-architecture-zoom-mode={zoom.fit === 'auto' ? 'fit' : 'custom'}
      data-architecture-fit={zoom.fit}
      // The ONE proportion on screen. For a semantic drawing it equals the
      // SVG's own `data-architecture-semantic-scale`; there is no CSS factor.
      data-architecture-zoom-scale={displayScale}
      data-architecture-semantic-scale={layoutSnapshot.semanticCapture !== null ? displayScale : undefined}
      // The box the last Fit solved against, as `WxH`. On the overlay that is
      // the host less its measured chrome (not the non-fullscreen margin),
      // minus the one pixel the semantic writer rounds up — the reading a
      // criterion compares the drawn size against.
      data-architecture-fit-viewport={fitViewportReading === null
        ? undefined
        : `${Math.round(fitViewportReading.width)}x${Math.round(fitViewportReading.height)}`}
      data-architecture-fold-depth={layoutSnapshot.foldDepth ?? undefined}
      data-architecture-lod-depth={layoutSnapshot.lodDepth ?? undefined}
      data-architecture-layout-ms={layoutMs ?? undefined}
      // The layout readout's direction and reason: WHICH orientation the
      // drawing was laid out in, and why the policy chose it.
      data-architecture-layout-direction={layoutSnapshot.layoutDirection ?? undefined}
      data-architecture-layout-direction-reason={layoutSnapshot.layoutDirectionReason ?? undefined}
    >
      <style>{HIGHLIGHT_STYLE}</style>
      <style data-architecture-diff-highlight-style="true">{DIFF_HIGHLIGHT_STYLE}</style>
      <style data-architecture-canvas-selection-style="true">{CANVAS_UNSELECTABLE_STYLE}</style>
      {/* The renderer's own legend is NOT part of the semantic rewrite, so its
          fixed 10px text would be the one label below the phone floor. The
          floor is stated here, in screen pixels, because k = 1. */}
      <style data-architecture-legend-floor="true">
        {`[data-architecture-plantuml] svg .uml-legend text { font-size: ${touchUi ? SEMANTIC_MIN_FONT_MOBILE_PX : SEMANTIC_MIN_FONT_PX}px; }`}
      </style>
      {canvasHeaderSlot !== null ? (
        createPortal(headerControls, canvasHeaderSlot)
      ) : compactToolbar ? null : (
        // The compact tier has no in-flow chrome row: when the panel has not
        // mounted a slot (the bottom sheet is shut), drawing one would put a
        // second row back between the header and the drawing.
        <div
          data-architecture-graph-header="true"
          className="flex shrink-0 flex-wrap items-center justify-end gap-1 px-1 pb-1"
        >
          {headerControls}
        </div>
      )}
      {compactToolbar ? (
        // On the compact tier the panel already spends the one row it has on
        // the title, granularity and "…"; the rest of this renderer's controls
        // (view label, export, visible summary) are drawn inside that menu at
        // the same 44px targets. The zoom tier is NOT here: it lives in the
        // in-flow row above the canvas on every tier, so no popover floats it
        // over the drawing.
        compactToolbarSlot !== null && createPortal(
          <PlantUmlGraphCompactControls
            view={view}
            graph={graph}
            drawn={drawn}
            detailReading={detailReading}
            touchTargetStyle={touchTargetStyle}
            onExport={onExport}
          />,
          compactToolbarSlot,
        )
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col" data-architecture-canvas="true">
        <div
          ref={hostRef}
          // The canvas is an image until the reader enters entity navigation;
          // then it is an application whose active descendant is the entity the
          // keyboard cursor stands on (the ring is drawn inside the drawing).
          role={selectionSnapshot.navigationActive ? 'application' : 'img'}
          aria-label={t('architecture.graphAria', { defaultValue: 'Architecture neighbourhood graph' })}
          aria-activedescendant={
            selectionSnapshot.navigationActive && selectionSnapshot.navigationCursorId !== null
              ? navigationDomId(selectionSnapshot.navigationCursorId)
              : undefined
          }
          // The canvas is its own keyboard target: Tab starts entity navigation
          // on the entity nearest the viewport centre, arrows then move the
          // cursor, `+`/`-` zoom, `0` fits and `1` is natural size (see
          // `onCanvasKeyDown`). The focus cue is the dashed ring drawn around
          // that entity, so the host itself draws no outline: a second blue
          // frame around the whole canvas was the stale focus residue.
          tabIndex={0}
          // The phone tier spends only 4px a side on padding: the task wants
          // the fitted drawing at ≥95% of the canvas width, and a 12px inset
          // already costs 6.5% of a 366px canvas. The fine-pointer tier keeps
          // the roomier p-3.
          className={`h-full w-full overflow-auto outline-none ${fullscreen ? '' : touchUi ? 'p-1' : 'p-3'}`}
          // The gestures own every touch on the drawing: without this the browser
          // would pan/zoom the page and the pinch would never reach the controller.
          // The flex column is the vertical-centring mechanism: the injected SVG
          // gets `margin-block: auto` (set where it is inserted), so a drawing
          // shorter than the canvas sits in the middle instead of hugging the top.
          // The selection declarations are stated inline as well as in the
          // injected rule above: this host is where a drag starts, and
          // `markDrawingUnselectable` repeats them on the drawing itself.
          style={{
            touchAction: 'none',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            // On the overlay the host IS the viewport, and the ONLY ground it
            // loses is the chrome measured over it: the padding is exactly the
            // overlay-free rectangle the Fit solved against (computed by the
            // effect below from `topObscuredPx`/`bottomObscuredPx` and the
            // corner slot's live rects). The non-fullscreen reserved margin
            // (`p-3`/`p-1`) is deliberately NOT carried over — that margin
            // existed for the in-flow layout, and inheriting it is what left
            // the fullscreen drawing small. No overlay measured yet means no
            // padding: the first frame uses the whole host, then settles.
            ...(fullscreen
              ? (fullscreenInsets === null
                  ? {}
                  : {
                      paddingTop: `${fullscreenInsets.top}px`,
                      paddingRight: `${fullscreenInsets.right}px`,
                      paddingBottom: `${fullscreenInsets.bottom}px`,
                      paddingLeft: `${fullscreenInsets.left}px`,
                    })
              : {
                  // The coarse drawer overlays the canvas' bottom band.
                  // Reserving it as padding makes the flex centring use the
                  // area ABOVE the drawer, so a fitted drawing is never
                  // half-hidden behind it. The portrait phone reserves its
                  // collapsible zoom controls' band in the SAME bottom region:
                  // the controls float over the canvas, so the drawing is
                  // fitted ABOVE them instead of under them. The two bands are
                  // measured from the same bottom edge, so they compose as a
                  // maximum rather than a sum — an open drawer already covers
                  // the controls' footprint, and reserving both would lift the
                  // drawing 80px higher than either surface needs. Padding (not
                  // a chrome row) is deliberate — `clientHeight` still counts
                  // it, so the canvas-share reading loses nothing.
                  ...(bottomObscuredPx + portraitControlBandPx > 0
                    ? {
                      paddingBottom: `${(touchUi ? 4 : 12)
                        + Math.max(bottomObscuredPx, portraitControlBandPx)}px`,
                    }
                    : {}),
                  // The standalone page's chrome (toolbar + readout rows) is
                  // drawn OVER its viewport-sized canvas; the in-tab layout
                  // keeps those rows in flow. Reserving the band as padding
                  // makes the flex centring — and `measureViewportSize`'s fit
                  // box — use the area BELOW the chrome.
                  ...(topObscuredPx > 0
                    ? { paddingTop: `${(touchUi ? 4 : 12) + topObscuredPx}px` }
                    : {}),
                }),
            userSelect: 'none',
            WebkitUserSelect: 'none',
            WebkitTouchCallout: 'none',
          }}
          onKeyDown={onCanvasKeyDown}
          onFocus={onCanvasFocus}
          onBlur={onCanvasBlur}
          data-testid="plantuml-host"
          data-architecture-plantuml="true"
        />
        <PlantUmlCanvasOverlays
          selection={selectionSnapshot}
          selectionController={selectionController}
          graph={graph}
          pinnedSet={pinnedSet}
          layoutStatusNodes={layoutSnapshot.layoutStatusNodes}
          collapsedNotice={collapsedNotice}
          showOverviewHint={showOverviewHint}
          overviewHintText={overviewHintText}
          packageFocus={packageFocus}
          marquee={marquee}
          touchUi={touchUi}
          onFit={onFit}
          onPinNode={onPinNode}
          onUnpinNode={onUnpinNode}
          onRemoveNode={onRemoveNode}
          onHideRelation={onHideRelation}
          onSoloNode={onSoloNode}
          onPutNodeInChat={onPutNodeInChat}
          cornerChrome={cornerChrome}
        />
      </div>
      {failure !== null && (
        <p data-architecture-plantuml-error="true" role="alert" className="px-4 pb-2 text-xs text-destructive">
          {t('architecture.plantuml.error', { defaultValue: 'The diagram could not be rendered: {{message}}', message: failure })}
        </p>
      )}
    </div>
  );
}
