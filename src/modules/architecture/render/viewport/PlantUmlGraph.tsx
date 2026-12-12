import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { useTranslation } from 'react-i18next';

import { DEFAULT_NODE_ID_SHAPE } from '@/modules/architecture/dom/planning/adaptiveGrouping';
import { ArchitectureMinimap } from '@/modules/architecture/render/viewport/ArchitectureMinimap';
import { DEFAULT_NEIGHBORHOOD_HOPS, type ArchitectureDiagramView } from '@/modules/architecture/layout/plantuml/archguardToPlantUml';

import { createGraphLayoutPipeline } from '@/modules/architecture/layout/drawing/graphLayoutPipeline';
import { TOUCH_TARGET_STYLE, useCanvasHeaderSlot, useCompactToolbarSlot, useTouchLayout } from '@/modules/architecture/hooks/useTouchLayout';

import type { ArchitectureDiffHighlight, ArchitectureRendererEdge, ArchitectureRendererNode, ArchitectureRendererProps } from '@/modules/architecture/dom/rendererContract';

import { createGraphGestureController } from '@/modules/architecture/dom/interaction/graphGestureController';
import { createGraphSelectionController } from '@/modules/architecture/dom/interaction/graphSelectionController';
import { createGraphViewportController, type GraphZoom } from '@/modules/architecture/layout/drawing/graphViewportController';
import { selectionsIntersectingBox, type ArchitectureSelection } from '@/modules/architecture/dom/interaction/selectionModel';
import { readSvgNaturalSize, type SvgViewportSize } from '@/modules/architecture/layout/engine/svgViewport';
import { GROUP_PREFIX, STUB_PREFIX } from '@/modules/architecture/dom/graphConstants';
import { boxCandidates, defaultViewOf, isEntityGraph, nearestNodeHitId, positionOverviewHint } from '@/modules/architecture/layout/drawing/graphDom';

/**
 * The marker-anchor geometry lives in `graphDom.ts` with the rest of the
 * drawing helpers; it stays exported from this module because the renderer is
 * where a reader (and the geometry test) expects to find it.
 */
export { markerAnchor } from '@/modules/architecture/layout/drawing/graphDom';

export {
  KEYBOARD_A11Y_STORAGE_KEY,
  PLANTUML_MEMBER_DETAIL,
  keyboardA11yDefect,
  pickNavigationStart,
  renderWithMemberDetail,
} from '@/modules/architecture/render/viewport/drawing/plantUmlNavigation';
export type {
  KeyboardA11yDefect,
  NavigationPoint,
} from '@/modules/architecture/render/viewport/drawing/plantUmlNavigation';

import { clearNavigationFocus } from '@/modules/architecture/render/viewport/drawing/plantUmlNavigation';
import { usePlantUmlDrawing } from '@/modules/architecture/render/viewport/usePlantUmlDrawing';
import { useCanvasPointerInteractions } from '@/modules/architecture/render/viewport/useCanvasPointerInteractions';
import { useCanvasKeyboardNavigation } from '@/modules/architecture/render/viewport/useCanvasKeyboardNavigation';
import { useCanvasFitZoom } from '@/modules/architecture/render/viewport/useCanvasFitZoom';
import { useCanvasWheelZoom } from '@/modules/architecture/render/viewport/useCanvasWheelZoom';
import { useEntityHighlightListener } from '@/modules/architecture/render/viewport/useEntityHighlightListener';
import { autoFitDisabled } from '@/modules/architecture/render/viewport/drawing/plantUmlControlArm';
import { useCanvasDrawingSemantics } from '@/modules/architecture/render/viewport/useCanvasDrawingSemantics';
import { useCanvasSurfaceBindings } from '@/modules/architecture/render/viewport/useCanvasSurfaceBindings';
import { paintSelectionStyles } from '@/modules/architecture/render/viewport/drawing/selectionPaint';
import { usePlantUmlFitGeometry } from '@/modules/architecture/render/viewport/drawing/usePlantUmlFitGeometry';
import { usePlantUmlZoomToPackage } from '@/modules/architecture/render/viewport/drawing/usePlantUmlZoomToPackage';
import { useSelectionPaintEffect } from '@/modules/architecture/render/viewport/useSelectionPaintEffect';
import { PlantUmlGraphView } from '@/modules/architecture/render/viewport/drawing/PlantUmlGraphView';

/** Kept exported here because this renderer is where the geometry test looks for it. */
export { capDrawnMemberRows } from '@/modules/architecture/layout/drawing/drawnFit';

/**
 * The DEV-only lever a control arm pulls to draw the SAME document with the
 * member caps genuinely ABSENT.
 *
 * `e2e/architecture-canvas-layout.spec.ts` has to prove its node-size guard can
 * go red on the defect it watches. Injecting a wide rect into the live SVG
 * would only imitate the symptom: the box was wide because the renderer's
 * layout used the untruncated member text, so the honest lever is to not pass
 * the options. DEV-gated exactly like the `?ui-scenario=1` semantic surface —
 * a production build does not contain this branch.
 */

/**
 * The renderer-local budget hints are accepted (the contract carries them) but
 * deliberately unused: the overview/group/neighbourhood views below derive what
 * is visible from the graph itself, which is this renderer's replacement for
 * the old maxHops/maxNodes truncation.
 */
type PlantUmlGraphProps = ArchitectureRendererProps & {
  /**
   * A node the panel asked this renderer to reveal (a search hit, or a match
   * that was outside the current detail range). The renderer centres the drawn
   * box on it and selects it. It does NOT change the view unless `focusDrill`
   * is set: the interaction review found that pressing Enter in the search box
   * replaced the whole drawing with the entity's neighbourhood, losing the
   * context the reader was searching in.
   */
  readonly focusNodeId?: string | null;
  /** Bumped on every request, so asking for the same node twice re-centres it. */
  readonly focusToken?: number;
  /**
   * Whether this focus request also opens the node's neighbourhood. Only the
   * explicit "view neighbourhood" command (Shift+Enter, or the result row's
   * secondary button) sets it.
   */
  readonly focusDrill?: boolean;
  /**
   * Reports the view currently drawn (overview/group/neighbourhood/hierarchy)
   * so the panel's export menu can rebuild the document that is on screen.
   * Optional: a renderer embedded without a panel has no menu to feed.
   */
  readonly onViewChange?: (view: ArchitectureDiagramView) => void;
  /**
   * Manual curation. Optional as a group so a renderer embedded without a
   * curation store keeps drawing exactly as before (no menu, no key handling).
   */
  readonly canCurate?: boolean;
  readonly pinnedNodeIds?: readonly string[];
  readonly onPinNode?: (node: ArchitectureRendererNode) => void;
  readonly onUnpinNode?: (node: ArchitectureRendererNode) => void;
  readonly onRemoveNode?: (node: ArchitectureRendererNode) => void;
  readonly onHideRelation?: (edge: ArchitectureRendererEdge) => void;
  /** "Only show this pinned item": the panel narrows the drawing to one node. */
  readonly onSoloNode?: (node: ArchitectureRendererNode) => void;
  /**
   * The context menu's "Put in chat input": the panel composes the message.
   * Optional so a renderer embedded without a chat keeps drawing as before.
   */
  readonly onPutNodeInChat?: (node: ArchitectureRendererNode) => void;
  /** Ctrl/Cmd+Z while the canvas is focused: undo the latest adjustment. */
  readonly onUndo?: () => void;
  /**
   * Additive click: Shift/Ctrl/Cmd on a fine pointer, or any tap while the touch
   * multi-select mode is on. The panel toggles that member of the set; without
   * this callback the click keeps the contract's replace semantics.
   */
  readonly onToggleNodeClick?: (node: ArchitectureRendererNode) => void;
  readonly onToggleEdgeClick?: (edge: ArchitectureRendererEdge) => void;
  /**
   * The whole selection set, used to style every member. The contract's
   * `selectedNodeId`/`selectedRelation` stay the primary reading, so a renderer
   * embedded without the panel keeps exactly its old props.
   */
  readonly selectedNodeIds?: readonly string[];
  readonly selectedRelations?: readonly {
    readonly from: string;
    readonly to: string;
    readonly relationType: string;
  }[];
  /** Whether the touch multi-select mode is on (taps become toggles). */
  readonly multiSelectMode?: boolean;
  /**
   * A 500ms press on an entity on a coarse pointer. The panel turns multi-select
   * mode on and adds that node; a press anywhere else keeps the curation menu.
   */
  readonly onMultiSelectStart?: (node: ArchitectureRendererNode) => void;
  /**
   * Shift+drag marquee result (the drawn entities and relations the rectangle
   * hit). Absent keeps the canvas's old pan-only drag, which is what a renderer
   * embedded without a tray wants.
   */
  readonly onBoxSelect?: (selections: readonly ArchitectureSelection[]) => void;
  /**
   * The project whose graph is drawn. Retained for embedders that still pass
   * it; the readable-mode choice it used to key is retired, so nothing reads it.
   */
  readonly projectId?: string | null;
  /**
   * How many pixels at the bottom of the canvas are covered by chrome drawn
   * OVER it (the coarse tier's inspector drawer). The drawing reserves that
   * band — so a fitted drawing is centred above the drawer instead of behind
   * it — and a selected box is scrolled clear of it. 0 everywhere else.
   */
  readonly bottomObscuredPx?: number;
  /**
   * Whether the panel is currently the page-internal fullscreen overlay (not
   * the standalone page, whose Fit must keep the ordinary readings).
   *
   * On the overlay the host IS the viewport, so Fit's available area is the
   * host less the measured chrome painted over it — the non-fullscreen
   * reserved margin (the host's own padding) must not be carried over.
   */
  readonly fullscreen?: boolean;
};


/**
 * Renders one architecture neighbourhood as a lazily loaded PlantUML/ELK
 * layered diagram.
 *
 * Used by ArchitecturePanel. THREE views replace the old maxHops/maxNodes
 * truncation, and all of them slice the payload already in hand:
 *  · overview — the whole graph folded into path groups (`groupByPathPrefix`);
 *  · group — clicking an overview group expands just that group;
 *  · neighbourhood — clicking an entity drills into it, and clicking the
 *    centred entity again adds one hop.
 * Hovering a node highlights its in/out edges and dims the rest; clicking an
 * entity pins that highlight and announces the entity with its JSON in/out
 * neighbours on `architecture:entity-selected`, while a sibling panel can ask
 * for one by id through `architecture:highlight-entity`. Every view is local:
 * nothing here re-enters the fetch. The renderer package is imported
 * dynamically, so elkjs never enters the first-screen bundle.
 */
export function PlantUmlGraph({
  graph,
  idShape = DEFAULT_NODE_ID_SHAPE,
  diffHighlight = null,
  detailReading,
  onNodeClick,
  onEdgeClick,
  onSelectionClear,
  onNodeHover,
  onEscapeSelection,
  selectedNodeId = null,
  selectedRelation = null,
  relayoutLocked = false,
  fitRequest = null,
  onZoomModeChange,
  onExport,
  onDrawnPlantUmlChange,
  focusNodeId = null,
  focusToken,
  focusDrill = false,
  onViewChange,
  canCurate = false,
  pinnedNodeIds = [],
  onPinNode,
  onUnpinNode,
  onRemoveNode,
  onHideRelation,
  onSoloNode,
  onPutNodeInChat,
  onUndo,
  onToggleNodeClick,
  onToggleEdgeClick,
  selectedNodeIds,
  selectedRelations,
  multiSelectMode = false,
  onMultiSelectStart,
  onBoxSelect,
  bottomObscuredPx = 0,
  topObscuredPx = 0,
  fullscreen = false,
}: PlantUmlGraphProps) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement | null>(null);
  // The structural diff to mark on the NEXT drawing; a repaint reads this ref.
  const diffHighlightRef = useRef<ArchitectureDiffHighlight | null>(diffHighlight);
  // The pointer/size tier: coarse pointers get 44px hit areas, narrow screens
  // collect the toolbar into one overflow menu (see `useTouchLayout`).
  const {
    touchUi,
    coarsePointer,
    compactToolbar,
    portraitControlsOverlay,
    portraitPhone,
    shortTouch,
  } = useTouchLayout();
  // The semantic layout runs from imperative callbacks; the pointer tier that
  // picks the minimum font size is read from the gesture owner at call time
  // (`isCoarsePointer()`), which is what the mirrored ref used to provide.
  // On the compact tier the panel owns the single toolbar row and lends its
  // overflow menu as the slot these controls are drawn into; `null` (menu shut)
  // means this renderer has no chrome on screen at all.
  const compactToolbarSlot = useCompactToolbarSlot();
  const touchTargetStyle = touchUi ? TOUCH_TARGET_STYLE : undefined;
  // Which slice of the payload is drawn. Local by construction: the payload is
  // fetched whole, so switching views must never re-request it. The class view
  // starts on the whole hierarchy (entities in package frames); the file view
  // starts on the directory-grouped overview.
  const entityGraph = isEntityGraph(idShape);
  const [view, setView] = useState<ArchitectureDiagramView>(() => defaultViewOf(idShape));
  // What the last render actually drew; drives the visible-count readout and
  // lets a test tell a stale SVG from the new view's SVG.
  const [drawn, setDrawn] = useState<{ view: ArchitectureDiagramView; nodes: number; edges: number } | null>(null);
  // A failed render is shown instead of the previous (now stale) diagram.
  const [failure, setFailure] = useState<string | null>(null);
  // How long the drawing on screen took to lay out and render, in ms. Exposed
  // as `data-architecture-layout-ms` for the DoD's readings; deliberately not
  // shown as UI text (a number the reader cannot act on is noise).
  const [layoutMs, setLayoutMs] = useState<number | null>(null);
  // Read inside the delegated DOM listeners without re-registering them: the
  // listeners are registered once per mount, while these values change as the
  // parent re-renders (hover key, graph swap).
  const viewRef = useRef(view);
  const graphRef = useRef(graph);
  // Gestures are ONE owned slice. The ten callback slots this component used to
  // mirror into refs are now a single `setHandlers` write path, and the marquee
  // rectangle, the Shift reading, the touch multi-select mode and the one-click
  // suppression live in the controller (see `graphGestureController.ts`). Its
  // DOM measurements are injected so the rules are testable without React.
  const gestureController = useMemo(() => createGraphGestureController({
    canvasOrigin: () => {
      const rect = hostRef.current?.parentElement?.getBoundingClientRect();
      return { left: rect?.left ?? 0, top: rect?.top ?? 0 };
    },
    boxHitTest: (box) => {
      const host = hostRef.current;
      return host === null ? [] : selectionsIntersectingBox(boxCandidates(host), box);
    },
    nodeHitTest: (clientX, clientY) => {
      const host = hostRef.current;
      return host === null ? null : nearestNodeHitId(host, clientX, clientY);
    },
  }), []);
  const gestureSnapshot = useSyncExternalStore(
    gestureController.subscribe,
    gestureController.getSnapshot,
    gestureController.getSnapshot,
  );
  // Selection and keyboard navigation are ONE owned slice. Every reading the
  // delegated listeners, the async draw and the render need lives in the
  // controller (see `graphSelectionController.ts`); this component renders its
  // snapshot and forwards events. The controller is created once per mount:
  // listeners read `getSnapshot()` at fire time, which is what the mirrored
  // refs used to provide.
  const selectionController = useMemo(() => createGraphSelectionController(), []);
  const selectionSnapshot = useSyncExternalStore(
    selectionController.subscribe,
    selectionController.getSnapshot,
    selectionController.getSnapshot,
  );
  /** Leave the navigation state; the selection and the drawing stay unchanged. */
  const exitEntityNavigation = (host: HTMLElement): void => {
    selectionController.exitNavigation();
    clearNavigationFocus(host);
  };
  const pinnedSet = useMemo(() => new Set(pinnedNodeIds), [pinnedNodeIds]);
  useEffect(() => {
    viewRef.current = view;
    graphRef.current = graph;
    diffHighlightRef.current = diffHighlight;
  }, [view, graph, selectedNodeId, selectedRelation, selectedNodeIds, selectedRelations, diffHighlight]);
  // The one write path that hands the gesture owner the current props: its
  // callbacks, the touch multi-select mode and the pointer tier. Listeners read
  // `getHandlers()` at fire time instead of each mirroring a ref.
  useEffect(() => {
    gestureController.setHandlers({
      onNodeHover,
      onNodeClick,
      onEdgeClick,
      onSelectionClear,
      onEscapeSelection,
      onToggleNodeClick,
      onToggleEdgeClick,
      onMultiSelectStart,
      onBoxSelect,
      onDrawnChange: onDrawnPlantUmlChange,
    });
    gestureController.setMultiSelectMode(multiSelectMode);
    gestureController.setCoarsePointer(coarsePointer);
  }, [gestureController, coarsePointer, multiSelectMode, onNodeHover, onNodeClick, onEdgeClick, onSelectionClear, onEscapeSelection, onDrawnPlantUmlChange, onToggleNodeClick, onToggleEdgeClick, onMultiSelectStart, onBoxSelect]);

  // Repaint the selection whenever the panel changes it; the effect lives in
  // the viewport interaction hook so this renderer body stays the composition
  // root.
  useSelectionPaintEffect({
    hostRef,
    selectionController,
    selectedNodeId,
    selectedRelation,
    selectedNodeIds,
    selectedRelations,
  });

  // Tell the panel which slice is on screen. The export menu rebuilds exactly
  // this view; a remount (session/scope change resets `view`) reports the
  // overview again, so the panel never exports a stale drill-down.
  useEffect(() => {
    onViewChange?.(view);
  }, [onViewChange, view]);

  // Zoom, the SVG viewport and the auto-fit rules are ONE owned slice (see
  // `graphViewportController.ts`). This component renders the snapshot and
  // forwards the host's measurements; the owner decides when a resize re-fits,
  // which scale survives a manual zoom, and how a Fit token is answered.
  const viewportController = useMemo(() => createGraphViewportController({
    autoFitDisabled,
  }), []);
  const viewportSnapshot = useSyncExternalStore(
    viewportController.subscribe,
    viewportController.getSnapshot,
    viewportController.getSnapshot,
  );
  const {
    zoom,
    packageFocus,
    fullscreenInsets,
    fitViewport: fitViewportReading,
  } = viewportSnapshot;
  // The semantic tier, the aspect debounce, the orientation cache and the
  // relayout lock are ONE owned slice (see `graphLayoutPipeline.ts`): this
  // component renders its snapshot and supplies the two DOM-bound actions
  // (solve, and write the solved layout) it cannot do itself.
  const layoutPipeline = useMemo(() => createGraphLayoutPipeline(), []);
  const layoutSnapshot = useSyncExternalStore(
    layoutPipeline.subscribe,
    layoutPipeline.getSnapshot,
    layoutPipeline.getSnapshot,
  );
  useEffect(() => () => layoutPipeline.dispose(), [layoutPipeline]);
  // At the package-only tiers the drawing is a map of frames, not selectable
  // entities: clicks zoom into a package and coarse hit rectangles are unused.
  const packageOnlyTier = useCallback(
    (): boolean => {
      const tier = layoutPipeline.getSnapshot().semanticTier;
      return tier === 'C' || tier === 'D';
    },
    [layoutPipeline],
  );
  /**
   * The drawing's ORIGINAL size for every fit computation.
   *
   * Semantic zoom rewrites the SVG's width/height to the mapped layout's size,
   * so `readSvgNaturalSize` would feed the fit a size that already contains the
   * zoom and the stretch — a feedback loop. The controller keeps the base size
   * the engine was built from; the ordinary scaled mode has none and reads the
   * element as before.
   */
  const naturalOfDrawing = useCallback((drawing: SVGSVGElement | null): SvgViewportSize | null => {
    // The folded tier is the exception the rule above does not cover: its
    // packed drawing is NOT the original geometry times a scale (`x`/`y` are
    // identity maps), so measuring a fit against the original bounds would ask
    // for a scale of a fraction of a percent and then render the fold at 1:1
    // anyway. Here the drawing on screen IS its own natural size.
    const folded = layoutPipeline.getSnapshot().appliedLayout;
    if (folded !== null && folded.foldDepth !== null) {
      return { width: Math.max(1, folded.content.width), height: Math.max(1, folded.content.height) };
    }
    const semanticBase = viewportController.viewport()?.semanticBaseSize() ?? null;
    if (semanticBase !== null) return semanticBase;
    return drawing === null ? null : readSvgNaturalSize(drawing);
  }, [layoutPipeline, viewportController]);
  /** The one write path for a scale solved by Fit, the semantic engine or a gesture. */
  const applyZoom = useCallback((next: GraphZoom): boolean => viewportController.setZoom(next), [viewportController]);
  /** The owner's reading at call time; async handlers run outside the last render. */
  const controllerZoom = useCallback(
    (): GraphZoom => viewportController.getSnapshot().zoom,
    [viewportController],
  );

  // The overlay's measured insets, the box the last Fit solved against, the
  // floating corner chrome and the drawing's viewBox origin are geometry
  // readings over a drawn SVG; they live in the drawing leaf.
  const {
    fullscreenOverlays,
    currentFitViewport,
    recordFitViewport,
    fitPlacementFor,
    applyPlacement,
    drawingOrigin,
  } = usePlantUmlFitGeometry({
    hostRef,
    viewportController,
    fullscreen,
    topObscuredPx,
    bottomObscuredPx,
  });

  // The panel's chrome-row cell this renderer draws the zoom tier into, or null
  // when the renderer is not inside a panel (see `CanvasHeaderSlotContext`).
  const canvasHeaderSlot = useCanvasHeaderSlot();

  /**
   * The navigation command, kept separate from the gesture that triggers it:
   * a desktop click runs it immediately, while a touch tap selects first and
   * reaches it through a double-tap or the "Drill in" button.
   */
  const drillInto = useCallback((id: string): void => {
    if (id.startsWith(STUB_PREFIX)) return;
    if (id.startsWith(GROUP_PREFIX)) {
      setView({ kind: 'group', prefix: id.slice(GROUP_PREFIX.length) });
      return;
    }
    const current = viewRef.current;
    const hops = current.kind === 'neighborhood' && current.entityId === id
      ? current.hops + 1
      : DEFAULT_NEIGHBORHOOD_HOPS;
    setView({ kind: 'neighborhood', entityId: id, hops });
  }, []);

  const drillSelected = useCallback((): void => {
    const id = selectionController.getSnapshot().primaryNodeId;
    if (id !== null) drillInto(id);
  }, [drillInto, selectionController]);

  /**
   * Zoom the viewport onto one drawn package frame and centre it. The geometry
   * lives in the drawing leaf (see `usePlantUmlZoomToPackage`).
   */
  const zoomToPackage = usePlantUmlZoomToPackage({
    hostRef,
    viewportController,
    layoutPipeline,
    applyPlacement,
    applyZoom,
    controllerZoom,
    drawingOrigin,
  });

  // Set when a drawing was too wide for its container and was collapsed to the
  // directory overview; the notice stays until the user asks for the explosion
  // view again.
  const [collapsedNotice, setCollapsedNotice] = useState(false);

  /**
   * A panel-level focus request (a search hit / an inspector "centre" action).
   * It selects the named node and centres it — the drawing stays on the view
   * the reader was working in, so the context a search was asked from survives.
   * Only an explicit `focusDrill` (Shift+Enter / "View neighbourhood") opens the
   * node's own neighbourhood. Keyed by `focusToken` so choosing the same node
   * twice re-centres it.
   */
  useEffect(() => {
    if (focusNodeId === null) return;
    selectionController.focusNode(focusNodeId);
    if (focusDrill) setView({ kind: 'neighborhood', entityId: focusNodeId, hops: DEFAULT_NEIGHBORHOOD_HOPS });
  }, [focusNodeId, focusToken, focusDrill, selectionController]);

  // The semantic write path (per-view resets, the diff repaint and the two
  // layout writers) lives in the drawing-semantics hook.
  const { applySemanticLayout, commitSemantic } = useCanvasDrawingSemantics({
    hostRef,
    view,
    idShape,
    focusNodeId,
    setView,
    diffHighlight,
    diffHighlightRef,
    layoutPipeline,
    layoutSnapshot,
    gestureController,
    selectionController,
    applyZoom,
    paintSelectionStyles,
  });

  // The pipeline action slot, the viewport bindings and the four input
  // families the host binds directly live in the surface-bindings hook.
  useCanvasSurfaceBindings({
    hostRef,
    layoutPipeline,
    viewportController,
    gestureController,
    selectionController,
    commitSemantic,
    applyZoom,
    currentFitViewport,
    recordFitViewport,
    exitEntityNavigation,
  });
  // The panel owns the lock (it knows when a dock/split transition starts); the
  // pipeline owns what the lock suppresses and how lifting it re-bases the
  // container ratio, so the component only forwards the prop.
  useEffect(() => {
    if (relayoutLocked) layoutPipeline.lockRelayout();
    else layoutPipeline.unlockRelayout();
  }, [relayoutLocked, layoutPipeline]);

  // The DOM-bound half of the drawing pipeline lives in
  // `usePlantUmlDrawing`; every reading it writes goes through the owners
  // above, and the hook calls exactly the effect this component used to hold.
  usePlantUmlDrawing({
    hostRef,
    graph,
    view,
    idShape,
    coarsePointer,
    entityGraph,
    focusNodeId,
    layoutPipeline,
    layoutSnapshot,
    gestureController,
    selectionController,
    viewportController,
    diffHighlightRef,
    applyPlacement,
    applyZoom,
    controllerZoom,
    fitPlacementFor,
    naturalOfDrawing,
    paintSelectionStyles,
    setDrawn,
    setFailure,
    setLayoutMs,
    setCollapsedNotice,
    setView,
    applySemanticLayout,
  });

  /**
   * Keep the SELECTED box inside the visible canvas.
   *
   * Two states need this and they are the same reading: the coarse drawer is an
   * overlay, so its bottom band must not hide the box (the host's padding
   * reserves it, see the host style above); and the landscape-phone side column
   * NARROWS the canvas, which in a focus-mode drawing does not re-fit the
   * geometry (only `fit` mode does). A box that sat near the old right edge
   * would otherwise end up outside the host — or under the side column.
   *
   * The correction is re-asserted for a moment rather than applied once: the
   * fit/placement machinery may re-centre the drawing a few frames later, and
   * that re-centre would otherwise undo it. Each step is a no-op once the box
   * is clear, so a settled page stops scrolling. `scrollLeft/scrollTop` pan the
   * drawing without changing its scale.
   */
  // The reveal-the-selection effect and the delegated pointer listeners:
  // hover, click / double click / context menu, long press and the marquee.
  // The returned ref is re-invoked by the auto-fit observer below.
  const revealSelectedRef = useCanvasPointerInteractions({
    hostRef,
    graphRef,
    selectedNodeId,
    drawnRevision: layoutSnapshot.drawnRevision,
    bottomObscuredPx,
    canCurate,
    packageOnlyTier,
    drillInto,
    zoomToPackage,
    gestureController,
    selectionController,
    onNodeClick,
    onEdgeClick,
    onNodeHover,
    onSelectionClear,
    onToggleNodeClick,
    onToggleEdgeClick,
  });

  // The other direction of the cross-panel linkage: a sibling panel selects an
  // entity by its stable id (e.g. a file referenced in chat). The graph pins the
  // selection and drills into that entity's neighbourhood, all from the payload
  // already in hand — no request. The listener lives in the viewport hook.
  useEntityHighlightListener({ hostRef, graphRef, viewRef, selectionController, setView });

  // The canvas is the wheel's ONLY consumer: a wheel turn zooms around the
  // pointer, whether or not Ctrl/Cmd is held. The listener lives in the viewport
  // hook so this renderer body stays the composition root.
  useCanvasWheelZoom({ hostRef, viewportController });

  // The auto-fit re-solve, the resize/overlay observers, the toolbar's zoom
  // commands and the explicit whole-graph fit live in the fit/zoom hook.
  const { zoomToScale, zoomByStep, fitDiagram } = useCanvasFitZoom({
    hostRef,
    graph,
    fullscreen,
    zoom,
    fitRequest,
    layoutPipeline,
    viewportController,
    revealSelectedRef,
    applyPlacement,
    applyZoom,
    controllerZoom,
    fitPlacementFor,
    naturalOfDrawing,
    currentFitViewport,
    recordFitViewport,
    fullscreenOverlays,
    onZoomModeChange,
  });
  // Entity navigation and every canvas shortcut (arrows, Tab, Enter, Escape,
  // Delete, Ctrl/Cmd+Z, zoom keys) live in the keyboard-navigation hook.
  const { onCanvasFocus, onCanvasBlur, onCanvasKeyDown } = useCanvasKeyboardNavigation({
    hostRef,
    graphRef,
    t,
    selectionController,
    selectionSnapshot,
    gestureController,
    pinnedSet,
    exitEntityNavigation,
    drillInto,
    zoomToPackage,
    zoomByStep,
    zoomToScale,
    fitDiagram,
    onNodeClick,
    onToggleNodeClick,
    onEscapeSelection,
    onUndo,
    onPinNode,
    onUnpinNode,
    onRemoveNode,
    onHideRelation,
    drawn,
    drawnRevision: layoutSnapshot.drawnRevision,
  });

  // The explicit drill command is offered only for a touch selection that has
  // not already opened its own view: a desktop click navigated on its own, and
  // a selection whose neighbourhood is on screen has nothing left to drill.
  const drillNodeId = selectionSnapshot.drillNodeId;
  const selectedPrefix = drillNodeId !== null && drillNodeId.startsWith(GROUP_PREFIX)
    ? drillNodeId.slice(GROUP_PREFIX.length)
    : null;
  const selectionAlreadyOpen = drillNodeId === null
    || (selectedPrefix !== null
      ? view.kind === 'group' && view.prefix === selectedPrefix
      : view.kind === 'neighborhood' && view.entityId === drillNodeId);
  const canDrill = selectionSnapshot.selectedByTouch && drillNodeId !== null && !selectionAlreadyOpen;

  /**
   * The canvas pill. It has two reasons to exist, and neither is a Focus notice:
   *  · the folded tier always states what the reader is looking at — a map of
   *    collapsed package tabs — because the drawing no longer shows entities;
   *  · after the reader taps a package the row carries the "back to the whole
   *    graph" action.
   *
   * The retired "whole graph at N % — tap a package" hint is gone with Focus:
   * `auto` fit always shows the whole graph on purpose, so a sentence telling
   * the reader it is too small had no action to offer that the palette did not.
   */
  const foldedDepth = layoutSnapshot.foldDepth;
  const showOverviewHint = foldedDepth !== null || packageFocus !== null;
  const overviewHintText = foldedDepth !== null
    ? t('architecture.plantuml.readable.folded', {
        defaultValue: 'Collapsed to {{depth}} levels — tap a package to zoom in',
        depth: foldedDepth,
      })
    : null;
  // The pill may only cover the drawing where no package tab is painted. It is
  // measured after every commit that can move either side (the drawing was
  // rewritten, the pill's wording changed, or a package zoom re-scrolled).
  useEffect(() => {
    const host = hostRef.current;
    if (host === null || !showOverviewHint) return;
    positionOverviewHint(host);
  }, [showOverviewHint, layoutSnapshot.drawnRevision, zoom.scale, packageFocus, foldedDepth]);

  const minimap = (
    <ArchitectureMinimap
      hostRef={hostRef}
      // A new drawing, and every semantic rewrite, is a new set of node
      // rectangles; the same drawing re-fitted or panned only moves the
      // range frame.
      revision={`${layoutSnapshot.drawnRevision}:${layoutSnapshot.semanticTier ?? ''}`}
      // In semantic mode the SVG is already sized in mapped screen units, so
      // the drawing's scale is 1 — the non-linear map lives in the geometry,
      // not in the minimap's arithmetic.
      scale={layoutSnapshot.semanticCapture !== null ? 1 : zoom.scale}
    />
  );

  return (
    <PlantUmlGraphView
      hostRef={hostRef}
      view={view}
      setView={setView}
      idShape={idShape}
      graph={graph}
      drawn={drawn}
      failure={failure}
      layoutMs={layoutMs}
      detailReading={detailReading}
      zoom={zoom}
      displayScale={zoom.scale}
      fitViewportReading={fitViewportReading}
      layoutSnapshot={layoutSnapshot}
      selectionSnapshot={selectionSnapshot}
      selectionController={selectionController}
      marquee={gestureSnapshot.marquee}
      pinnedSet={pinnedSet}
      collapsedNotice={collapsedNotice}
      showOverviewHint={showOverviewHint}
      overviewHintText={overviewHintText}
      packageFocus={packageFocus}
      fullscreen={fullscreen}
      fullscreenInsets={fullscreenInsets}
      bottomObscuredPx={bottomObscuredPx}
      topObscuredPx={topObscuredPx}
      touchUi={touchUi}
      shortTouch={shortTouch}
      portraitPhone={portraitPhone}
      portraitControlsOverlay={portraitControlsOverlay}
      compactToolbar={compactToolbar}
      canvasHeaderSlot={canvasHeaderSlot}
      compactToolbarSlot={compactToolbarSlot}
      touchTargetStyle={touchTargetStyle}
      canDrill={canDrill}
      minimap={minimap}
      onCanvasKeyDown={onCanvasKeyDown}
      onCanvasFocus={onCanvasFocus}
      onCanvasBlur={onCanvasBlur}
      onFit={fitDiagram}
      onZoomStep={zoomByStep}
      onDrill={drillSelected}
      onExplosion={() => {
        // Asking for the explosion view again re-evaluates the aspect guard;
        // the notice returns only if the canvas is still a band.
        setCollapsedNotice(false);
        setView({ kind: 'hierarchy' });
      }}
      onExpandCluster={() => layoutPipeline.expandCluster()}
      onCollapseCluster={() => layoutPipeline.collapseCluster()}
      onExport={onExport}
      onPinNode={onPinNode}
      onUnpinNode={onUnpinNode}
      onRemoveNode={onRemoveNode}
      onHideRelation={onHideRelation}
      onSoloNode={onSoloNode}
      onPutNodeInChat={onPutNodeInChat}
    />
  );
}
